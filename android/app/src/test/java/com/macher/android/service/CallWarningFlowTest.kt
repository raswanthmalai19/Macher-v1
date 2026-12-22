package com.macher.android.service

import android.content.Context
import com.macher.android.data.database.MacherDatabase
import io.mockk.every
import io.mockk.mockk
import io.mockk.mockkObject
import io.mockk.unmockkObject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Feeds real backend messages into the app and checks what the person would see. */
@OptIn(ExperimentalCoroutinesApi::class)
class CallWarningFlowTest {
    private lateinit var manager: MonitoringManager

    @Before fun setUp() {
        Dispatchers.setMain(StandardTestDispatcher())
        mockkObject(MacherDatabase.Companion)
        every { MacherDatabase.getDatabase(any()) } returns mockk(relaxed = true)
        manager = MonitoringManager(mockk<Context>(relaxed = true))
        manager.webSocketClient.setCallSessionId("call-1")
        // Mark a call as active without opening a real connection.
        @Suppress("UNCHECKED_CAST")
        (MonitoringManager::class.java.getDeclaredField("_isActiveCall").apply { isAccessible = true }
            .get(manager) as MutableStateFlow<Boolean>).value = true
    }

    @After fun tearDown() {
        manager.cleanup() // otherwise its background work outlives the test
        Dispatchers.resetMain()
        unmockkObject(MacherDatabase.Companion)
    }

    private fun TestScope.receive(risk: Int, level: String, confidence: Double, evidence: String, call: String = "call-1") {
        runCurrent()
        manager.webSocketClient.handleTextMessage(
            """{"type":"fraud_analysis","callSessionId":"$call","riskScore":$risk,"threatLevel":"$level",
               "confidence":$confidence,"evidence":"$evidence","fraudIndicators":[],"reasoning":"r"}"""
        )
        runCurrent()
    }

    @Test fun `a genuine bank call rated risky without proof shows caution, not a warning`() = runTest {
        receive(60, "CAUTION", 0.4, "unproven")
        assertFalse(manager.overlayVisible.value)
        assertEquals(ThreatLevel.CAUTION, manager.threatLevel.value)
        assertEquals(Evidence.UNPROVEN, manager.evidence.value)
    }

    @Test fun `a proven scam shows the warning`() = runTest {
        receive(95, "DANGER", 0.98, "sufficient")
        assertTrue(manager.overlayVisible.value)
        assertEquals(ThreatLevel.DANGER, manager.threatLevel.value)
        assertEquals(0.98f, manager.threatConfidence.value, 0.001f)
    }

    @Test fun `too little speech shows nothing but says it is not judged`() = runTest {
        receive(0, "SAFE", 0.0, "insufficient")
        assertFalse(manager.overlayVisible.value)
        assertEquals(Evidence.INSUFFICIENT, manager.evidence.value)
    }

    @Test fun `I know this caller stops warnings for the rest of the call`() = runTest {
        receive(95, "DANGER", 0.98, "sufficient")
        manager.dismissOverlay()
        receive(95, "DANGER", 0.99, "sufficient")
        assertFalse(manager.overlayVisible.value)
    }

    @Test fun `a failed analysis does not erase an earlier warning`() = runTest {
        receive(95, "DANGER", 0.98, "sufficient")
        receive(50, "CAUTION", 0.0, "insufficient")
        assertEquals(ThreatLevel.DANGER, manager.threatLevel.value)
    }

    @Test fun `ratings from an earlier call are ignored`() = runTest {
        receive(95, "DANGER", 0.98, "sufficient", call = "call-0")
        assertFalse(manager.overlayVisible.value)
    }
}
