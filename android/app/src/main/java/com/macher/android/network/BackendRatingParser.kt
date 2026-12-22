package com.macher.android.network

import com.macher.android.service.CallRating
import com.macher.android.service.Evidence
import com.macher.android.service.ThreatLevel
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull

/**
 * Turns a `fraud_analysis` message into one [CallRating], so level, confidence and
 * evidence always arrive together.
 */
object BackendRatingParser {

    fun parse(message: JsonObject): CallRating {
        val source = message["data"] as? JsonObject ?: message
        fun text(key: String) = (source[key] as? JsonPrimitive)?.contentOrNull

        // riskScore says how risky the call sounds, not how sure the backend is.
        // Without a real confidence the rating is treated as not judged.
        val confidence = (source["confidence"] as? JsonPrimitive)?.doubleOrNull
            ?.takeIf { it.isFinite() }
            ?.toFloat()?.coerceIn(0f, 1f)

        val evidence = when {
            confidence == null -> Evidence.INSUFFICIENT
            text("evidence") == "sufficient" -> Evidence.SUFFICIENT
            text("evidence") == "unproven" -> Evidence.UNPROVEN
            else -> Evidence.INSUFFICIENT
        }

        val firstIndicator = (source["fraudIndicators"] as? JsonArray)?.firstOrNull() as? JsonObject
        return CallRating(
            level = when (text("threatLevel")?.lowercase()) {
                "danger", "high" -> ThreatLevel.DANGER
                "caution", "medium", "warning" -> ThreatLevel.CAUTION
                else -> ThreatLevel.SAFE
            },
            confidence = confidence ?: 0f,
            evidence = evidence,
            threatType = text("threatType")
                ?: (firstIndicator?.get("type") as? JsonPrimitive)?.contentOrNull
                ?: "",
            reason = text("reasoning") ?: text("reason") ?: ""
        )
    }
}
