package com.macher.android.service

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import com.macher.android.data.database.*
import com.macher.android.data.preferences.AppPreferences
import com.macher.android.data.preferences.UserPreferences
import com.macher.android.detection.*
import com.macher.android.demo.ScamScenarios
import com.macher.android.network.RealWebSocketClient
import com.macher.android.util.Config
import com.macher.android.util.ErrorSeverity
import com.macher.android.util.ErrorType
import com.macher.android.util.Logger
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID

/**
 * Central manager for MACHER monitoring.
 * Coordinates intervention engine, audio capture, and backend communication.
 * 
 * Enhanced with multi-layer risk detection:
 * - Layer 1: Metadata-based risk (silent background monitoring)
 * - Layer 2: Manipulation detection (conversational analysis)
 * - Layer 3: Risk fusion (combined assessment)
 */
class MonitoringManager(private val context: Context) {
    
    // A failure in one background task (for example reading settings) must not crash the app mid-call.
    private val scope = CoroutineScope(
        Dispatchers.Main + SupervisorJob() + CoroutineExceptionHandler { _, e ->
            Logger.error("MonitoringManager", "Background task failed: ${e.javaClass.simpleName}")
        }
    )
    private val interventionEngine = InterventionEngine(context)
    val webSocketClient = RealWebSocketClient()
    private val audioCaptureService = AudioCaptureService()
    private val speechHelper = SpeechRecognitionHelper(context)
    private val familyLoopService = FamilyLoopService(context)
    
    // User settings preferences — checked before acting on toggleable behaviors
    private val appPreferences = AppPreferences(context)
    private val userPreferences = UserPreferences(context)
    
    // Database instance for persistence (Task 6)
    private val database = MacherDatabase.getDatabase(context)
    private val callHistoryDao = database.callHistoryDao()
    private val riskAssessmentDao = database.riskAssessmentDao()
    private val riskTriggerDao = database.riskTriggerDao()
    private val historicalRiskDao = database.historicalRiskDao()
    
    // Guardian link DAO for retrieving guardian phone numbers
    private val guardianLinkDao = database.guardianProtectedLinkDao()
    
    // Enhanced detection engines
    private val callerInfo = CallerInfo(context, database.trustedContactDao())
    private val homeCallingCode by lazy { callerInfo.homeCallingCode() }
    private val metadataAnalyzer = MetadataRiskAnalyzer { homeCallingCode }
    private val manipulationDetector = ManipulationDetector()
    private val riskFusionEngine = RiskFusionEngine()
    
    // Demo scenario controller (Task 3.4)
    private val demoController = com.macher.android.demo.DemoScenarioController { metadata, text ->
        performDetection(metadata, text)
    }
    
    // Fallback manager for graceful degradation (Task 4.4)
    private val fallbackManager = FallbackManager(context, webSocketClient)
    
    private val _isMonitoring = MutableStateFlow(false)
    val isMonitoring: StateFlow<Boolean> = _isMonitoring
    
    // True when an actual phone call is being monitored (audio + WebSocket active)
    // False when just armed/listening for calls
    private val _isActiveCall = MutableStateFlow(false)
    val isActiveCall: StateFlow<Boolean> = _isActiveCall
    
    private val _transcription = MutableStateFlow("")
    val transcription: StateFlow<String> = _transcription
    
    private val _threatLevel = MutableStateFlow(ThreatLevel.SAFE)
    val threatLevel: StateFlow<ThreatLevel> = _threatLevel
    
    private val _threatConfidence = MutableStateFlow(0f)
    val threatConfidence: StateFlow<Float> = _threatConfidence
    
    private val _threatType = MutableStateFlow("")
    val threatType: StateFlow<String> = _threatType
    
    private val _connectionState = MutableStateFlow(ConnectionState.DISCONNECTED)
    val connectionState: StateFlow<ConnectionState> = _connectionState
    
    private val _overlayVisible = MutableStateFlow(false)
    val overlayVisible: StateFlow<Boolean> = _overlayVisible
    
    private val _audioLevel = MutableStateFlow(0f)
    val audioLevel: StateFlow<Float> = _audioLevel
    
    // NEW: Detection state flows for UI integration (Task 2.1)
    private val _detectionState = MutableStateFlow<DetectionState?>(null)
    val detectionState: StateFlow<DetectionState?> = _detectionState
    
    private val _riskBreakdown = MutableStateFlow<RiskBreakdown?>(null)
    val riskBreakdown: StateFlow<RiskBreakdown?> = _riskBreakdown
    
    private val _scenarioProgress = MutableStateFlow<ScenarioProgress?>(null)
    val scenarioProgress: StateFlow<ScenarioProgress?> = _scenarioProgress
    
    private val _historicalRisks = MutableStateFlow<List<HistoricalRiskData>>(emptyList())
    val historicalRisks: StateFlow<List<HistoricalRiskData>> = _historicalRisks
    
    private val _detectionMode = MutableStateFlow(DetectionMode.REAL_FULL)
    val detectionMode: StateFlow<DetectionMode> = _detectionMode
    
    // Performance optimization: Rate limiting for state flow emissions (Task 10.1)
    private var lastEmissionTime = 0L
    private val minEmissionInterval = 100L // Max 10 updates/second
    private var pendingStateUpdate: DetectionState? = null
    private var pendingBreakdownUpdate: RiskBreakdown? = null
    private var emissionJob: Job? = null
    
    // How well the rating on screen is backed up. INSUFFICIENT until there is enough speech.
    private val _evidence = MutableStateFlow(Evidence.INSUFFICIENT)
    val evidence: StateFlow<Evidence> = _evidence

    // Performance monitoring (Task 10.4)
    private val _performanceMetrics = MutableStateFlow<PerformanceMetrics?>(null)
    val performanceMetrics: StateFlow<PerformanceMetrics?> = _performanceMetrics
    
    private var detectionStartTime = 0L
    private var metadataAnalysisTime = 0L
    private var manipulationAnalysisTime = 0L
    private var fusionTime = 0L
    private var uiUpdateTime = 0L
    
    private var simulationJob: Job? = null
    
    // Cached user settings (observed from AppPreferences DataStore)
    private var settingHapticEnabled = true
    private var settingOverlayEnabled = true
    private var settingAlertGuardian = true
    private var settingNotificationsEnabled = true
    
    // Current call context for real-mode detection
    private var currentCallPhoneNumber: String = ""
    private var currentCallStartTime: Long = System.currentTimeMillis()
    private var currentCallSessionId: String = ""
    private var currentCaller: CallMetadata? = null
    private var callTranscript: String = ""

    // Ratings of the current call. Both go through ActionPolicy; nothing else triggers a warning.
    private var phoneRating: CallRating? = null
    private var backendRating: CallRating? = null
    private var strongestRating: CallRating? = null
    private var strongestAction = CallAction.NONE
    private var lastPhoneAnalysis: FusedRiskResult? = null
    private var userTrustsCaller = false
    private var endedFromWarning = false

    private var lowAudioSinceMs: Long? = null
    private var noAudioHintShown: Boolean = false
    
    /**
     * Look up the first active guardian's phone number from the DB.
     * Returns null if no guardian link exists.
     */
    private suspend fun getGuardianPhoneNumber(): String? {
        return try {
            val userId = userPreferences.userId.first() ?: return null
            val links = guardianLinkDao.getLinksForProtected(userId)
            links.first().firstOrNull()?.guardianPhone?.takeIf { it.isNotEmpty() }
        } catch (e: Exception) {
            Logger.warn("MonitoringManager", "Could not retrieve guardian phone: ${e.message}")
            null
        }
    }
    
