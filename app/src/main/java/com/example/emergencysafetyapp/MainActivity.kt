package com.example.emergencysafetyapp

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.telephony.SmsManager
import android.util.Log
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.app.ActivityCompat
import androidx.lifecycle.lifecycleScope
import com.example.emergencysafetyapp.ui.theme.EmergencySafetyAppTheme
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.firebase.firestore.FirebaseFirestore
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {

    private val TAG = "EmergencySafetyApp"
    private val EMERGENCY_TEAM_NUMBER = "6363628105" // The backend/emergency team number
    
    private lateinit var prefs: android.content.SharedPreferences
    private lateinit var fusedLocationClient: FusedLocationProviderClient
    private val isEmergency = mutableStateOf(false)
    private lateinit var db: AppDatabase
    private lateinit var firestore: FirebaseFirestore

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        
        setupFullScreenFlags()
        enableEdgeToEdge()

        db = AppDatabase.getDatabase(this)
        firestore = FirebaseFirestore.getInstance()
        fusedLocationClient = LocationServices.getFusedLocationProviderClient(this)
        prefs = getSharedPreferences("emergency_data", Context.MODE_PRIVATE)
        
        val savedName = prefs.getString("userName", "") ?: ""
        val savedBlood = prefs.getString("bloodGroup", "") ?: ""
        val savedHealth = prefs.getString("healthIssues", "") ?: ""
        val savedInsurance = prefs.getString("insuranceInfo", "") ?: ""
        val savedMemberId = prefs.getString("memberId", "") ?: ""
        val savedPlan = prefs.getString("insurancePlan", "") ?: ""
        val savedStatus = prefs.getString("insuranceStatus", "") ?: ""

        handleEmergencyIntent(intent)

        setContent {
            EmergencySafetyAppTheme {
                val contacts by db.contactDao().getAllContacts().collectAsState(initial = emptyList())
                
                MainContent(
                    contacts = contacts,
                    initialName = savedName,
                    initialBlood = savedBlood,
                    initialHealth = savedHealth,
                    initialInsurance = savedInsurance,
                    initialMemberId = savedMemberId,
                    initialPlan = savedPlan,
                    initialStatus = savedStatus,
                    emergencyState = isEmergency,
                    onAddContact = { name, number ->
                        lifecycleScope.launch {
                            db.contactDao().insertContact(Contact(name = name, phoneNumber = number))
                        }
                    },
                    onDeleteContact = { contact ->
                        lifecycleScope.launch {
                            db.contactDao().deleteContact(contact)
                        }
                    },
                    onSaveMedicalInfo = { name, blood, health, insurance, memberId, plan, status ->
                        prefs.edit().apply {
                            putString("userName", name)
                            putString("bloodGroup", blood)
                            putString("healthIssues", health)
                            putString("insuranceInfo", insurance)
                            putString("memberId", memberId)
                            putString("insurancePlan", plan)
                            putString("insuranceStatus", status)
                        }.apply()
                        Toast.makeText(this, "Profile updated", Toast.LENGTH_SHORT).show()
                    }
                )
            }
        }
    }

    private fun setupFullScreenFlags() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            )
        }
        
        val keyguardManager = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            keyguardManager.requestDismissKeyguard(this, null)
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleEmergencyIntent(intent)
    }

    private fun handleEmergencyIntent(intent: Intent?) {
        if (intent?.getBooleanExtra("EMERGENCY", false) == true) {
            Log.d(TAG, "Emergency intent received")
            isEmergency.value = true
            
            window.addFlags(
                WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
                WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD or
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            )
            triggerVibration()
        }
    }

    private fun triggerVibration() {
        val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val vibratorManager = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
            vibratorManager.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
        }
        
        val pattern = longArrayOf(0, 400, 200, 400, 200, 400)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0))
        } else {
            @Suppress("DEPRECATION")
            vibrator.vibrate(pattern, 0)
        }
        
        lifecycleScope.launch {
            delay(5000)
            vibrator.cancel()
        }
    }

    @Composable
    fun MainContent(
        contacts: List<Contact>,
        initialName: String,
        initialBlood: String,
        initialHealth: String,
        initialInsurance: String,
        initialMemberId: String,
        initialPlan: String,
        initialStatus: String,
        emergencyState: MutableState<Boolean>,
        onAddContact: (String, String) -> Unit,
        onDeleteContact: (Contact) -> Unit,
        onSaveMedicalInfo: (String, String, String, String, String, String, String) -> Unit
    ) {
        var userName by remember { mutableStateOf(initialName) }
        var bloodGroup by remember { mutableStateOf(initialBlood) }
        var healthIssues by remember { mutableStateOf(initialHealth) }
        var insuranceInfo by remember { mutableStateOf(initialInsurance) }
        var memberId by remember { mutableStateOf(initialMemberId) }
        var insurancePlan by remember { mutableStateOf(initialPlan) }
        var insuranceStatus by remember { mutableStateOf(initialStatus) }
        var showSetupScreen by remember { mutableStateOf(false) }
        var showMedicalEditScreen by remember { mutableStateOf(false) }
        
        var isServiceActive by remember { 
            mutableStateOf(prefs.getBoolean("service_active", false)) 
        }

        val context = LocalContext.current

        LaunchedEffect(emergencyState.value) {
            if (emergencyState.value) {
                showSetupScreen = false
                showMedicalEditScreen = false
            }
        }

        val permissionsLauncher = rememberLauncherForActivityResult(
            ActivityResultContracts.RequestMultiplePermissions()
        ) { permissions ->
            val allGranted = permissions.values.all { it }
            if (allGranted) {
                checkBatteryOptimizations()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                    checkFullScreenIntentPermission()
                }
                
                if (!Settings.canDrawOverlays(context)) {
                    val intent = Intent(
                        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:$packageName")
                    )
                    context.startActivity(intent)
                }

                if (isServiceActive) {
                    startShakeService()
                }
            } else {
                Toast.makeText(this, "Permissions required for SOS.", Toast.LENGTH_LONG).show()
                isServiceActive = false
                prefs.edit().putBoolean("service_active", false).apply()
            }
        }

        LaunchedEffect(Unit) {
            val permissionsToRequest = mutableListOf(
                Manifest.permission.SEND_SMS,
                Manifest.permission.CALL_PHONE,
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION,
            )
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                permissionsToRequest.add(Manifest.permission.POST_NOTIFICATIONS)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                permissionsToRequest.add(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
            }
            permissionsLauncher.launch(permissionsToRequest.toTypedArray())
        }

        Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            AnimatedContent(
                targetState = when {
                    emergencyState.value -> "emergency"
                    showSetupScreen -> "setup"
                    showMedicalEditScreen -> "medical_edit"
                    else -> "home"
                },
                transitionSpec = {
                    if (targetState == "emergency") {
                        (fadeIn(animationSpec = tween(150)) + scaleIn(initialScale = 0.85f)) togetherWith
                        fadeOut(animationSpec = tween(150))
                    } else {
                        (fadeIn(animationSpec = tween(400)) + slideInVertically(initialOffsetY = { it / 8 })) togetherWith
                        (fadeOut(animationSpec = tween(400)) + slideOutVertically(targetOffsetY = { -it / 8 }))
                    }
                },
                label = "ScreenTransition"
            ) { screen ->
                when (screen) {
                    "setup" -> {
                        SetupScreen(
                            onSave = { name, number ->
                                onAddContact(name, number)
                                showSetupScreen = false
                            },
                            onCancel = { showSetupScreen = false }
                        )
                    }
                    "medical_edit" -> {
                        MedicalEditScreen(
                            initialName = userName,
                            initialBlood = bloodGroup,
                            initialHealth = healthIssues,
                            initialInsurance = insuranceInfo,
                            initialMemberId = memberId,
                            initialPlan = insurancePlan,
                            initialStatus = insuranceStatus,
                            onSave = { name, blood, health, insurance, mid, plan, status ->
                                userName = name
                                bloodGroup = blood
                                healthIssues = health
                                insuranceInfo = insurance
                                memberId = mid
                                insurancePlan = plan
                                insuranceStatus = status
                                onSaveMedicalInfo(name, blood, health, insurance, mid, plan, status)
                                showMedicalEditScreen = false
                            },
                            onCancel = { showMedicalEditScreen = false }
                        )
                    }
                    "emergency" -> {
                        EmergencyScreen(
                            userName = userName,
                            contacts = contacts,
                            bloodGroup = bloodGroup,
                            healthIssues = healthIssues,
                            onSOS = { 
                                val serviceIntent = Intent(context, ShakeService::class.java).apply {
                                    action = "UPLOAD_DATA"
                                }
                                context.startService(serviceIntent)
                                sendEmergencySMSToAll(contacts, bloodGroup, healthIssues) 
                            },
                            onCancel = { 
                                emergencyState.value = false 
                            }
                        )
                    }
                    else -> {
                        HomeScreen(
                            userName = userName,
                            contacts = contacts,
                            bloodGroup = bloodGroup,
                            healthIssues = healthIssues,
                            insuranceInfo = insuranceInfo,
                            memberId = memberId,
                            insurancePlan = insurancePlan,
                            insuranceStatus = insuranceStatus,
                            isServiceActive = isServiceActive,
                            onAdd = { showSetupScreen = true },
                            onDelete = onDeleteContact,
                            onEditMedical = { showMedicalEditScreen = true },
                            onToggleService = { active ->
                                if (active) {
                                    startShakeService()
                                } else {
                                    stopShakeService()
                                }
                                isServiceActive = active
                                prefs.edit().putBoolean("service_active", active).apply()
                            }
                        )
                    }
                }
            }
        }
    }

    private fun sendEmergencySMSToAll(contacts: List<Contact>, bloodGroup: String, healthIssues: String) {
        val hasSmsPermission = ActivityCompat.checkSelfPermission(this, Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED
        if (!hasSmsPermission) return

        fusedLocationClient.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, null)
            .addOnSuccessListener { location ->
                sendAlertsToEveryone(contacts, location, bloodGroup, healthIssues)
            }
            .addOnFailureListener {
                sendAlertsToEveryone(contacts, null, bloodGroup, healthIssues)
            }
    }

    private fun sendAlertsToEveryone(contacts: List<Contact>, location: Location?, bloodGroup: String, healthIssues: String) {
        contacts.forEach { contact ->
            val cleanFamilyNumber = contact.phoneNumber.replace("\\s".toRegex(), "")
            if (cleanFamilyNumber != EMERGENCY_TEAM_NUMBER) {
                sendSmsWithLocation(contact.phoneNumber, location, "", "")
            }
        }
        sendSmsWithLocation(EMERGENCY_TEAM_NUMBER, location, bloodGroup, healthIssues)
        if (contacts.isNotEmpty()) {
            makeEmergencyCall(contacts[0].phoneNumber)
        } else {
            makeEmergencyCall(EMERGENCY_TEAM_NUMBER)
        }
        Toast.makeText(this, "SOS Alerts Initiated", Toast.LENGTH_LONG).show()
    }

    private fun sendSmsWithLocation(phoneNumber: String, location: Location?, bloodGroup: String, healthIssues: String) {
        val cleanNumber = phoneNumber.replace("\\s".toRegex(), "")
        if (cleanNumber.isEmpty()) return

        val message = StringBuilder("🚨 EMERGENCY SOS! I need help!\n")
        val name = prefs.getString("userName", "") ?: ""
        val insurance = prefs.getString("insuranceInfo", "") ?: ""
        val mid = prefs.getString("memberId", "") ?: ""
        val plan = prefs.getString("insurancePlan", "") ?: ""
        val status = prefs.getString("insuranceStatus", "") ?: ""

        if (name.isNotEmpty()) message.append("User: $name\n")
        if (bloodGroup.isNotEmpty()) message.append("Blood: $bloodGroup\n")
        if (healthIssues.isNotEmpty()) message.append("Medical: $healthIssues\n")
        if (insurance.isNotEmpty()) message.append("Ins. Provider: $insurance\n")
        if (mid.isNotEmpty()) message.append("Ins. Member ID: $mid\n")
        if (plan.isNotEmpty()) message.append("Ins. Plan: $plan\n")
        if (status.isNotEmpty()) message.append("Ins. Status: $status\n")
        
        if (location != null) {
            message.append("Location: http://maps.google.com/?q=${location.latitude},${location.longitude}")
        } else {
            message.append("(Location unavailable)")
        }

        try {
            val smsManager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                getSystemService(SmsManager::class.java)
            } else {
                @Suppress("DEPRECATION")
                SmsManager.getDefault()
            }
            val parts = smsManager.divideMessage(message.toString())
            smsManager.sendMultipartTextMessage(cleanNumber, null, parts, null, null)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to send SMS to $cleanNumber", e)
        }
    }

    private fun makeEmergencyCall(phoneNumber: String) {
        if (ActivityCompat.checkSelfPermission(this, Manifest.permission.CALL_PHONE) != PackageManager.PERMISSION_GRANTED) return
        val cleanNumber = phoneNumber.replace("\\s".toRegex(), "")
        if (cleanNumber.isEmpty()) return

        try {
            val intent = Intent(Intent.ACTION_CALL)
            intent.data = Uri.parse("tel:$cleanNumber")
            startActivity(intent)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to initiate call to $cleanNumber", e)
        }
    }

    private fun startShakeService() {
        val serviceIntent = Intent(this, ShakeService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(serviceIntent)
        } else {
            startService(serviceIntent)
        }
    }
    
    private fun stopShakeService() {
        val serviceIntent = Intent(this, ShakeService::class.java)
        stopService(serviceIntent)
    }
    
    private fun checkBatteryOptimizations() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val pm = getSystemService(POWER_SERVICE) as PowerManager
            if (!pm.isIgnoringBatteryOptimizations(packageName)) {
                val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                    data = Uri.parse("package:$packageName")
                }
                startActivity(intent)
            }
        }
    }

    @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
    private fun checkFullScreenIntentPermission() {
        val notificationManager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        if (!notificationManager.canUseFullScreenIntent()) {
            val intent = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
        }
    }
}

