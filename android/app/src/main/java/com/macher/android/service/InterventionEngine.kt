package com.macher.android.service

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import com.macher.android.util.Config
import com.macher.android.util.Logger
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * Shows the warnings:
 * - Level 1 (care): vibration
 * - Level 2 (warn): vibration and a full-screen warning in the app
 * The app never ends a call by itself; the overlay has a Hang Up button.
 */
class InterventionEngine(private val context: Context) {
    
    private val _currentLevel = MutableStateFlow(InterventionLevel.NONE)
    val currentLevel: StateFlow<InterventionLevel> = _currentLevel
    
    private val _overlayVisible = MutableStateFlow(false)
    val overlayVisible: StateFlow<Boolean> = _overlayVisible
    
    /**
     * Carry out what [ActionPolicy] decided. This class makes no decisions of its own.
     */
    fun act(action: CallAction, showOverlay: Boolean, vibrate: Boolean) {
        if (action == CallAction.NONE) return
        if (vibrate && Config.Features.ENABLE_HAPTIC_FEEDBACK) triggerLevel1Haptic()

        if (action == CallAction.WARN && showOverlay) {
            _currentLevel.value = InterventionLevel.LEVEL_2_OVERLAY
            _overlayVisible.value = true
        } else {
            _currentLevel.value = InterventionLevel.LEVEL_1_HAPTIC
        }
    }
    
    /**
     * Level 1: Haptic Pulse
     * Three sharp buzzes to break psychological trance
     */
    private fun triggerLevel1Haptic() {
        Logger.info("InterventionEngine", "Level 1: Haptic pulse")
        
        try {
            val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vibratorManager = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) 
                    as VibratorManager
                vibratorManager.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                context.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            }
            
            // Three sharp buzzes: 200ms on, 100ms off, 200ms on, 100ms off, 200ms on
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val timings = longArrayOf(0, 200, 100, 200, 100, 200)
                val amplitudes = intArrayOf(0, 255, 0, 255, 0, 255)
                val effect = VibrationEffect.createWaveform(timings, amplitudes, -1)
                vibrator.vibrate(effect)
            } else {
                @Suppress("DEPRECATION")
                vibrator.vibrate(longArrayOf(0, 200, 100, 200, 100, 200), -1)
            }
            
            Logger.info("InterventionEngine", "Haptic pulse triggered successfully")
        } catch (e: Exception) {
            Logger.error("InterventionEngine", "Failed to trigger haptic pulse", e)
        }
    }
    
    /**
     * Dismiss the overlay (the person pressed "I know this caller")
     */
    fun dismissOverlay() {
        Logger.info("InterventionEngine", "Dismissing overlay")
        _overlayVisible.value = false
        _currentLevel.value = InterventionLevel.NONE
    }
    
    /**
     * Reset intervention state
     */
    fun reset() {
        _currentLevel.value = InterventionLevel.NONE
        _overlayVisible.value = false
    }
}

/**
 * Intervention levels
 */
enum class InterventionLevel {
    NONE,
    LEVEL_1_HAPTIC,
    LEVEL_2_OVERLAY
}
