import { Platform } from 'react-native';
import * as Device from 'expo-device';
import { getCapabilities as getNativeCapabilities } from '../../../modules/pedometer-native';
import { PROVIDER_IDS } from '@/constants/tracking';

/**
 * Device sensor capability detection service.
 * Explicitly reports platform capabilities, permission state, and real-world
 * tracking limitations rather than assuming universal hardware step counters.
 */
export async function detectDeviceCapabilities() {
  const nativeCaps = await getNativeCapabilities();

  let expoAccelAvailable = Boolean(nativeCaps.accelerometerAvailable);
  let expoGyroAvailable = Boolean(nativeCaps.gyroscopeAvailable);

  // Check expo-sensors availability if native bridge did not report them
  if (!nativeCaps.linked) {
    try {
      const { Accelerometer, Gyroscope } = require('expo-sensors');
      const [accel, gyro] = await Promise.all([
        Accelerometer.isAvailableAsync().catch(() => false),
        Gyroscope.isAvailableAsync().catch(() => false),
      ]);
      expoAccelAvailable = accel;
      expoGyroAvailable = gyro;
    } catch {
      // Leave false
    }
  }

  const limitations = Array.isArray(nativeCaps.limitations)
    ? [...nativeCaps.limitations]
    : [];

  let recommendedProvider = PROVIDER_IDS.NONE;
  if (nativeCaps.linked && nativeCaps.stepCounterAvailable) {
    recommendedProvider =
      Platform.OS === 'ios'
        ? PROVIDER_IDS.IOS_CM_PEDOMETER
        : PROVIDER_IDS.ANDROID_STEP_COUNTER;
  } else if (nativeCaps.linked && nativeCaps.stepDetectorAvailable) {
    recommendedProvider = PROVIDER_IDS.ANDROID_STEP_DETECTOR;
  } else if (expoAccelAvailable) {
    recommendedProvider = PROVIDER_IDS.ACCELEROMETER_FALLBACK;
    limitations.push(
      'Using baseline accelerometer fallback. Accuracy is lower than hardware step counters, and continuous background tracking is restricted by the OS.'
    );
  } else {
    limitations.push(
      'No supported step counter, step detector, or accelerometer sensor is available on this device.'
    );
  }

  const backgroundLimitation =
    Platform.OS === 'ios'
      ? 'iOS suspends JavaScript in the background; historical Core Motion reconciliation runs when the app returns to the foreground.'
      : nativeCaps.linked && nativeCaps.foregroundServiceSupported
        ? 'Continuous Android background tracking requires a health foreground service notification and ACTIVITY_RECOGNITION permission; tracking stops after user force-stop.'
        : 'Background tracking requires a custom native build (development or preview APK).';

  return {
    platform: nativeCaps.platform || Platform.OS,
    osVersion: nativeCaps.osVersion || String(Platform.Version),
    apiLevel: nativeCaps.apiLevel ?? null,
    deviceModel: nativeCaps.model || Device.modelName || 'Unknown device',
    manufacturer: nativeCaps.manufacturer || Device.manufacturer || null,
    isPhysicalDevice: Device.isDevice ?? null,
    nativeModuleLinked: Boolean(nativeCaps.linked),
    stepCounterAvailable: Boolean(nativeCaps.stepCounterAvailable),
    stepDetectorAvailable: Boolean(nativeCaps.stepDetectorAvailable),
    accelerometerAvailable: expoAccelAvailable,
    gyroscopeAvailable: expoGyroAvailable,
    distanceAvailable: Boolean(nativeCaps.distanceAvailable),
    cadenceAvailable: Boolean(nativeCaps.cadenceAvailable),
    paceAvailable: Boolean(nativeCaps.paceAvailable),
    floorCountingAvailable: Boolean(nativeCaps.floorCountingAvailable),
    historicalQuerySupported: Boolean(nativeCaps.historicalQuerySupported),
    foregroundServiceSupported: Boolean(nativeCaps.foregroundServiceSupported),
    stepCounterSensor: nativeCaps.stepCounterSensor || null,
    permissionStatus: nativeCaps.permissionStatus || 'unavailable',
    notificationPermissionStatus: nativeCaps.notificationPermissionStatus || 'unavailable',
    bootGeneration: nativeCaps.bootGeneration ?? null,
    rebootDetected: Boolean(nativeCaps.rebootDetected),
    recommendedProvider,
    backgroundLimitation,
    limitations,
  };
}
