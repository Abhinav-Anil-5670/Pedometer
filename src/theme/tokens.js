/**
 * Centralized design tokens with restrained green accent palette.
 * High-contrast, clean surfaces without excessive gradients or glassmorphism.
 */

export const LIGHT_COLORS = Object.freeze({
  background: '#F6F8F6',
  surface: '#FFFFFF',
  surfaceSubtle: '#EEF2EE',
  border: '#DCE2DC',
  textPrimary: '#111814',
  textSecondary: '#4E5D53',
  textTertiary: '#738278',
  accent: '#15803D',
  accentPressed: '#166534',
  accentSoft: '#E6F4EA',
  accentText: '#FFFFFF',
  ringTrack: '#E3EAE4',
  warningBg: '#FEF6E7',
  warningBorder: '#F2D094',
  warningText: '#7C4A03',
  errorBg: '#FDECEC',
  errorBorder: '#F3B8B8',
  errorText: '#8E1E1E',
  infoBg: '#EDF3F0',
  infoBorder: '#C7D8CD',
  infoText: '#23422E',
  chartBar: '#15803D',
  chartBarMuted: '#B7D4C0',
  chartBarEmpty: '#E5EBE6',
  tabBarBg: '#FFFFFF',
  tabBarBorder: '#E1E6E1',
});

export const DARK_COLORS = Object.freeze({
  background: '#0D120F',
  surface: '#151D18',
  surfaceSubtle: '#1D2721',
  border: '#28352D',
  textPrimary: '#F0F5F1',
  textSecondary: '#A8B8AD',
  textTertiary: '#7A8C80',
  accent: '#4ADE80',
  accentPressed: '#22C55E',
  accentSoft: '#152E1E',
  accentText: '#0B160F',
  ringTrack: '#223027',
  warningBg: '#2A2112',
  warningBorder: '#5C441A',
  warningText: '#F6C873',
  errorBg: '#2C1616',
  errorBorder: '#5E2626',
  errorText: '#F7A3A3',
  infoBg: '#16241B',
  infoBorder: '#2A4233',
  infoText: '#B7E1C4',
  chartBar: '#4ADE80',
  chartBarMuted: '#2C5E3E',
  chartBarEmpty: '#1F2B23',
  tabBarBg: '#121915',
  tabBarBorder: '#222E27',
});

export const SPACING = Object.freeze({
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
});

export const RADII = Object.freeze({
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  pill: 999,
});

export const TYPOGRAPHY = Object.freeze({
  hero: {
    fontSize: 48,
    lineHeight: 54,
    fontWeight: '700',
    letterSpacing: -1.5,
  },
  title: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: '700',
    letterSpacing: -0.6,
  },
  heading: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '600',
    letterSpacing: -0.3,
  },
  subhead: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '600',
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: '400',
  },
  caption: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '400',
  },
  label: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    letterSpacing: 0.4,
  },
});
