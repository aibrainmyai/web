/**
 * MyAI design tokens: a dark hologram palette with electric blue and violet as the brand colours.
 * The same values are mirrored as CSS variables in ../tokens.css for Tailwind on the web; change both together.
 * Mobile (phase 3) reads this file directly.
 */
export const colors = {
  bg: "#07070E",
  bgDeep: "#040409",
  surface: "#0D0D1A",
  surfaceRaised: "#15152A",
  border: "#24243F",
  primary: "#299BFF",
  primarySoft: "#7CC0FF",
  secondary: "#7C3AED",
  secondarySoft: "#B9A2FF",
  highlight: "#C4B5FD",
  text: "#ECECF6",
  textMuted: "#9C9CB8",
  danger: "#F0525A",
  success: "#34C77B",
  /** HUD labels: a cool steel, distinct from muted body text. */
  jarvis: "#A5B4D6",
} as const;

/** Brand treatment: electric blue to violet. */
export const brandGradient = [colors.primary, colors.secondary] as const;

/** The four hologram states. "speaking" covers a streaming answer and read-aloud speech. */
export type HoloState = "idle" | "listening" | "thinking" | "speaking";

export type PersonaPalette = {
  /** Status dot, borders, selected persona. */
  accent: string;
  /** Persona name and other text on dark surfaces (lighter than the accent for contrast). */
  text: string;
  /** Hologram colours, all within the persona's accent; thinking is hue-shifted so it reads differently from speaking. */
  states: Record<HoloState, string>;
};

export const personaPalettes = {
  "hang-tuah": {
    accent: "#299BFF",
    text: "#7CC0FF",
    states: { idle: "#BFE0FF", listening: "#7CC0FF", thinking: "#40E0FF", speaking: "#299BFF" },
  },
  "hang-jebat": {
    accent: "#8B5CF6",
    text: "#B9A2FF",
    states: { idle: "#E2D9FF", listening: "#B9A2FF", thinking: "#F472D0", speaking: "#8B5CF6" },
  },
  "hang-lekir": {
    accent: "#F5B83D",
    text: "#FFD07A",
    states: { idle: "#FFEBC2", listening: "#FFD07A", thinking: "#FF8A3D", speaking: "#F5B83D" },
  },
} as const satisfies Record<string, PersonaPalette>;

/** Colours of the three.js hologram scene and its panel. */
export const hologram = {
  bg: "#05050C",
  ambient: "#B8C0E0",
  key: "#FFF6EE",
  floor: "#0A0A14",
  grid: "#1E2240",
  gridMinor: "#11132A",
  wall: "#0D0E1C",
  metal: "#15172A",
  glass: "#A9B8FF",
} as const;

export const radii = { sm: 8, md: 12, lg: 20, xl: 28, full: 9999 } as const;

export const spacing = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 } as const;

export const motion = { fast: 120, base: 200, slow: 320 } as const;

export type ColorToken = keyof typeof colors;
