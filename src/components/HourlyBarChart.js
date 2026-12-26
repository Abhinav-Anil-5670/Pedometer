import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import { useTheme } from '@/theme/ThemeProvider';

/**
 * Clean 24-hour SVG bar chart displaying persisted hourly step buckets.
 * Visually differentiates reliable vs approximate (delayed-batch) buckets.
 */
export function HourlyBarChart({ hourly = [], height = 104 }) {
  const { colors, typography } = useTheme();

  const buckets = Array.from({ length: 24 }, (_, hour) => {
    const match = hourly.find((item) => item.hour === hour);
    return {
      hour,
      steps: match ? match.steps : 0,
      reliable: match ? match.attributedReliable !== false : true,
    };
  });

  const maxSteps = Math.max(100, ...buckets.map((b) => b.steps));
  const hasAny = buckets.some((b) => b.steps > 0);
  const viewWidth = 24 * 12;
  const barWidth = 8;

  return (
    <View>
      <View style={styles.chartWrapper}>
        <Svg width="100%" height={height} viewBox={`0 0 ${viewWidth} ${height}`}>
          {buckets.map((bucket, idx) => {
            const x = idx * 12 + 2;
            const rawHeight = bucket.steps > 0 ? Math.max(6, (bucket.steps / maxSteps) * (height - 8)) : 4;
            const y = height - rawHeight;
            const fill =
              bucket.steps === 0
                ? colors.chartBarEmpty
                : bucket.reliable
                  ? colors.chartBar
                  : colors.chartBarMuted;
            return (
              <Rect
                key={bucket.hour}
                x={x}
                y={y}
                width={barWidth}
                height={rawHeight}
                rx={3}
                ry={3}
                fill={fill}
              />
            );
          })}
        </Svg>
      </View>
      <View style={styles.axisRow}>
        <Text style={[typography.caption, { color: colors.textTertiary }]}>12 AM</Text>
        <Text style={[typography.caption, { color: colors.textTertiary }]}>6 AM</Text>
        <Text style={[typography.caption, { color: colors.textTertiary }]}>12 PM</Text>
        <Text style={[typography.caption, { color: colors.textTertiary }]}>6 PM</Text>
        <Text style={[typography.caption, { color: colors.textTertiary }]}>11 PM</Text>
      </View>
      {!hasAny ? (
        <Text style={[typography.caption, styles.hint, { color: colors.textTertiary }]}>
          Hourly distribution appears as verified step observations are recorded.
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  chartWrapper: {
    width: '100%',
  },
  axisRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 6,
  },
  hint: {
    marginTop: 8,
  },
});
