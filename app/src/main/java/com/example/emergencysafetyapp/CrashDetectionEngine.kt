package com.example.emergencysafetyapp

import android.util.Log

class CrashDetectionEngine(private val onCrashConfirmed: () -> Unit) {
    private var confidenceScore = 0
    private var isImpactDetected = false
    private var impactTime = 0L

    // SENSITIVE THRESHOLD FOR SHAKE TESTING (1.2g is very easy to trigger manually)
    private val SHAKE_THRESHOLD_G = 1.2f 

    /**
     * Stage 1: Impact Detection (Shake)
     * In this test mode, we only use the accelerometer to detect a shake.
     */
    fun processImpact(magnitude: Float) {
        if (!isImpactDetected && magnitude > SHAKE_THRESHOLD_G) {
            isImpactDetected = true
            impactTime = System.currentTimeMillis()
            confidenceScore = 100 // Instant trigger for testing
            Log.d("CrashEngine", "SHAKE DETECTED! Magnitude: $magnitude. Triggering Emergency UI.")
            checkFinalScore()
        }
    }

    /**
     * Bypassed for simple shake testing
     */
    fun processRotation(rotation: Float) {}

    /**
     * Bypassed for simple shake testing
     */
    fun verifySpeedDrop(speedBefore: Float, speedAfter: Float) {}

    /**
     * Bypassed for simple shake testing
     */
    fun processStillness(isStill: Boolean) {}

    private fun checkFinalScore() {
        if (confidenceScore >= 80) {
            onCrashConfirmed()
        }
        reset()
    }

    private fun reset() {
        isImpactDetected = false
        confidenceScore = 0
        impactTime = 0L
    }
}
