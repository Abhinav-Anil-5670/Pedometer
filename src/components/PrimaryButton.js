import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native';
import { useTheme } from '@/theme/ThemeProvider';

export function PrimaryButton({
  title,
  onPress,
  variant = 'primary',
  disabled = false,
  loading = false,
  style = null,
  accessibilityLabel = null,
}) {
  const { colors, radii } = useTheme();

  const isSecondary = variant === 'secondary';
  const isGhost = variant === 'ghost';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || title}
      disabled={disabled || loading}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        {
          borderRadius: radii.md,
          backgroundColor: isGhost
            ? 'transparent'
            : isSecondary
              ? colors.surfaceSubtle
              : pressed
                ? colors.accentPressed
                : colors.accent,
          borderColor: isSecondary ? colors.border : 'transparent',
          borderWidth: isSecondary ? StyleSheet.hairlineWidth : 0,
          opacity: disabled ? 0.5 : pressed ? 0.88 : 1,
        },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={isSecondary || isGhost ? colors.accent : colors.accentText} />
      ) : (
        <Text
          style={[
            styles.label,
            {
              color: isGhost || isSecondary ? colors.textPrimary : colors.accentText,
            },
          ]}
        >
          {title}
        </Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 48,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    fontSize: 15,
    fontWeight: '600',
  },
});