@Composable
fun SetupScreen(onSave: (String, String) -> Unit, onCancel: () -> Unit) {
    var name by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                brush = Brush.verticalGradient(
                    colors = listOf(
                        MaterialTheme.colorScheme.background,
                        MaterialTheme.colorScheme.primary.copy(alpha = 0.05f)
                    )
                )
            ),
        contentAlignment = Alignment.Center
    ) {
        Card(
            modifier = Modifier
                .fillMaxWidth()
                .padding(24.dp)
                .shadow(16.dp, shape = RoundedCornerShape(28.dp)),
            shape = RoundedCornerShape(28.dp),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
        ) {
            Column(
                Modifier.padding(32.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Surface(
                    modifier = Modifier.size(64.dp),
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.primaryContainer
                ) {
                    Icon(
                        Icons.Rounded.PersonAdd,
                        contentDescription = null,
                        modifier = Modifier.padding(16.dp).size(32.dp),
                        tint = MaterialTheme.colorScheme.primary
                    )
                }
                Spacer(Modifier.height(24.dp))
                Text(
                    "Add Emergency Contact",
                    fontSize = 22.sp,
                    fontWeight = FontWeight.Bold,
                    textAlign = TextAlign.Center
                )
                Spacer(Modifier.height(32.dp))
                
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text("Full Name") },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(16.dp),
                    leadingIcon = { Icon(Icons.Rounded.Person, contentDescription = null) },
                    singleLine = true
                )
                Spacer(Modifier.height(16.dp))
                OutlinedTextField(
                    value = phone,
                    onValueChange = { phone = it },
                    label = { Text("Phone Number") },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(16.dp),
                    leadingIcon = { Icon(Icons.Rounded.Phone, contentDescription = null) },
                    singleLine = true
                )
                Spacer(Modifier.height(32.dp))
                
                Button(
                    onClick = { if (name.isNotBlank() && phone.isNotBlank()) onSave(name, phone) },
                    modifier = Modifier.fillMaxWidth().height(56.dp),
                    shape = RoundedCornerShape(16.dp),
                    elevation = ButtonDefaults.buttonElevation(defaultElevation = 4.dp)
                ) {
                    Text("SAVE CONTACT", fontWeight = FontWeight.ExtraBold, letterSpacing = 1.2.sp)
                }
                Spacer(Modifier.height(12.dp))
                TextButton(onClick = onCancel, modifier = Modifier.fillMaxWidth()) {
                    Text("Cancel", color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f))
                }
            }
        }
    }
}

