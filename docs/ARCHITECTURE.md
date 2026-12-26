# Architecture

## High-Level Data Flow

```text
Native / Fallback Sensor
  ├── Android: SensorManager (TYPE_STEP_COUNTER | TYPE_STEP_DETECTOR)
  ├── iOS: Core Motion (CMPedometer live + historical)
  └── Fallback: expo-sensors Accelerometer (only when no hardware source)
            │
            ▼
Normalized Provider Adapter (nativeProvider.js / accelerometerFallback.js)
            │
            ▼
Raw Activity Observation (src/engine/events/activityEvent.js)
            │
            ▼
Tracking Engine Sequential Queue (src/engine/tracking/trackingEngine.js)
  ├── Reads persisted provider checkpoint
  ├── Calls pure deterministic reconcileObservation()
  ├── Computes daily metric snapshots (preserving historical metadata)
  └── Executes atomic SQLite transaction (activityRepository.js):
        ├── INSERT activity_ledger (UNIQUE event_id idempotency)
        ├── UPSERT sensor_checkpoints
        ├── UPSERT daily_activity
        └── UPSERT hourly_activity
            │
            ├──▶ workoutEventBus (read-only extension point for Phase 4)
            ▼
Throttled Snapshot → Zustand (useActivityStore) → React Native UI
```

## Layer Separation

1. **Presentation (`app/`, `src/components/`, `src/theme/`):** Minimalist screens backed purely by Zustand state and persisted repository reads.
2. **Application State (`src/stores/`):** `useAppStore` (preferences, theme, onboarding, DB bootstrap error) and `useActivityStore` (daily total, hourly buckets, engine status). Raw accelerometer samples never enter React state.
3. **Feature Services (`src/features/`):** Domain helpers for activity, history, settings validation, and the future `workoutEventBus`.
4. **Engine (`src/engine/`):** Capabilities, normalized events, native/fallback sensor adapters, deterministic step reconciliation, metric estimation, diagnostics logger, permission service, and orchestrator.
5. **Persistence (`src/database/`, `src/repositories/`):** Versioned SQLite migrations and parameterized repository transactions.
6. **Native Module (`modules/pedometer-native/`):** Expo Modules API bridge containing Kotlin (Android) and Swift (iOS) code behind one normalized JavaScript contract.

## Key Engineering Guarantees

- **Single Authoritative Source:** `trackingEngine.js` selects exactly one counting source (`android_step_counter`, `android_step_detector`, `ios_cm_pedometer`, or `accelerometer_fallback`).
- **Serialized Writes:** Observation ingestion executes through a single sequential promise queue (`writeQueue`) so concurrent bursts cannot race checkpoint reads.
- **Throttled UI Updates:** Non-step state updates coalesce through a 150 ms timer; raw sensor samples stay outside React render loops.
- **Future Workout Isolation:** `workoutEventBus.emitAcceptedActivity()` notifies subscribers *after* daily reconciliation commits, so future workouts never double-count or mutate daily totals.
