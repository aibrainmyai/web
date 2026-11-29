/**
 * MYai design tokens. Neutral graphite surfaces with one restrained teal accent,
 * used sparingly (primary actions, links, focus) so the UI reads calm and professional.
 * The same values are mirrored as CSS variables in ../tokens.css for Tailwind on the web.
 * Mobile (phase 3) reads this file directly.
 */
export const colors = {
  bg: "#0A0A0B",
  bgDeep: "#070708",
  surface: "#111113",
  surfaceRaised: "#19191C",
  border: "#27272B",
  primary: "#0D7F72",
  primarySoft: "#45B5A5",
  secondary: "#0A675D",
  highlight: "#9ADCD1",
  text: "#EDEDEF",
  textMuted: "#8E8E96",
  danger: "#E5484D",
  success: "#30A46C",
  jarvis: "#8E8E96",
} as const;

export const radii = { sm: 8, md: 12, lg: 20, xl: 28, full: 9999 } as const;

export const spacing = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 } as const;

export const motion = { fast: 120, base: 200, slow: 320 } as const;

/** Primary actions: teal to deeper teal. */
export const brandGradient = [colors.primary, colors.secondary] as const;

export type ColorToken = keyof typeof colors;
