/**
 * Token values mirrored from `global.css`, for the places Tailwind classes cannot reach:
 * SVG props, icon colors, and shadow definitions.
 *
 * `global.css` is the source of truth. Change it first, then mirror the value here.
 */

export const colors = {
  canvas: '#f8f6fc',
  card: '#f1ecfa',
  cardWarm: '#faf5f2',
  wave: '#e9e1f5',
  waveWarm: '#efe3ea',
  line: '#ded5ef',
  ink: '#24134f',
  inkSoft: '#635580',
  primary: '#5b3fc8',
  primarySoft: '#ebe5fb',
  lilac: '#a18ade',
  lilacDeep: '#7d63d6',
  peach: '#ffd0b8',
  scrim: 'rgba(36, 19, 79, 0.32)',
  tagPill: 'rgba(255, 255, 255, 0.82)',
  onPrimary: '#ffffff',
  danger: '#b3261e',
} as const;

export type ColorName = keyof typeof colors;

export const radii = {
  card: 20,
  tile: 18,
  sheet: 28,
} as const;

export const fonts = {
  heading: 'Sora_600SemiBold',
  headingBold: 'Sora_700Bold',
  body: 'SourceSans3_400Regular',
  bodyMedium: 'SourceSans3_500Medium',
  bodySemibold: 'SourceSans3_600SemiBold',
} as const;

/** Horizontal screen gutter, in logical pixels. */
export const gutter = 20;

/** A token color at partial opacity, for shadows that must follow the palette. */
function withAlpha(hex: string, alpha: number): string {
  const value = Number.parseInt(hex.slice(1), 16);

  return `rgba(${String((value >> 16) & 255)}, ${String((value >> 8) & 255)}, ${String(value & 255)}, ${String(alpha)})`;
}

/**
 * `boxShadow` for the create buttons, each its own: a tight edge that seats it on whatever is
 * beneath, and a soft one that lifts it. The note's is violet, the colour it is filled with.
 */
export const createShadow = {
  quiet: `0px 1px 3px ${withAlpha(colors.ink, 0.12)}, 0px 8px 20px ${withAlpha(colors.ink, 0.14)}`,
  primary: `0px 1px 3px ${withAlpha(colors.ink, 0.2)}, 0px 8px 20px ${withAlpha(colors.primary, 0.36)}`,
} as const;

/** `boxShadow` for small controls that float over a scene or a page, such as the formatting bar. */
export const floatingPillShadow = `0px 6px 16px ${withAlpha(colors.ink, 0.1)}`;

/** `boxShadow` for a sheet: ink, cast upward onto the screen it covers. */
export const sheetShadow = `0px -8px 28px ${withAlpha(colors.ink, 0.18)}`;
