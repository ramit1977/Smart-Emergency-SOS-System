package com.example.emergencysafetyapp

import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import kotlin.math.sqrt

class SensorDataManager(private val sensorManager: SensorManager) : SensorEventListener {
    private var onImpactDetected: ((Float) -> Unit)? = null
    private var onRotationDetected: ((Float) -> Unit)? = null
    private var onStillnessDetected: ((Boolean) -> Unit)? = null

    private var accelerometer: Sensor? = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
    private var gyroscope: Sensor? = sensorManager.getDefaultSensor(Sensor.TYPE_GYROSCOPE)

    private var isMonitoringStillness = false
    private var stillnessCheckStartTime = 0L
    private var maxMotionDuringStillness = 0f

    fun startMonitoring(impactCallback: (Float) -> Unit, rotationCallback: (Float) -> Unit) {
        onImpactDetected = impactCallback
        onRotationDetected = rotationCallback
        
        accelerometer?.let {
            sensorManager.registerListener(this, it, SensorManager.SENSOR_DELAY_GAME)
        }
        gyroscope?.let {
            sensorManager.registerListener(this, it, SensorManager.SENSOR_DELAY_GAME)
        }
    }

    fun stopMonitoring() {
        sensorManager.unregisterListener(this)
    }

    fun startStillnessCheck(callback: (Boolean) -> Unit) {
        onStillnessDetected = callback
        isMonitoringStillness = true
        stillnessCheckStartTime = System.currentTimeMillis()
        maxMotionDuringStillness = 0f
    }

    override fun onSensorChanged(event: SensorEvent?) {
        if (event == null) return

        when (event.sensor.type) {
            Sensor.TYPE_ACCELEROMETER -> {
                val x = event.values[0]
                val y = event.values[1]
                val z = event.values[2]
                
                // Calculate magnitude in Gs
                val magnitude = sqrt(x * x + y * y + z * z) / SensorManager.GRAVITY_EARTH
                onImpactDetected?.invoke(magnitude)

                if (isMonitoringStillness) {
                    val motion = sqrt(x * x + y * y + z * z) - SensorManager.GRAVITY_EARTH
                    if (Math.abs(motion) > maxMotionDuringStillness) {
                        maxMotionDuringStillness = Math.abs(motion)
                    }
                    
                    // Check stillness after 15 seconds
                    if (System.currentTimeMillis() - stillnessCheckStartTime > 15000) {
                        isMonitoringStillness = false
                        // If max motion was very low, phone is still
                        onStillnessDetected?.invoke(maxMotionDuringStillness < 0.5f)
                    }
                }
            }
            Sensor.TYPE_GYROSCOPE -> {
                val x = event.values[0]
                val y = event.values[1]
                val z = event.values[2]
                val rotationMagnitude = sqrt(x * x + y * y + z * z)
                onRotationDetected?.invoke(rotationMagnitude)
            }
        }
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
}
