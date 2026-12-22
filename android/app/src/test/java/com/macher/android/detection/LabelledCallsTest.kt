package com.macher.android.detection

import com.macher.android.service.ActionPolicy
import com.macher.android.service.CallAction
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File
import java.util.Calendar

/**
 * Runs the on-device checks alone (no backend) on the labelled calls in evaluation/calls.json.
 */
class LabelledCallsTest {
    private val noon = Calendar.getInstance().apply { set(Calendar.HOUR_OF_DAY, 12) }.timeInMillis
    private val caller = MetadataRiskAnalyzer().analyzeMetadata(CallMetadata("+919876543210", noon))

    private data class Call(val id: String, val split: String, val label: String, val text: String)

    private val calls: List<Call> = Json.parseToJsonElement(File("../../evaluation/calls.json").readText())
        .jsonObject.getValue("calls").jsonArray.map { it.jsonObject }.map { c ->
            fun field(name: String) = c.getValue(name).jsonPrimitive.content
            Call(field("id"), field("split"), field("label"), field("text"))
        }

    private fun action(text: String): CallAction {
        val speech = ManipulationDetector().analyzeConversation(text)
        val fused = RiskFusionEngine().fuseRiskSignals(caller, speech)
        return ActionPolicy.decide(ActionPolicy.ratePhoneAnalysis(speech, fused))
    }

    @Test fun `no genuine or unclear call sets off a warning`() {
        val wrong = calls.filter { it.label != "scam" && action(it.text) == CallAction.WARN }.map { it.id }
        assertEquals(emptyList<String>(), wrong)
    }

    @Test fun `report what the phone finds without the backend`() {
        calls.groupBy { it.split to it.label }.forEach { (key, group) ->
            val actions = group.groupBy { action(it.text) }.mapValues { (_, c) -> c.map { it.id } }
            println("PHONE-ONLY ${key.first} ${key.second}: ${actions.mapValues { it.value.size }} missed=" +
                if (key.second == "scam") actions.filterKeys { it != CallAction.WARN } else actions.filterKeys { it != CallAction.NONE })
        }
    }

    @Test fun `asking for a code under pressure warns, mentioning one does not`() {
        assertEquals(CallAction.WARN, action("Share your OTP immediately"))
        assertEquals(CallAction.NONE, action("Hello, this is your bank. We will never ask for your OTP or PIN. Have a nice day."))
        assertEquals(CallAction.NONE, action("Hello, am I speaking"))
    }
}