@Composable
fun MedicalEditScreen(
    initialName: String,
    initialBlood: String,
    initialHealth: String,
    initialInsurance: String,
    initialMemberId: String,
    initialPlan: String,
    initialStatus: String,
    onSave: (String, String, String, String, String, String, String) -> Unit,
    onCancel: () -> Unit
) {
    var name by remember { mutableStateOf(initialName) }
    var blood by remember { mutableStateOf(initialBlood) }
    var health by remember { mutableStateOf(initialHealth) }
    var insurance by remember { mutableStateOf(initialInsurance) }
    var memberId by remember { mutableStateOf(initialMemberId) }
    var plan by remember { mutableStateOf(initialPlan) }
    var status by remember { mutableStateOf(initialStatus) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background),
        contentAlignment = Alignment.TopCenter
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(24.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth()
            ) {
                IconButton(onClick = onCancel) {
                    Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Back")
                }
                Text(
                    "Medical Profile",
                    fontSize = 24.sp,
                    fontWeight = FontWeight.Black,
                    modifier = Modifier.padding(start = 8.dp)
                )
            }
            
            Spacer(Modifier.height(16.dp))

            Card(
                modifier = Modifier.fillMaxWidth().weight(1f),
                shape = RoundedCornerShape(24.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
            ) {
                LazyColumn(Modifier.padding(24.dp)) {
                    item {
                        Text("Personal Info", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
                        Spacer(Modifier.height(8.dp))
                        OutlinedTextField(
                            value = name,
                            onValueChange = { name = it },
                            label = { Text("Full Name") },
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(16.dp),
                            leadingIcon = { Icon(Icons.Rounded.Badge, contentDescription = null) },
                            singleLine = true
                        )
                        Spacer(Modifier.height(16.dp))
                    }
                    item {
                        OutlinedTextField(
                            value = blood,
                            onValueChange = { blood = it },
                            label = { Text("Blood Group") },
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(16.dp),
                            leadingIcon = { Icon(Icons.Rounded.Bloodtype, contentDescription = null, tint = Color.Red) },
                            singleLine = true
                        )
                        Spacer(Modifier.height(16.dp))
                    }
                    item {
                        OutlinedTextField(
                            value = health,
                            onValueChange = { health = it },
                            label = { Text("Medical History") },
                            modifier = Modifier.fillMaxWidth().height(100.dp),
                            shape = RoundedCornerShape(16.dp),
                            leadingIcon = { Icon(Icons.Rounded.MedicalInformation, contentDescription = null) }
                        )
                        Spacer(Modifier.height(24.dp))
                        Text("Insurance Policy Details", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
                        Spacer(Modifier.height(8.dp))
                    }
                    item {
                        OutlinedTextField(
                            value = insurance,
                            onValueChange = { insurance = it },
                            label = { Text("Provider") },
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(16.dp),
                            leadingIcon = { Icon(Icons.Rounded.Shield, contentDescription = null) }
                        )
                        Spacer(Modifier.height(16.dp))
                    }
                    item {
                        OutlinedTextField(
                            value = memberId,
                            onValueChange = { memberId = it },
                            label = { Text("Policy Number / Member ID") },
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(16.dp),
                            leadingIcon = { Icon(Icons.Rounded.Numbers, contentDescription = null) }
                        )
                        Spacer(Modifier.height(16.dp))
                    }
                    item {
                        OutlinedTextField(
                            value = plan,
                            onValueChange = { plan = it },
                            label = { Text("Plan Type") },
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(16.dp),
                            leadingIcon = { Icon(Icons.Rounded.Description, contentDescription = null) }
                        )
                        Spacer(Modifier.height(16.dp))
                    }
                    item {
                        OutlinedTextField(
                            value = status,
                            onValueChange = { status = it },
                            label = { Text("Policy Status") },
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(16.dp),
                            leadingIcon = { Icon(Icons.Rounded.Verified, contentDescription = null) }
                        )
                    }
                }
            }
            
            Spacer(Modifier.height(16.dp))
            
            Button(
                onClick = { onSave(name, blood, health, insurance, memberId, plan, status) },
                modifier = Modifier.fillMaxWidth().height(64.dp),
                shape = RoundedCornerShape(20.dp),
                elevation = ButtonDefaults.buttonElevation(defaultElevation = 4.dp)
            ) {
                Icon(Icons.Rounded.CloudUpload, contentDescription = null)
                Spacer(Modifier.width(12.dp))
                Text("SAVE PROFILE", fontWeight = FontWeight.ExtraBold)
            }
            
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
fun HomeScreen(
    userName: String,
    contacts: List<Contact>,
    bloodGroup: String,
    healthIssues: String,
    insuranceInfo: String,
    memberId: String,
    insurancePlan: String,
    insuranceStatus: String,
    isServiceActive: Boolean,
    onAdd: () -> Unit,
    onDelete: (Contact) -> Unit,
    onEditMedical: () -> Unit,
    onToggleService: (Boolean) -> Unit
) {
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        floatingActionButton = {
            ExtendedFloatingActionButton(
                onClick = onAdd,
                containerColor = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
                shape = RoundedCornerShape(20.dp),
                icon = { Icon(Icons.Rounded.Add, contentDescription = null) },
                text = { Text("Add Contact") }
            )
        }
    ) { padding ->
        LazyColumn(
            Modifier
                .fillMaxSize()
                .padding(padding),
            contentPadding = PaddingValues(horizontal = 24.dp, vertical = 32.dp)
        ) {
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column {
                        Text(
                            "Safety Dashboard",
                            fontSize = 28.sp,
                            fontWeight = FontWeight.Black,
                            color = MaterialTheme.colorScheme.onBackground
                        )
                        Text(
                            text = if (userName.isNotEmpty()) "Hello, $userName" else "Everything is monitored.",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onBackground.copy(alpha = 0.5f)
                        )
                    }
                    Surface(
                        modifier = Modifier.size(48.dp),
                        shape = CircleShape,
                        color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.3f),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.1f))
                    ) {
                        Icon(
                            Icons.Rounded.HealthAndSafety,
                            contentDescription = null,
                            modifier = Modifier.padding(12.dp),
                            tint = MaterialTheme.colorScheme.primary
                        )
                    }
                }
                Spacer(Modifier.height(32.dp))
            }

            item {
                SafetyToggleButton(isServiceActive, onToggleService)
                Spacer(Modifier.height(24.dp))
            }

            item {
                MedicalInfoSummaryCard(
                    userName, bloodGroup, healthIssues, 
                    insuranceInfo, memberId, insurancePlan, insuranceStatus,
                    onEditMedical
                )
                Spacer(Modifier.height(32.dp))
            }

            item {
                Text(
                    "Family Contacts",
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(bottom = 16.dp)
                )
            }

            if (contacts.isEmpty()) {
                item {
                    EmptyContactsPlaceholder()
                }
            } else {
                items(contacts) { contact ->
                    ContactItem(contact, onDelete)
                    Spacer(Modifier.height(12.dp))
                }
            }
            
            item {
                Spacer(Modifier.height(80.dp))
            }
        }
    }
}

