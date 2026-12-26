package com.pedometer.nativeengine

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock

/**
 * Records device boot markers locally so the reconciliation engine can detect
 * cumulative TYPE_STEP_COUNTER resets after a reboot.
 *
 * Intentionally does NOT claim or attempt to force-start a foreground service
 * silently after boot under modern Android background start restrictions.
 * Tracking resumes cleanly when the app launches (or via an already permitted
 * user-initiated session).
 */
class BootCompletedReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    val action = intent?.action ?: return
    if (action == Intent.ACTION_BOOT_COMPLETED || action == Intent.ACTION_MY_PACKAGE_REPLACED) {
      val prefs = context.getSharedPreferences(StepSensorManager.PREFS_NAME, Context.MODE_PRIVATE)
      val nowWallMs = System.currentTimeMillis()
      val elapsedMs = SystemClock.elapsedRealtime()
      val estimatedBootWallMs = nowWallMs - elapsedMs
      val editor = prefs.edit()
      if (action == Intent.ACTION_BOOT_COMPLETED) {
        val currentBootCount = prefs.getLong(StepSensorManager.KEY_BOOT_GENERATION, 0L)
        editor.putLong(StepSensorManager.KEY_BOOT_GENERATION, currentBootCount + 1L)
        editor.putLong(StepSensorManager.KEY_LAST_BOOT_WALL_MS, estimatedBootWallMs)
        editor.putBoolean(StepSensorManager.KEY_REBOOT_DETECTED, true)
      }
      editor.putLong(StepSensorManager.KEY_LAST_SYSTEM_EVENT_MS, nowWallMs)
      editor.apply()
    }
  }
}
