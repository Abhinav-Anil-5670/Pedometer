package com.pedometer.nativeengine

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import android.os.SystemClock
import androidx.core.content.ContextCompat

/**
 * Thread-safe manager for Android hardware step sensors.
 *
 * Design rules:
 * 1. Single authoritative counting source at any time:
 *    - Primary: Sensor.TYPE_STEP_COUNTER (cumulative since last device boot)
 *    - Secondary: Sensor.TYPE_STEP_DETECTOR (per-step event trigger; only used
 *      as counting source when step counter is unavailable or explicitly chosen)
 *    Never adds step counter and step detector values together.
 * 2. Prevents duplicate SensorEventListener registration.
 * 3. Uses monotonic sensor timestamps (event.timestamp, nanoseconds since boot)
 *    and elapsedRealtime() for boot discontinuity detection.
 * 4. Avoids wake locks and raw accelerometer sampling when hardware counting is active.
 */
object StepSensorManager : SensorEventListener {
  const val PREFS_NAME = "pedometer_native_prefs"
  const val KEY_BOOT_GENERATION = "boot_generation"
  const val KEY_LAST_BOOT_WALL_MS = "last_boot_wall_ms"
  const val KEY_REBOOT_DETECTED = "reboot_detected"
  const val KEY_LAST_SYSTEM_EVENT_MS = "last_system_event_ms"
  const val KEY_LAST_ELAPSED_REALTIME_MS = "last_elapsed_realtime_ms"
  const val KEY_DETECTOR_SEQUENCE = "detector_sequence"
  const val KEY_PENDING_OBSERVATIONS = "pending_observations_json"

  const val SOURCE_STEP_COUNTER = "android_step_counter"
  const val SOURCE_STEP_DETECTOR = "android_step_detector"
  const val SOURCE_NONE = "none"

  private const val DEFAULT_BATCH_LATENCY_US = 5_000_000 // 5 seconds
  private const val MAX_PENDING_OBSERVATIONS = 200
  private const val LAST_ELAPSED_PERSIST_INTERVAL_MS = 10_000L

  interface Listener {
    fun onObservation(payload: Map<String, Any?>)
    fun onLifecycleChange(payload: Map<String, Any?>)
    fun onSensorError(payload: Map<String, Any?>)
  }

  private val lock = Any()
  private var sensorManager: SensorManager? = null
  private var activeSensor: Sensor? = null
  private var activeSource: String = SOURCE_NONE
  private var isRegistered: Boolean = false
  private var foregroundServiceRunning: Boolean = false
  private var lifecycleState: String = "idle"
  private var lastError: String? = null
  private var lastReading: Map<String, Any?>? = null
  private var currentSessionId: String? = null
  private var maxReportLatencyUs: Int = 0
  private var listenerRef: Listener? = null
  private var appContext: Context? = null
  private var rebootDetectedSinceLastStart: Boolean = false
  private var detectorSequence: Long = 0L
  private var lastElapsedPersistedAtMs: Long = 0L
  private val pendingObservations = ArrayDeque<Map<String, Any?>>()

  fun initialize(context: Context) {
    synchronized(lock) {
      if (appContext == null) {
        appContext = context.applicationContext
      }
      if (sensorManager == null) {
        sensorManager = appContext?.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
      }
      loadPersistedStateLocked(appContext!!)
      evaluateBootStateLocked(appContext!!)
    }
  }

  fun setListener(listener: Listener?) {
    synchronized(lock) {
      listenerRef = listener
    }
  }

  fun setForegroundServiceRunning(running: Boolean) {
    val payload: Map<String, Any?>
    val target: Listener?
    synchronized(lock) {
      foregroundServiceRunning = running
      target = listenerRef
      payload = mapOf(
        "state" to lifecycleState,
        "source" to activeSource,
        "active" to isRegistered,
        "foregroundServiceRunning" to foregroundServiceRunning,
        "timestampMs" to System.currentTimeMillis()
      )
    }
    target?.onLifecycleChange(payload)
  }

