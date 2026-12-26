import { Linking, Platform } from 'react-native';
import {
  getPermissionStatus as getNativePermissionStatus,
  requestPermission as requestNativePermission,
} from '../../../modules/pedometer-native';

/**
 * Motion / physical activity permission service.
 * Only requests permissions strictly required for implemented step tracking.
 * Never requests GPS or notification permissions during onboarding.
 */
export async function getMotionPermissionStatus() {
  const nativeStatus = await getNativePermissionStatus();
  if (nativeStatus.status !== 'unavailable') {
    return nativeStatus;
  }

  // Fallback check via expo-sensors if custom native module is not linked
  try {
    const { Accelerometer } = require('expo-sensors');
    if (typeof Accelerometer.getPermissionsAsync === 'function') {
      const res = await Accelerometer.getPermissionsAsync();
      return {
        status: res.granted ? 'granted' : res.canAskAgain ? 'undetermined' : 'denied',
        canAskAgain: Boolean(res.canAskAgain),
        source: 'expo-sensors',
      };
    }
  } catch {
    // Ignore
  }

  return nativeStatus;
}

export async function requestMotionPermission() {
  const nativeRes = await requestNativePermission();
  if (nativeRes.status !== 'unavailable') {
    return nativeRes;
  }

  try {
    const { Accelerometer } = require('expo-sensors');
    if (typeof Accelerometer.requestPermissionsAsync === 'function') {
      const res = await Accelerometer.requestPermissionsAsync();
      return {
        status: res.granted ? 'granted' : res.canAskAgain ? 'undetermined' : 'denied',
        canAskAgain: Boolean(res.canAskAgain),
        source: 'expo-sensors',
      };
    }
  } catch {
    // Ignore
  }

  return nativeRes;
}

export async function openSystemAppSettings() {
  try {
    await Linking.openSettings();
    return true;
  } catch {
    return false;
  }
}

export function getPermissionExplanationCopy() {
  if (Platform.OS === 'ios') {
    return {
      title: 'Motion & Fitness Access',
      body: 'Allows Pedometer to read your step count and walking history from Apple Core Motion. All data stays on your device.',
      deniedSteps:
        'Open iOS Settings → Privacy & Security → Motion & Fitness and enable access for Pedometer.',
    };
  }
  return {
    title: 'Physical Activity Access',
    body: 'Allows Pedometer to read your phone’s low-power hardware step counter. No location or internet access is requested.',
    deniedSteps:
      'Open Android Settings → Apps → Pedometer → Permissions → Physical activity and select Allow.',
  };
}
