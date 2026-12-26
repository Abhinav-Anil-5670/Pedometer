# Physical-Device Validation Protocol

> **Status:** Not yet executed. Physical-device tests must be performed on real Android and iOS hardware before making accuracy claims. Do **not** mark any test below as passed until executed and recorded with ground-truth counts.

## Engineering Targets (Validation Goals, Not Claims)

- Normal walking step error: **≤ 2%**
- Slow walking step error: **≤ 5%**
- Duplicate counting across tested reconciliation scenarios: **0**
- Stationary false positives: **minimal** (document exact count per 10-minute trial)

## Error Formulas

```text
absolute_error   = |recorded_steps - ground_truth_steps|
percentage_error = (absolute_error / ground_truth_steps) × 100
```

## Required Test Matrix

### 1. Controlled Walking Distances

Use a manual clicker counter or verified independent reference as ground truth.

| Trial | Ground Truth | Pace | Placement | Recorded | Abs Error | % Error | Pass/Fail |
|---|---:|---|---|---|---|---|---|
| W1 | 100 | Normal (~100–115 spm) | In hand | — | — | — | Pending |
| W2 | 100 | Slow (~70–85 spm) | In hand | — | — | — | Pending |
| W3 | 100 | Brisk (~125–140 spm) | In hand | — | — | — | Pending |
| W4 | 500 | Normal | Front trouser pocket | — | — | — | Pending |
| W5 | 500 | Slow | Front trouser pocket | — | — | — | Pending |
| W6 | 500 | Brisk | Back pocket | — | — | — | Pending |
| W7 | 1,000 | Normal | Front trouser pocket | — | — | — | Pending |
| W8 | 1,000 | Normal | Backpack | — | — | — | Pending |

### 2. Non-Walking False-Positive Scenarios (10 min each)

- Stationary on desk
- Typing while seated
- Hand shaking / phone pickup
- Vehicle travel (car / bus / train)

Record start count, end count, delta, and active provider.

### 3. Lifecycle & Reconciliation Scenarios

- Screen locked during 200-step walk
- App backgrounded during 200-step walk
- App swiped away and reopened after 200-step walk
- Device rebooted → walk 100 steps → verify prior total preserved and +100 added (no reset loss, no duplicate boot total)
- Midnight rollover while app open and while closed
- Permission denied → reopened → permission granted in Settings
- Accelerometer fallback forced on device without hardware counter (or diagnostic comparison build)

### 4. Metadata to Record per Device

- Manufacturer, model, OS version, API level
- `stepCounterSensor` name, vendor, `fifoMaxEventCount` (from Diagnostics screen)
- App version & exported sanitized JSON diagnostic report
- Test date and tester notes
