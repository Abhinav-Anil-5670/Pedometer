import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { HourlyBarChart } from '@/components/HourlyBarChart';
import { useTheme } from '@/theme/ThemeProvider';
import { useAppStore } from '@/stores/useAppStore';
import { useActivityStore } from '@/stores/useActivityStore';
import { loadActivityHistory, loadHistoryDayDetail } from '@/features/history/historyService';
import { computeGoalProgress } from '@/engine/metrics/activityMetrics';
import { formatDayKeyLabel, formatLongDate, shiftDayKey } from '@/utils/calendar';
import { formatCalories, formatDistance, formatDuration, formatSteps } from '@/utils/format';

export default function HistoryScreen() {
  const { colors, radii, spacing, typography } = useTheme();
  const unitSystem = useAppStore((s) => s.preferences.unitSystem);
  const currentGoal = useAppStore((s) => s.preferences.dailyStepGoal);

  const todayKey = useActivityStore((s) => s.dayKey);
  const [selectedDayKey, setSelectedDayKey] = useState(todayKey);
  const [historyRows, setHistoryRows] = useState([]);
  const [selectedDetail, setSelectedDetail] = useState({ daily: null, hourly: [] });
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async (targetDay) => {
    setLoading(true);
    try {
      const [rows, detail] = await Promise.all([
        loadActivityHistory(90, 0),
        loadHistoryDayDetail(targetDay),
      ]);
      setHistoryRows(rows);
      setSelectedDetail(detail);
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      refresh(selectedDayKey);
    }, [refresh, selectedDayKey])
  );

  function handleShiftDay(delta) {
    const next = shiftDayKey(selectedDayKey, delta);
    if (!next || next > todayKey) return;
    setSelectedDayKey(next);
  }

  const daily = selectedDetail.daily;
  const dayProgress = computeGoalProgress(daily?.steps ?? 0, daily?.goalSnapshot ?? currentGoal);

  return (
    <ScreenContainer>
      <Text style={[typography.title, { color: colors.textPrimary, marginBottom: spacing.lg }]}>
        History
      </Text>

      <Card>
        <View style={styles.navRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Previous day"
            onPress={() => handleShiftDay(-1)}
            style={styles.navBtn}
          >
            <Ionicons name="chevron-back" size={20} color={colors.textPrimary} />
          </Pressable>
          <View style={styles.navCenter}>
            <Text style={[typography.subhead, { color: colors.textPrimary }]}>
              {formatDayKeyLabel(selectedDayKey, todayKey)}
            </Text>
            <Text style={[typography.caption, { color: colors.textTertiary }]}>
              {formatLongDate(selectedDayKey)}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Next day"
            disabled={selectedDayKey >= todayKey}
            onPress={() => handleShiftDay(1)}
            style={[styles.navBtn, { opacity: selectedDayKey >= todayKey ? 0.35 : 1 }]}
          >
            <Ionicons name="chevron-forward" size={20} color={colors.textPrimary} />
          </Pressable>
        </View>

        {daily ? (
          <View style={{ marginTop: spacing.lg }}>
            <View style={styles.summaryTop}>
              <Text style={[typography.hero, styles.tabular, { color: colors.textPrimary, fontSize: 38, lineHeight: 44 }]}>
                {formatSteps(daily.steps)}
              </Text>
              <Text style={[typography.caption, { color: colors.accent, fontWeight: '600' }]}>
                {dayProgress.percentage}% of {formatSteps(dayProgress.goal)}
              </Text>
            </View>
            <View style={[styles.detailMetaRow, { marginTop: spacing.md }]}>
              <Text style={[typography.caption, { color: colors.textSecondary }]}>
                Distance: {formatDistance(daily.estimatedDistanceM, unitSystem)}
              </Text>
              <Text style={[typography.caption, { color: colors.textSecondary }]}>
                Time: {formatDuration(daily.estimatedActiveSeconds)}
              </Text>
              <Text style={[typography.caption, { color: colors.textSecondary }]}>
                Energy: {formatCalories(daily.estimatedActiveCaloriesKcal)}
              </Text>
            </View>
            <View style={{ marginTop: spacing.lg }}>
              <HourlyBarChart hourly={selectedDetail.hourly} height={84} />
            </View>
            {daily.attributionNotes ? (
              <Text style={[typography.caption, { color: colors.textTertiary, marginTop: spacing.sm }]}>
                {daily.attributionNotes}
              </Text>
            ) : null}
          </View>
        ) : (
          <View style={{ paddingVertical: spacing.xl, alignItems: 'center' }}>
            <Text style={[typography.body, { color: colors.textSecondary }]}>
              {loading ? 'Loading day...' : 'No recorded steps for this date.'}
            </Text>
          </View>
        )}
      </Card>

      <Text
        style={[
          typography.subhead,
          { color: colors.textPrimary, marginTop: spacing.xxl, marginBottom: spacing.md },
        ]}
      >
        Recorded Days
      </Text>

      {historyRows.length === 0 ? (
        <Card>
          <EmptyState
            icon="calendar-outline"
            title="No history yet"
            message="Daily totals will appear here automatically once verified step increments are recorded on your device."
          />
        </Card>
      ) : (
        <View style={{ gap: spacing.sm }}>
          {historyRows.map((row) => {
            const prog = computeGoalProgress(row.steps, row.goalSnapshot);
            const selected = row.dayKey === selectedDayKey;
            return (
              <Pressable
                key={row.dayKey}
                onPress={() => setSelectedDayKey(row.dayKey)}
                style={[
                  styles.historyRow,
                  {
                    backgroundColor: selected ? colors.accentSoft : colors.surface,
                    borderColor: selected ? colors.accent : colors.border,
                    borderRadius: radii.md,
                    padding: spacing.md,
                  },
                ]}
              >
                <View style={styles.flex}>
                  <Text style={[typography.subhead, { color: colors.textPrimary, fontSize: 15 }]}>
                    {formatDayKeyLabel(row.dayKey, todayKey)}
                  </Text>
                  <Text style={[typography.caption, { color: colors.textTertiary, marginTop: 2 }]}>
                    {row.dayKey} · {formatDistance(row.estimatedDistanceM, unitSystem)}
                  </Text>
                </View>
                <View style={styles.historyRight}>
                  <Text style={[typography.subhead, styles.tabular, { color: colors.textPrimary }]}>
                    {formatSteps(row.steps)}
                  </Text>
                  <Text
                    style={[
                      typography.caption,
                      {
                        color: prog.goalMet ? colors.accent : colors.textTertiary,
                        fontWeight: prog.goalMet ? '600' : '400',
                      },
                    ]}
                  >
                    {prog.percentage}% goal
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      )}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  navBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navCenter: {
    alignItems: 'center',
    flex: 1,
  },
  summaryTop: {
    alignItems: 'center',
  },
  detailMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  historyRight: {
    alignItems: 'flex-end',
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
});
