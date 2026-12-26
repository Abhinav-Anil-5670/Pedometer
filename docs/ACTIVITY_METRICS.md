# Activity Metrics & Estimation Formulas

All internal calculations use standard metric units (meters, kilograms, kilocalories). Display formatting converts to metric or imperial units according to user preference.

## Step Length & Distance

Precedence in `resolveStepLength()`:
1. **Manual step length** (if set within `0.35 m – 1.35 m`) → `source: 'manual'`.
2. **Height-derived initial estimate** (`heightCm / 100 × 0.414`, within `0.35 m – 1.35 m`) → `source: 'height_derived'`.
   - Population walking averages are roughly `0.413` (female) to `0.415` (male) of standing height; `0.414` provides a conservative sex-neutral starting point.
3. **Neutral default** (`0.72 m`) → `source: 'default_estimate'`.

```text
estimated_distance_m = steps × step_length_m
```

- Always labeled as **estimated** in the UI.
- Snapshot metadata (`step_length_m_used`, `step_length_source_used`) is persisted per `daily_activity` row so changing profile settings later does not silently rewrite historical days.
- Architecture leaves room for Phase 5 GPS-based personal stride calibration.

## Active Energy (Calories)

Conservative net active walking expenditure above resting metabolism:

```text
estimated_active_calories_kcal = (estimated_distance_m / 1000) × weight_kg × 0.50
```

- Uses `0.50 kcal / kg / km` (net walking energy cost above ~1 MET resting expenditure), distinct from gross energy expenditure (~0.75–0.85 kcal/kg/km).
- Returns **`null` (displayed as `—`)** if body weight is not configured. Never invents a default weight.
- Not medical-grade; clearly labeled as estimated active energy only.

## Active Duration

- **Defensible data only:** `computeActiveDurationSeconds()` returns observed bout seconds only when step-event timing supports it (e.g., accelerometer fallback rhythmic bouts).
- Raw cumulative step counter snapshots (`TYPE_STEP_COUNTER`) do **not** treat the gap between two readings as continuous walking; active duration displays `—` (unavailable for raw counter) rather than inventing a duration.

## Goal Progress

```text
percentage = round((steps / goal) × 100)
ratio      = min(1, steps / goal)
remaining  = max(0, goal - steps)
```

Default initial goal is `10,000` steps — presented explicitly as an editable default rather than a universal health recommendation.
