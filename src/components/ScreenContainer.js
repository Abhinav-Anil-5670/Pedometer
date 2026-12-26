import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTheme } from '@/theme/ThemeProvider';

export function ScreenContainer({
  children,
  scroll = true,
  edges = ['top', 'left', 'right'],
  contentContainerStyle = null,
}) {
  const { colors, spacing } = useTheme();

  if (!scroll) {
    return (
      <SafeAreaView edges={edges} style={[styles.root, { backgroundColor: colors.background }]}>
        <View style={[styles.flex, { paddingHorizontal: spacing.lg }]}>{children}</View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={edges} style={[styles.root, { backgroundColor: colors.background }]}>
      <ScrollView
        contentContainerStyle={[
          {
            paddingHorizontal: spacing.lg,
            paddingTop: spacing.md,
            paddingBottom: spacing.xxxl,
          },
          contentContainerStyle,
        ]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  flex: { flex: 1 },
});
