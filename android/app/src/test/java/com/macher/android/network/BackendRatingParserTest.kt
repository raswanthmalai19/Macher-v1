package com.macher.android.network

import com.macher.android.service.ActionPolicy
import com.macher.android.service.CallAction
import com.macher.android.service.Evidence
import com.macher.android.service.ThreatLevel
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Test

class BackendRatingParserTest {
    private fun parse(json: String) = BackendRatingParser.parse(Json.parseToJsonElement(json).jsonObject)

    @Test fun `risk score is never used as confidence`() {
        // This is what the old backend sent for a genuine bank call. It used to become "85% confident".
        val rating = parse("""{"type":"fraud_analysis","riskScore":85,"threatLevel":"DANGER"}""")
        assertEquals(0f, rating.confidence, 0f)
        assertEquals(Evidence.INSUFFICIENT, rating.evidence)
        assertEquals(CallAction.NONE, ActionPolicy.decide(rating))
    }

    @Test fun `a proven danger rating warns`() {
        val rating = parse(
            """{"riskScore":95,"threatLevel":"DANGER","confidence":0.98,"evidence":"sufficient",
               "fraudIndicators":[{"type":"OTP request"}],"reasoning":"Asked for a code"}"""
        )
        assertEquals(ThreatLevel.DANGER, rating.level)
        assertEquals(0.98f, rating.confidence, 0.001f)
        assertEquals("OTP request", rating.threatType)
        assertEquals("Asked for a code", rating.reason)
        assertEquals(CallAction.WARN, ActionPolicy.decide(rating))
    }

    @Test fun `an unproven rating asks for care`() {
        val rating = parse("""{"riskScore":60,"threatLevel":"CAUTION","confidence":0.4,"evidence":"unproven"}""")
        assertEquals(CallAction.CARE, ActionPolicy.decide(rating))
    }

    @Test fun `bad values are safe`() {
        assertEquals(1f, parse("""{"threatLevel":"SAFE","confidence":7,"evidence":"sufficient"}""").confidence, 0f)
        assertEquals(Evidence.INSUFFICIENT, parse("""{"threatLevel":"DANGER","confidence":0.9}""").evidence)
        assertEquals(CallAction.NONE, ActionPolicy.decide(parse("""{"confidence":null,"fraudIndicators":["x"]}""")))
    }
}
