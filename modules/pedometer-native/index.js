import { Platform } from 'react-native';

/**
 * Local native bridge wrapper for PedometerNative.
 *
 * Uses Expo Modules API when running in a development/production native build.
 * Degrades cleanly (without throwing or fabricating data) in environments where
 * the custom native module is not linked (e.g., Expo Go, Jest, web).
 */

let nativeModule = null;
let loadError = null;

try {
  // Dynamically require so unit tests and Expo Go do not crash at import time.
  const { requireOptionalNativeModule } = require('expo-modules-core');
  if (typeof requireOptionalNativeModule === 'function') {
    nativeModule = requireOptionalNativeModule('PedometerNative');
  }
} catch (error) {
  loadError = error ? String(error.message || error) : 'Native module unavailable';
  nativeModule = null;
}

export const EVENT_STEP_OBSERVATION = 'onStepObservation';
export const EVENT_LIFECYCLE_CHANGE = 'onLifecycleChange';
export const EVENT_SENSOR_ERROR = 'onSensorError';

export function isNativeModuleLinked() {
  return nativeModule !== null;
}

export function getNativeLoadError() {
  return loadError;
}

export async function getCapabilities() {
  if (!nativeModule) {
    return {
      linked: false,
      platform: Platform.OS,
      osVersion: String(Platform.Version),
      stepCounterAvailable: false,
      stepDetectorAvailable: false,
      accelerometerAvailable: false,
      gyroscopeAvailable: false,
      historicalQuerySupported: false,
      foregroundServiceSupported: false,
      permissionStatus: 'unavailable',
      limitations: [
        'Custom native pedometer module is not linked in this runtime. Build a native development client (not Expo Go) to enable hardware step counting.',
      ],
    };
  }
  return nativeModule.getCapabilities();
}

export async function getPermissionStatus() {
  if (!nativeModule) {
    return {
      status: 'unavailable',
      canAskAgain: false,
      activityRecognition: 'unavailable',
      notifications: 'unavailable',
    };
  }
  return nativeModule.getPermissionStatus();
}

export async function requestPermission() {
  if (!nativeModule) {
    return {
      status: 'unavailable',
      canAskAgain: false,
      reason: 'Custom native module is not linked in this runtime.',
    };
  }
  return nativeModule.requestPermission();
}

export async function startTracking(options = {}) {
  if (!nativeModule) {
    return {
      started: false,
      reason: 'native_module_unavailable',
    };
  }
  return nativeModule.startTracking(options);
}

export async function stopTracking() {
  if (!nativeModule) {
    return { stopped: true, reason: 'native_module_unavailable' };
  }
  return nativeModule.stopTracking();
}

export async function flushSensors() {
  if (!nativeModule || typeof nativeModule.flushSensors !== 'function') {
    return { flushed: false, reason: 'unsupported' };
  }
  return nativeModule.flushSensors();
}

export async function getLastReading() {
  if (!nativeModule) {
    return null;
  }
  return nativeModule.getLastReading();
}

export async function getTrackingState() {
  if (!nativeModule) {
    return {
      active: false,
      source: 'none',
      foregroundServiceRunning: false,
      lifecycleState: 'unlinked',
      lastError: loadError,
    };
  }
  return nativeModule.getTrackingState();
}

export async function drainPendingObservations() {
  if (!nativeModule || typeof nativeModule.drainPendingObservations !== 'function') {
    return [];
  }
  return nativeModule.drainPendingObservations();
}

export async function queryHistoricalSteps(startMs, endMs) {
  if (!nativeModule || typeof nativeModule.queryHistoricalSteps !== 'function') {
    return {
      supported: false,
      steps: null,
      reason: 'native_module_unavailable',
    };
  }
  return nativeModule.queryHistoricalSteps(startMs, endMs);
}

export function addStepObservationListener(listener) {
  if (!nativeModule || typeof nativeModule.addListener !== 'function') {
    return { remove: () => {} };
  }
  return nativeModule.addListener(EVENT_STEP_OBSERVATION, listener);
}

export function addLifecycleChangeListener(listener) {
  if (!nativeModule || typeof nativeModule.addListener !== 'function') {
    return { remove: () => {} };
  }
  return nativeModule.addListener(EVENT_LIFECYCLE_CHANGE, listener);
}

export function addSensorErrorListener(listener) {
  if (!nativeModule || typeof nativeModule.addListener !== 'function') {
    return { remove: () => {} };
  }
  return nativeModule.addListener(EVENT_SENSOR_ERROR, listener);
}

export default {
  isNativeModuleLinked,
  getNativeLoadError,
  getCapabilities,
  getPermissionStatus,
  requestPermission,
  startTracking,
  stopTracking,
  flushSensors,
  getLastReading,
  getTrackingState,
  drainPendingObservations,
  queryHistoricalSteps,
  addStepObservationListener,
  addLifecycleChangeListener,
  addSensorErrorListener,
  EVENT_STEP_OBSERVATION,
  EVENT_LIFECYCLE_CHANGE,
  EVENT_SENSOR_ERROR,
};