  fun hasActivityRecognitionPermission(context: Context): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.ACTIVITY_RECOGNITION
      ) == PackageManager.PERMISSION_GRANTED
    } else {
      true
    }
  }

  fun hasPostNotificationsPermission(context: Context): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.POST_NOTIFICATIONS
      ) == PackageManager.PERMISSION_GRANTED
    } else {
      true
    }
  }

  fun getCapabilities(context: Context): Map<String, Any?> {
    initialize(context)
    val sm = synchronized(lock) { sensorManager }
    val stepCounter = sm?.getDefaultSensor(Sensor.TYPE_STEP_COUNTER)
    val stepDetector = sm?.getDefaultSensor(Sensor.TYPE_STEP_DETECTOR)
    val accelerometer = sm?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
    val gyroscope = sm?.getDefaultSensor(Sensor.TYPE_GYROSCOPE)

    val activityPerm = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      "granted"
    } else if (hasActivityRecognitionPermission(context)) {
      "granted"
    } else {
      "denied"
    }

    val notifPerm = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
      "granted"
    } else if (hasPostNotificationsPermission(context)) {
      "granted"
    } else {
      "denied"
    }

    val limitations = mutableListOf<String>()
    if (stepCounter == null && stepDetector == null) {
      limitations.add("No hardware step counter or step detector sensor reported by this device. Accelerometer fallback is required.")
    } else if (stepCounter == null) {
      limitations.add("TYPE_STEP_COUNTER is unavailable; falling back to TYPE_STEP_DETECTOR, which does not accumulate steps while the listener is unregistered.")
    }
    limitations.add("Android SensorManager TYPE_STEP_COUNTER provides cumulative steps since last device boot without per-interval historical storage.")
    limitations.add("Tracking cannot continue after a user force-stops the app until the app is opened again.")
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      limitations.add("Android 14+ requires a foreground service of type 'health' with ACTIVITY_RECOGNITION granted for continuous background sensor delivery.")
    }
    if (stepCounter != null && stepCounter.fifoMaxEventCount == 0) {
      limitations.add("Hardware FIFO batching is not supported by this device's step counter sensor.")
    }

    val counterMeta = stepCounter?.let {
      mapOf(
        "name" to it.name,
        "vendor" to it.vendor,
        "version" to it.version,
        "fifoMaxEventCount" to it.fifoMaxEventCount,
        "fifoReservedEventCount" to it.fifoReservedEventCount,
        "maxDelayUs" to it.maxDelay,
        "minDelayUs" to it.minDelay,
        "powerMa" to it.power.toDouble(),
        "resolution" to it.resolution.toDouble()
      )
    }

    return mapOf(
      "linked" to true,
      "platform" to "android",
      "osVersion" to Build.VERSION.RELEASE,
      "apiLevel" to Build.VERSION.SDK_INT,
      "manufacturer" to Build.MANUFACTURER,
      "model" to Build.MODEL,
      "stepCounterAvailable" to (stepCounter != null),
      "stepDetectorAvailable" to (stepDetector != null),
      "accelerometerAvailable" to (accelerometer != null),
      "gyroscopeAvailable" to (gyroscope != null),
      "stepCounterSensor" to counterMeta,
      "historicalQuerySupported" to false,
      "foregroundServiceSupported" to true,
      "permissionStatus" to activityPerm,
      "notificationPermissionStatus" to notifPerm,
      "bootGeneration" to getBootGeneration(context),
      "rebootDetected" to rebootDetectedSinceLastStart,
      "limitations" to limitations
    )
  }

  fun startTracking(
    context: Context,
    preferredSource: String?,
    sessionId: String?,
    requestedBatchLatencyUs: Int?
  ): Map<String, Any?> {
    initialize(context)
    if (!hasActivityRecognitionPermission(context)) {
      val errorPayload = mapOf(
        "code" to "permission_denied",
        "message" to "ACTIVITY_RECOGNITION permission is required for Android hardware step sensors.",
        "source" to SOURCE_NONE,
        "timestampMs" to System.currentTimeMillis()
      )
      var target: Listener?
      synchronized(lock) {
        lastError = "ACTIVITY_RECOGNITION permission denied"
        lifecycleState = "permission_denied"
        target = listenerRef
      }
      target?.onSensorError(errorPayload)
      return mapOf(
        "started" to false,
        "reason" to "permission_denied",
        "source" to SOURCE_NONE
      )
    }

    val sm = synchronized(lock) { sensorManager }
      ?: return mapOf(
        "started" to false,
        "reason" to "sensor_manager_unavailable",
        "source" to SOURCE_NONE
      )

    val stepCounter = sm.getDefaultSensor(Sensor.TYPE_STEP_COUNTER)
    val stepDetector = sm.getDefaultSensor(Sensor.TYPE_STEP_DETECTOR)

    val selectedSource: String
    val selectedSensor: Sensor?
    when (preferredSource) {
      SOURCE_STEP_DETECTOR -> {
        selectedSensor = stepDetector
        selectedSource = if (stepDetector != null) SOURCE_STEP_DETECTOR else SOURCE_NONE
      }
      SOURCE_STEP_COUNTER -> {
        selectedSensor = stepCounter
        selectedSource = if (stepCounter != null) SOURCE_STEP_COUNTER else SOURCE_NONE
      }
      else -> {
        // Automatic single-source selection: prefer cumulative hardware step counter
        if (stepCounter != null) {
          selectedSensor = stepCounter
          selectedSource = SOURCE_STEP_COUNTER
        } else if (stepDetector != null) {
          selectedSensor = stepDetector
          selectedSource = SOURCE_STEP_DETECTOR
        } else {
          selectedSensor = null
          selectedSource = SOURCE_NONE
        }
      }
    }

    if (selectedSensor == null) {
      synchronized(lock) {
        lifecycleState = "unavailable"
        lastError = "Requested hardware step sensor is unavailable on this device."
      }
      return mapOf(
        "started" to false,
        "reason" to "sensor_unavailable",
        "source" to SOURCE_NONE
      )
    }

    val latency = when {
      requestedBatchLatencyUs != null && requestedBatchLatencyUs >= 0 -> requestedBatchLatencyUs
      selectedSource == SOURCE_STEP_COUNTER -> DEFAULT_BATCH_LATENCY_US
      else -> 0
    }

    val target: Listener?
    val lifecyclePayload: Map<String, Any?>
    synchronized(lock) {
      // Duplicate listener guard: if already tracking the same source, update metadata only.
      if (isRegistered && activeSource == selectedSource && activeSensor?.type == selectedSensor.type) {
        if (sessionId != null) currentSessionId = sessionId
        return mapOf(
          "started" to true,
          "alreadyRunning" to true,
          "source" to activeSource,
          "batchLatencyUs" to maxReportLatencyUs,
          "bootGeneration" to getBootGeneration(context),
          "rebootDetected" to rebootDetectedSinceLastStart
        )
      }

      // Cleanly unregister any previous source before switching (prevents double counting).
      if (isRegistered) {
        try {
          sm.unregisterListener(this)
        } catch (_: Exception) {
        }
        isRegistered = false
      }

      val registered = try {
        sm.registerListener(
          this,
          selectedSensor,
          SensorManager.SENSOR_DELAY_NORMAL,
          latency
        )
      } catch (ex: SecurityException) {
        lastError = ex.message ?: "SecurityException while registering step sensor"
        lifecycleState = "permission_revoked"
        false
      } catch (ex: Exception) {
        lastError = ex.message ?: "Failed to register step sensor"
        lifecycleState = "error"
        false
      }

      if (!registered) {
        target = listenerRef
        val err = mapOf(
          "code" to "registration_failed",
          "message" to (lastError ?: "SensorManager.registerListener returned false"),
          "source" to selectedSource,
          "timestampMs" to System.currentTimeMillis()
        )
        target?.onSensorError(err)
        return mapOf(
          "started" to false,
          "reason" to "registration_failed",
          "source" to selectedSource
        )
      }

      activeSensor = selectedSensor
      activeSource = selectedSource
      isRegistered = true
      lifecycleState = "tracking"
      lastError = null
      currentSessionId = sessionId
      maxReportLatencyUs = latency
      target = listenerRef
      lifecyclePayload = mapOf(
        "state" to lifecycleState,
        "source" to activeSource,
        "active" to true,
        "foregroundServiceRunning" to foregroundServiceRunning,
        "batchLatencyUs" to maxReportLatencyUs,
        "timestampMs" to System.currentTimeMillis()
      )
    }

    target?.onLifecycleChange(lifecyclePayload)

    // Clear the one-shot reboot flag only after exposing it in the start response.
    val rebootFlag = synchronized(lock) {
      val v = rebootDetectedSinceLastStart
      rebootDetectedSinceLastStart = false
      v
    }
    if (rebootFlag) {
      context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putBoolean(KEY_REBOOT_DETECTED, false)
        .apply()
    }

    return mapOf(
      "started" to true,
      "alreadyRunning" to false,
      "source" to selectedSource,
      "batchLatencyUs" to latency,
      "bootGeneration" to getBootGeneration(context),
      "rebootDetected" to rebootFlag
    )
  }

  fun stopTracking(): Map<String, Any?> {
    val target: Listener?
    val lifecyclePayload: Map<String, Any?>
    synchronized(lock) {
      if (isRegistered) {
        try {
          sensorManager?.unregisterListener(this)
        } catch (_: Exception) {
        }
      }
      isRegistered = false
      activeSensor = null
      activeSource = SOURCE_NONE
      lifecycleState = "stopped"
      target = listenerRef
      lifecyclePayload = mapOf(
        "state" to lifecycleState,
        "source" to activeSource,
        "active" to false,
        "foregroundServiceRunning" to foregroundServiceRunning,
        "timestampMs" to System.currentTimeMillis()
      )
    }
    target?.onLifecycleChange(lifecyclePayload)
    return mapOf("stopped" to true)
  }

  fun flushSensors(): Map<String, Any?> {
    val flushed = synchronized(lock) {
      if (!isRegistered || sensorManager == null) {
        false
      } else {
        try {
          sensorManager?.flush(this) ?: false
        } catch (_: Exception) {
          false
        }
      }
    }
    return mapOf("flushed" to flushed)
  }

  fun getLastReading(): Map<String, Any?>? {
    synchronized(lock) {
      return lastReading
    }
  }

  fun drainPendingObservations(): List<Map<String, Any?>> {
    synchronized(lock) {
      if (pendingObservations.isEmpty()) return emptyList()
      val drained = pendingObservations.toList()
      pendingObservations.clear()
      appContext?.let { persistPendingObservationsLocked(it) }
      return drained
    }
  }

  fun getPendingObservationCount(): Int {
    synchronized(lock) {
      return pendingObservations.size
    }
  }

  fun getTrackingState(): Map<String, Any?> {
    synchronized(lock) {
      val ctx = appContext
      return mapOf(
        "active" to isRegistered,
        "source" to activeSource,
        "lifecycleState" to lifecycleState,
        "foregroundServiceRunning" to foregroundServiceRunning,
        "batchLatencyUs" to maxReportLatencyUs,
        "sessionId" to currentSessionId,
        "bootGeneration" to (ctx?.let { getBootGeneration(it) } ?: 0L),
        "elapsedRealtimeMs" to SystemClock.elapsedRealtime(),
        "pendingObservationCount" to pendingObservations.size,
        "lastError" to lastError
      )
    }
  }

  override fun onSensorChanged(event: SensorEvent?) {
    if (event == null || event.values.isEmpty()) return

    val nowWallMs = System.currentTimeMillis()
    val sensorTimestampNs = event.timestamp
    val sensorTimestampMs = sensorTimestampNs / 1_000_000L
    val elapsedRealtimeMs = SystemClock.elapsedRealtime()
    val accuracy = event.accuracy

    val target: Listener?
    val payload: Map<String, Any?>
    synchronized(lock) {
      val ctx = appContext
      val bootGen = if (ctx != null) getBootGeneration(ctx) else 0L
      val estimatedBootWallMs = nowWallMs - elapsedRealtimeMs

      when (event.sensor.type) {
        Sensor.TYPE_STEP_COUNTER -> {
          val rawCumulative = event.values[0].toDouble()
          if (!rawCumulative.isFinite() || rawCumulative < 0.0) {
            return
          }
          val cumulativeValue = rawCumulative.toLong()
          payload = mapOf(
            "providerId" to SOURCE_STEP_COUNTER,
            "sourceClassification" to "hardware_cumulative",
            "cumulativeValue" to cumulativeValue,
            "stepDelta" to null,
            "sensorTimestampNs" to sensorTimestampNs,
            "sensorTimestampMs" to sensorTimestampMs,
            "wallClockMs" to nowWallMs,
            "elapsedRealtimeMs" to elapsedRealtimeMs,
            "bootGeneration" to bootGen,
            "estimatedBootWallMs" to estimatedBootWallMs,
            "accuracy" to accuracy,
            "sessionId" to currentSessionId
          )
          lastReading = payload
        }
        Sensor.TYPE_STEP_DETECTOR -> {
          val stepValue = event.values[0].toDouble()
          if (!stepValue.isFinite() || stepValue <= 0.0) {
            return
          }
          detectorSequence += 1L
          ctx?.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            ?.edit()
            ?.putLong(KEY_DETECTOR_SEQUENCE, detectorSequence)
            ?.apply()
          payload = mapOf(
            "providerId" to SOURCE_STEP_DETECTOR,
            "sourceClassification" to "hardware_event",
            "cumulativeValue" to null,
            "stepDelta" to 1,
            "sequence" to detectorSequence,
            "sensorTimestampNs" to sensorTimestampNs,
            "sensorTimestampMs" to sensorTimestampMs,
            "wallClockMs" to nowWallMs,
            "elapsedRealtimeMs" to elapsedRealtimeMs,
            "bootGeneration" to bootGen,
            "estimatedBootWallMs" to estimatedBootWallMs,
            "accuracy" to accuracy,
            "sessionId" to currentSessionId
          )
          lastReading = payload
        }
        else -> return
      }
      target = listenerRef
      if (ctx != null && (elapsedRealtimeMs - lastElapsedPersistedAtMs >= LAST_ELAPSED_PERSIST_INTERVAL_MS || target == null)) {
        lastElapsedPersistedAtMs = elapsedRealtimeMs
        ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
          .edit()
          .putLong(KEY_LAST_ELAPSED_REALTIME_MS, elapsedRealtimeMs)
          .apply()
      }
      if (target == null) {
        // React Native runtime is detached (e.g. backgrounded/destroyed while FGS runs).
        // Buffer bounded observations durably so JS can drain and reconcile them on resume.
        enqueuePendingObservationLocked(payload)
        ctx?.let { persistPendingObservationsLocked(it) }
      }
    }

    target?.onObservation(payload)
  }

  override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {
    // Hardware step counters rarely emit meaningful accuracy changes;
    // record nothing noisy in production logs.
  }

  private fun loadPersistedStateLocked(context: Context) {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    if (detectorSequence == 0L) {
      detectorSequence = prefs.getLong(KEY_DETECTOR_SEQUENCE, 0L)
    }
    if (pendingObservations.isEmpty()) {
      val raw = prefs.getString(KEY_PENDING_OBSERVATIONS, null)
      if (!raw.isNullOrEmpty()) {
        try {
          val arr = org.json.JSONArray(raw)
          for (i in 0 until arr.length()) {
            val obj = arr.getJSONObject(i)
            val map = mutableMapOf<String, Any?>()
            val keys = obj.keys()
            while (keys.hasNext()) {
              val k = keys.next()
              map[k] = if (obj.isNull(k)) null else obj.get(k)
            }
            pendingObservations.addLast(map)
          }
        } catch (_: Exception) {
          // Corrupt buffer should never crash sensor tracking
        }
      }
    }
  }

  private fun enqueuePendingObservationLocked(payload: Map<String, Any?>) {
    val source = payload["providerId"] as? String
    if (source == SOURCE_STEP_COUNTER && pendingObservations.isNotEmpty()) {
      // Keep the earliest baseline plus latest cumulative reading per boot session
      // to stay bounded while preserving cross-interval delta without losing steps.
      val last = pendingObservations.last()
      if (last["providerId"] == SOURCE_STEP_COUNTER && last["bootGeneration"] == payload["bootGeneration"]) {
        pendingObservations.removeLast()
        pendingObservations.addLast(payload)
        return
      }
    }
    if (pendingObservations.size >= MAX_PENDING_OBSERVATIONS) {
      pendingObservations.removeFirst()
    }
    pendingObservations.addLast(payload)
  }

  private fun persistPendingObservationsLocked(context: Context) {
    try {
      val arr = org.json.JSONArray()
      for (item in pendingObservations) {
        val obj = org.json.JSONObject()
        for ((k, v) in item) {
          if (v == null) obj.put(k, org.json.JSONObject.NULL) else obj.put(k, v)
        }
        arr.put(obj)
      }
      context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putString(KEY_PENDING_OBSERVATIONS, arr.toString())
        .apply()
    } catch (_: Exception) {
    }
  }

  private fun evaluateBootStateLocked(context: Context) {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val nowWallMs = System.currentTimeMillis()
    val elapsedMs = SystemClock.elapsedRealtime()
    val estimatedBootWallMs = nowWallMs - elapsedMs
    val storedElapsedMs = prefs.getLong(KEY_LAST_ELAPSED_REALTIME_MS, -1L)
    val storedRebootFlag = prefs.getBoolean(KEY_REBOOT_DETECTED, false)

    // Rely strictly on monotonic elapsedRealtime() regression or ACTION_BOOT_COMPLETED.
    // Do NOT bump bootGeneration purely from wall-clock jumps (manual time change / NTP).
    if (storedElapsedMs < 0L) {
      prefs.edit()
        .putLong(KEY_LAST_BOOT_WALL_MS, estimatedBootWallMs)
        .putLong(KEY_LAST_ELAPSED_REALTIME_MS, elapsedMs)
        .putLong(KEY_BOOT_GENERATION, 1L)
        .putBoolean(KEY_REBOOT_DETECTED, false)
        .apply()
      rebootDetectedSinceLastStart = false
    } else if (storedRebootFlag || elapsedMs + 5000L < storedElapsedMs) {
      val nextGen = prefs.getLong(KEY_BOOT_GENERATION, 1L) + if (storedRebootFlag) 0L else 1L
      prefs.edit()
        .putLong(KEY_LAST_BOOT_WALL_MS, estimatedBootWallMs)
        .putLong(KEY_LAST_ELAPSED_REALTIME_MS, elapsedMs)
        .putLong(KEY_BOOT_GENERATION, nextGen)
        .apply()
      rebootDetectedSinceLastStart = true
    } else {
      prefs.edit()
        .putLong(KEY_LAST_ELAPSED_REALTIME_MS, elapsedMs)
        .apply()
    }
  }

  private fun getBootGeneration(context: Context): Long {
    return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .getLong(KEY_BOOT_GENERATION, 1L)
  }
}
