package com.macher.android.service

import com.macher.android.detection.FusedRiskResult
import com.macher.android.detection.RiskLevel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class ActionPolicyTest {
    private fun rating(
        level: ThreatLevel,
        confidence: Float,
        evidence: Evidence = Evidence.SUFFICIENT
    ) = CallRating(level, confidence, evidence)

    @Test fun `danger with evidence and high confidence warns`() =
        assertEquals(CallAction.WARN, ActionPolicy.decide(rating(ThreatLevel.DANGER, 0.7f)))

    @Test fun `danger with low confidence never warns`() {
        assertEquals(CallAction.CARE, ActionPolicy.decide(rating(ThreatLevel.DANGER, 0.69f)))
        assertEquals(CallAction.NONE, ActionPolicy.decide(rating(ThreatLevel.DANGER, 0.4f)))
    }

    @Test fun `unproven danger asks for care however confident the rater is`() =
        assertEquals(CallAction.CARE, ActionPolicy.decide(rating(ThreatLevel.DANGER, 1f, Evidence.UNPROVEN)))

    @Test fun `too little evidence does nothing`() = ThreatLevel.values().forEach {
        assertEquals(CallAction.NONE, ActionPolicy.decide(rating(it, 1f, Evidence.INSUFFICIENT)))
    }

    @Test fun `a confident safe rating does nothing`() =
        assertEquals(CallAction.NONE, ActionPolicy.decide(rating(ThreatLevel.SAFE, 1f)))

    @Test fun `a warning from either side wins`() {
        val warn = rating(ThreatLevel.DANGER, 0.9f)
        val safe = rating(ThreatLevel.SAFE, 0.95f)
        assertSame(warn, ActionPolicy.combine(phone = warn, backend = safe))
        assertSame(warn, ActionPolicy.combine(phone = safe, backend = warn))
    }

    @Test fun `the backend outranks a phone nudge, but not when it could not judge`() {
        val nudge = rating(ThreatLevel.CAUTION, 0.55f)
        val safe = rating(ThreatLevel.SAFE, 0.95f)
        val unjudged = rating(ThreatLevel.CAUTION, 0f, Evidence.INSUFFICIENT)
        assertSame(safe, ActionPolicy.combine(nudge, safe))
        assertSame(nudge, ActionPolicy.combine(nudge, unjudged))
        assertSame(unjudged, ActionPolicy.combine(null, unjudged))
        assertSame(null, ActionPolicy.combine(null, null))
    }

    @Test fun `call history agrees with what the person was shown`() {
        val analysis = FusedRiskResult(8f, RiskLevel.HIGH, 0.6f, emptyList(), "", 0f, 8f, 0f)
        val unproven = ActionPolicy.callOutcome(rating(ThreatLevel.CAUTION, 0.4f, Evidence.UNPROVEN), analysis)
        assertEquals(RiskLevel.MEDIUM, unproven.riskLevel)
        val unjudged = ActionPolicy.callOutcome(null, analysis)
        assertEquals(RiskLevel.LOW, unjudged.riskLevel)
        assertEquals(0f, unjudged.confidence, 0f)
    }
}
