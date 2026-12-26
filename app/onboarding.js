import React, { useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTheme } from '@/theme/ThemeProvider';
import { APP_BRAND } from '@/constants/app';
import { DEFAULT_DAILY_STEP_GOAL } from '@/constants/tracking';
import { UNIT_SYSTEMS } from '@/constants/units';
import { useAppStore } from '@/stores/useAppStore';
import { getTrackingEngine } from '@/engine/tracking/engineInstance';
import {
  getPermissionExplanationCopy,
  openSystemAppSettings,
  requestMotionPermission,
} from '@/engine/tracking/permissionService';
import {
  validateHeightCm,
  validateStepGoal,
  validateWeightKg,
} from '@/features/settings/settingsService';
import { PrimaryButton } from '@/components/PrimaryButton';
import { Card } from '@/components/Card';
import { StatusBanner } from '@/components/StatusBanner';

const GOAL_PRESETS = [5000, 7500, 10000, 12500];
const TOTAL_STEPS = 5;

export default function OnboardingScreen() {
  const { colors, radii, spacing, typography } = useTheme();
  const router = useRouter();
  const completeOnboarding = useAppStore((s) => s.completeOnboarding);

  const [stepIndex, setStepIndex] = useState(0);
  const [permissionResult, setPermissionResult] = useState(null);
  const [requestingPerm, setRequestingPerm] = useState(false);

  const [unitSystem, setUnitSystem] = useState(UNIT_SYSTEMS.METRIC);
  const [heightInput, setHeightInput] = useState('');
  const [weightInput, setWeightInput] = useState('');
  const [profileError, setProfileError] = useState(null);

  const [goalInput, setGoalInput] = useState(String(DEFAULT_DAILY_STEP_GOAL));
  const [goalError, setGoalError] = useState(null);
  const [saving, setSaving] = useState(false);

  const permCopy = getPermissionExplanationCopy();

  async function handleRequestPermission() {
    setRequestingPerm(true);
    try {
      const res = await requestMotionPermission();
      setPermissionResult(res);
    } finally {
      setRequestingPerm(false);
    }
  }

  function handleValidateProfileAndNext() {
    setProfileError(null);
    let heightCm = null;
    let weightKg = null;

    if (heightInput.trim().length > 0) {
      const rawH = Number(heightInput.trim());
      heightCm = unitSystem === UNIT_SYSTEMS.IMPERIAL ? rawH * 2.54 : rawH;
      const checkH = validateHeightCm(heightCm);
      if (!checkH.valid) {
        setProfileError(checkH.error);
        return;
      }
      heightCm = checkH.value;
    }

    if (weightInput.trim().length > 0) {
      const rawW = Number(weightInput.trim());
      weightKg = unitSystem === UNIT_SYSTEMS.IMPERIAL ? rawW * 0.45359237 : rawW;
      const checkW = validateWeightKg(weightKg);
      if (!checkW.valid) {
        setProfileError(checkW.error);
        return;
      }
      weightKg = checkW.value;
    }

    setStepIndex(4);
  }

  async function handleFinish() {
    setGoalError(null);
    const goalCheck = validateStepGoal(goalInput);
    if (!goalCheck.valid) {
      setGoalError(goalCheck.error);
      return;
    }

    let heightCm = null;
    if (heightInput.trim().length > 0) {
      const rawH = Number(heightInput.trim());
      const v = validateHeightCm(unitSystem === UNIT_SYSTEMS.IMPERIAL ? rawH * 2.54 : rawH);
      if (v.valid) heightCm = v.value;
    }

    let weightKg = null;
    if (weightInput.trim().length > 0) {
      const rawW = Number(weightInput.trim());
      const v = validateWeightKg(unitSystem === UNIT_SYSTEMS.IMPERIAL ? rawW * 0.45359237 : rawW);
      if (v.valid) weightKg = v.value;
    }

    setSaving(true);
    try {
      await completeOnboarding({
        dailyStepGoal: goalCheck.value,
        heightCm,
        weightKg,
        unitSystem,
      });
      getTrackingEngine().start().catch(() => {});
      router.replace('/(tabs)');
    } finally {
      setSaving(false);
    }
  }

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: colors.background }]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={[styles.progressRow, { paddingHorizontal: spacing.lg, paddingTop: spacing.md }]}>
          {Array.from({ length: TOTAL_STEPS }, (_, idx) => (
            <View
              key={idx}
              style={[
                styles.progressDot,
                {
                  backgroundColor: idx <= stepIndex ? colors.accent : colors.border,
                  borderRadius: radii.pill,
                },
              ]}
            />
          ))}
        </View>

        <ScrollView
          contentContainerStyle={[
            styles.scrollContent,
            { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxxl },
          ]}
          keyboardShouldPersistTaps="handled"
        >
          {stepIndex === 0 ? (
            <View style={styles.stepBlock}>
              <View style={[styles.heroIcon, { backgroundColor: colors.accentSoft, borderRadius: 24 }]}>
                <Ionicons name="footsteps" size={40} color={colors.accent} />
              </View>
              <Text style={[typography.title, { color: colors.textPrimary, marginTop: spacing.xxl }]}>
                Welcome to {APP_BRAND.name}
              </Text>
              <Text style={[typography.body, { color: colors.textSecondary, marginTop: spacing.md }]}>
                {APP_BRAND.tagline}
              </Text>
              <Card subtle style={{ marginTop: spacing.xxl }}>
                <Text style={[typography.subhead, { color: colors.textPrimary }]}>
                  Offline-first by design
                </Text>
                <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 6 }]}>
                  {APP_BRAND.supportNote} No account, no cloud sync, no ads, and no GPS tracking
                  in daily step mode.
                </Text>
              </Card>
            </View>
          ) : null}

          {stepIndex === 1 ? (
            <View style={styles.stepBlock}>
              <Text style={[typography.title, { color: colors.textPrimary }]}>
                How step tracking works
              </Text>
              <Text style={[typography.body, { color: colors.textSecondary, marginTop: spacing.md }]}>
                {APP_BRAND.name} prefers your device’s dedicated low-power motion hardware so daily
                activity tracking has minimal battery impact.
              </Text>
              <View style={{ marginTop: spacing.xl, gap: spacing.md }}>
                <Card>
                  <Text style={[typography.subhead, { color: colors.textPrimary }]}>
                    Single authoritative source
                  </Text>
                  <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 4 }]}>
                    Hardware step counter readings are reconciled deterministically to prevent
                    duplicate counting across restarts and sensor resets.
                  </Text>
                </Card>
                <Card>
                  <Text style={[typography.subhead, { color: colors.textPrimary }]}>
                    Honest fallback & limits
                  </Text>
                  <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 4 }]}>
                    If hardware step counting is unavailable, a conservative accelerometer fallback
                    is used and clearly labeled as less accurate.
                  </Text>
                </Card>
              </View>
            </View>
          ) : null}

          {stepIndex === 2 ? (
            <View style={styles.stepBlock}>
              <Text style={[typography.title, { color: colors.textPrimary }]}>{permCopy.title}</Text>
              <Text style={[typography.body, { color: colors.textSecondary, marginTop: spacing.md }]}>
                {permCopy.body}
              </Text>
              <Card style={{ marginTop: spacing.xl }}>
                <Text style={[typography.caption, { color: colors.textSecondary }]}>
                  Only motion/physical activity access is requested here. Location and notification
                  permissions are not requested during onboarding.
                </Text>
              </Card>

              <PrimaryButton
                title={
                  permissionResult?.status === 'granted'
                    ? 'Permission Granted'
                    : 'Allow Motion Access'
                }
                disabled={permissionResult?.status === 'granted'}
                loading={requestingPerm}
                onPress={handleRequestPermission}
                style={{ marginTop: spacing.xl }}
              />

              {permissionResult?.status === 'denied' ||
              permissionResult?.status === 'restricted' ? (
                <StatusBanner
                  tone="warning"
                  title="Permission not granted"
                  message={permCopy.deniedSteps}
                  actionLabel="Open Settings"
                  onAction={openSystemAppSettings}
                  style={{ marginTop: spacing.lg }}
                />
              ) : null}

              {permissionResult?.status === 'unavailable' ? (
                <StatusBanner
                  tone="info"
                  title="Native sensor module not linked"
                  message="You can continue setup now. Hardware step tracking activates in a native development or preview build (not Expo Go)."
                  style={{ marginTop: spacing.lg }}
                />
              ) : null}
            </View>
          ) : null}

          {stepIndex === 3 ? (
            <View style={styles.stepBlock}>
              <Text style={[typography.title, { color: colors.textPrimary }]}>
                Optional body profile
              </Text>
              <Text style={[typography.body, { color: colors.textSecondary, marginTop: spacing.md }]}>
                Used strictly on device to improve estimated walking distance and active calories.
                You can skip this or edit it anytime in Settings.
              </Text>

              <View style={[styles.segmentRow, { marginTop: spacing.xl, backgroundColor: colors.surfaceSubtle, borderRadius: radii.md }]}>
                {[
                  { id: UNIT_SYSTEMS.METRIC, label: 'Metric (cm / kg)' },
                  { id: UNIT_SYSTEMS.IMPERIAL, label: 'Imperial (in / lb)' },
                ].map((opt) => {
                  const active = unitSystem === opt.id;
                  return (
                    <Pressable
                      key={opt.id}
                      onPress={() => setUnitSystem(opt.id)}
                      style={[
                        styles.segmentBtn,
                        {
                          backgroundColor: active ? colors.surface : 'transparent',
                          borderRadius: radii.sm,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          typography.caption,
                          {
                            color: active ? colors.textPrimary : colors.textSecondary,
                            fontWeight: active ? '600' : '400',
                          },
                        ]}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <View style={{ marginTop: spacing.lg, gap: spacing.md }}>
                <View>
                  <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 6 }]}>
                    HEIGHT ({unitSystem === UNIT_SYSTEMS.IMPERIAL ? 'INCHES' : 'CM'}) — OPTIONAL
                  </Text>
                  <TextInput
                    value={heightInput}
                    onChangeText={setHeightInput}
                    keyboardType="decimal-pad"
                    placeholder={unitSystem === UNIT_SYSTEMS.IMPERIAL ? 'e.g. 68' : 'e.g. 173'}
                    placeholderTextColor={colors.textTertiary}
                    style={[
                      styles.input,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.border,
                        color: colors.textPrimary,
                        borderRadius: radii.md,
                      },
                    ]}
                  />
                </View>

                <View>
                  <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 6 }]}>
                    WEIGHT ({unitSystem === UNIT_SYSTEMS.IMPERIAL ? 'LB' : 'KG'}) — OPTIONAL
                  </Text>
                  <TextInput
                    value={weightInput}
                    onChangeText={setWeightInput}
                    keyboardType="decimal-pad"
                    placeholder={unitSystem === UNIT_SYSTEMS.IMPERIAL ? 'e.g. 155' : 'e.g. 70'}
                    placeholderTextColor={colors.textTertiary}
                    style={[
                      styles.input,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.border,
                        color: colors.textPrimary,
                        borderRadius: radii.md,
                      },
                    ]}
                  />
                </View>
              </View>

              {profileError ? (
                <Text style={[typography.caption, { color: colors.errorText, marginTop: spacing.md }]}>
                  {profileError}
                </Text>
              ) : null}
            </View>
          ) : null}

          {stepIndex === 4 ? (
            <View style={styles.stepBlock}>
              <Text style={[typography.title, { color: colors.textPrimary }]}>
                Daily step goal
              </Text>
              <Text style={[typography.body, { color: colors.textSecondary, marginTop: spacing.md }]}>
                10,000 steps is an editable starting default, not a universal health requirement.
                Choose a target that fits you.
              </Text>

              <TextInput
                value={goalInput}
                onChangeText={setGoalInput}
                keyboardType="number-pad"
                style={[
                  styles.goalInput,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.border,
                    color: colors.textPrimary,
                    borderRadius: radii.lg,
                    marginTop: spacing.xl,
                  },
                ]}
              />

              <View style={[styles.presetRow, { marginTop: spacing.md }]}>
                {GOAL_PRESETS.map((preset) => {
                  const selected = Number(goalInput) === preset;
                  return (
                    <Pressable
                      key={preset}
                      onPress={() => setGoalInput(String(preset))}
                      style={[
                        styles.presetChip,
                        {
                          backgroundColor: selected ? colors.accentSoft : colors.surface,
                          borderColor: selected ? colors.accent : colors.border,
                          borderRadius: radii.pill,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          typography.caption,
                          {
                            color: selected ? colors.accent : colors.textSecondary,
                            fontWeight: '600',
                          },
                        ]}
                      >
                        {preset.toLocaleString()}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {goalError ? (
                <Text style={[typography.caption, { color: colors.errorText, marginTop: spacing.md }]}>
                  {goalError}
                </Text>
              ) : null}
            </View>
          ) : null}
        </ScrollView>

        <View
          style={[
            styles.footer,
            {
              paddingHorizontal: spacing.lg,
              paddingBottom: spacing.lg,
              paddingTop: spacing.md,
              borderTopColor: colors.border,
            },
          ]}
        >
          {stepIndex > 0 ? (
            <PrimaryButton
              title="Back"
              variant="secondary"
              onPress={() => setStepIndex((i) => Math.max(0, i - 1))}
              style={{ minWidth: 96 }}
            />
          ) : (
            <View />
          )}

          {stepIndex < 3 ? (
            <PrimaryButton
              title={stepIndex === 2 && !permissionResult ? 'Continue without permission' : 'Continue'}
              variant={stepIndex === 2 && !permissionResult ? 'secondary' : 'primary'}
              onPress={() => setStepIndex((i) => i + 1)}
              style={{ flex: 1, marginLeft: stepIndex > 0 ? spacing.md : 0 }}
            />
          ) : stepIndex === 3 ? (
            <View style={styles.footerRight}>
              <PrimaryButton
                title="Skip"
                variant="ghost"
                onPress={() => {
                  setHeightInput('');
                  setWeightInput('');
                  setProfileError(null);
                  setStepIndex(4);
                }}
              />
              <PrimaryButton
                title="Continue"
                onPress={handleValidateProfileAndNext}
                style={{ flex: 1 }}
              />
            </View>
          ) : (
            <PrimaryButton
              title="Start Tracking"
              loading={saving}
              onPress={handleFinish}
              style={{ flex: 1, marginLeft: spacing.md }}
            />
          )}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  flex: { flex: 1 },
  progressRow: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 16,
  },
  progressDot: {
    flex: 1,
    height: 4,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  stepBlock: {
    paddingVertical: 16,
  },
  heroIcon: {
    width: 72,
    height: 72,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentRow: {
    flexDirection: 'row',
    padding: 4,
  },
  segmentBtn: {
    flex: 1,
    minHeight: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    minHeight: 48,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    fontSize: 16,
  },
  goalInput: {
    minHeight: 68,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 18,
    fontSize: 32,
    fontWeight: '700',
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
  },
  presetChip: {
    minHeight: 38,
    paddingHorizontal: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerRight: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    marginLeft: 12,
    gap: 8,
  },
});
