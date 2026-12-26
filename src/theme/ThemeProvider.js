import React, { createContext, useContext, useMemo } from 'react';
import { useColorScheme } from 'react-native';
import { DARK_COLORS, LIGHT_COLORS, RADII, SPACING, TYPOGRAPHY } from '@/theme/tokens';
import { useAppStore } from '@/stores/useAppStore';

const ThemeContext = createContext({
  isDark: false,
  mode: 'light',
  preference: 'system',
  colors: LIGHT_COLORS,
  spacing: SPACING,
  radii: RADII,
  typography: TYPOGRAPHY,
});

export function ThemeProvider({ children }) {
  const systemScheme = useColorScheme();
  const themePreference = useAppStore((s) => s.preferences.themeMode);

  const value = useMemo(() => {
    const resolved =
      themePreference === 'dark'
        ? 'dark'
        : themePreference === 'light'
          ? 'light'
          : systemScheme === 'dark'
            ? 'dark'
            : 'light';
    const isDark = resolved === 'dark';
    return {
      isDark,
      mode: resolved,
      preference: themePreference || 'system',
      colors: isDark ? DARK_COLORS : LIGHT_COLORS,
      spacing: SPACING,
      radii: RADII,
      typography: TYPOGRAPHY,
    };
  }, [systemScheme, themePreference]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  return useContext(ThemeContext);
}
