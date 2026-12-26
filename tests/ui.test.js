import React from 'react';
import { render } from '@testing-library/react-native';
import { createInMemorySqliteDatabase } from './helpers/inMemorySqlite';
import { __setDatabaseForTesting } from '@/database/client';
import { runMigrations } from '@/database/schema';
import { useAppStore } from '@/stores/useAppStore';
import { useActivityStore } from '@/stores/useActivityStore';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { TRACKING_STATUS } from '@/constants/tracking';
import DashboardScreen from '../app/(tabs)/index';
import HistoryScreen from '../app/(tabs)/history';
import WorkoutsScreen from '../app/(tabs)/workouts';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  useFocusEffect: (cb) => {
    const ReactLib = require('react');
    ReactLib.useEffect(() => {
      cb();
    }, [cb]);
  },
}));

jest.mock('@expo/vector-icons', () => ({
  Ionicons: 'Ionicons',
}));

function renderWithTheme(node) {
  return render(<ThemeProvider>{node}</ThemeProvider>);
}

describe('UI Screens & Application Store Flows', () => {
  let db;

  beforeEach(async () => {
    db = createInMemorySqliteDatabase();
    await runMigrations(db);
    __setDatabaseForTesting(db);

    useAppStore.setState({
      ready: true,
      bootstrapError: null,
      schemaVersion: 2,
      preferences: {
        dailyStepGoal: 10000,
        heightCm: null,
        weightKg: null,
        unitSystem: 'metric',
        manualStepLengthM: null,
        themeMode: 'light',
        onboardingCompleted: false,
        foregroundServiceEnabled: false,
        updatedAtMs: 0,
      },
    });

    useActivityStore.setState({
      dayKey: '2026-12-25',
      daily: null,
      hourly: [],
      loading: false,
      status: TRACKING_STATUS.IDLE,
      activeProviderId: 'none',
      capabilities: null,
      lastError: null,
      lastEventWallMs: null,
    });
  });

  afterEach(async () => {
    __setDatabaseForTesting(null);
    await db.closeAsync();
  });

  test('renders zero-step dashboard accurately without fake data', async () => {
    const view = await renderWithTheme(<DashboardScreen />);
    expect(view.getByText('0')).toBeTruthy();
    expect(view.getByText('of 10,000 goal')).toBeTruthy();
    expect(view.getByText('0%')).toBeTruthy();
    expect(view.getByText('10,000')).toBeTruthy();
    expect(view.getByText('Add weight in Settings')).toBeTruthy();
  });

  test('shows permission denied banner when motion access is denied', async () => {
    useActivityStore.setState({ status: TRACKING_STATUS.PERMISSION_DENIED });
    const view = await renderWithTheme(<DashboardScreen />);
    expect(view.getByText('Motion permission required')).toBeTruthy();
  });

  test('shows sensor unavailable banner when no sensor is supported', async () => {
    useActivityStore.setState({ status: TRACKING_STATUS.SENSOR_UNAVAILABLE });
    const view = await renderWithTheme(<DashboardScreen />);
    expect(view.getByText('Hardware step sensor unavailable')).toBeTruthy();
  });

  test('reflects persisted goal updates, theme mode, and onboarding completion', async () => {
    await useAppStore.getState().completeOnboarding({ dailyStepGoal: 7500 });
    await useAppStore.getState().updatePreferences({ themeMode: 'dark' });

    const reloaded = await useAppStore.getState().initialize();
    expect(reloaded.onboardingCompleted).toBe(true);
    expect(reloaded.dailyStepGoal).toBe(7500);
    expect(reloaded.themeMode).toBe('dark');
  });

  test('renders history empty state and workouts placeholder cleanly', async () => {
    const historyView = await renderWithTheme(<HistoryScreen />);
    expect(await historyView.findByText('No history yet')).toBeTruthy();

    const workoutsView = await renderWithTheme(<WorkoutsScreen />);
    expect(workoutsView.getByText('Walking workouts coming later')).toBeTruthy();
  });
});