@Composable
fun SafetyToggleButton(isActive: Boolean, onToggle: (Boolean) -> Unit) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(24.dp),
        colors = CardDefaults.cardColors(
            containerColor = if (isActive) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)
        ),
        border = if (!isActive) BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant) else null,
        onClick = { onToggle(!isActive) }
    ) {
        Row(
            modifier = Modifier.padding(24.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(56.dp)
                    .background(
                        if (isActive) Color.White.copy(alpha = 0.2f) else MaterialTheme.colorScheme.outline.copy(alpha = 0.1f), 
                        CircleShape
                    ),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = if (isActive) Icons.Rounded.SettingsInputAntenna else Icons.Rounded.PowerSettingsNew,
                    contentDescription = null,
                    tint = if (isActive) Color.White else MaterialTheme.colorScheme.outline,
                    modifier = Modifier.size(28.dp)
                )
            }
            Spacer(Modifier.width(20.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    text = if (isActive) "Detection Active" else "Detection Inactive",
                    color = if (isActive) Color.White else MaterialTheme.colorScheme.onSurface,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold
                )
                Text(
                    text = if (isActive) "Monitoring speed and impacts" else "Tap to enable protection",
                    color = if (isActive) Color.White.copy(alpha = 0.8f) else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
                    fontSize = 13.sp
                )
            }
            Switch(
                checked = isActive,
                onCheckedChange = { onToggle(it) }
            )
        }
    }
}

