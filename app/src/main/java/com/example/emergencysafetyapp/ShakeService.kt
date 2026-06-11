package com.example.emergencysafetyapp

import android.Manifest
import com.google.firebase.firestore.FirebaseFirestore
import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.hardware.SensorManager
import android.location.Location
import android.os.Build
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.android.gms.location.*
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class ShakeService : Service() {

    private lateinit var sensorDataManager: SensorDataManager
    private lateinit var crashDetectionEngine: CrashDetectionEngine
    private lateinit var drivingStateManager: DrivingStateManager
    private lateinit var fusedLocationClient: FusedLocationProviderClient
    private lateinit var appDatabase: AppDatabase
    private var locationCallback: LocationCallback? = null

    private var lastLocation: Location? = null   
    private var lastTriggerTime = 0L 

    private var wakeLock: PowerManager.WakeLock? = null
    private val serviceScope = CoroutineScope(Dispatchers.Main)

    private val FOREGROUND_CHANNEL_ID = "accident_detection_service"
    private val EMERGENCY_CHANNEL_ID = "emergency_channel"
    private val EMERGENCY_NOTIFICATION_ID = 2

    override fun onCreate() {
        super.onCreate()
        setupComponents()
        setupWakelock()
        createNotificationChannels()
        
        // Always start foreground immediately with a basic notification to satisfy Android requirements
        startForegroundServiceNotification()

        if (hasLocationPermissions()) {
            startLocationUpdates()
        } else {
            Log.e("ShakeService", "Location permissions missing. Location updates will not start.")
        }

        sensorDataManager.startMonitoring(
            impactCallback = { magnitude ->
                crashDetectionEngine.processImpact(magnitude)
            },
            rotationCallback = { }
        )
    }

    private fun hasLocationPermissions(): Boolean {
        return ActivityCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
               ActivityCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
    }

    private fun setupComponents() {
        drivingStateManager = DrivingStateManager()
        sensorDataManager = SensorDataManager(getSystemService(Context.SENSOR_SERVICE) as SensorManager)
        appDatabase = AppDatabase.getDatabase(this)
        crashDetectionEngine = CrashDetectionEngine {
            val currentTime = System.currentTimeMillis()
            if (currentTime - lastTriggerTime > 10000) {
                lastTriggerTime = currentTime
                triggerEmergencyUI()
            }
        }
        fusedLocationClient = LocationServices.getFusedLocationProviderClient(this)
    }

    private fun setupWakelock() {
        val powerManager = getSystemService(POWER_SERVICE) as PowerManager
        wakeLock = powerManager.newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK,
            "EmergencyApp::AccidentDetectionWakelock"
        )
        wakeLock?.acquire(3 * 60 * 60 * 1000L)
    }

    private fun startLocationUpdates() {
        val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 3000).build()
        locationCallback = object : LocationCallback() {
            override fun onLocationResult(res: LocationResult) {
                res.lastLocation?.let { 
                    lastLocation = it 
                    drivingStateManager.updateLocation(it)
                }
            }
        }
        if (hasLocationPermissions()) {
            try {
                fusedLocationClient.requestLocationUpdates(request, locationCallback!!, Looper.getMainLooper())
            } catch (e: SecurityException) {
                Log.e("ShakeService", "SecurityException during location updates: ${e.message}")
            }
        }
    }

    fun uploadAccidentData() {
        serviceScope.launch(Dispatchers.IO) {
            val prefs = getSharedPreferences("emergency_data", Context.MODE_PRIVATE)
            val name = prefs.getString("userName", "Demo User") ?: "Demo User"
            val blood = prefs.getString("bloodGroup", "N/A") ?: "N/A"
            val health = prefs.getString("healthIssues", "None") ?: "None"
            val insuranceProvider = prefs.getString("insuranceInfo", "N/A") ?: "N/A"
            val memberId = prefs.getString("memberId", "N/A") ?: "N/A"
            val insurancePlan = prefs.getString("insurancePlan", "N/A") ?: "N/A"
            val insuranceStatus = prefs.getString("insuranceStatus", "N/A") ?: "N/A"
            
            val contacts = appDatabase.contactDao().getContactsSync()
            val contactList = contacts.map { mapOf("name" to it.name, "phone" to it.phoneNumber) }
            
            val firestore = FirebaseFirestore.getInstance()

            val data = hashMapOf(
                "userName" to name,
                "bloodGroup" to blood,
                "healthIssues" to health,
                "insuranceProvider" to insuranceProvider,
                "insuranceMemberId" to memberId,
                "insurancePlan" to insurancePlan,
                "insuranceStatus" to insuranceStatus,
                "familyContacts" to contactList,
                "lat" to (lastLocation?.latitude ?: 0.0),
                "lng" to (lastLocation?.longitude ?: 0.0),
                "status" to "WAITING",
                "timestamp" to com.google.firebase.Timestamp.now()
            )

            firestore.collection("accidents")
                .add(data)
                .addOnSuccessListener { 
                    Log.d("FIREBASE_DEBUG", "SUCCESS: Accident record created in 'accidents' collection") 
                }
                .addOnFailureListener { e -> 
                    Log.e("FIREBASE_DEBUG", "FAILURE: Could not write to Firebase. Reason: ${e.message}") 
                }
        }
    }

    private fun triggerEmergencyUI() {
        val intent = Intent(this, MainActivity::class.java).apply {
            putExtra("EMERGENCY", true)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        try { startActivity(intent) } catch (e: Exception) { }

        val pendingIntent = PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(this, EMERGENCY_CHANNEL_ID)
            .setContentTitle("Emergency Triggered!")
            .setContentText("Your location and medical profile have been sent to help.")
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setFullScreenIntent(pendingIntent, true)
            .setAutoCancel(true)
            .build()

        val notificationManager = NotificationManagerCompat.from(this)
        if (ActivityCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
            notificationManager.notify(EMERGENCY_NOTIFICATION_ID, notification)
        }
    }

    private fun createNotificationChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(NotificationManager::class.java)
            manager?.createNotificationChannel(NotificationChannel(FOREGROUND_CHANNEL_ID, "Safety Service", NotificationManager.IMPORTANCE_LOW))
            manager?.createNotificationChannel(NotificationChannel(EMERGENCY_CHANNEL_ID, "Emergency Alerts", NotificationManager.IMPORTANCE_HIGH))
        }
    }

    private fun startForegroundServiceNotification() {
        val notification = NotificationCompat.Builder(this, FOREGROUND_CHANNEL_ID)
            .setContentTitle("Accident Detection Active")
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setOngoing(true)
            .build()
        
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            // Android 14+ requires explicit type. 
            // We use 0 as a fallback if we don't have permissions for location yet.
            if (hasLocationPermissions()) {
                startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
            } else {
                startForeground(1, notification)
            }
        } else {
            startForeground(1, notification)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == "UPLOAD_DATA") {
            uploadAccidentData()
        }
        return START_STICKY
    }

    override fun onDestroy() {
        sensorDataManager.stopMonitoring()
        locationCallback?.let { fusedLocationClient.removeLocationUpdates(it) }
        wakeLock?.let { if (it.isHeld) it.release() }
        serviceScope.cancel()
        super.onDestroy()
    }
    override fun onBind(intent: Intent?): IBinder? = null
}
