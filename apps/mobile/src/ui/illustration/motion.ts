/** Where a sprite is at one moment, relative to where it was drawn. Distances are scene units. */
export interface Pose {
  readonly x?: number;
  readonly y?: number;
  /** Degrees. */
  readonly turn?: number;
  /** Vertical scale. Passing through zero reads as a thin thing turning over. */
  readonly flip?: number;
  readonly opacity?: number;
}

/** A pose for every second of the scene. Must be a worklet: it runs on the UI thread. */
export type Motion = (seconds: number, reach: number) => Pose;

/** Slow back and forth, for clouds. */
export const drift =
  (distance: number, period: number, phase = 0): Motion =>
  (seconds) => {
    'worklet';

    return { x: distance * Math.sin((seconds / period) * Math.PI * 2 + phase) };
  };
