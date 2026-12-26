# Platform Capabilities & Limitations

| Capability | Android | iOS |
|---|---|---|
| Hardware step source | `Sensor.TYPE_STEP_COUNTER` (primary), `TYPE_STEP_DETECTOR` (secondary) | Core Motion `CMPedometer` |
| Historical interval query | **No** — cumulative since last device boot only | **Yes** — up to ~7 days via `queryPedometerData` |
| Runtime permission | `ACTIVITY_RECOGNITION` (API 29+); `POST_NOTIFICATIONS` (API 33+) only for optional FGS notification | Motion & Fitness (`NSMotionUsageDescription`) |
| Background execution | Health foreground service (`FOREGROUND_SERVICE_HEALTH`, API 34+) with persistent notification; stops on force-stop | OS suspends JS; relies on historical Core Motion query upon foreground return |
| Sensor batching | Supported when sensor reports `fifoMaxEventCount > 0` | Managed internally by Core Motion coprocessor |
| Wake locks required | None | None |
| Fallback if hardware missing | Baseline accelerometer (`expo-sensors`) | Baseline accelerometer (`expo-sensors`) |
| Compilation verified on host | See `PROGRESS.md` | **No** — Xcode is not installed on the Phase 1 authoring host |

## Important Caveats

1. **Android OEM Restrictions:** Aggressive vendor battery managers (Xiaomi, Huawei, Samsung, OnePlus, Oppo) may kill foreground services or delay sensor delivery unless users adjust app battery settings. We do not request unrestricted battery exemptions automatically in Phase 1.
2. **Android Force-Stop:** If the user force-stops the app in Android Settings, no service or broadcast receiver runs until the user reopens the app.
3. **Android Multi-Day Unobserved Gaps:** Because `TYPE_STEP_COUNTER` only exposes a cumulative total since boot without per-day buckets, opening the app after multiple missed days re-baselines safely and records `unattributed_day_boundary_gap` rather than falsely assigning multi-day steps to today.
4. **iOS Historical Window:** Apple Core Motion retains roughly 7 days of historical pedometer data. Queries spanning further back are clamped and marked `clamped: true`.
5. **Expo Go:** Custom native modules (`modules/pedometer-native`) are unavailable in Expo Go. Use a development build or Android preview APK.
6. **Device Availability:** Not all budget Android devices include `TYPE_STEP_COUNTER`; the app exposes unavailability explicitly and falls back to the baseline accelerometer only when needed.

## Android Native Lifecycle Behavior (Audited in Phase 1.5)

| Scenario | Actual Behavior | Durable Retention |
|---|---|---|
| Screen locked (app open or FGS) | Sensor remains registered; hardware counter continues accumulating. | Yes — hardware counter + bounded native pending buffer if JS listener detaches. |
| App in background | JS listener usually remains attached briefly, then may suspend. | Yes — bounded native pending buffer (`SharedPreferences`) drained on foreground return. |
| RN runtime destroyed while FGS runs | `PedometerNativeModule.OnDestroy` sets `listenerRef = null`; FGS keeps `StepSensorManager` active. | **Fixed in Phase 1.5:** pending observations buffer durably in `SharedPreferences` (latest cumulative per boot for `TYPE_STEP_COUNTER`, ring buffer of 200 events for `TYPE_STEP_DETECTOR`) and drain idempotently on reopen. |
| App process killed by OS | No JS or in-process service runs. | `TYPE_STEP_COUNTER` retains cumulative count in sensor hub until reboot; `TYPE_STEP_DETECTOR` events during process death are lost. |
| Swiped from Recents | Stops Activity; FGS may continue or be killed depending on OEM. | Same as process kill / detached RN runtime above. |
| Device reboot | `BootCompletedReceiver` increments `boot_generation` and marks `reboot_detected`. | Prior daily totals in SQLite preserved; reconciler re-baselines cleanly. Steps taken after boot before app launch cannot be attributed across reboot without OS history. |
| User force-stop | Android halts app, service, and receivers until user relaunches. | Prior daily totals preserved; no tracking while force-stopped. |
| Permission revoked while backgrounded | `handleAppForeground()` re-checks permission status and stops tracking cleanly. | Transitions to `permission_denied`; prior daily totals preserved. |
