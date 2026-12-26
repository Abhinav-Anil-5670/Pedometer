import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '@/theme/ThemeProvider';

export function MetricTile({ label, value, caption = null, style = null }) {
  const { colors, radii, spacing, typography } = useTheme();
  return (
    <View
      style={[
        styles.tile,
        {
          backgroundColor: colors.surface,
          borderColor: colors.border,
          borderRadius: radii.lg,
          padding: spacing.md,
        },
        style,
      ]}
    >
      <Text style={[typography.label, { color: colors.textTertiary }]}>
        {label.toUpperCase()}
      </Text>
      <Text
        style={[
          styles.value,
          { color: colors.textPrimary, marginTop: spacing.xs },
        ]}
        numberOfLines={1}
        adjustsFontSizeToFit
      >
        {value}
      </Text>
      {caption ? (
        <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]} numberOfLines={2}>
          {caption}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    flex: 1,
    borderWidth: StyleSheet.hairlineWidth,
  },
  value: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