@Composable
fun MedicalInfoSummaryCard(
    userName: String,
    bloodGroup: String, 
    healthIssues: String, 
    insuranceInfo: String,
    memberId: String,
    plan: String,
    status: String,
    onEdit: () -> Unit
) {
    val isDataEmpty = userName.isEmpty() && bloodGroup.isEmpty() && healthIssues.isEmpty() && insuranceInfo.isEmpty()
    var isExpanded by remember { mutableStateOf(false) }

    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(24.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
    ) {
        Column(Modifier.padding(20.dp)) {
            if (userName.isNotEmpty()) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.Person, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(userName, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                }
                Spacer(Modifier.height(16.dp))
            }
            
            Row(verticalAlignment = Alignment.CenterVertically) {
                Surface(
                    modifier = Modifier.size(44.dp),
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.5f)
                ) {
                    Icon(
                        Icons.Rounded.Bloodtype,
                        contentDescription = null,
                        tint = Color.Red,
                        modifier = Modifier.padding(10.dp)
                    )
                }
                Spacer(Modifier.width(16.dp))
                Column {
                    Text(
                        "Blood Group",
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
                        fontWeight = FontWeight.Medium
                    )
                    Text(
                        text = bloodGroup.ifEmpty { "Not specified" },
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }
            
            Spacer(Modifier.height(16.dp))

            Row(verticalAlignment = Alignment.CenterVertically) {
                Surface(
                    modifier = Modifier.size(44.dp),
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.5f)
                ) {
                    Icon(
                        Icons.Rounded.MedicalInformation,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.padding(10.dp)
                    )
                }
                Spacer(Modifier.width(16.dp))
                Column {
                    Text(
                        "Medical History",
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
                        fontWeight = FontWeight.Medium
                    )
                    Text(
                        text = healthIssues.ifEmpty { "No history added" },
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 2
                    )
                }
            }

            Spacer(Modifier.height(24.dp))
            
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { isExpanded = !isExpanded },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    "Insurance Policy Details", 
                    fontSize = 16.sp, 
                    fontWeight = FontWeight.ExtraBold, 
                    color = MaterialTheme.colorScheme.primary
                )
                Icon(
                    imageVector = Icons.Rounded.KeyboardArrowDown,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.rotate(if (isExpanded) 180f else 0f)
                )
            }

            AnimatedVisibility(visible = isExpanded) {
                Column(Modifier.padding(top = 12.dp)) {
                    InsuranceDetailRow("Provider", insuranceInfo)
                    InsuranceDetailRow("Policy Number", memberId)
                    InsuranceDetailRow("Plan", plan)
                    InsuranceDetailRow("Status", status)
                }
            }

            Spacer(Modifier.height(24.dp))
            
            Button(
                onClick = onEdit,
                modifier = Modifier.fillMaxWidth().height(48.dp),
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = if (isDataEmpty) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.primaryContainer, 
                    contentColor = if (isDataEmpty) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onPrimaryContainer
                )
            ) {
                Icon(
                    if (isDataEmpty) Icons.Rounded.Add else Icons.Rounded.Edit, 
                    contentDescription = null, 
                    modifier = Modifier.size(18.dp)
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    if (isDataEmpty) "ADD MEDICAL INFO" else "EDIT MEDICAL INFO", 
                    fontWeight = FontWeight.Bold, 
                    fontSize = 13.sp
                )
            }
        }
    }
}

