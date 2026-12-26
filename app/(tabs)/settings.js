import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Card } from '@/components/Card';
import { PrimaryButton } from '@/components/PrimaryButton';
import { useTheme } from '@/theme/ThemeProvider';
import { useAppStore } from '@/stores/useAppStore';
import { useActivityStore } from '@/stores/useActivityStore';
import { APP_BRAND } from '@/constants/app';
import { PROVIDER_LABELS } from '@/constants/tracking';
import { CONVERSIONS, UNIT_SYSTEMS } from '@/constants/units';
import {
  validateHeightCm,
  validateStepGoal,
  validateStepLengthM,
  validateWeightKg,
} from '@/features/settings/settingsService';
import { resolveStepLength } from '@/engine/metrics/activityMetrics';
import { openSystemAppSettings } from '@/engine/tracking/permissionService';
import { formatStepLength } from '@/utils/format';

export default function SettingsScreen() {
  const { colors, radii, spacing, typography } = useTheme();

  const preferences = useAppStore((s) => s.preferences);
  const updatePreferences = useAppStore((s) => s.updatePreferences);
  const activeProviderId = useActivityStore((s) => s.activeProviderId);
  const capabilities = useActivityStore((s) => s.capabilities);

  const isImperial = preferences.unitSystem === UNIT_SYSTEMS.IMPERIAL;

  const [goalText, setGoalText] = useState(String(preferences.dailyStepGoal));
  const [heightText, setHeightText] = useState(
    preferences.heightCm !== null
      ? String(
          isImperial
            ? Math.round((preferences.heightCm / CONVERSIONS.CM_PER_INCH) * 10) / 10
            : Math.round(preferences.heightCm)
        )
      : ''
  );
  const [weightText, setWeightText] = useState(
    preferences.weightKg !== null
      ? String(
          isImperial
            ? Math.round((preferences.weightKg / CONVERSIONS.KG_PER_LB) * 10) / 10
            : Math.round(preferences.weightKg * 10) / 10
        )
      : ''
  );
  const [stepLengthText, setStepLengthText] = useState(
    preferences.manualStepLengthM !== null
      ? String(
          isImperial
            ? Math.round(
                ((preferences.manualStepLengthM * CONVERSIONS.CM_PER_METER) /
                  CONVERSIONS.CM_PER_INCH) *
                  10
              ) / 10
            : Math.round(preferences.manualStepLengthM * CONVERSIONS.CM_PER_METER)
        )
      : ''
  );

  const [feedback, setFeedback] = useState(null);
  const [saving, setSaving] = useState(false);

  const resolvedStepLength = resolveStepLength({
    manualStepLengthM: preferences.manualStepLengthM,
    heightCm: preferences.heightCm,
  });

  async function handleSaveProfile() {
    setFeedback(null);
    const goalCheck = validateStepGoal(goalText);
    if (!goalCheck.valid) {
      setFeedback({ type: 'error', text: goalCheck.error });
      return;
    }

    const heightCmRaw =
      heightText.trim().length > 0
        ? isImperial
          ? Number(heightText) * CONVERSIONS.CM_PER_INCH
          : Number(heightText)
        : null;
    const heightCheck = validateHeightCm(heightCmRaw);
    if (!heightCheck.valid) {
      setFeedback({ type: 'error', text: heightCheck.error });
      return;
    }

    const weightKgRaw =
      weightText.trim().length > 0
        ? isImperial
          ? Number(weightText) * CONVERSIONS.KG_PER_LB
          : Number(weightText)
        : null;
    const weightCheck = validateWeightKg(weightKgRaw);
    if (!weightCheck.valid) {
      setFeedback({ type: 'error', text: weightCheck.error });
      return;
    }

    const stepLengthMRaw =
      stepLengthText.trim().length > 0
        ? isImperial
          ? (Number(stepLengthText) * CONVERSIONS.CM_PER_INCH) / CONVERSIONS.CM_PER_METER
          : Number(stepLengthText) / CONVERSIONS.CM_PER_METER
        : null;
    const stepLenCheck = validateStepLengthM(stepLengthMRaw);
    if (!stepLenCheck.valid) {
      setFeedback({ type: 'error', text: stepLenCheck.error });
      return;
    }

    setSaving(true);
    try {
      await updatePreferences({
        dailyStepGoal: goalCheck.value,
        heightCm: heightCheck.value,
        weightKg: weightCheck.value,
        manualStepLengthM: stepLenCheck.value,
      });
      setFeedback({
        type: 'success',
        text: 'Saved. Historical daily estimates remain unchanged.',
      });
    } catch (error) {
      setFeedback({ type: 'error', text: error?.message || 'Failed to save settings.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleUnitChange(nextUnit) {
    if (nextUnit === preferences.unitSystem) return;
    await updatePreferences({ unitSystem: nextUnit });
    const nextImp = nextUnit === UNIT_SYSTEMS.IMPERIAL;
    setHeightText(
      preferences.heightCm !== null
        ? String(
            nextImp
              ? Math.round((preferences.heightCm / CONVERSIONS.CM_PER_INCH) * 10) / 10
              : Math.round(preferences.heightCm)
          )
        : ''
    );
    setWeightText(
      preferences.weightKg !== null
        ? String(
            nextImp
              ? Math.round((preferences.weightKg / CONVERSIONS.KG_PER_LB) * 10) / 10
              : Math.round(preferences.weightKg * 10) / 10
          )
        : ''
    );
    setStepLengthText(
      preferences.manualStepLengthM !== null
        ? String(
            nextImp
              ? Math.round(
                  ((preferences.manualStepLengthM * CONVERSIONS.CM_PER_METER) /
                    CONVERSIONS.CM_PER_INCH) *
                    10
                ) / 10
              : Math.round(preferences.manualStepLengthM * CONVERSIONS.CM_PER_METER)
          )
        : ''
    );
  }

  return (
    <ScreenContainer>
      <Text style={[typography.title, { color: colors.textPrimary, marginBottom: spacing.lg }]}>
        Settings
      </Text>

      <Card>
        <Text style={[typography.subhead, { color: colors.textPrimary }]}>Goal & Profile</Text>
        <View style={{ marginTop: spacing.md, gap: spacing.md }}>
          <LabeledInput
            label="DAILY STEP GOAL"
            value={goalText}
            onChangeText={setGoalText}
            keyboardType="number-pad"
            colors={colors}
            radii={radii}
            typography={typography}
          />
          <LabeledInput
            label={`HEIGHT (${isImperial ? 'IN' : 'CM'})`}
            value={heightText}
            onChangeText={setHeightText}
            keyboardType="decimal-pad"
            placeholder="Optional"
            colors={colors}
            radii={radii}
            typography={typography}
          />
          <LabeledInput
            label={`WEIGHT (${isImperial ? 'LB' : 'KG'})`}
            value={weightText}
            onChangeText={setWeightText}
            keyboardType="decimal-pad"
            placeholder="Optional (used for active energy)"
            colors={colors}
            radii={radii}
            typography={typography}
          />
          <LabeledInput
            label={`MANUAL STEP LENGTH (${isImperial ? 'IN' : 'CM'})`}
            value={stepLengthText}
            onChangeText={setStepLengthText}
            keyboardType="decimal-pad"
            placeholder="Auto from height if blank"
            colors={colors}
            radii={radii}
            typography={typography}
          />
          <Text style={[typography.caption, { color: colors.textTertiary }]}>
            Active estimate: {formatStepLength(resolvedStepLength.stepLengthM, preferences.unitSystem)}{' '}
            ({resolvedStepLength.source.replace('_', ' ')})
          </Text>

          {feedback ? (
            <Text
              style={[
                typography.caption,
                { color: feedback.type === 'error' ? colors.errorText : colors.accent },
              ]}
            >
              {feedback.text}
            </Text>
          ) : null}

          <PrimaryButton title="Save Changes" loading={saving} onPress={handleSaveProfile} />
        </View>
      </Card>

      <Card style={{ marginTop: spacing.md }}>
        <Text style={[typography.subhead, { color: colors.textPrimary }]}>Units</Text>
        <View
          style={[
            styles.segmentRow,
            { marginTop: spacing.md, backgroundColor: colors.surfaceSubtle, borderRadius: radii.md },
          ]}
        >
          {[
            { id: UNIT_SYSTEMS.METRIC, label: 'Metric' },
            { id: UNIT_SYSTEMS.IMPERIAL, label: 'Imperial' },
          ].map((item) => {
            const active = preferences.unitSystem === item.id;
            return (
              <Pressable
                key={item.id}
                onPress={() => handleUnitChange(item.id)}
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
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </Card>

      <Card style={{ marginTop: spacing.md }}>
        <Text style={[typography.subhead, { color: colors.textPrimary }]}>Appearance</Text>
        <View
          style={[
            styles.segmentRow,
            { marginTop: spacing.md, backgroundColor: colors.surfaceSubtle, borderRadius: radii.md },
          ]}
        >
          {[
            { id: 'system', label: 'System' },
            { id: 'light', label: 'Light' },
            { id: 'dark', label: 'Dark' },
          ].map((mode) => {
            const active = preferences.themeMode === mode.id;
            return (
              <Pressable
                key={mode.id}
                onPress={() => updatePreferences({ themeMode: mode.id })}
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
                  {mode.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </Card>

      <Card style={{ marginTop: spacing.md }}>
        <Text style={[typography.subhead, { color: colors.textPrimary }]}>Tracking & Privacy</Text>
        <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
          <InfoRow
            label="Active Provider"
            value={PROVIDER_LABELS[activeProviderId] || activeProviderId}
            colors={colors}
            typography={typography}
          />
          <InfoRow
            label="Motion Permission"
            value={capabilities?.permissionStatus || 'Unknown'}
            colors={colors}
            typography={typography}
          />
        </View>

        <Pressable
          accessibilityRole="button"
          onPress={openSystemAppSettings}
          style={[styles.linkRow, { borderTopColor: colors.border, marginTop: spacing.md }]}
        >
          <Text style={[typography.body, { color: colors.textPrimary }]}>
            Manage System Permissions
          </Text>
          <Ionicons name="open-outline" size={18} color={colors.textTertiary} />
        </Pressable>
</Card>

      <Card subtle style={{ marginTop: spacing.md }}>
        <Text style={[typography.subhead, { color: colors.textPrimary }]}>
          {APP_BRAND.name} v{APP_BRAND.version}
        </Text>
        <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 4 }]}>
          {APP_BRAND.phase}
        </Text>
        <Text style={[typography.caption, { color: colors.textTertiary, marginTop: 8 }]}>
          {APP_BRAND.backupNote}
        </Text>
      </Card>
    </ScreenContainer>
  );
}

function LabeledInput({
  label,
  value,
  onChangeText,
  keyboardType,
  placeholder,
  colors,
  radii,
  typography,
}) {
  return (
    <View>
      <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 6 }]}>
        {label}
      </Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        keyboardType={keyboardType}
        placeholder={placeholder}
        placeholderTextColor={colors.textTertiary}
        style={[
          styles.input,
          {
            backgroundColor: colors.surfaceSubtle,
            borderColor: colors.border,
            color: colors.textPrimary,
            borderRadius: radii.md,
          },
        ]}
      />
    </View>
  );
}

function InfoRow({ label, value, colors, typography }) {
  return (
    <View style={styles.infoRow}>
      <Text style={[typography.caption, { color: colors.textSecondary }]}>{label}</Text>
      <Text style={[typography.caption, { color: colors.textPrimary, fontWeight: '600', flex: 1, textAlign: 'right', marginLeft: 12 }]}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  input: {
    minHeight: 46,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    fontSize: 15,
  },
  segmentRow: {
    flexDirection: 'row',
    padding: 4,
  },
  segmentBtn: {
    flex: 1,
    minHeight: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  linkRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 48,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