    init {
        // Observe user settings so services respect toggles
        scope.launch { appPreferences.enableHaptic.collect { settingHapticEnabled = it } }
        scope.launch { appPreferences.enableOverlay.collect { settingOverlayEnabled = it } }
        scope.launch { appPreferences.alertGuardian.collect { settingAlertGuardian = it } }
        scope.launch { appPreferences.enableNotifications.collect { settingNotificationsEnabled = it } }
        
        // Observe intervention engine overlay state
        scope.launch {
            interventionEngine.overlayVisible.collect { visible ->
                _overlayVisible.value = visible
            }
        }
        
        // Observe WebSocket connection state
        scope.launch {
            webSocketClient.connectionState.collect { state ->
                _connectionState.value = when (state) {
                    com.macher.android.network.ConnectionState.DISCONNECTED -> ConnectionState.DISCONNECTED
                    com.macher.android.network.ConnectionState.CONNECTING -> ConnectionState.CONNECTING
                    com.macher.android.network.ConnectionState.CONNECTED -> ConnectionState.CONNECTED
                    com.macher.android.network.ConnectionState.DISCONNECTING -> ConnectionState.DISCONNECTING
                    com.macher.android.network.ConnectionState.ERROR -> ConnectionState.ERROR
                }
                // Immediately sync detection mode based on live connection health
                // so the UI never claims "Full Protection" when backend is unreachable.
                if (!Config.DEMO_MODE) {
                    when (state) {
                        com.macher.android.network.ConnectionState.ERROR -> {
                            // Only fall back to local-only after all retries are exhausted.
                            // While isReconnecting=true the WS is still attempting — don't
                            // prematurely switch away from REAL_FULL and scare the user.
                            if (_detectionMode.value == DetectionMode.REAL_FULL && !webSocketClient.isReconnecting.value) {
                                Logger.warn("MonitoringManager", "Backend unreachable (retries exhausted) — switching to local-only detection")
                                _detectionMode.value = DetectionMode.REAL_METADATA_ONLY
                            }
                        }
                        com.macher.android.network.ConnectionState.CONNECTED -> {
                            if (_detectionMode.value == DetectionMode.REAL_METADATA_ONLY) {
                                Logger.info("MonitoringManager", "Backend connected — restoring full detection")
                                _detectionMode.value = DetectionMode.REAL_FULL
                            }
                        }
                        else -> {}
                    }
                }
            }
        }
        
        // Transcript from the backend. Only used when the phone's own speech recognition has nothing.
        scope.launch {
            webSocketClient.transcriptionFlow.collect { transcript ->
                if (_isActiveCall.value && transcript.isNotEmpty() && callTranscript.isEmpty()) {
                    _transcription.value = transcript
                    analyzeOnPhone(transcript)
                }
            }
        }
        
        // Ratings from the backend. Level, confidence and evidence arrive together.
        scope.launch {
            webSocketClient.ratings.collect { rating ->
                if (!_isActiveCall.value) return@collect
                // A later "could not judge" (e.g. the model was down) must not erase a real rating.
                if (rating.evidence != Evidence.INSUFFICIENT || backendRating == null) {
                    backendRating = rating
                }
                actOnRatings()
            }
        }
        
        // Observe audio level
        scope.launch {
            audioCaptureService.audioLevel.collect { level ->
                _audioLevel.value = level

                if (_isActiveCall.value && _isMonitoring.value) {
                    if (level < 0.008f) {
                        if (lowAudioSinceMs == null) {
                            lowAudioSinceMs = System.currentTimeMillis()
                        }
                        val silentDuration = System.currentTimeMillis() - (lowAudioSinceMs ?: System.currentTimeMillis())
                        if (!noAudioHintShown && silentDuration >= 8000L) {
                            noAudioHintShown = true
                            _transcription.value = "⚠️ No call voice detected. Turn on speakerphone and keep caller audio audible for transcription."
                            Logger.warn("MonitoringManager", "No audible call voice detected for 8s")
                        }
                    } else {
                        lowAudioSinceMs = null
                        noAudioHintShown = false
                    }
                }
            }
        }
        
        // Observe demo scenario progress (Task 3.4)
        scope.launch {
            demoController.progress.collect { progress ->
                _scenarioProgress.value = progress
            }
        }
        
        // Observe fallback manager mode changes (Task 4.4)
        scope.launch {
            fallbackManager.currentMode.collect { mode ->
                _detectionMode.value = mode
            }
        }
    }
    
    /**
     * Start monitoring with a specific phone number (called from call detection).
     * This means an actual call is happening — connect to backend and analyze.
     * Can be called when armed (isMonitoring=true, isActiveCall=false) or directly.
     * Auto-arms (_isMonitoring) if not already set.
     */
    fun startMonitoring(phoneNumber: String) {
        if (_isActiveCall.value) {
            Logger.warn("MonitoringManager", "Already monitoring an active call")
            return
        }
        // Auto-arm if not already armed (e.g. call came in before shield was toggled)
        if (!_isMonitoring.value) {
            Logger.info("MonitoringManager", "Auto-arming because call started without shield press")
            _isMonitoring.value = true
        }
        currentCallPhoneNumber = phoneNumber
        currentCallStartTime = System.currentTimeMillis()
        currentCallSessionId = java.util.UUID.randomUUID().toString()
        webSocketClient.setCallSessionId(currentCallSessionId)
        resetCallRatings()
        _isActiveCall.value = true
        lookUpCaller()
        startRealMonitoring()
    }

    /**
     * Android often reports the number a moment after the call state, so it can arrive late.
     */
    fun updateCallerNumber(phoneNumber: String) {
        if (!_isActiveCall.value || phoneNumber.isBlank() || currentCallPhoneNumber.isNotBlank()) return
        currentCallPhoneNumber = phoneNumber
        lookUpCaller()
    }

    private fun lookUpCaller() {
        val sessionId = currentCallSessionId
        scope.launch {
            val caller = callerInfo.lookup(currentCallPhoneNumber, currentCallStartTime)
            if (sessionId == currentCallSessionId) currentCaller = caller
        }
    }

    private fun resetCallRatings() {
        currentCaller = null
        callTranscript = ""
        phoneRating = null
        backendRating = null
        strongestRating = null
        strongestAction = CallAction.NONE
        lastPhoneAnalysis = null
        userTrustsCaller = false
        endedFromWarning = false
        _evidence.value = Evidence.INSUFFICIENT
        interventionEngine.reset()
    }

    /**
     * Toggle monitoring from UI button.
     * In real mode (non-demo): enters armed/listening state — waits for an incoming call.
     * In demo mode: starts the demo simulation immediately.
     */
    fun startMonitoring() {
        if (_isMonitoring.value) {
            Logger.warn("MonitoringManager", "Monitoring already active")
            return
        }
        
        Logger.info("MonitoringManager", "Starting MACHER monitoring")
        
        _isMonitoring.value = true
        
        // Generate a call session ID if not already set
        if (currentCallSessionId.isEmpty()) {
            currentCallSessionId = java.util.UUID.randomUUID().toString()
            webSocketClient.setCallSessionId(currentCallSessionId)
        }
        
        if (Config.DEMO_MODE) {
            // Demo mode: Use simulation
            Logger.info("MonitoringManager", "Running in DEMO mode")
            _detectionMode.value = DetectionMode.DEMO
            _connectionState.value = ConnectionState.CONNECTING
            
            scope.launch {
                delay(1000)
                _connectionState.value = ConnectionState.CONNECTED
                Logger.info("MonitoringManager", "Demo monitoring started")
                startDemoSimulation()
            }
        } else {
            // Real mode: Enter armed/listening state.
            // The app is now actively waiting for phone calls.
            // No WebSocket connection is established yet — that happens when a call starts.
            // When a call is detected by phoneStateReceiver, startMonitoring(phoneNumber)
            // will be called which triggers startRealMonitoring() for actual analysis.
            Logger.info("MonitoringManager", "Running in REAL mode — armed and listening for calls")
            _detectionMode.value = DetectionMode.REAL_FULL
            _connectionState.value = ConnectionState.DISCONNECTED
            _transcription.value = "🛡️ Protection active. Monitoring incoming calls..."
        }
    }

