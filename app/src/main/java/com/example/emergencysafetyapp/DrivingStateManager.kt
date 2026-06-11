package com.example.emergencysafetyapp

import android.content.Context
import android.location.Location
import android.util.Log

class DrivingStateManager {
    private var isDriving = false
    private var currentSpeedKmH = 0f
    private var lastSpeedKmH = 0f

    /**
     * Updates the driving state based on GPS location.
     * Speed is converted from m/s to km/h.
     */
    fun updateLocation(location: Location) {
        lastSpeedKmH = currentSpeedKmH
        // location.speed is in meters/second. Convert to km/h: speed * 3.6
        currentSpeedKmH = location.speed * 3.6f
        
        isDriving = currentSpeedKmH > 15f
        Log.d("DrivingStateManager", "Speed: $currentSpeedKmH km/h, Driving: $isDriving")
    }

    fun isDriving(): Boolean = isDriving
    
    fun getCurrentSpeed(): Float = currentSpeedKmH
    
    fun getLastSpeedBeforeImpact(): Float = lastSpeedKmH
}