@Composable
fun InsuranceDetailRow(label: String, value: String) {
    Row(Modifier.padding(vertical = 4.dp)) {
        Text("$label: ", fontWeight = FontWeight.Bold, fontSize = 14.sp)
        Text(value.ifEmpty { "Not available" }, fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f))
    }
}

@Composable
fun EmptyContactsPlaceholder() {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 40.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Icon(
            Icons.Rounded.Group,
            contentDescription = null,
            modifier = Modifier.size(64.dp),
            tint = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.1f)
        )
        Spacer(Modifier.height(16.dp))
        Text(
            "No contacts yet",
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.4f)
        )
    }
}

@Composable
fun ContactItem(contact: Contact, onDelete: (Contact) -> Unit) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.3f))
    ) {
        Row(
            Modifier.padding(12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                Modifier
                    .size(48.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(MaterialTheme.colorScheme.primaryContainer),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    contact.name.take(1).uppercase(),
                    color = MaterialTheme.colorScheme.onPrimaryContainer,
                    fontWeight = FontWeight.ExtraBold,
                    fontSize = 20.sp
                )
            }
            Spacer(Modifier.width(16.dp))
            Column(Modifier.weight(1f)) {
                Text(contact.name, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                Text(
                    contact.phoneNumber,
                    fontSize = 13.sp,
                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f)
                )
            }
            IconButton(
                onClick = { onDelete(contact) }
            ) {
                Icon(Icons.Rounded.Delete, contentDescription = "Delete", tint = Color.Red.copy(alpha = 0.6f))
            }
        }
    }
}