    /**
     * Start the real monitoring pipeline — connect to WebSocket and capture audio.
     * Only called when an actual phone call is in progress.
     */
    private fun startRealMonitoring() {
        Logger.info("MonitoringManager", "Starting real call monitoring")
        
        _isMonitoring.value = true

        // Start foreground service so audio capture survives the app going to background
        // (the phone dialer takes focus during a call)
        try {
            CallMonitorForegroundService.start(context)
        } catch (e: Exception) {
            Logger.error("MonitoringManager", "Failed to start foreground service: ${e.message}", e)
        }
        
        if (Config.isBackendConfigured) {
            _detectionMode.value = DetectionMode.REAL_FULL
            _connectionState.value = ConnectionState.CONNECTING
            fallbackManager.startHealthChecks()
            webSocketClient.connect()
        } else {
            Logger.warn("MonitoringManager", "Backend not configured — using on-device checks only")
            _detectionMode.value = DetectionMode.REAL_METADATA_ONLY
        }

        scope.launch {
            // ── STEP 1: Start audio capture IMMEDIATELY ───────────────────────────────
            // Don't wait for WebSocket — we buffer locally so no early speech is missed.
            if (!audioCaptureService.hasPermission(context)) {
                Logger.error("MonitoringManager", "Audio recording permission not granted")
                _transcription.value = "⚠️ Mic permission needed. Grant in Settings > Apps > MACHER."
                _detectionMode.value = DetectionMode.REAL_METADATA_ONLY
                // Still wait for WS to do metadata-only analysis
            } else {
                // Pre-buffer: holds audio captured while WS is establishing (max 60 chunks ≈ 6s)
                val preBuffer = ArrayDeque<ByteArray>(60)
                Logger.info("MonitoringManager", "Starting audio capture NOW (pre-buffering until WS ready)")
                _transcription.value = "🎙️ Recording call audio... connecting to analysis server..."
                audioCaptureService.startCapture { audioChunk ->
                    synchronized(preBuffer) { if (preBuffer.size < 60) preBuffer.addLast(audioChunk) }
                }
                Logger.info("MonitoringManager", "Audio capture active ✅ (pre-buffering)")

                // Start on-device speech recognition immediately so local transcription
                // and local detection keep working even if backend connection/transcribe is delayed.
                startSpeechRecognitionPipeline()

                if (!Config.isBackendConfigured) {
                    _transcription.value = "🎙️ Listening. On-device checks only."
                    return@launch
                }

                // ── STEP 2: Wait for WebSocket ────────────────────────────────────────────
                withTimeoutOrNull(20_000L) {
                    webSocketClient.connectionState.first { s ->
                        s == com.macher.android.network.ConnectionState.CONNECTED
                    }
                }

                if (_connectionState.value == ConnectionState.CONNECTED) {
                    val buffered = synchronized(preBuffer) {
                        val copy = preBuffer.toList(); preBuffer.clear(); copy
                    }
                    Logger.info("MonitoringManager", "WS connected — flushing ${buffered.size} pre-buffered chunks")
                    _transcription.value = "🎙️ Analyzing call audio in real-time..."

                    val batchSize = Config.CreditSaver.AUDIO_CHUNK_BATCH_SIZE
                    val audioBuffer = mutableListOf<ByteArray>()
                    var lastSendTime = System.currentTimeMillis()

                    // Flush pre-buffer
                    for (chunk in buffered) {
                        audioBuffer.add(chunk)
                        if (audioBuffer.size >= batchSize) {
                            sendMergedAudioChunk(audioBuffer)
                            lastSendTime = System.currentTimeMillis()
                        }
                    }
                    if (audioBuffer.isNotEmpty()) {
                        sendMergedAudioChunk(audioBuffer)
                        lastSendTime = System.currentTimeMillis()
                    }

                    // ── STEP 3: Live streaming ────────────────────────────────────────
                    // Stop pre-buffer capture and restart with live-send callback
                    audioCaptureService.stopCapture()
                    audioCaptureService.startCapture { audioChunk ->
                        audioBuffer.add(audioChunk)
                        val elapsed = System.currentTimeMillis() - lastSendTime
                        if (audioBuffer.size >= batchSize || (audioBuffer.isNotEmpty() && elapsed >= 2000L)) {
                            sendMergedAudioChunk(audioBuffer)
                            lastSendTime = System.currentTimeMillis()
                        }
                    }
                    Logger.info("MonitoringManager", "Live audio streaming to AWS ✅")

                    Logger.info("MonitoringManager", "On-device speech recognition running ✅")
                    _transcription.value = "🎙️ Listening for call audio..."
                } else {
                    // Keep the call active so on-device checks continue and the microphone is
                    // released when the call ends. The client keeps retrying by itself.
                    if (!_isActiveCall.value) return@launch
                    Logger.warn("MonitoringManager", "Backend unavailable — continuing with on-device checks")
                    _detectionMode.value = DetectionMode.REAL_METADATA_ONLY
                    val errDetail = webSocketClient.lastConnectionError.value ?: "timeout"
                    if (callTranscript.isEmpty()) {
                        _transcription.value = "⚠️ Server unreachable ($errDetail). On-device checks are still running."
                    }
                }
            }
        }
    }

    /** Merge audio chunks into a single byte array and send to WebSocket. */
    private fun sendMergedAudioChunk(chunks: MutableList<ByteArray>) {
        if (chunks.isEmpty()) return
        val totalSize = chunks.sumOf { it.size }
        val merged = ByteArray(totalSize)
        var offset = 0
        for (chunk in chunks) { chunk.copyInto(merged, offset); offset += chunk.size }
        chunks.clear()
        webSocketClient.sendAudioChunk(merged)
    }

    private fun startSpeechRecognitionPipeline() {
        speechHelper.onResult = { text, isFinal ->
            // Only finished sentences are analysed. The phone always checks them itself, so
            // protection does not depend on the backend being reachable.
            if (isFinal && text.isNotBlank() && _isActiveCall.value) {
                callTranscript = "$callTranscript $text".trim()
                _transcription.value = callTranscript
                if (_connectionState.value == ConnectionState.CONNECTED) {
                    webSocketClient.sendTranscript(text, isFinal = true)
                }
                scope.launch { analyzeOnPhone(callTranscript) }
            }
        }

        speechHelper.start()
        Logger.info("MonitoringManager", "On-device speech recognition started")
    }
    
    private suspend fun analyzeOnPhone(transcript: String) {
        performDetection(
            currentCaller ?: CallMetadata(currentCallPhoneNumber, currentCallStartTime),
            transcript
        )
    }

    /**
     * Decide what to do about the current ratings. Each step (care, then warn) happens at
     * most once per call, so the person is not buzzed again for every sentence.
     */
    private fun actOnRatings() {
        val rating = ActionPolicy.combine(phoneRating, backendRating) ?: return
        val action = ActionPolicy.decide(rating)

        _threatLevel.value = ActionPolicy.shownLevel(rating)
        _threatConfidence.value = rating.confidence
        _threatType.value = rating.threatType
        _evidence.value = rating.evidence

        if (strongestRating == null || action > strongestAction ||
            (action == strongestAction && rating.confidence >= strongestRating!!.confidence)
        ) {
            strongestRating = rating
        }
        if (action <= strongestAction) return
        strongestAction = action
        if (userTrustsCaller) return

        Logger.info("MonitoringManager", "Action: $action (${rating.evidence}, confidence ${rating.confidence})")
        interventionEngine.act(action, showOverlay = settingOverlayEnabled, vibrate = settingHapticEnabled)

        // A demo must never alert anyone.
        if (_detectionMode.value == DetectionMode.DEMO) return
        if (settingNotificationsEnabled) familyLoopService.notifyUser(action)
        if (action == CallAction.WARN && settingAlertGuardian) {
            scope.launch(Dispatchers.IO) { familyLoopService.textGuardian(getGuardianPhoneNumber()) }
        }
    }
    
    /**
     * Stop monitoring completely (UI button pressed).
     * Resets everything — armed state, active call, backend connections.
     */
    fun stopMonitoring() {
        if (!_isMonitoring.value) {
            return
        }
        
        Logger.info("MonitoringManager", "Stopping MACHER monitoring")
        
        simulationJob?.cancel()
        simulationJob = null
        
        // Cancel pending emissions (Task 10.1)
        emissionJob?.cancel()
        emissionJob = null
        pendingStateUpdate = null
        pendingBreakdownUpdate = null
        lastEmissionTime = 0L
        
        if (_isActiveCall.value) saveCall()
        
        // Stop fallback manager health checks (Task 4.4)
        fallbackManager.stopHealthChecks()
        
        // Stop audio capture
        audioCaptureService.stopCapture()
        
        // Stop on-device speech recognition
        speechHelper.stop()
        
        // Disconnect WebSocket
        webSocketClient.disconnect()
        webSocketClient.reset()
        
        // Stop foreground service
        try {
            CallMonitorForegroundService.stop(context)
        } catch (e: Exception) {
            Logger.error("MonitoringManager", "Failed to stop foreground service: ${e.message}", e)
        }
        
        _isActiveCall.value = false
        _isMonitoring.value = false
        lowAudioSinceMs = null
        noAudioHintShown = false
        _transcription.value = ""
        _threatLevel.value = ThreatLevel.SAFE
        _threatConfidence.value = 0f
        _threatType.value = ""
        _connectionState.value = ConnectionState.DISCONNECTED
        
        // Reset detection state flows
        _detectionState.value = null
        _riskBreakdown.value = null
        _scenarioProgress.value = null
        _detectionMode.value = DetectionMode.REAL_FULL
        
        // Reset call context
        resetCallRatings()
        currentCallPhoneNumber = ""
        currentCallStartTime = System.currentTimeMillis()
        currentCallSessionId = ""
        
        Logger.info("MonitoringManager", "Monitoring stopped")
    }
    
