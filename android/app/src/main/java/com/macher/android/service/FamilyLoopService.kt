package com.macher.android.service

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.telephony.SmsManager
import androidx.core.app.NotificationCompat
import com.macher.android.util.Logger

/**
 * Service for Family Loop alerting system.
 * Sends notifications and SMS to guardians when threats are detected.
 */
class FamilyLoopService(private val context: Context) {
    
    companion object {
        private const val GUARDIAN_SMS =
            "MACHER: a call on your family member's phone looks like a scam. " +
                "Please contact them now. This is automatic and can be wrong."
        private const val CHANNEL_ID = "macher_alerts"
        private const val CHANNEL_NAME = "MACHER Alerts"
        private const val NOTIFICATION_ID = 1002 // 1001 is the ongoing call-monitor notification
    }
    
    init {
        createNotificationChannel()
    }
    
    /**
     * Show a notification over the dialer. During a call MACHER is usually in the background,
     * so this is what the person sees first. Tapping it opens the full warning.
     */
    fun notifyUser(action: CallAction) {
        val (title, message) = when (action) {
            CallAction.WARN -> "This call looks like a scam" to
                "Do not share codes or send money. Tap for options."
            CallAction.CARE -> "Be careful with this call" to
                "MACHER can't confirm this caller. Share no codes or money. Call back on an official number."
            CallAction.NONE -> return
        }

        val pendingIntent = PendingIntent.getActivity(
            context,
            0,
            context.packageManager.getLaunchIntentForPackage(context.packageName),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle(title)
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()

        val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        notificationManager.notify(NOTIFICATION_ID, notification)
    }

    /**
     * Text the linked family member. Only used for a [CallAction.WARN].
     */
    fun textGuardian(phoneNumber: String?) {
        if (phoneNumber.isNullOrEmpty()) {
            Logger.info("FamilyLoopService", "No guardian linked, no SMS sent")
            return
        }
        if (!hasSmsPermission()) {
            Logger.warn("FamilyLoopService", "SMS permission not granted, skipping SMS alert")
            return
        }

        try {
            val smsManager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                context.getSystemService(SmsManager::class.java)
            } else {
                @Suppress("DEPRECATION")
                SmsManager.getDefault()
            }
            smsManager.sendMultipartTextMessage(
                phoneNumber, null, smsManager.divideMessage(GUARDIAN_SMS), null, null
            )
            Logger.info("FamilyLoopService", "SMS handed to the system for the linked guardian")
        } catch (e: Exception) {
            Logger.error("FamilyLoopService", "Failed to send SMS", e)
        }
    }
    
    /**
     * Create notification channel (Android 8.0+)
     */
    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Alerts for detected scam calls and threats"
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 500, 200, 500)
            }
            
            val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            notificationManager.createNotificationChannel(channel)
            
            Logger.info("FamilyLoopService", "Notification channel created")
        }
    }
    
    /**
     * Check if SMS permission is granted
     */
    fun hasSmsPermission(): Boolean {
        return android.content.pm.PackageManager.PERMISSION_GRANTED ==
            androidx.core.content.ContextCompat.checkSelfPermission(
                context,
                android.Manifest.permission.SEND_SMS
            )
    }
}