@Composable
fun EmergencyScreen(
    userName: String,
    contacts: List<Contact>,
    bloodGroup: String,
    healthIssues: String,
    onSOS: () -> Unit,
    onCancel: () -> Unit
) {
    var seconds by remember { mutableIntStateOf(10) }
    var sosSent by remember { mutableStateOf(false) }

    val infiniteTransition = rememberInfiniteTransition(label = "pulse")
    val pulseScale by infiniteTransition.animateFloat(
        initialValue = 1f,
        targetValue = 1.3f,
        animationSpec = infiniteRepeatable(
            animation = tween(1200),
            repeatMode = RepeatMode.Reverse
        ),
        label = "pulseScale"
    )
    val pulseAlpha by infiniteTransition.animateFloat(
        initialValue = 0.6f,
        targetValue = 0f,
        animationSpec = infiniteRepeatable(
            animation = tween(1200),
            repeatMode = RepeatMode.Reverse
        ),
        label = "pulseAlpha"
    )

    LaunchedEffect(true) {
        while (seconds > 0) {
            delay(1000)
            seconds--
        }
        if (!sosSent) {
            onSOS()
            sosSent = true
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFFD32F2F)) // Reverted to Solid Red
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .padding(24.dp)
                .statusBarsPadding()
                .navigationBarsPadding(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            Text(
                "ACCIDENT DETECTED",
                fontSize = 16.sp,
                fontWeight = FontWeight.Bold,
                color = Color.White.copy(alpha = 0.8f),
                letterSpacing = 2.sp
            )
            Spacer(Modifier.height(8.dp))
            Text(
                text = if (userName.isNotEmpty()) "$userName, are you safe?" else "Are you safe?",
                fontSize = 36.sp,
                fontWeight = FontWeight.Black,
                color = Color.White,
                textAlign = TextAlign.Center
            )
            
            Spacer(Modifier.height(48.dp))

            Box(contentAlignment = Alignment.Center) {
                Box(
                    modifier = Modifier
                        .size(200.dp)
                        .graphicsLayer(scaleX = pulseScale, scaleY = pulseScale)
                        .background(Color.White.copy(alpha = pulseAlpha), CircleShape)
                )
                
                Surface(
                    modifier = Modifier.size(200.dp),
                    shape = CircleShape,
                    color = Color.White,
                    shadowElevation = 16.dp
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center
                    ) {
                        if (seconds > 0) {
                            Text(
                                "$seconds",
                                fontSize = 84.sp,
                                fontWeight = FontWeight.Black,
                                color = Color(0xFFD32F2F)
                            )
                            Text(
                                "SECONDS",
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Bold,
                                color = Color(0xFFD32F2F).copy(alpha = 0.7f)
                            )
                        } else {
                            Icon(
                                Icons.Rounded.DoneAll,
                                contentDescription = null,
                                modifier = Modifier.size(80.dp),
                                tint = Color(0xFFD32F2F)
                            )
                            Text(
                                "SOS SENT",
                                fontSize = 18.sp,
                                fontWeight = FontWeight.Bold,
                                color = Color(0xFFD32F2F)
                            )
                        }
                    }
                }
            }

            Spacer(Modifier.height(48.dp))

            // Professional "Notifying" Card showing contacts
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(28.dp),
                colors = CardDefaults.cardColors(containerColor = Color.White.copy(alpha = 0.15f)),
                elevation = CardDefaults.cardElevation(defaultElevation = 0.dp)
            ) {
                Column(Modifier.padding(20.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Rounded.EmergencyShare, contentDescription = null, tint = Color.White)
                        Spacer(Modifier.width(12.dp))
                        Text("Notifying Contacts", fontSize = 18.sp, fontWeight = FontWeight.Bold, color = Color.White)
                    }
                    Spacer(Modifier.height(12.dp))
                    contacts.forEach { contact ->
                        Text(
                            text = "• ${contact.name}: ${contact.phoneNumber}",
                            fontSize = 14.sp,
                            color = Color.White.copy(alpha = 0.9f),
                            modifier = Modifier.padding(bottom = 4.dp)
                        )
                    }
                    if (contacts.isEmpty()) {
                        Text("• Primary: Emergency Team (6363628105)", color = Color.White.copy(alpha = 0.7f))
                    }
                }
            }

            Spacer(Modifier.weight(1f))

            // Main Primary Action: SEND SOS NOW (Highest Visibility)
            if (!sosSent) {
                Button(
                    onClick = {
                        onSOS()
                        sosSent = true
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Color.White, contentColor = Color(0xFFD32F2F)),
                    modifier = Modifier.fillMaxWidth().height(64.dp),
                    shape = RoundedCornerShape(20.dp),
                    elevation = ButtonDefaults.buttonElevation(defaultElevation = 8.dp)
                ) {
                    Text("SEND SOS IMMEDIATELY", fontWeight = FontWeight.Black, fontSize = 16.sp)
                }
            } else {
                Button(
                    onClick = {},
                    enabled = false,
                    colors = ButtonDefaults.buttonColors(containerColor = Color.White.copy(alpha = 0.5f), disabledContentColor = Color.White),
                    modifier = Modifier.fillMaxWidth().height(64.dp),
                    shape = RoundedCornerShape(20.dp)
                ) {
                    Text("SOS SENT SUCCESSFULLY", fontWeight = FontWeight.Black)
                }
            }

            Spacer(Modifier.height(16.dp))

            // Secondary Action: I AM SAFE
            OutlinedButton(
                onClick = onCancel,
                border = BorderStroke(1.dp, Color.White.copy(alpha = 0.6f)),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = Color.White),
                modifier = Modifier.fillMaxWidth().height(56.dp),
                shape = RoundedCornerShape(20.dp)
            ) {
                Text("I AM SAFE, CANCEL SOS", fontWeight = FontWeight.Bold)
            }
        }
    }
}
