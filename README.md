# Pedometer

An offline-first daily step tracking mobile application built with **React Native (JavaScript)**, **Expo SDK 58**, and custom **Android (Kotlin)** / **iOS (Swift)** native motion modules — paired with an isolated **Python DSP research laboratory** for experimenting with adaptive step detection and motion classification.

> **Important status note:** This repository contains **implemented production tracking** (hardware step counter + deterministic reconciliation + local SQLite storage) alongside **experimental Python DSP research algorithms**. None of the experimental Python algorithms are integrated into the mobile app yet, and this application is **not** a medical device or medical-grade activity tracker.

---

## Features

### Implemented in the Mobile Application
- **Offline-first privacy:** All activity totals, checkpoints, and preferences stay locally on device in SQLite. No cloud backend, no analytics, no advertising SDKs, and no location tracking.
- **Native hardware sensor integration (`modules/pedometer-native`):**
  - **Android:** `SensorManager` wrapping `TYPE_STEP_COUNTER` (primary) and `TYPE_STEP_DETECTOR` (secondary fallback), Android 14+ compliant `health` foreground service declaration, `BootCompletedReceiver` boot-generation marker, and bounded pending-observation recovery.
  - **iOS:** Core Motion `CMPedometer` live updates and day-split historical backfill (note: Swift code has not yet been compiled on an Xcode host).
- **Single-source deterministic reconciliation:** Prevents double counting across duplicates, cumulative resets, device reboots, and local day/DST boundaries.
- **Baseline accelerometer fallback:** Pure-JS orientation-independent detector used only when no reliable hardware step counter is available.
- **Local SQLite persistence:** Versioned, non-destructive migrations with atomic checkpoint + ledger transactions.
- **Core UI:** Onboarding, Today Dashboard (goal ring, hourly chart, distance/energy/duration estimates), Activity History, Workouts placeholder, and Settings (goal, height/weight/step length, Metric/Imperial, System/Light/Dark theme).

### Experimental Research (`research/`)
Isolated Python laboratory using `numpy`, `scipy`, `pandas`, `matplotlib`, and `pytest`:
- **Algorithms:** EMA baseline parity reference, Adaptive Peak (A), Butterworth Band-Pass DSP causal + offline zero-phase (B), Sliding-Window Periodicity (C), Accel+Gyro Fusion (D), Hybrid Adaptive DSP Engine (E), Enhanced Sensor Fusion (D2), and Improved Hybrid DSP Engine (E2).
- **Motion Feature Extraction & Classifier:** Time-domain, jerk, FFT/autocorrelation, multi-axis covariance/gravity alignment, and optional gyro-fusion features feeding an interpretable confidence-scored classifier (`stationary`, `possible_walking`, `confirmed_walking`, `non_walking_repetitive`, `phone_rotation`, `isolated_motion`, `ambiguous_motion`).
- **Benchmarking, Ablation & Parameter Optimization:** Synthetic `dev`/`val` splits, adversarial shaking datasets, count/event-level metrics, and seeded grid/random search.
- **Hardware Validation Contract:** Read-only offline interface for studying delayed batches and shake-suspicion flags without modifying hardware counts.

> **Benchmark disclaimer:** All current DSP benchmark numbers in the research scripts are generated on **synthetic datasets** for engineering verification only. Real-world physical-device accuracy has **not** yet been benchmarked across labelled raw sensor datasets.

---

## Architecture Overview

```text
app/                         Expo Router screens (Onboarding, Dashboard, History, Workouts, Settings)
src/
  components/                Reusable themed UI components
  constants/                 Tracking, unit, and app constants
  database/                  SQLite client and versioned non-destructive migrations
  engine/
    events/                  Normalized activity observation model
    metrics/                 Distance, active calories, and guarded duration estimates
    reconciliation/          Deterministic step reconciler (no double counting)
    sensors/                 Capability detection, native adapter, baseline accel fallback
    tracking/                Central tracking engine and permission service
    diagnostics/             Bounded internal error & lifecycle logging
  repositories/              SQLite repositories (activity, preferences, sessions, diagnostics)
  stores/                    Zustand state stores
  theme/                     Light/dark/system design tokens
  utils/                     Calendar/DST helpers, formatting, IDs
modules/pedometer-native/    Custom Expo native module (Kotlin + Swift + JS wrapper)
tests/                       Jest unit, reconciliation, persistence, parity & UI tests
research/                    Isolated Python DSP lab (features, classifier, A–E2, benchmarks, pytest)
docs/                        Architecture, database, reconciliation, sensor, and DSP docs
```

---

## Setup

### Mobile App (JavaScript / Expo)

```sh
npm install
npm test -- --watchAll=false
npm run lint
```

Because this project includes a custom local Expo native module (`modules/pedometer-native`), hardware step tracking requires a native build (development or preview client), not Expo Go:

```sh
npx expo prebuild --platform android
# or use EAS Build with your own Expo account/project ID
```

### Python Research Lab

```sh
python3 -m venv research/.venv
research/.venv/bin/pip install -r research/requirements.txt

# Run Python unit tests & JS↔Python baseline parity test
research/.venv/bin/pytest research/tests -v

# Generate synthetic datasets and run benchmarks
research/.venv/bin/python research/scripts/generate_synthetic.py
research/.venv/bin/python research/scripts/generate_adversarial.py
research/.venv/bin/python research/scripts/benchmark_phase23.py
```

---

## Implementation Status & Roadmap

| Phase | Status | Summary |
|---|---|---|
| Phase 1 | Complete | Core app, native module structure, SQLite persistence, reconciliation, UI, tests |
| Phase 1.5 | Complete | Detached listener recovery, monotonic reboot detection, iOS cross-midnight sync |
| Phase 1.6 | Complete | Reproducible EAS build configuration & Android preview build |
| Phase 2.1 | Complete | Python research lab, dataset validation, JS↔Python baseline parity |
| Phase 2.2 | Complete | Experimental DSP algorithms A–E, synthetic `dev`/`val` splits, optimizer, plots |
| Phase 2.3 | Complete | Multi-domain features, interpretable classifier, D2 & E2, ablation, hardware validation contract |
| Planned | Next | Real-world multi-device validation, Phase 3 background hardening, Phase 4 walking workouts, Phase 5 opt-in GPS workouts |

---

## Known Limitations

- **Hardware counter false positives:** On devices whose sensor hub counts vigorous hand shaking as steps, Android's `TYPE_STEP_COUNTER` will reflect those counts. Experimental software DSP algorithms are not yet integrated into production tracking.
- **iOS native compilation:** Swift code (`modules/pedometer-native/ios/PedometerNativeModule.swift`) has not yet been compiled on macOS/Xcode.
- **Synthetic vs real-world data:** Experimental Python DSP benchmarks are synthetic-only and must be validated against real labelled recordings before production deployment.
- **OS background limits:** Continuous JavaScript execution is not guaranteed on iOS, and Android cannot track after user force-stop until the app is reopened.

---

## License

No license has been specified for this repository yet. All rights reserved until a license is explicitly added.