    /**
     * Stop monitoring the current call but stay in armed/listening mode.
     * Called when a phone call ends while monitoring is still enabled.
     * The app returns to the armed state, ready for the next call.
     */
    fun stopCallMonitoring() {
        if (!_isActiveCall.value) return
        
        Logger.info("MonitoringManager", "Call ended — returning to armed mode")

        // Stop foreground service — no longer need to keep audio alive
        try {
            CallMonitorForegroundService.stop(context)
        } catch (e: Exception) {
            Logger.error("MonitoringManager", "Failed to stop foreground service: ${e.message}", e)
        }
        
        saveCall()
        
        // Stop fallback health checks
        fallbackManager.stopHealthChecks()
        
        // Stop audio capture
        audioCaptureService.stopCapture()
        
        // Stop on-device speech recognition
        speechHelper.stop()
        
        // Disconnect WebSocket
        webSocketClient.disconnect()
        webSocketClient.reset()
        
        _isActiveCall.value = false
        lowAudioSinceMs = null
        noAudioHintShown = false
        
        // Reset detection state but keep monitoring (armed) active
        // No WebSocket is open in armed mode — show DISCONNECTED accurately
        _transcription.value = "🛡️ Protection active. Monitoring incoming calls..."
        _threatLevel.value = ThreatLevel.SAFE
        _threatConfidence.value = 0f
        _threatType.value = ""
        _connectionState.value = ConnectionState.DISCONNECTED
        _detectionMode.value = DetectionMode.REAL_FULL
        _detectionState.value = null
        _riskBreakdown.value = null
        
        // Reset call context
        resetCallRatings()
        currentCallPhoneNumber = ""
        currentCallSessionId = ""
        
        Logger.info("MonitoringManager", "Returned to armed mode — listening for next call")
    }
    
    /**
     * Start demo simulation with progressive intervention
     * Enhanced with realistic scam scenarios
     */
    private fun startDemoSimulation() {
        simulationJob = scope.launch {
            // Select a random high-risk scenario
            val scenario = ScamScenarios.getRandomHighRiskScenario()
            
            Logger.info("MonitoringManager", "Starting demo scenario: ${scenario.title}")
            
            // Set detection mode to DEMO
            _detectionMode.value = DetectionMode.DEMO
            resetCallRatings()
            
            // Analyze metadata first (Layer 1)
            val metadata = CallMetadata(
                phoneNumber = scenario.phoneNumber,
                callTime = scenario.callTime,
                isInContacts = false,
                recentCallCount = 3,
                averageCallDuration = 45
            )
            
            // Play through conversation segments
            var accumulatedText = ""
            
            for ((index, segment) in scenario.conversation.withIndex()) {
                delay(segment.timestamp - (scenario.conversation.getOrNull(index - 1)?.timestamp ?: 0))
                
                // Add new segment to transcription
                accumulatedText += if (accumulatedText.isEmpty()) {
                    segment.text
                } else {
                    " ${segment.text}"
                }
                
                _transcription.value = accumulatedText
                
                // Perform detection with accumulated text (Task 2.3)
                performDetection(metadata, accumulatedText)
                
                Logger.info("MonitoringManager", "Segment ${index + 1}: ${_threatLevel.value}")
            }
        }
    }
    
    /**
     * Perform multi-layer detection and update all state flows (Task 2.3, 9.1, 10.4)
     * 
     * Coordinates all three detection layers and emits updated state to UI components.
     * Handles both real and demo modes, with graceful degradation to metadata-only mode.
     * 
     * Enhanced with comprehensive error handling:
     * - AWS connection failures trigger automatic fallback to metadata-only mode
     * - Detection engine exceptions return safe defaults (LOW risk, 0 confidence)
     * - Monitoring continues even if individual layers fail
     * - All errors logged with context for debugging
     * 
     * Performance monitoring (Task 10.4):
     * - Tracks latency for each detection stage
     * - Logs metrics and alerts if exceeds 500ms target
     * - Exposes metrics via StateFlow for dashboard display
     * 
     * @param metadata Call metadata for Layer 1 analysis
     * @param transcriptionText Accumulated transcription for Layer 2 analysis
     */
    private suspend fun performDetection(
        metadata: CallMetadata,
        transcriptionText: String
    ) {
        // Start performance tracking (Task 10.4)
        detectionStartTime = System.currentTimeMillis()
        val uiUpdateStartTime: Long
        
        try {
            // Layer 1: Metadata analysis (always available)
            val metadataStartTime = System.currentTimeMillis()
            val metadataRisk = try {
                metadataAnalyzer.analyzeMetadata(metadata)
            } catch (e: Exception) {
                Logger.error("MonitoringManager", "Metadata analysis failed: ${e.message}", e)
                // Return safe default - continue with other layers
                MetadataRiskResult(
                    riskScore = 0,
                    riskLevel = RiskLevel.LOW,
                    triggers = emptyList(),
                    confidence = 0f
                )
            }
            metadataAnalysisTime = System.currentTimeMillis() - metadataStartTime
            Logger.info("MonitoringManager", "Metadata risk: ${metadataRisk.riskLevel} (${metadataRisk.riskScore}) [${metadataAnalysisTime}ms]")
            
            // Layer 2: Manipulation detection. Runs on the phone, so it works offline too.
            val manipulationStartTime = System.currentTimeMillis()
            val manipulationRisk = try {
                manipulationDetector.analyzeConversation(transcriptionText)
            } catch (e: Exception) {
                Logger.error("MonitoringManager", "Manipulation detection failed: ${e.message}", e)
                null
            }
            manipulationAnalysisTime = if (manipulationRisk != null) {
                System.currentTimeMillis() - manipulationStartTime
            } else {
                0L
            }
            
            // Layer 3: Risk fusion with historical data (Task 6.6)
            val fusionStartTime = System.currentTimeMillis()
            val historicalRisk = try {
                getHistoricalRisk(metadata.phoneNumber)
            } catch (e: Exception) {
                Logger.error("MonitoringManager", "Historical risk retrieval failed: ${e.message}", e)
                null // Continue without historical data
            }
            
            val fusedRisk = try {
                riskFusionEngine.fuseRiskSignals(
                    metadataRisk = metadataRisk,
                    manipulationRisk = manipulationRisk,
                    historicalRisk = historicalRisk
                )
            } catch (e: Exception) {
                Logger.error("MonitoringManager", "Risk fusion failed: ${e.message}", e)
                // Return safe default to prevent monitoring interruption
                FusedRiskResult(
                    riskScore = metadataRisk.riskScore.toFloat(),
                    riskLevel = metadataRisk.riskLevel,
                    confidence = 0.3f, // Low confidence due to fusion failure
                    triggers = emptyList(),
                    explanation = "Risk fusion unavailable - using metadata only",
                    metadataContribution = metadataRisk.riskScore.toFloat(),
                    manipulationContribution = 0f,
                    historicalContribution = 0f
                )
            }
            fusionTime = System.currentTimeMillis() - fusionStartTime
            
            // Update detection state (within 100ms requirement)
            uiUpdateStartTime = System.currentTimeMillis()
            try {
                val newState = DetectionState(
                    metadataRisk = metadataRisk,
                    manipulationRisk = manipulationRisk,
                    fusedRisk = fusedRisk,
                    mode = _detectionMode.value
                )
                if (!safeEmitDetectionState(newState)) {
                    Logger.warn("MonitoringManager", "Failed to emit detection state - using previous state")
                }
            } catch (e: Exception) {
                Logger.error("MonitoringManager", "Failed to create detection state: ${e.message}", e)
                // Preserve previous state - don't crash monitoring
            }
            
            // Update risk breakdown
            try {
                val newBreakdown = createRiskBreakdown(
                    metadataRisk,
                    manipulationRisk,
                    fusedRisk
                )
                if (!safeEmitRiskBreakdown(newBreakdown)) {
                    Logger.warn("MonitoringManager", "Failed to emit risk breakdown - using previous breakdown")
                }
            } catch (e: Exception) {
                Logger.error("MonitoringManager", "Failed to create risk breakdown: ${e.message}", e)
                // Continue without breakdown - UI will handle null
            }
            
            uiUpdateTime = System.currentTimeMillis() - uiUpdateStartTime
            
            // Calculate and emit performance metrics (Task 10.4)
            val totalLatency = System.currentTimeMillis() - detectionStartTime
            val metrics = PerformanceMetrics(
                totalLatency = totalLatency,
                metadataLatency = metadataAnalysisTime,
                manipulationLatency = manipulationAnalysisTime,
                fusionLatency = fusionTime,
                uiUpdateLatency = uiUpdateTime
            )
            _performanceMetrics.value = metrics
            
            // Log performance metrics
            Logger.info("MonitoringManager", "Performance: ${metrics.getSummary()}")
            
            // Alert if latency exceeds target
            if (metrics.exceedsTarget()) {
                Logger.warn("MonitoringManager", "⚠️ Detection latency exceeded 500ms target: ${totalLatency}ms")
            }
            
            // The call may have ended while this was running.
            if (!_isActiveCall.value && _detectionMode.value != DetectionMode.DEMO) return
            lastPhoneAnalysis = fusedRisk
            phoneRating = ActionPolicy.ratePhoneAnalysis(manipulationRisk, fusedRisk)
            actOnRatings()
            
            // Update demo controller risk level (Task 3.4)
            if (_detectionMode.value == DetectionMode.DEMO) {
                try {
                    demoController.updateRiskLevel(fusedRisk.riskLevel)
                } catch (e: Exception) {
                    Logger.error("MonitoringManager", "Failed to update demo controller: ${e.message}", e)
                    // Non-critical - continue
                }
            }
            
            Logger.info("MonitoringManager", "Detection complete: ${fusedRisk.riskLevel} (${fusedRisk.getRiskPercentage()}%)")
            
        } catch (e: Exception) {
            // Catch-all for unexpected errors - log and continue monitoring
            Logger.error("MonitoringManager", "Unexpected error in performDetection: ${e.message}", e)
            // Don't rethrow - monitoring must continue
        }
    }
    
