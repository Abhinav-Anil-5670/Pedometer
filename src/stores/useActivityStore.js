import { create } from 'zustand';
import { PROVIDER_IDS, TRACKING_STATUS } from '@/constants/tracking';
import { getLocalDayKey } from '@/utils/calendar';

/**
 * Reactive store for daily activity summaries and tracking engine status.
 * Raw accelerometer samples are NEVER pushed here.
 */
export const useActivityStore = create((set) => ({
  dayKey: getLocalDayKey(Date.now()),
  daily: null,
  hourly: [],
  loading: true,
  status: TRACKING_STATUS.IDLE,
  activeProviderId: PROVIDER_IDS.NONE,
  capabilities: null,
  lastError: null,
  lastEventWallMs: null,
  lastSensorTimestampMs: null,
  lastRawCumulative: null,
  lastResetDetectedAtMs: null,
  foregroundServiceRunning: false,
  nativeLifecycleState: 'idle',
  accelerometerDiagnostics: null,

  setDailySnapshot: ({ dayKey, daily, hourly }) =>
    set((state) => ({
      dayKey: dayKey || state.dayKey,
      daily: daily !== undefined ? daily : state.daily,
      hourly: hourly !== undefined ? hourly : state.hourly,
      loading: false,
    })),

  applyEngineSnapshot: (snapshot) =>
    set((state) => ({
      status: snapshot.status ?? state.status,
      activeProviderId: snapshot.activeProviderId ?? state.activeProviderId,
      capabilities: snapshot.capabilities !== undefined ? snapshot.capabilities : state.capabilities,
      lastError: snapshot.lastError !== undefined ? snapshot.lastError : state.lastError,
      lastEventWallMs:
        snapshot.lastEventWallMs !== undefined ? snapshot.lastEventWallMs : state.lastEventWallMs,
      lastSensorTimestampMs:
        snapshot.lastSensorTimestampMs !== undefined
          ? snapshot.lastSensorTimestampMs
          : state.lastSensorTimestampMs,
      lastRawCumulative:
        snapshot.lastRawCumulative !== undefined
          ? snapshot.lastRawCumulative
          : state.lastRawCumulative,
      lastResetDetectedAtMs:
        snapshot.lastResetDetectedAtMs !== undefined
          ? snapshot.lastResetDetectedAtMs
          : state.lastResetDetectedAtMs,
      foregroundServiceRunning:
        snapshot.foregroundServiceRunning !== undefined
          ? snapshot.foregroundServiceRunning
          : state.foregroundServiceRunning,
      nativeLifecycleState: snapshot.nativeLifecycleState ?? state.nativeLifecycleState,
      dayKey: snapshot.currentDayKey || state.dayKey,
      daily: snapshot.daily !== undefined ? snapshot.daily : state.daily,
      hourly: snapshot.hourly !== undefined ? snapshot.hourly : state.hourly,
      accelerometerDiagnostics:
        snapshot.accelerometerDiagnostics !== undefined
          ? snapshot.accelerometerDiagnostics
          : state.accelerometerDiagnostics,
      loading: false,
    })),
}));
