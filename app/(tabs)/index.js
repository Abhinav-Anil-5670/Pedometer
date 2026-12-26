import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Card } from '@/components/Card';
import { ProgressRing } from '@/components/ProgressRing';
import { MetricTile } from '@/components/MetricTile';
import { HourlyBarChart } from '@/components/HourlyBarChart';
import { StatusBanner } from '@/components/StatusBanner';
import { useTheme } from '@/theme/ThemeProvider';
import { useAppStore } from '@/stores/useAppStore';
import { useActivityStore } from '@/stores/useActivityStore';
import { PROVIDER_LABELS, TRACKING_STATUS } from '@/constants/tracking';
import { computeGoalProgress } from '@/engine/metrics/activityMetrics';
import { formatLongDate } from '@/utils/calendar';
import {
  formatCalories,
  formatDistance,
  formatDuration,
  formatSteps,
  formatTimestamp,
} from '@/utils/format';
import { openSystemAppSettings } from '@/engine/tracking/permissionService';

export default function DashboardScreen() {
  const { colors, spacing, typography } = useTheme();
  const router = useRouter();

  const preferences = useAppStore((s) => s.preferences);
  const dayKey = useActivityStore((s) => s.dayKey);
  const daily = useActivityStore((s) => s.daily);
  const hourly = useActivityStore((s) => s.hourly);
  const status = useActivityStore((s) => s.status);
  const activeProviderId = useActivityStore((s) => s.activeProviderId);
  const lastEventWallMs = useActivityStore((s) => s.lastEventWallMs);
  const lastError = useActivityStore((s) => s.lastError);

  const steps = daily?.steps ?? 0;
  const goal = preferences.dailyStepGoal;
  const progress = computeGoalProgress(steps, goal);

  const distanceText =
    daily?.estimatedDistanceM !== null && daily?.estimatedDistanceM !== undefined
      ? formatDistance(daily.estimatedDistanceM, preferences.unitSystem)
      : steps === 0
        ? formatDistance(0, preferences.unitSystem)
        : '—';

  const durationText =
    daily?.estimatedActiveSeconds !== null && daily?.estimatedActiveSeconds !== undefined
      ? formatDuration(daily.estimatedActiveSeconds)
      : '—';

  const caloriesText =
    daily?.estimatedActiveCaloriesKcal !== null && daily?.estimatedActiveCaloriesKcal !== undefined
      ? formatCalories(daily.estimatedActiveCaloriesKcal)
      : '—';

  const distanceCaption =
    daily?.stepLengthSourceUsed === 'manual'
      ? 'Est. (manual stride)'
      : daily?.stepLengthSourceUsed === 'height_derived'
        ? 'Est. (height)'
        : 'Est. (default stride)';

  const caloriesCaption =
    preferences.weightKg === null
      ? 'Add weight in Settings'
      : 'Est. active only';

  const durationCaption =
    daily?.estimatedActiveSeconds !== null && daily?.estimatedActiveSeconds !== undefined
      ? 'Est. walking bouts'
      : 'Unavailable for raw counter';

  const statusMeta = getStatusPresentation(status, activeProviderId);

  return (
    <ScreenContainer>
      <View style={[styles.header, { marginBottom: spacing.lg }]}>
        <View style={styles.flex}>
          <Text style={[typography.label, { color: colors.textTertiary }]}>
            {formatLongDate(dayKey).toUpperCase()}
          </Text>
          <Text style={[typography.title, { color: colors.textPrimary, marginTop: 4 }]}>
            Activity
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open settings"
          onPress={() => router.push('/(tabs)/settings')}
          style={[
            styles.iconButton,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          <Ionicons name="settings-outline" size={20} color={colors.textPrimary} />
        </Pressable>
      </View>

      {status === TRACKING_STATUS.PERMISSION_DENIED ? (
        <StatusBanner
          tone="warning"
          title="Motion permission required"
          message="Step tracking is paused because physical activity / motion access is denied."
          actionLabel="Open Settings"
          onAction={openSystemAppSettings}
          style={{ marginBottom: spacing.lg }}
        />
      ) : null}

      {status === TRACKING_STATUS.SENSOR_UNAVAILABLE ? (
        <StatusBanner
          tone="warning"
          title="Hardware step sensor unavailable"
          message="No supported step counter or fallback sensor is active in this runtime. Use a native development or preview build on a physical device."
          style={{ marginBottom: spacing.lg }}
        />
      ) : null}

      {status === TRACKING_STATUS.FALLBACK_TRACKING ? (
        <StatusBanner
          tone="info"
          title="Accelerometer fallback active"
          message="No hardware step counter detected. Counts use a baseline software detector and may be less accurate."
          style={{ marginBottom: spacing.lg }}
        />
      ) : null}

      {status === TRACKING_STATUS.ERROR && lastError ? (
        <StatusBanner
          tone="error"
          title="Tracking error"
          message={lastError}
          style={{ marginBottom: spacing.lg }}
        />
      ) : null}

      <Card style={[styles.ringCard, { paddingVertical: spacing.xxl }]}>
        <ProgressRing size={236} strokeWidth={16} progress={progress.ratio}>
          <Text style={[typography.label, { color: colors.textTertiary }]}>STEPS TODAY</Text>
          <Text
            style={[
              typography.hero,
              styles.tabular,
              { color: colors.textPrimary, marginTop: 4 },
            ]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {formatSteps(progress.steps)}
          </Text>
          <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 4 }]}>
            of {formatSteps(progress.goal)} goal
          </Text>
        </ProgressRing>

        <View style={[styles.ringFooter, { marginTop: spacing.xl }]}>
          <View style={styles.ringStat}>
            <Text style={[typography.subhead, styles.tabular, { color: colors.textPrimary }]}>
              {progress.percentage}%
            </Text>
            <Text style={[typography.caption, { color: colors.textTertiary }]}>Complete</Text>
          </View>
          <View style={[styles.divider, { backgroundColor: colors.border }]} />
          <View style={styles.ringStat}>
            <Text style={[typography.subhead, styles.tabular, { color: colors.textPrimary }]}>
              {formatSteps(progress.remaining)}
            </Text>
            <Text style={[typography.caption, { color: colors.textTertiary }]}>
              {progress.goalMet ? 'Goal reached' : 'Remaining'}
            </Text>
          </View>
        </View>
      </Card>

      <View style={[styles.metricsRow, { marginTop: spacing.md, gap: spacing.md }]}>
        <MetricTile label="Distance" value={distanceText} caption={distanceCaption} />
        <MetricTile label="Active Time" value={durationText} caption={durationCaption} />
      </View>

      <View style={[styles.metricsRow, { marginTop: spacing.md, gap: spacing.md }]}>
        <MetricTile label="Active Energy" value={caloriesText} caption={caloriesCaption} />
        <MetricTile
          label="Status"
          value={statusMeta.shortLabel}
          caption={
            lastEventWallMs
              ? `Updated ${formatTimestamp(lastEventWallMs)}`
              : statusMeta.providerLabel
          }
        />
      </View>

      <Card style={{ marginTop: spacing.md }}>
        <View style={styles.sectionHeader}>
          <Text style={[typography.subhead, { color: colors.textPrimary }]}>Hourly Activity</Text>
          <Text style={[typography.caption, { color: colors.textTertiary }]}>Local day</Text>
        </View>
        <View style={{ marginTop: spacing.md }}>
          <HourlyBarChart hourly={hourly} />
        </View>
      </Card>

      {daily?.attributionNotes ? (
        <Text
          style={[
            typography.caption,
            { color: colors.textTertiary, marginTop: spacing.md, paddingHorizontal: 4 },
          ]}
        >
          Note: {daily.attributionNotes}
        </Text>
      ) : null}
    </ScreenContainer>
  );
}

