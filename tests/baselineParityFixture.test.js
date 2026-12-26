/**
 * Helper test that also writes the shared deterministic JS->Python parity
 * fixture used by `research/tests/test_research_lab.py`.
 */
import fs from 'fs';
import path from 'path';
import { AccelerometerStepDetector } from '@/engine/sensors/accelerometerFallback';

function makeWalkCase(name, { count, hz = 50, stepTimes = [], peakMps2 = 3.6, gapAt = null, gapMs = 0, jitter = false }) {
  const g = 9.80665;
  const samples = [];
  let tMs = 0;
  for (let i = 0; i < count; i += 1) {
    let dt = 1000 / hz;
    if (jitter) {
      dt += ((i % 5) - 2) * 3;
    }
    if (gapAt !== null && i === gapAt) {
      tMs += gapMs;
    } else if (i > 0) {
      tMs += dt;
    }
    const tS = tMs / 1000;
    let dyn = 0;
    for (const st of stepTimes) {
      const d = (tS - st) / 0.055;
      dyn += peakMps2 * Math.exp(-0.5 * d * d);
    }
    samples.push({
      x: Number((0.05 * Math.sin(i * 0.2)).toFixed(6)),
      y: Number((g + dyn).toFixed(6)),
      z: Number((0.05 * Math.cos(i * 0.15)).toFixed(6)),
      timestampMs: Math.round(tMs),
    });
  }

  const det = new AccelerometerStepDetector();
  const expectedFiltered = [];
  const expectedEventTimestampsMs = [];
  for (const s of samples) {
    const res = det.processSample(s);
    expectedFiltered.push(res.filteredMagnitude);
    for (const e of res.events) {
      expectedEventTimestampsMs.push(e.sensorTimestampMs);
    }
  }

  return {
    name,
    samples,
    expectedFiltered,
    expectedStepCount: det.getDiagnostics().acceptedStepCount,
    expectedEventTimestampsMs,
  };
}

describe('Baseline JS->Python parity fixture', () => {
  test('generates and verifies shared deterministic parity fixture', () => {
    const regSteps = Array.from({ length: 10 }, (_, i) => 1.0 + i * 0.54);
    const shortSteps = [1.0, 1.55, 4.5, 5.05, 5.6, 6.15];
    const gapSteps = [1.0, 1.55, 2.1, 2.65, 9.0, 9.55, 10.1, 10.65];

    const cases = [
      makeWalkCase('regular_walking', { count: 400, stepTimes: regSteps, peakMps2: 3.6 }),
      makeWalkCase('stationary_zero', { count: 150, stepTimes: [], peakMps2: 0 }),
      makeWalkCase('short_bout_plus_confirmed', { count: 420, stepTimes: shortSteps, peakMps2: 3.4 }),
      makeWalkCase('variable_sampling_jitter', { count: 400, stepTimes: regSteps, peakMps2: 3.6, jitter: true }),
      makeWalkCase('long_gap_reset', { count: 350, stepTimes: gapSteps, peakMps2: 3.6, gapAt: 180, gapMs: 6500 }),
    ];

    const outPath = path.resolve(process.cwd(), 'tests', 'fixtures', 'baseline_parity_fixture.json');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(
      outPath,
      JSON.stringify(
        {
          schema: 'pedometer.parity.v1',
          algorithm: 'baseline_ema',
          cases,
        },
        null,
        2
      )
    );

    expect(cases[0].expectedStepCount).toBeGreaterThanOrEqual(8);
    expect(cases[1].expectedStepCount).toBe(0);
    expect(cases[2].expectedStepCount).toBe(4);
    expect(fs.existsSync(outPath)).toBe(true);
  });
});
