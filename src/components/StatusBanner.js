import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '@/theme/ThemeProvider';

export function StatusBanner({
  tone = 'info',
  title,
  message,
  actionLabel = null,
  onAction = null,
  style = null,
}) {
  const { colors, radii, spacing, typography } = useTheme();

  const palette =
    tone === 'warning'
      ? { bg: colors.warningBg, border: colors.warningBorder, text: colors.warningText }
      : tone === 'error'
        ? { bg: colors.errorBg, border: colors.errorBorder, text: colors.errorText }
        : { bg: colors.infoBg, border: colors.infoBorder, text: colors.infoText };

  return (
    <View
      style={[
        styles.banner,
        {
          backgroundColor: palette.bg,
          borderColor: palette.border,
          borderRadius: radii.md,
          padding: spacing.md,
        },
        style,
      ]}
    >
      <Text style={[typography.subhead, { color: palette.text, fontSize: 14 }]}>{title}</Text>
      {message ? (
        <Text style={[typography.caption, { color: palette.text, marginTop: 4 }]}>{message}</Text>
      ) : null}
      {actionLabel && onAction ? (
        <Pressable
          accessibilityRole="button"
          onPress={onAction}
          style={styles.action}
        >
          <Text style={[styles.actionText, { color: palette.text }]}>{actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    borderWidth: StyleSheet.hairlineWidth,
  },
  action: {
    marginTop: 8,
    minHeight: 36,
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
  actionText: {
    fontSize: 13,
    fontWeight: '700',
    textDecorationLine: 'underline',
  },
});