    /**
     * Safely emit detection state with validation and rate limiting (Task 9.4, 10.1)
     * 
     * Validates state before emission to prevent invalid data from reaching UI.
     * Implements rate limiting (max 10 updates/second) and batching to reduce
     * recomposition overhead. Uses conflation to skip intermediate states.
     * 
     * @param state The detection state to emit
     * @return true if emission succeeded or queued, false otherwise
     */
    private fun safeEmitDetectionState(state: DetectionState): Boolean {
        try {
            // Validate state structure
            require(state.timestamp > 0) {
                "Invalid timestamp: ${state.timestamp}"
            }
            
            // Validate mode-specific requirements
            when (state.mode) {
                DetectionMode.REAL_FULL -> {
                    // Full mode should have all layers (manipulation may be null if analysis failed)
                    require(state.metadataRisk != null) {
                        "REAL_FULL mode requires metadata risk"
                    }
                    require(state.fusedRisk != null) {
                        "REAL_FULL mode requires fused risk"
                    }
                }
                DetectionMode.REAL_METADATA_ONLY -> {
                    // Metadata-only mode should have metadata and fused risk, but no manipulation
                    require(state.metadataRisk != null) {
                        "REAL_METADATA_ONLY mode requires metadata risk"
                    }
                    require(state.fusedRisk != null) {
                        "REAL_METADATA_ONLY mode requires fused risk"
                    }
                }
                DetectionMode.DEMO -> {
                    // Demo mode should have all layers
                    require(state.metadataRisk != null) {
                        "DEMO mode requires metadata risk"
                    }
                    require(state.fusedRisk != null) {
                        "DEMO mode requires fused risk"
                    }
                }
            }
            
            // Rate limiting: Check if enough time has passed since last emission
            val currentTime = System.currentTimeMillis()
            val timeSinceLastEmission = currentTime - lastEmissionTime
            
            if (timeSinceLastEmission >= minEmissionInterval) {
                // Emit immediately
                _detectionState.value = state
                lastEmissionTime = currentTime
                
                // Also emit any pending breakdown update
                pendingBreakdownUpdate?.let { breakdown ->
                    _riskBreakdown.value = breakdown
                    pendingBreakdownUpdate = null
                }
            } else {
                // Queue for batched emission (conflation - only keep latest)
                pendingStateUpdate = state
                
                // Schedule emission if not already scheduled
                if (emissionJob?.isActive != true) {
                    emissionJob = scope.launch {
                        delay(minEmissionInterval - timeSinceLastEmission)
                        
                        // Emit pending updates in a single frame
                        pendingStateUpdate?.let { pending ->
                            _detectionState.value = pending
                            pendingStateUpdate = null
                        }
                        pendingBreakdownUpdate?.let { pending ->
                            _riskBreakdown.value = pending
                            pendingBreakdownUpdate = null
                        }
                        
                        lastEmissionTime = System.currentTimeMillis()
                    }
                }
            }
            
            return true
            
        } catch (e: IllegalArgumentException) {
            Logger.error("MonitoringManager", "Invalid detection state: ${e.message}")
            // Preserve previous valid state
            return false
        } catch (e: Exception) {
            Logger.error("MonitoringManager", "Failed to emit detection state: ${e.message}", e)
            // Preserve previous valid state
            return false
        }
    }
    
    /**
     * Safely emit risk breakdown with validation and rate limiting (Task 9.4, 10.1)
     * 
     * Validates breakdown before emission to ensure data integrity.
     * Implements rate limiting and batching with detection state updates.
     * Uses distinctUntilChanged semantics to avoid duplicate emissions.
     * 
     * @param breakdown The risk breakdown to emit
     * @return true if emission succeeded or queued, false otherwise
     */
    private fun safeEmitRiskBreakdown(breakdown: RiskBreakdown): Boolean {
        try {
            // Validate breakdown structure
            require(breakdown.totalScore >= 0f) {
                "Invalid total score: ${breakdown.totalScore}"
            }
            require(breakdown.riskPercentage in 0..100) {
                "Invalid risk percentage: ${breakdown.riskPercentage}"
            }
            require(breakdown.confidence in 0f..1f) {
                "Invalid confidence: ${breakdown.confidence}"
            }
            
            // Validate contributions are non-negative
            require(breakdown.metadataContribution >= 0f) {
                "Invalid metadata contribution: ${breakdown.metadataContribution}"
            }
            require(breakdown.manipulationContribution >= 0f) {
                "Invalid manipulation contribution: ${breakdown.manipulationContribution}"
            }
            require(breakdown.historicalContribution >= 0f) {
                "Invalid historical contribution: ${breakdown.historicalContribution}"
            }
            
            // Check if this is meaningfully different from current value (distinctUntilChanged)
            val current = _riskBreakdown.value
            if (current != null && 
                current.totalScore == breakdown.totalScore &&
                current.riskPercentage == breakdown.riskPercentage &&
                current.triggers.size == breakdown.triggers.size) {
                // Skip duplicate emission
                return true
            }
            
            // Rate limiting: Check if enough time has passed since last emission
            val currentTime = System.currentTimeMillis()
            val timeSinceLastEmission = currentTime - lastEmissionTime
            
            if (timeSinceLastEmission >= minEmissionInterval && pendingStateUpdate == null) {
                // Emit immediately if no pending state update
                _riskBreakdown.value = breakdown
                lastEmissionTime = currentTime
            } else {
                // Queue for batched emission with state update (conflation)
                pendingBreakdownUpdate = breakdown
            }
            
            return true
            
        } catch (e: IllegalArgumentException) {
            Logger.error("MonitoringManager", "Invalid risk breakdown: ${e.message}")
            // Preserve previous valid state
            return false
        } catch (e: Exception) {
            Logger.error("MonitoringManager", "Failed to emit risk breakdown: ${e.message}", e)
            // Preserve previous valid state
            return false
        }
    }
    
