import React, { useEffect } from 'react';
import { ActivityIndicator, AppState, StyleSheet, Text, View } from 'react-native';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { hideAsync, preventAutoHideAsync } from 'expo-splash-screen';
import { ThemeProvider, useTheme } from '@/theme/ThemeProvider';
import { useAppStore } from '@/stores/useAppStore';
import { useActivityStore } from '@/stores/useActivityStore';
import { loadTodayActivitySnapshot } from '@/features/activity/activityService';
import { getTrackingEngine } from '@/engine/tracking/engineInstance';
import { PrimaryButton } from '@/components/PrimaryButton';

preventAutoHideAsync().catch(() => {});

function AppContent() {
  const { colors, isDark, typography } = useTheme();
  const router = useRouter();
  const segments = useSegments();

  const ready = useAppStore((s) => s.ready);
  const bootstrapError = useAppStore((s) => s.bootstrapError);
  const onboardingCompleted = useAppStore((s) => s.preferences.onboardingCompleted);
  const initialize = useAppStore((s) => s.initialize);
  const setDailySnapshot = useActivityStore((s) => s.setDailySnapshot);

  useEffect(() => {
    let active = true;
    (async () => {
      const prefs = await initialize();
      if (!active) return;
      if (prefs) {
        try {
          const snapshot = await loadTodayActivitySnapshot();
          if (active) setDailySnapshot(snapshot);
        } catch {
          // Non-fatal; dashboard displays loading/empty recovery
        }
        if (prefs.onboardingCompleted) {
          getTrackingEngine().start().catch(() => {});
        }
      }
      hideAsync().catch(() => {});
    })();

    return () => {
      active = false;
    };
  }, [initialize, setDailySnapshot]);

  // Reconcile/refresh day rollover and sensor flush when returning to foreground
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && useAppStore.getState().preferences.onboardingCompleted) {
        getTrackingEngine().handleAppForeground().catch(() => {});
        loadTodayActivitySnapshot()
          .then((snap) => setDailySnapshot(snap))
          .catch(() => {});
      }
    });
    return () => subscription.remove();
  }, [setDailySnapshot]);

  // Route gate between onboarding and main tabs
  useEffect(() => {
    if (!ready || bootstrapError) return;
    const inOnboarding = segments[0] === 'onboarding';
    if (!onboardingCompleted && !inOnboarding) {
      router.replace('/onboarding');
    } else if (onboardingCompleted && inOnboarding) {
      router.replace('/(tabs)');
    }
  }, [ready, bootstrapError, onboardingCompleted, segments, router]);

  if (!ready) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <ActivityIndicator size="large" color={colors.accent} />
      </View>
    );
  }

  if (bootstrapError) {
    return (
      <View style={[styles.center, styles.errorWrap, { backgroundColor: colors.background }]}>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <Text style={[typography.heading, { color: colors.textPrimary, textAlign: 'center' }]}>
          Local storage unavailable
        </Text>
        <Text
          style={[
            typography.body,
            { color: colors.textSecondary, textAlign: 'center', marginTop: 10 },
          ]}
        >
          Your saved activity data was not deleted. The database could not be initialized:
        </Text>
        <Text
          style={[
            typography.caption,
            { color: colors.errorText, textAlign: 'center', marginTop: 8 },
          ]}
        >
          {bootstrapError}
        </Text>
        <PrimaryButton
          title="Retry"
          onPress={() => initialize()}
          style={{ marginTop: 20, minWidth: 160 }}
        />
      </View>
    );
  }

  return (
    <>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Screen name="onboarding" options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
</Stack>
    </>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <AppContent />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorWrap: {
    paddingHorizontal: 28,
  },
});
