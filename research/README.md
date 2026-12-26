# Pedometer Python Research Laboratory (Phase 2.1)

Isolated offline Python environment for importing, validating, replaying,
benchmarking, and visualizing step-tracking datasets exported from the
**Algorithm Lab** screen.

## Quick Setup (macOS / Linux, External Volume)

```sh
cd <project-root>
python3 -m venv research/.venv
research/.venv/bin/pip install --upgrade pip
research/.venv/bin/pip install -r research/requirements.txt
```

## Directory Layout

- `datasets/raw/` — Immutable exported ZIP bundles or directories (gitignored).
- `datasets/processed/` — Derived/resampled outputs (gitignored).
- `preprocessing/` — Dataset import, validation, gap detection, stream sync.
- `algorithms/` — Algorithm interface contract, baseline EMA reference, hardware counter wrapper.
- `evaluation/` — Count-level and event-level benchmarking metrics.
- `visualization/` — Matplotlib diagnostic and comparison plots.
- `scripts/` — CLI tools for synthetic dataset generation, parity fixtures, and evaluation.
- `tests/` — Automated `pytest` suite.
- `outputs/` — Generated plots and benchmark JSON/CSV reports (gitignored).

## Common Commands

```sh
# 1. Run research unit tests
research/.venv/bin/pytest research/tests -v

# 2. Generate deterministic synthetic test bundles (engineering checks only!)
research/.venv/bin/python research/scripts/generate_synthetic.py

# 3. Evaluate & plot a dataset bundle (ZIP or extracted directory)
research/.venv/bin/python research/scripts/evaluate_dataset.py research/datasets/raw/<recording>.zip

# 4. Evaluate all synthetic fixtures and print summary table
research/.venv/bin/python research/scripts/evaluate_dataset.py research/datasets/processed/synthetic --plots

# 5. Run Phase 2.2 multi-algorithm benchmark (A–E vs EMA baseline) + optimizer demo + plots
research/.venv/bin/python research/scripts/benchmark_algorithms.py

# 6. Run Phase 2.3 adversarial generation, benchmark (EMA, A–E, D2, E2), and dev-only ablation
research/.venv/bin/python research/scripts/generate_adversarial.py
research/.venv/bin/python research/scripts/benchmark_phase23.py
```

> **Note:** Synthetic fixtures are strictly for engineering verification and do
> NOT represent real-world physical-device accuracy.