function getStatusPresentation(status, providerId) {
  const providerLabel = PROVIDER_LABELS[providerId] || 'No provider';
  switch (status) {
    case TRACKING_STATUS.TRACKING:
      return { shortLabel: 'Active', providerLabel };
    case TRACKING_STATUS.FALLBACK_TRACKING:
      return { shortLabel: 'Fallback', providerLabel };
    case TRACKING_STATUS.PERMISSION_DENIED:
      return { shortLabel: 'No Access', providerLabel };
    case TRACKING_STATUS.SENSOR_UNAVAILABLE:
      return { shortLabel: 'Unavailable', providerLabel };
    case TRACKING_STATUS.INITIALIZING:
      return { shortLabel: 'Starting', providerLabel };
    case TRACKING_STATUS.PAUSED:
      return { shortLabel: 'Paused', providerLabel };
    case TRACKING_STATUS.ERROR:
      return { shortLabel: 'Error', providerLabel };
    default:
      return { shortLabel: 'Idle', providerLabel };
  }
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ringCard: {
    alignItems: 'center',
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
  ringFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    justifyContent: 'space-evenly',
  },
  ringStat: {
    alignItems: 'center',
    minWidth: 100,
  },
  divider: {
    width: StyleSheet.hairlineWidth,
    height: 28,
  },
  metricsRow: {
    flexDirection: 'row',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
});
