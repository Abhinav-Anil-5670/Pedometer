import React from 'react';
import { Text, View } from 'react-native';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Card } from '@/components/Card';
import { EmptyState } from '@/components/EmptyState';
import { useTheme } from '@/theme/ThemeProvider';

/**
 * Architectural destination for future dedicated walking workouts (Phase 4).
 * Intentionally contains no fake controls, routes, or simulated workout data.
 */
export default function WorkoutsScreen() {
  const { colors, spacing, typography } = useTheme();

  return (
    <ScreenContainer>
      <Text style={[typography.title, { color: colors.textPrimary, marginBottom: spacing.lg }]}>
        Workouts
      </Text>

      <Card>
        <EmptyState
          icon="walk-outline"
          title="Walking workouts coming later"
          message="Dedicated walking workout sessions will be introduced in a later development phase. The Phase 1 event bus and database schema are already prepared so future workouts will not double-count daily steps."
        />
      </Card>

      <Card subtle style={{ marginTop: spacing.md }}>
        <Text style={[typography.subhead, { color: colors.textPrimary }]}>
          Planned for Phase 4 & 5
        </Text>
        <View style={{ marginTop: spacing.sm, gap: 6 }}>
          <Text style={[typography.caption, { color: colors.textSecondary }]}>
            • Start, pause, resume, and save walking sessions
          </Text>
          <Text style={[typography.caption, { color: colors.textSecondary }]}>
            • Live cadence and stride estimation
          </Text>
          <Text style={[typography.caption, { color: colors.textSecondary }]}>
            • Opt-in GPS route tracking and personal stride calibration
          </Text>
        </View>
      </Card>
    </ScreenContainer>
  );
}
