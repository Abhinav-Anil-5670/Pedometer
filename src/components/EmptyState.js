import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '@/theme/ThemeProvider';

export function EmptyState({ icon = 'footsteps-outline', title, message, action = null }) {
  const { colors, spacing, typography } = useTheme();
  return (
    <View style={[styles.container, { paddingVertical: spacing.xxxl }]}>
      <View
        style={[
          styles.iconWrap,
          { backgroundColor: colors.surfaceSubtle, borderRadius: 999 },
        ]}
      >
        <Ionicons name={icon} size={28} color={colors.textSecondary} />
      </View>
      <Text
        style={[
          typography.heading,
          { color: colors.textPrimary, marginTop: spacing.lg, textAlign: 'center' },
        ]}
      >
        {title}
      </Text>
      <Text
        style={[
          typography.body,
          {
            color: colors.textSecondary,
            marginTop: spacing.sm,
            textAlign: 'center',
            maxWidth: 300,
          },
        ]}
      >
        {message}
      </Text>
      {action ? <View style={{ marginTop: spacing.xl }}>{action}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  iconWrap: {
    width: 60,
    height: 60,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