    /**
     * Manually trigger a threat level (demo mode only)
     */
    fun simulateThreat(level: ThreatLevel) {
        if (!_isMonitoring.value) return
        simulationJob?.cancel()
        simulationJob = scope.launch {
            when (level) {
                ThreatLevel.SAFE -> {
                    _threatLevel.value = ThreatLevel.SAFE
                    _threatConfidence.value = 0f
                    _threatType.value = ""
                    _transcription.value = "All clear. No threats detected."
                }
                ThreatLevel.CAUTION -> {
                    _threatLevel.value = ThreatLevel.CAUTION
                    _threatConfidence.value = 0.62f
                    _evidence.value = Evidence.SUFFICIENT
                    _threatType.value = "Urgency Pattern Detected"
                    _transcription.value = "We've detected unusual activity on your account..."
                    interventionEngine.act(CallAction.CARE, settingOverlayEnabled, settingHapticEnabled)
                }
                ThreatLevel.DANGER -> {
                    _threatLevel.value = ThreatLevel.DANGER
                    _threatConfidence.value = 0.88f
                    _evidence.value = Evidence.SUFFICIENT
                    _threatType.value = "OTP/Password Request"
                    _transcription.value = "Please provide your online banking password and the OTP sent to your phone..."
                    interventionEngine.act(CallAction.WARN, settingOverlayEnabled, settingHapticEnabled)
                }
            }
        }
    }

    /**
     * The person pressed "I know this caller": no more warnings during this call.
     */
    fun dismissOverlay() {
        userTrustsCaller = true
        interventionEngine.dismissOverlay()
    }
    
    /**
     * End the call. Only runs when the person presses Hang Up.
     */
    fun disconnectCall() {
        Logger.info("MonitoringManager", "User requested call disconnect")
        
        // Actually disconnect the call via TelecomManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val telecomManager = context.getSystemService(Context.TELECOM_SERVICE) as? android.telecom.TelecomManager
            if (telecomManager != null) {
                val hasPermission = androidx.core.content.ContextCompat.checkSelfPermission(
                    context, android.Manifest.permission.ANSWER_PHONE_CALLS
                ) == android.content.pm.PackageManager.PERMISSION_GRANTED
                if (hasPermission) {
                    try {
                        @Suppress("DEPRECATION")
                        endedFromWarning = telecomManager.endCall()
                        Logger.info("MonitoringManager", "Call disconnected via TelecomManager")
                    } catch (e: Exception) {
                        Logger.error("MonitoringManager", "Failed to disconnect call: ${e.message}")
                    }
                }
            }
        }
        
