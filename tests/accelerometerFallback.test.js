import { AccelerometerStepDetector } from '@/engine/sensors/accelerometerFallback';

/**
 * NOTE: Synthetic waveforms validate deterministic signal-processing behavior
 * (gravity removal, peak gating, refractory rejection, malformed sample handling).
 * They do NOT substitute for physical-device walking accuracy validation.
 */
describe('Baseline Accelerometer Fallback Detector (Synthetic Signals)', () => {
  test('counts zero steps on stationary noisy baseline signal', () => {
    const detector = new AccelerometerStepDetector();
    let accepted = 0;

    for (let i = 0; i < 500; i += 1) {
      const noise = Math.sin(i * 1.7) * 0.12;
      const res = detector.processSample({
        x: 0.05 + noise * 0.3,
        y: 9.81 + noise,
        z: 0.02 - noise * 0.2,
        timestampMs: i * 20,
      });
      accepted += res.acceptedSteps;
    }

    expect(accepted).toBe(0);
    expect(detector.getDiagnostics().acceptedStepCount).toBe(0);
  });

  test('detects regular ~2 Hz walking-like synthetic waveform accurately', () => {
    const detector = new AccelerometerStepDetector();
    let accepted = 0;
    const totalSeconds = 10;
    const stepFreqHz = 2.0; // 20 synthetic steps in 10s
    const dtMs = 20; // 50 Hz

    for (let i = 0; i < (totalSeconds * 1000) / dtMs; i += 1) {
      const tSec = (i * dtMs) / 1000;
      const wave = Math.sin(2 * Math.PI * stepFreqHz * tSec) * 3.0;
      const res = detector.processSample({
        x: 0,
        y: 9.81 + wave,
        z: 0,
        timestampMs: 1000 + i * dtMs,
      });
      accepted += res.acceptedSteps;
    }

    expect(accepted).toBeGreaterThanOrEqual(18);
    expect(accepted).toBeLessThanOrEqual(21);
    expect(detector.getDiagnostics().estimatedActiveBoutSeconds).toBeGreaterThan(7);
  });

  test('remains orientation-independent when phone is tilted diagonally', () => {
    const detector = new AccelerometerStepDetector();
    let accepted = 0;
    // Unit vector tilted across all 3 axes
    const nx = 0.577;
    const ny = 0.577;
    const nz = 0.577;

    for (let i = 0; i < 400; i += 1) {
      const tSec = i * 0.02;
      const mag = 9.81 + Math.sin(2 * Math.PI * 1.8 * tSec) * 3.2;
      const res = detector.processSample({
        x: mag * nx,
        y: mag * ny,
        z: mag * nz,
        timestampMs: 5000 + i * 20,
      });
      accepted += res.acceptedSteps;
    }

    expect(accepted).toBeGreaterThanOrEqual(12);
    expect(accepted).toBeLessThanOrEqual(16);
  });

  test('rejects isolated desk taps / single bumps via bout movement gating', () => {
    const detector = new AccelerometerStepDetector();
    let accepted = 0;

    for (let i = 0; i < 300; i += 1) {
      const isSpike = i === 50 || i === 51 || i === 200;
      const res = detector.processSample({
        x: 0,
        y: isSpike ? 15.5 : 9.81,
        z: 0,
        timestampMs: 1000 + i * 20,
      });
      accepted += res.acceptedSteps;
    }

    expect(accepted).toBe(0);
  });

  test('rejects rapid duplicate peaks inside minimum step interval', () => {
    const detector = new AccelerometerStepDetector();
    let accepted = 0;

    // 5 Hz vibration (200 ms period < 280 ms minStepIntervalMs)
    for (let i = 0; i < 250; i += 1) {
      const tSec = i * 0.02;
      const wave = Math.sin(2 * Math.PI * 5.0 * tSec) * 3.5;
      const res = detector.processSample({
        x: 0,
        y: 9.81 + wave,
        z: 0,
        timestampMs: 2000 + i * 20,
      });
      accepted += res.acceptedSteps;
    }

    // Refractory period prevents accepting every 200ms oscillation
    expect(accepted).toBeLessThan(20);
    expect(detector.getDiagnostics().rejectedPeakCount).toBeGreaterThan(0);
  });

  test('handles irregular sampling intervals without crashing', () => {
    const detector = new AccelerometerStepDetector();
    let t = 1000;
    let accepted = 0;

    for (let i = 0; i < 300; i += 1) {
      const dt = i % 3 === 0 ? 15 : i % 3 === 1 ? 30 : 22;
      t += dt;
      const wave = Math.sin(2 * Math.PI * 1.9 * (t / 1000)) * 3.0;
      const res = detector.processSample({
        x: 0,
        y: 9.81 + wave,
        z: 0,
        timestampMs: t,
      });
      accepted += res.acceptedSteps;
    }

    expect(accepted).toBeGreaterThanOrEqual(9);
  });

  test('rejects NaN, infinite, non-monotonic, and extreme spike samples', () => {
    const detector = new AccelerometerStepDetector();
    expect(
      detector.processSample({ x: Number.NaN, y: 9.8, z: 0, timestampMs: 100 }).rejected
    ).toBe(true);
    expect(
      detector.processSample({ x: 0, y: Number.POSITIVE_INFINITY, z: 0, timestampMs: 120 }).rejected
    ).toBe(true);
    expect(
      detector.processSample({ x: 0, y: 120, z: 0, timestampMs: 140 }).rejected
    ).toBe(true);
    expect(detector.processSample({ x: 0, y: 9.81, z: 0, timestampMs: 200 }).rejected).toBe(false);
    expect(detector.processSample({ x: 0, y: 9.81, z: 0, timestampMs: 180 }).rejected).toBe(true);
    expect(detector.getDiagnostics().rejectedSampleCount).toBe(4);
  });

  test('bounds diagnostic XYZ sample recording length and exports CSV when enabled', () => {
    const detector = new AccelerometerStepDetector();
    detector.setRecordingEnabled(true);
    for (let i = 0; i < 2200; i += 1) {
      detector.processSample({ x: 0.1, y: 9.81, z: -0.2, timestampMs: i * 20 });
    }
    expect(detector.getDiagnostics().recordedSampleCount).toBe(2000);
    const samples = detector.getRecordedSamples();
    expect(samples[0]).toHaveProperty('x', 0.1);
    expect(samples[0]).toHaveProperty('y', 9.81);
    expect(samples[0]).toHaveProperty('z', -0.2);
    const csvLines = detector.getRecordedCsv().split('\n');
    expect(csvLines[0]).toBe('timestamp_ms,x_mps2,y_mps2,z_mps2,magnitude_mps2,filtered_mps2');
    expect(csvLines).toHaveLength(2001);

    // Regression: reset with preserveRecordingFlag keeps recording enabled
    detector.reset({ preserveRecordingFlag: true });
    expect(detector.getDiagnostics().recordingEnabled).toBe(true);

    detector.setRecordingEnabled(false);
    expect(detector.getDiagnostics().recordedSampleCount).toBe(0);
  });

  test('preserves initial candidate steps in a short 3-step bout and handles repeated start-stop walking', () => {
    const detector = new AccelerometerStepDetector();
    let totalAccepted = 0;
    let t = 1000;

    function runBout(stepCount) {
      const freqHz = 2.0;
      const durationMs = stepCount * 500;
      for (let elapsed = 0; elapsed < durationMs; elapsed += 20) {
        const wave = Math.sin(2 * Math.PI * freqHz * (elapsed / 1000)) * 3.2;
        const res = detector.processSample({
          x: 0,
          y: 9.81 + wave,
          z: 0,
          timestampMs: t,
        });
        totalAccepted += res.acceptedSteps;
        t += 20;
      }
    }

    function pause(durationMs) {
      for (let elapsed = 0; elapsed < durationMs; elapsed += 20) {
        const res = detector.processSample({
          x: 0,
          y: 9.81,
          z: 0,
          timestampMs: t,
        });
        totalAccepted += res.acceptedSteps;
        t += 20;
      }
    }

    // Bout 1: 4 steps, Pause 3s, Bout 2: 4 steps, Pause 3s, Bout 3: 5 steps
    runBout(4);
    pause(3000);
    runBout(4);
    pause(3000);
    runBout(5);
    pause(600);

    // Confirm all three bouts emit their initial candidate steps cleanly
    expect(totalAccepted).toBeGreaterThanOrEqual(11);
    expect(totalAccepted).toBeLessThanOrEqual(14);
  });

  test('records rejected candidate reasons when short unconfirmed bout expires', () => {
    const detector = new AccelerometerStepDetector();
    let t = 1000;
    // Two isolated peaks (~2 steps < confirmationStepsRequired=3)
    for (let elapsed = 0; elapsed < 1000; elapsed += 20) {
      const wave = Math.sin(2 * Math.PI * 2.0 * (elapsed / 1000)) * 3.2;
      detector.processSample({ x: 0, y: 9.81 + wave, z: 0, timestampMs: t });
      t += 20;
    }
    // Pause past maxBoutIntervalMs (2000ms)
    for (let elapsed = 0; elapsed < 2500; elapsed += 20) {
      detector.processSample({ x: 0, y: 9.81, z: 0, timestampMs: t });
      t += 20;
    }
    const diag = detector.getDiagnostics();
    expect(diag.acceptedStepCount).toBe(0);
    expect(diag.rejectedCandidates.some((c) => c.reason === 'unconfirmed_short_bout_expired')).toBe(
      true
    );
  });
});
