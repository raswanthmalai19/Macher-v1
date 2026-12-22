package com.macher.android.service

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.CallLog
import android.provider.ContactsContract
import android.telephony.TelephonyManager
import androidx.core.content.ContextCompat
import com.macher.android.data.database.TrustedContactDao
import com.macher.android.detection.CallMetadata
import com.macher.android.util.Logger
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Looks up what the phone already knows about a caller: contacts, trusted contacts and
 * calls in the last 24 hours. Numbers never leave the phone.
 */
class CallerInfo(
    private val context: Context,
    private val trustedContacts: TrustedContactDao
) {
    suspend fun lookup(phoneNumber: String, callTime: Long): CallMetadata = withContext(Dispatchers.IO) {
        val known = phoneNumber.isNotBlank() && (isContact(phoneNumber) || isTrusted(phoneNumber))
        val durations = if (phoneNumber.isBlank()) emptyList() else recentDurations(phoneNumber, callTime)
        CallMetadata(
            phoneNumber = phoneNumber,
            callTime = callTime,
            isInContacts = known,
            recentCallCount = durations.size,
            averageCallDuration = if (durations.isEmpty()) 0 else durations.average().toInt()
        )
    }

    /** Country calling code of the SIM, so numbers from the user's own country are not "international". */
    fun homeCallingCode(): String? = try {
        val telephony = context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
        CALLING_CODES[telephony?.simCountryIso?.lowercase().orEmpty()]
    } catch (e: Exception) {
        null
    }

    private fun isContact(phoneNumber: String): Boolean = queryIfAllowed(Manifest.permission.READ_CONTACTS, false) {
        val uri = Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(phoneNumber))
        context.contentResolver.query(uri, arrayOf(ContactsContract.PhoneLookup._ID), null, null, null)
            ?.use { it.moveToFirst() } ?: false
    }

    private suspend fun isTrusted(phoneNumber: String): Boolean = try {
        val digits = phoneNumber.replace(Regex("[^0-9+]"), "")
        (trustedContacts.findByPhone(phoneNumber) ?: trustedContacts.findByPhone(digits)) != null
    } catch (e: Exception) {
        Logger.warn("CallerInfo", "Trusted contact lookup failed: ${e.message}")
        false
    }

    private fun recentDurations(phoneNumber: String, callTime: Long): List<Int> =
        queryIfAllowed(Manifest.permission.READ_CALL_LOG, emptyList()) {
            val uri = Uri.withAppendedPath(CallLog.Calls.CONTENT_FILTER_URI, Uri.encode(phoneNumber))
            context.contentResolver.query(
                uri,
                arrayOf(CallLog.Calls.DURATION),
                "${CallLog.Calls.DATE} BETWEEN ? AND ?",
                arrayOf((callTime - DAY_MS).toString(), (callTime - 1).toString()),
                null
            )?.use { cursor ->
                buildList { while (cursor.moveToNext()) add(cursor.getInt(0)) }
            } ?: emptyList()
        }

    private inline fun <T> queryIfAllowed(permission: String, fallback: T, query: () -> T): T {
        if (ContextCompat.checkSelfPermission(context, permission) != PackageManager.PERMISSION_GRANTED) {
            return fallback
        }
        return try {
            query()
        } catch (e: Exception) {
            Logger.warn("CallerInfo", "Lookup failed: ${e.message}")
            fallback
        }
    }

    private companion object {
        const val DAY_MS = 24 * 60 * 60 * 1000L
        val CALLING_CODES = mapOf(
            "in" to "+91", "us" to "+1", "ca" to "+1", "gb" to "+44", "ae" to "+971",
            "sg" to "+65", "au" to "+61", "my" to "+60", "lk" to "+94", "np" to "+977"
        )
    }
}
