package com.pedometer.nativeengine

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

/**
 * Android 14+ compliant foreground service of type "health" for continuous
 * hardware step tracking when explicitly enabled.
 *
 * Requirements satisfied:
 * - Declares FOREGROUND_SERVICE_HEALTH and android:foregroundServiceType="health".
 * - Verifies ACTIVITY_RECOGNITION runtime permission before calling startForeground().
 * - Displays a low-priority persistent notification without waking or vibrating.
 * - Acquires no wake locks.
 * - Does not claim tracking survives user force-stop.
 */
class StepTrackingForegroundService : Service() {

  companion object {
    const val CHANNEL_ID = "pedometer_step_tracking"
    const val NOTIFICATION_ID = 41021
    const val ACTION_START = "com.pedometer.nativeengine.ACTION_START"
    const val ACTION_STOP = "com.pedometer.nativeengine.ACTION_STOP"
    const val EXTRA_PREFERRED_SOURCE = "preferred_source"
    const val EXTRA_SESSION_ID = "session_id"
    const val EXTRA_BATCH_LATENCY_US = "batch_latency_us"
    const val EXTRA_NOTIFICATION_TITLE = "notification_title"
    const val EXTRA_NOTIFICATION_TEXT = "notification_text"
  }

  override fun onCreate() {
    super.onCreate()
    createNotificationChannel()
    StepSensorManager.initialize(applicationContext)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action ?: ACTION_START
    if (action == ACTION_STOP) {
      StepSensorManager.setForegroundServiceRunning(false)
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf()
      return START_NOT_STICKY
    }

    if (!StepSensorManager.hasActivityRecognitionPermission(applicationContext)) {
      StepSensorManager.setForegroundServiceRunning(false)
      stopSelf()
      return START_NOT_STICKY
    }

    val title = intent?.getStringExtra(EXTRA_NOTIFICATION_TITLE) ?: "Pedometer is active"
    val text = intent?.getStringExtra(EXTRA_NOTIFICATION_TEXT) ?: "Tracking daily steps on your device"
    val notification = buildNotification(title, text)

    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        startForeground(
          NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_HEALTH
        )
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
      StepSensorManager.setForegroundServiceRunning(true)
    } catch (_: SecurityException) {
      StepSensorManager.setForegroundServiceRunning(false)
      stopSelf()
      return START_NOT_STICKY
    } catch (_: IllegalStateException) {
      // Android 12+ background foreground service start restriction
      StepSensorManager.setForegroundServiceRunning(false)
      stopSelf()
      return START_NOT_STICKY
    }

    val preferredSource = intent?.getStringExtra(EXTRA_PREFERRED_SOURCE)
    val sessionId = intent?.getStringExtra(EXTRA_SESSION_ID)
    val batchLatencyUs = if (intent != null && intent.hasExtra(EXTRA_BATCH_LATENCY_US)) {
      intent.getIntExtra(EXTRA_BATCH_LATENCY_US, -1).takeIf { it >= 0 }
    } else {
      null
    }

    StepSensorManager.startTracking(
      applicationContext,
      preferredSource,
      sessionId,
      batchLatencyUs
    )

    return START_STICKY
  }

  override fun onDestroy() {
    StepSensorManager.setForegroundServiceRunning(false)
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun createNotificationChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val channel = NotificationChannel(
        CHANNEL_ID,
        "Step Tracking",
        NotificationManager.IMPORTANCE_LOW
      ).apply {
        description = "Shows when on-device step tracking is running."
        setShowBadge(false)
        enableLights(false)
        enableVibration(false)
      }
      manager.createNotificationChannel(channel)
    }
  }

  private fun buildNotification(title: String, text: String): Notification {
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
    val pendingIntentFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    } else {
      PendingIntent.FLAG_UPDATE_CURRENT
    }
    val contentIntent = launchIntent?.let {
      PendingIntent.getActivity(this, 0, it, pendingIntentFlags)
    }

    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setContentTitle(title)
      .setContentText(text)
      .setSmallIcon(android.R.drawable.ic_menu_directions)
      .setOngoing(true)
      .setSilent(true)
      .setOnlyAlertOnce(true)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setContentIntent(contentIntent)
      .build()
  }
}