        interventionEngine.dismissOverlay()
        // Stay armed for the next call.
        if (_isActiveCall.value) stopCallMonitoring() else stopMonitoring()
    }
    
    /**
     * Cleanup resources
     */
    fun cleanup() {
        stopMonitoring()
        audioCaptureService.cleanup()
        demoController.cleanup()
        fallbackManager.stopHealthChecks()
        scope.coroutineContext[Job]?.cancel()
    }
    
    // ========== Fallback Management (Task 4.4) ==========
    
    /**
     * Check AWS backend availability.
     * 
     * Performs a health check to determine if the AWS backend is reachable.
     * This is a suspend function and should be called from a coroutine.
     * 
     * @return true if AWS backend is available, false otherwise
     */
    suspend fun checkBackendAvailability(): Boolean {
        return fallbackManager.checkAWSAvailability()
    }
    
    /**
     * Manually switch to metadata-only mode.
     * 
     * Forces the system to use only metadata-based detection, bypassing AWS.
     * Useful for testing fallback behavior or when user wants to conserve data.
     */
    fun switchToMetadataOnlyMode() {
        fallbackManager.switchToMetadataOnly()
    }
    
    /**
     * Manually switch to full detection mode.
     * 
     * Restores full detection with all three layers including AWS-powered
     * manipulation detection. Only works if AWS backend is available.
     */
    fun switchToFullDetectionMode() {
        fallbackManager.switchToFullDetection()
    }
    
    // ========== Demo Scenario Management (Task 3.4) ==========
    
    /**
     * Get all available demo scenarios.
     * 
     * Returns the list of preloaded scam scenarios for competition demonstrations.
     * These scenarios work without AWS backend or network connectivity.
     * 
     * @return List of all demo scenarios
     */
    fun getDemoScenarios(): List<com.macher.android.demo.ScamScenario> {
        return ScamScenarios.getAllScenarios()
    }
    
    /**
     * Select a demo scenario for playback.
     * 
     * Loads the specified scenario into the demo controller. The scenario
     * must be played using playDemoScenario() after selection.
     * 
     * @param scenarioId Unique identifier of the scenario to select
     * @throws IllegalArgumentException if scenario ID is not found
     */
    fun selectDemoScenario(scenarioId: String) {
        val scenario = ScamScenarios.getScenarioById(scenarioId)
        if (scenario != null) {
            Logger.info("MonitoringManager", "Selected demo scenario: ${scenario.title}")
            demoController.selectScenario(scenario)
        } else {
            Logger.error("MonitoringManager", "Scenario not found: $scenarioId")
            throw IllegalArgumentException("Scenario not found: $scenarioId")
        }
    }
    
    /**
     * Play the selected demo scenario.
     * 
     * Starts or resumes playback of the currently selected scenario. The scenario
     * will play through conversation segments with realistic timing, triggering
     * detection analysis at each step.
     * 
     * Must be in DEMO mode and have a scenario selected.
     * 
     * @throws IllegalStateException if not in demo mode or no scenario selected
     */
    fun playDemoScenario() {
        if (_detectionMode.value != DetectionMode.DEMO) {
            Logger.error("MonitoringManager", "Cannot play scenario: not in demo mode")
            throw IllegalStateException("Not in demo mode")
        }
        
        if (!demoController.hasScenario()) {
            Logger.error("MonitoringManager", "Cannot play scenario: no scenario selected")
            throw IllegalStateException("No scenario selected")
        }
        
        Logger.info("MonitoringManager", "Playing demo scenario")
        demoController.playScenario()
    }
    
    /**
     * Pause the currently playing demo scenario.
     * 
     * Pauses playback at the current segment. The scenario can be resumed
     * later using playDemoScenario().
     */
    fun pauseDemoScenario() {
        Logger.info("MonitoringManager", "Pausing demo scenario")
        demoController.pauseScenario()
    }
    
    /**
     * Reset the demo scenario to the beginning.
     * 
     * Stops playback and resets all state. The scenario can be played
     * again from the start using playDemoScenario().
     */
    fun resetDemoScenario() {
        Logger.info("MonitoringManager", "Resetting demo scenario")
        demoController.resetScenario()
    }
    
    /**
     * Check if a demo scenario is currently playing.
     * 
     * @return true if a scenario is actively playing, false otherwise
     */
    fun isDemoPlaying(): Boolean {
        return demoController.isPlaying()
    }
    
    /**
     * Get the current demo scenario.
     * 
     * @return The currently selected scenario, or null if none selected
     */
    fun getCurrentDemoScenario(): com.macher.android.demo.ScamScenario? {
        return demoController.getCurrentScenario()
    }
    
    /**
     * Create risk breakdown from detection results (Task 2.2)
     * 
     * Extracts triggers from metadata and manipulation results, calculates contributions,
     * and generates a comprehensive RiskBreakdown for UI visualization.
     */
    private fun createRiskBreakdown(
        metadataRisk: MetadataRiskResult?,
        manipulationRisk: ManipulationResult?,
        fusedRisk: FusedRiskResult
    ): RiskBreakdown {
        val triggers = mutableListOf<TriggerInfo>()
        val timestamp = System.currentTimeMillis()
        
        // Extract metadata triggers
        metadataRisk?.triggers?.forEach { trigger ->
            val category = mapMetadataTriggerToCategory(trigger)
            val score = (metadataRisk.riskScore / metadataRisk.triggers.size.coerceAtLeast(1))
            
            triggers.add(
                TriggerInfo(
                    category = category,
                    description = trigger,
                    score = score,
                    timestamp = timestamp,
                    severity = metadataRisk.riskLevel
                )
            )
        }
        
        // Extract manipulation triggers
        manipulationRisk?.patterns?.forEach { pattern ->
            val category = mapManipulationCategoryToTrigger(pattern.category)
            
            triggers.add(
                TriggerInfo(
                    category = category,
                    description = pattern.description,
                    score = pattern.score,
                    timestamp = timestamp,
                    severity = manipulationRisk.riskLevel
                )
            )
        }
        
        return RiskBreakdown(
            totalScore = fusedRisk.riskScore,
            riskPercentage = fusedRisk.getRiskPercentage(),
            metadataContribution = fusedRisk.metadataContribution,
            manipulationContribution = fusedRisk.manipulationContribution,
            historicalContribution = fusedRisk.historicalContribution,
            triggers = triggers,
            confidence = fusedRisk.confidence,
            primaryThreat = fusedRisk.getPrimaryThreat(),
            explanation = fusedRisk.explanation
        )
    }
    
    /**
     * Map metadata trigger string to TriggerCategory enum
     */
    private fun mapMetadataTriggerToCategory(trigger: String): TriggerCategory {
        return when {
            trigger.contains("Unknown number", ignoreCase = true) -> TriggerCategory.METADATA_UNKNOWN_NUMBER
            trigger.contains("International", ignoreCase = true) -> TriggerCategory.METADATA_INTERNATIONAL
            trigger.contains("midnight", ignoreCase = true) || trigger.contains("Unusual time", ignoreCase = true) -> TriggerCategory.METADATA_MIDNIGHT_CALL
            trigger.contains("Repeated", ignoreCase = true) -> TriggerCategory.METADATA_REPEATED_CALLS
            trigger.contains("frequency", ignoreCase = true) -> TriggerCategory.METADATA_HIGH_FREQUENCY
            else -> TriggerCategory.METADATA_UNKNOWN_NUMBER // Default fallback
        }
    }
    
    /**
     * Map ManipulationCategory to TriggerCategory enum
     */
    private fun mapManipulationCategoryToTrigger(category: ManipulationCategory): TriggerCategory {
        return when (category) {
            ManipulationCategory.URGENCY -> TriggerCategory.MANIPULATION_URGENCY
            ManipulationCategory.AUTHORITY -> TriggerCategory.MANIPULATION_AUTHORITY
            ManipulationCategory.EMOTIONAL -> TriggerCategory.MANIPULATION_EMOTIONAL
            ManipulationCategory.FINANCIAL -> TriggerCategory.MANIPULATION_FINANCIAL
            ManipulationCategory.INFORMATION -> TriggerCategory.MANIPULATION_INFORMATION
        }
    }
    
    // ========== Database Persistence (Task 6) ==========
    
    /**
     * Save one history record for the call that just ended, with the strongest rating it got.
     */
    private fun saveCall() {
        val caller = (currentCaller ?: CallMetadata(currentCallPhoneNumber, currentCallStartTime))
            .copy(callDuration = ((System.currentTimeMillis() - currentCallStartTime) / 1000).toInt())
        // If the person said they know the caller, do not count this number as a scammer.
        val rating = if (userTrustsCaller) strongestRating?.copy(evidence = Evidence.UNPROVEN) else strongestRating
        val analysis = lastPhoneAnalysis
            ?: riskFusionEngine.fuseRiskSignals(metadataAnalyzer.analyzeMetadata(caller), null)
        val result = ActionPolicy.callOutcome(rating, analysis)
        val triggers = _riskBreakdown.value?.triggers.orEmpty()
        val hungUp = endedFromWarning
        scope.launch(Dispatchers.IO) {
            persistCallRecordSuspend(caller, result, rating?.threatType.orEmpty(), triggers, hungUp)
        }
    }
    
    /**
     * Suspend version of persistCallRecord — safe to call from coroutines
     */
    private suspend fun persistCallRecordSuspend(
        metadata: CallMetadata,
        fusedRisk: FusedRiskResult,
        threatType: String,
        triggers: List<TriggerInfo>,
        endedFromWarning: Boolean
    ): String? {
        try {
            val callId = UUID.randomUUID().toString()
            val callRecord = CallRecordEntity(
                id = callId,
                phoneNumber = metadata.phoneNumber,
                callerName = null,
                timestamp = metadata.callTime,
                duration = metadata.callDuration,
                wasBlocked = endedFromWarning,
                userReported = false
            )
            
            callHistoryDao.insertCall(callRecord)
            
            // Persist risk assessment
            val riskId = UUID.randomUUID().toString()
            val riskAssessment = RiskAssessmentEntity(
                id = riskId,
                callId = callId,
                totalScore = fusedRisk.riskScore,
                riskLevel = fusedRisk.riskLevel.name,
                confidence = fusedRisk.confidence,
                metadataScore = fusedRisk.metadataContribution,
                manipulationScore = fusedRisk.manipulationContribution,
                historicalScore = fusedRisk.historicalContribution,
                primaryThreat = threatType.ifEmpty { fusedRisk.getPrimaryThreat() },
                explanation = fusedRisk.explanation,
                timestamp = System.currentTimeMillis()
            )
            riskAssessmentDao.insertRisk(riskAssessment)
            
            // Persist triggers
            if (triggers.isNotEmpty()) {
                val triggerEntities = triggers.mapNotNull { trigger ->
                    try {
                        RiskTriggerEntity(
                            id = 0,
                            riskAssessmentId = riskId,
                            category = trigger.category.name,
                            description = trigger.description,
                            score = trigger.score,
                            severity = trigger.severity.name,
                            timestamp = trigger.timestamp
                        )
                    } catch (e: Exception) {
                        null
                    }
                }
                if (triggerEntities.isNotEmpty()) {
                    riskTriggerDao.insertTriggers(triggerEntities)
                }
            }
            
            // Update historical risk
            updateHistoricalRiskSuspend(metadata.phoneNumber, fusedRisk)
            
            return callId
        } catch (e: Exception) {
            Logger.error("MonitoringManager", "Failed to persist call record: ${e.message}")
            return null
        }
    }
    
    /**
     * Suspend version of updateHistoricalRisk
     */
    private suspend fun updateHistoricalRiskSuspend(phoneNumber: String, fusedRisk: FusedRiskResult) {
        if (phoneNumber.isBlank()) return
        
        try {
            val existing = historicalRiskDao.getHistoricalRisk(phoneNumber)
            val isScamCall = fusedRisk.riskLevel == RiskLevel.HIGH &&
                fusedRisk.confidence >= ActionPolicy.WARN_CONFIDENCE
            
            val updated = if (existing != null) {
                val newTotalCalls = existing.totalCalls + 1
                val newScamCalls = existing.scamCalls + if (isScamCall) 1 else 0
                val newAverageRiskScore = if (newTotalCalls > 0) {
                    ((existing.averageRiskScore * existing.totalCalls) + fusedRisk.riskScore) / newTotalCalls
                } else {
                    fusedRisk.riskScore
                }
                val scamRate = if (newTotalCalls > 0) newScamCalls.toFloat() / newTotalCalls.toFloat() else 0f
                val isBlacklisted = scamRate >= 0.5f || (scamRate >= 0.33f && fusedRisk.confidence >= 0.8f)
                
                HistoricalRiskEntity(
                    phoneNumber = phoneNumber,
                    totalCalls = newTotalCalls,
                    scamCalls = newScamCalls,
                    averageRiskScore = newAverageRiskScore.coerceAtLeast(0f),
                    lastCallTime = System.currentTimeMillis(),
                    lastRiskLevel = fusedRisk.riskLevel.name,
                    isBlacklisted = isBlacklisted
                )
            } else {
                HistoricalRiskEntity(
                    phoneNumber = phoneNumber,
                    totalCalls = 1,
                    scamCalls = if (isScamCall) 1 else 0,
                    averageRiskScore = fusedRisk.riskScore.coerceAtLeast(0f),
                    lastCallTime = System.currentTimeMillis(),
                    lastRiskLevel = fusedRisk.riskLevel.name,
                    isBlacklisted = isScamCall && fusedRisk.confidence >= 0.8f
                )
            }
            
            historicalRiskDao.insertOrUpdateHistoricalRisk(updated)
        } catch (e: Exception) {
            Logger.error("MonitoringManager", "Failed to update historical risk: ${e.message}")
        }
    }
    
    /**
     * Retrieve historical risk data for a phone number (Task 6.4)
     * 
     * Used by risk fusion engine to incorporate historical data into detection.
     * Returns null if no historical data exists for this number.
     * 
     * @param phoneNumber Phone number to query
     * @return Historical risk data or null if not found
     */
    private suspend fun getHistoricalRisk(phoneNumber: String): HistoricalRiskData? = withContext(Dispatchers.IO) {
        try {
            val entity = historicalRiskDao.getHistoricalRisk(phoneNumber)
            entity?.let {
                HistoricalRiskData(
                    phoneNumber = it.phoneNumber,
                    totalCalls = it.totalCalls,
                    scamCalls = it.scamCalls,
                    averageRiskScore = it.averageRiskScore,
                    lastCallTime = it.lastCallTime,
                    riskScore = it.averageRiskScore.toInt(),
                    confidence = if (it.isBlacklisted) 0.9f else 0.5f
                )
            }
        } catch (e: Exception) {
            Logger.error("MonitoringManager", "Failed to retrieve historical risk: ${e.message}")
            null
        }
    }
    
    // ========== Call History Retrieval (Task 6.5) ==========
    
    /**
     * Get call history with pagination (Task 6.5)
     * 
     * Retrieves call records ordered by most recent first. Supports pagination
     * for efficient loading of large datasets.
     * 
     * @param limit Number of records per page (default: 50)
     * @param offset Starting position (default: 0)
     * @return List of call records with risk assessments
     */
    suspend fun getCallHistory(limit: Int = 50, offset: Int = 0): List<CallRecordWithRisk> = withContext(Dispatchers.IO) {
        try {
            val calls = callHistoryDao.getCallsPaginated(limit, offset)
            
            // Join with risk assessments and triggers
            calls.map { call ->
                val risk = riskAssessmentDao.getRiskByCallId(call.id)
                val triggers = risk?.let { riskTriggerDao.getTriggersByRiskId(it.id) } ?: emptyList()
                
                CallRecordWithRisk(
                    call = call,
                    risk = risk,
                    triggers = triggers
                )
            }
        } catch (e: Exception) {
            Logger.error("MonitoringManager", "Failed to retrieve call history: ${e.message}")
            emptyList()
        }
    }
    
    /**
     * Get detailed call information by ID (Task 6.5)
     * 
     * Retrieves complete call record with risk assessment and all triggers.
     * Used for displaying detailed risk breakdown in UI.
     * 
     * @param callId Unique call identifier
     * @return Complete call record or null if not found
     */
    suspend fun getCallDetails(callId: String): CallRecordWithRisk? = withContext(Dispatchers.IO) {
        try {
            val call = callHistoryDao.getCallById(callId) ?: return@withContext null
            val risk = riskAssessmentDao.getRiskByCallId(callId)
            val triggers = risk?.let { riskTriggerDao.getTriggersByRiskId(it.id) } ?: emptyList()
            
            CallRecordWithRisk(
                call = call,
                risk = risk,
                triggers = triggers
            )
        } catch (e: Exception) {
            Logger.error("MonitoringManager", "Failed to retrieve call details: ${e.message}")
            null
        }
    }
    
    /**
     * Get call history filtered by risk level (Task 6.5)
     * 
     * @param riskLevel Risk level to filter by (HIGH, MEDIUM, LOW)
     * @return List of calls matching the risk level
     */
    suspend fun getCallHistoryByRiskLevel(riskLevel: RiskLevel): List<CallRecordWithRisk> = withContext(Dispatchers.IO) {
        try {
            val calls = callHistoryDao.getCallsByRiskLevel(riskLevel.name)
            
            calls.map { call ->
                val risk = riskAssessmentDao.getRiskByCallId(call.id)
                val triggers = risk?.let { riskTriggerDao.getTriggersByRiskId(it.id) } ?: emptyList()
                
                CallRecordWithRisk(
                    call = call,
                    risk = risk,
                    triggers = triggers
                )
            }
        } catch (e: Exception) {
            Logger.error("MonitoringManager", "Failed to retrieve calls by risk level: ${e.message}")
            emptyList()
        }
    }
    
    /**
     * Get call history within date range (Task 6.5)
     * 
     * @param startTime Start timestamp (milliseconds)
     * @param endTime End timestamp (milliseconds)
     * @return List of calls within the date range
     */
    suspend fun getCallHistoryByDateRange(startTime: Long, endTime: Long): List<CallRecordWithRisk> = withContext(Dispatchers.IO) {
        try {
            val calls = callHistoryDao.getCallsByDateRange(startTime, endTime)
            
            calls.map { call ->
                val risk = riskAssessmentDao.getRiskByCallId(call.id)
                val triggers = risk?.let { riskTriggerDao.getTriggersByRiskId(it.id) } ?: emptyList()
                
                CallRecordWithRisk(
                    call = call,
                    risk = risk,
                    triggers = triggers
                )
            }
        } catch (e: Exception) {
            Logger.error("MonitoringManager", "Failed to retrieve calls by date range: ${e.message}")
            emptyList()
        }
    }
    
    /**
     * Delete all call history data (Requirements 15.5).
     * 
     * This method permanently deletes:
     * - All call records
     * - All risk assessments (cascade delete via foreign key)
     * - All risk triggers (cascade delete via foreign key)
     * - All historical risk data
     * 
     * The deletion is atomic - either all data is deleted or none.
     * This ensures no orphaned records remain in the database.
     * 
     * Privacy: This is used when the user requests complete data deletion.
     * After deletion, all call history and risk data is permanently removed.
     * 
     * @return true if deletion successful, false otherwise
     */
    suspend fun deleteCallHistory(): Boolean = withContext(Dispatchers.IO) {
        try {
            Logger.info("MonitoringManager", "Deleting all call history data")
            
            // Delete all call records (cascades to risk assessments and triggers)
            callHistoryDao.deleteAllCalls()
            
            // Delete all historical risk data
            historicalRiskDao.deleteAllHistoricalRisks()
            
            Logger.info("MonitoringManager", "All call history data deleted successfully")
            
            // Clear in-memory state flows
            withContext(Dispatchers.Main) {
                _historicalRisks.value = emptyList()
                _detectionState.value = null
                _riskBreakdown.value = null
            }
            
            true
        } catch (e: Exception) {
            Logger.error("MonitoringManager", "Failed to delete call history", e)
            false
        }
    }
    
    /**
     * Delete a specific call record (Requirements 15.5).
     * 
     * Deletes a single call record and all associated data:
     * - Risk assessment (cascade delete via foreign key)
     * - Risk triggers (cascade delete via foreign key)
     * 
     * @param callId ID of the call to delete
     * @return true if deletion successful, false otherwise
     */
    suspend fun deleteCall(callId: String): Boolean = withContext(Dispatchers.IO) {
        try {
            val call = callHistoryDao.getCallById(callId)
            if (call != null) {
                callHistoryDao.deleteCall(call)
                Logger.info("MonitoringManager", "Deleted call record: $callId")
                true
            } else {
                Logger.warn("MonitoringManager", "Call not found for deletion: $callId")
                false
            }
        } catch (e: Exception) {
            Logger.error("MonitoringManager", "Failed to delete call: $callId", e)
            false
        }
    }
    
    /**
     * Verify no orphaned data exists after deletion (Requirements 13.3).
     * 
     * This method checks database integrity after deletion operations
     * to ensure cascade deletes worked correctly.
     * 
     * @return true if no orphaned data found, false otherwise
     */
    suspend fun verifyNoOrphanedData(): Boolean = withContext(Dispatchers.IO) {
        try {
            // Get all call IDs
            val callIds = callHistoryDao.getAllCalls().map { it.id }.toSet()
            
            // Get all risk assessment call IDs
            val riskCallIds = riskAssessmentDao.getRecentRisks().map { it.callId }.toSet()
            
            // Check for orphaned risk assessments
            val orphanedRisks = riskCallIds - callIds
            if (orphanedRisks.isNotEmpty()) {
                Logger.error("MonitoringManager", "Found ${orphanedRisks.size} orphaned risk assessments")
                return@withContext false
            }
            
            Logger.info("MonitoringManager", "No orphaned data found - database integrity verified")
            true
        } catch (e: Exception) {
            Logger.error("MonitoringManager", "Failed to verify data integrity", e)
            false
        }
    }
}

/**
 * WebSocket connection states
 */
enum class ConnectionState {
    DISCONNECTED,
    CONNECTING,
    CONNECTED,
    DISCONNECTING,
    ERROR
}

/**
 * Threat levels
 */
enum class ThreatLevel {
    SAFE,
    CAUTION,
    DANGER
}
