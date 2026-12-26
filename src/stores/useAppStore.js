import { create } from 'zustand';
import { DEFAULT_PREFERENCES } from '@/repositories/preferencesRepository';
import { saveSettings, loadSettings } from '@/features/settings/settingsService';
import { getCurrentDatabaseSchemaVersion, getLastDatabaseError } from '@/database/client';

/**
 * Application-level UI state (bootstrap, preferences, theme, onboarding, DB error).
 */
export const useAppStore = create((set, get) => ({
  ready: false,
  bootstrapError: null,
  schemaVersion: 0,
  preferences: { ...DEFAULT_PREFERENCES },

  initialize: async () => {
    try {
      const [preferences, schemaVersion] = await Promise.all([
        loadSettings(),
        getCurrentDatabaseSchemaVersion(),
      ]);
      set({
        ready: true,
        bootstrapError: null,
        schemaVersion,
        preferences,
      });
      return preferences;
    } catch (error) {
      set({
        ready: true,
        bootstrapError:
          getLastDatabaseError() ||
          (error ? String(error.message || error) : 'Failed to initialize local database.'),
      });
      return null;
    }
  },

  updatePreferences: async (partial) => {
    const updated = await saveSettings(partial);
    set({ preferences: updated });
    return updated;
  },

  completeOnboarding: async (partial = {}) => {
    return get().updatePreferences({
      ...partial,
      onboardingCompleted: true,
    });
  },
}));
