package com.macher.android.service

import com.macher.android.detection.FusedRiskResult
import com.macher.android.detection.ManipulationResult
import com.macher.android.detection.RequestType
import com.macher.android.detection.RiskLevel

/**
 * How well a rating is backed up. Mirrors `Evidence` in lambda/audio-processor/evidence.ts.
 */
enum class Evidence {
    /** The rating may trigger a warning. */
    SUFFICIENT,

    /** Danger is suspected but could not be proven. Ask for care, never alarm. */
    UNPROVEN,

    /** Too little speech to judge. Do nothing and say so. */
    INSUFFICIENT
}

/** One rating of the current call, from the phone or from the backend. */
data class CallRating(
    val level: ThreatLevel,
    /** How sure the rater is (0-1). This is not the risk score. */
    val confidence: Float,
    val evidence: Evidence,
    val threatType: String = "",
    val reason: String = ""
)

enum class CallAction {
    NONE,

    /** Yellow notice: "can't confirm this caller". No alarm, no family alert. */
    CARE,

    /** Red warning with a Hang Up button, plus the family alert. */
    WARN
}

/**
 * The only place that decides what the app does about a rating.
 *
 * No path here ends a call. A rating can be wrong, so the person decides.
 */
object ActionPolicy {
    const val WARN_CONFIDENCE = 0.7f
    const val CARE_CONFIDENCE = 0.5f

    /** Same limit as MIN_WORDS_TO_JUDGE in the backend. */
    const val MIN_WORDS_TO_JUDGE = 8

    fun decide(rating: CallRating): CallAction = when {
        rating.evidence == Evidence.INSUFFICIENT -> CallAction.NONE
        rating.evidence == Evidence.UNPROVEN -> CallAction.CARE
        rating.level == ThreatLevel.DANGER && rating.confidence >= WARN_CONFIDENCE -> CallAction.WARN
        rating.level != ThreatLevel.SAFE && rating.confidence >= CARE_CONFIDENCE -> CallAction.CARE
        else -> CallAction.NONE
    }

    /**
     * Pick the rating to act on. A warning from either side wins. Otherwise the backend is
     * preferred, because it judges the whole call and the phone only matches phrases.
     */
    fun combine(phone: CallRating?, backend: CallRating?): CallRating? {
        val warning = listOfNotNull(backend, phone).firstOrNull { decide(it) == CallAction.WARN }
        if (warning != null) return warning
        if (backend != null && backend.evidence != Evidence.INSUFFICIENT) return backend
        return phone ?: backend
    }

    /** Rating from the on-device checks. Short speech is only judged if it already contains the scam request. */
    fun ratePhoneAnalysis(speech: ManipulationResult?, fused: FusedRiskResult): CallRating {
        val enoughToJudge = speech != null &&
            (speech.wordCount >= MIN_WORDS_TO_JUDGE || speech.request == RequestType.PRESSURED)
        return CallRating(
            level = when (fused.riskLevel) {
                RiskLevel.HIGH -> ThreatLevel.DANGER
                RiskLevel.MEDIUM -> ThreatLevel.CAUTION
                RiskLevel.LOW -> ThreatLevel.SAFE
            },
            confidence = if (enoughToJudge) fused.confidence else 0f,
            evidence = if (enoughToJudge) Evidence.SUFFICIENT else Evidence.INSUFFICIENT,
            threatType = fused.getPrimaryThreat(),
            reason = fused.explanation
        )
    }

    /** What goes into call history, so history always agrees with what the person was shown. */
    fun callOutcome(rating: CallRating?, analysis: FusedRiskResult): FusedRiskResult {
        if (rating == null || rating.evidence == Evidence.INSUFFICIENT) {
            return analysis.copy(
                riskScore = analysis.riskScore.coerceAtMost(2.9f),
                riskLevel = RiskLevel.LOW,
                confidence = 0f,
                explanation = "Not enough speech to judge this call."
            )
        }
        val (level, scores) = when (decide(rating)) {
            CallAction.WARN -> RiskLevel.HIGH to 7f..100f
            CallAction.CARE -> RiskLevel.MEDIUM to 3f..6.9f
            CallAction.NONE -> RiskLevel.LOW to 0f..2.9f
        }
        return analysis.copy(
            riskScore = analysis.riskScore.coerceIn(scores),
            riskLevel = level,
            confidence = rating.confidence,
            explanation = rating.reason.ifEmpty { analysis.explanation }
        )
    }

    /** The level shown on screen always matches the action, so red never appears without a warning. */
    fun shownLevel(rating: CallRating): ThreatLevel = when (decide(rating)) {
        CallAction.WARN -> ThreatLevel.DANGER
        CallAction.CARE -> ThreatLevel.CAUTION
        CallAction.NONE -> ThreatLevel.SAFE
    }
}
