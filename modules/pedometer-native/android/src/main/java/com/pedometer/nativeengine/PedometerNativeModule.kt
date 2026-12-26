package com.pedometer.nativeengine

import android.Manifest
import android.content.Intent
import android.os.Build
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Expo Modules API bridge for Android hardware step tracking.
 */
class PedometerNativeModule : Module(), StepSensorManager.Listener {
  companion object {
    const val EVENT_STEP_OBSERVATION = "onStepObservation"
    const val EVENT_LIFECYCLE_CHANGE = "onLifecycleChange"
    const val EVENT_SENSOR_ERROR = "onSensorError"
  }

  override fun definition() = ModuleDefinition {
    Name("PedometerNative")

    Events(
      EVENT_STEP_OBSERVATION,
      EVENT_LIFECYCLE_CHANGE,
      EVENT_SENSOR_ERROR
    )

    OnCreate {
      appContext.reactContext?.let { ctx ->
        StepSensorManager.initialize(ctx)
        StepSensorManager.setListener(this@PedometerNativeModule)
      }
    }

    OnDestroy {
      StepSensorManager.setListener(null)
    }

    OnActivityResult { _, _ -> }

    AsyncFunction("getCapabilities") {
      val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
      StepSensorManager.getCapabilities(ctx)
    }

    AsyncFunction("getPermissionStatus") {
      val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
      val activityGranted = StepSensorManager.hasActivityRecognitionPermission(ctx)
      val notifGranted = StepSensorManager.hasPostNotificationsPermission(ctx)
      val status = if (activityGranted) "granted" else "denied"
      mapOf(
        "status" to status,
        "activityRecognition" to status,
        "notifications" to if (notifGranted) "granted" else "denied",
        "canAskAgain" to (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !activityGranted)
      )
    }

    AsyncFunction("requestPermission") { promise: Promise ->
      val ctx = appContext.reactContext
      if (ctx == null) {
        promise.resolve(
          mapOf(
            "status" to "unavailable",
            "canAskAgain" to false,
            "reason" to "context_unavailable"
          )
        )
        return@AsyncFunction
      }
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || StepSensorManager.hasActivityRecognitionPermission(ctx)) {
        promise.resolve(
          mapOf(
            "status" to "granted",
            "activityRecognition" to "granted",
            "canAskAgain" to false
          )
        )
        return@AsyncFunction
      }

      val permissionsManager = appContext.permissions
      if (permissionsManager == null) {
        promise.resolve(
          mapOf(
            "status" to "unavailable",
            "canAskAgain" to false,
            "reason" to "permissions_manager_unavailable"
          )
        )
        return@AsyncFunction
      }

      permissionsManager.askForPermissions(
        { permissionsResponse ->
          val entry = permissionsResponse[Manifest.permission.ACTIVITY_RECOGNITION]
          val granted = entry?.status == expo.modules.interfaces.permissions.PermissionsStatus.GRANTED
          val canAskAgain = entry?.canAskAgain ?: false
          promise.resolve(
            mapOf(
              "status" to if (granted) "granted" else "denied",
              "activityRecognition" to if (granted) "granted" else "denied",
              "canAskAgain" to canAskAgain
            )
          )
        },
        Manifest.permission.ACTIVITY_RECOGNITION
      )
    }

    AsyncFunction("startTracking") { options: Map<String, Any?> ->
      val ctx = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
      val preferredSource = options["preferredSource"] as? String
      val sessionId = options["sessionId"] as? String
      val batchLatencyMs = (options["batchLatencyMs"] as? Number)?.toInt()
      val batchLatencyUs = batchLatencyMs?.let { it * 1000 }
      val useForegroundService = (options["useForegroundService"] as? Boolean) ?: false

      if (useForegroundService && StepSensorManager.hasActivityRecognitionPermission(ctx)) {
        val serviceIntent = Intent(ctx, StepTrackingForegroundService::class.java).apply {
          action = StepTrackingForegroundService.ACTION_START
          preferredSource?.let { putExtra(StepTrackingForegroundService.EXTRA_PREFERRED_SOURCE, it) }
          sessionId?.let { putExtra(StepTrackingForegroundService.EXTRA_SESSION_ID, it) }
          batchLatencyUs?.let { putExtra(StepTrackingForegroundService.EXTRA_BATCH_LATENCY_US, it) }
          (options["notificationTitle"] as? String)?.let {
            putExtra(StepTrackingForegroundService.EXTRA_NOTIFICATION_TITLE, it)
          }
          (options["notificationText"] as? String)?.let {
            putExtra(StepTrackingForegroundService.EXTRA_NOTIFICATION_TEXT, it)
          }
        }
        try {
          ContextCompat.startForegroundService(ctx, serviceIntent)
        } catch (_: Exception) {
          // Fallback to direct in-process registration if foreground service start is restricted
        }
      } else {
        // Ensure stale foreground service is stopped if disabled
        try {
          ctx.stopService(Intent(ctx, StepTrackingForegroundService::class.java))
        } catch (_: Exception) {
        }
      }

      StepSensorManager.startTracking(ctx, preferredSource, sessionId, batchLatencyUs)
    }

    AsyncFunction("stopTracking") {
      val ctx = appContext.reactContext
      if (ctx != null) {
        try {
          // stopService is safer than startService(ACTION_STOP) under Android 8+ background restrictions
          ctx.stopService(Intent(ctx, StepTrackingForegroundService::class.java))
        } catch (_: Exception) {
        }
      }
      StepSensorManager.stopTracking()
    }

    AsyncFunction("drainPendingObservations") {
      StepSensorManager.drainPendingObservations()
    }

    AsyncFunction("flushSensors") {
      StepSensorManager.flushSensors()
    }

    AsyncFunction("getLastReading") {
      StepSensorManager.getLastReading()
    }

    AsyncFunction("getTrackingState") {
      StepSensorManager.getTrackingState()
    }

    AsyncFunction("queryHistoricalSteps") { _: Double, _: Double ->
      mapOf(
        "supported" to false,
        "steps" to null,
        "reason" to "android_step_counter_no_interval_history"
      )
    }



  }

  override fun onObservation(payload: Map<String, Any?>) {
    sendEvent(EVENT_STEP_OBSERVATION, payload)
  }

  override fun onLifecycleChange(payload: Map<String, Any?>) {
    sendEvent(EVENT_LIFECYCLE_CHANGE, payload)
  }

  override fun onSensorError(payload: Map<String, Any?>) {
    sendEvent(EVENT_SENSOR_ERROR, payload)
  }

}
