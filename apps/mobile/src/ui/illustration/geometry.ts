/**
 * Drawing helpers for the illustrations on note cards and project badges. Everything returns SVG path data, so a drawing made of hundreds
 * of leaflets or barbs still reaches the native renderer as a handful of `Path` elements.
 */

export type Point = readonly [x: number, y: number];

const fixed = (value: number): string => String(Math.round(value * 10) / 10);

const pair = ([x, y]: Point): string => `${fixed(x)} ${fixed(y)}`;

/** Deterministic noise: a drawing must look the same on every render and every device. */
export function createRandom(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `count + 1` evenly spaced samples of `at` over 0..1. */
export const sample = (count: number, at: (t: number) => Point): Point[] =>
  Array.from({ length: count + 1 }, (_, index) => at(index / count));

export const line = (points: readonly Point[]): string => `M${points.map(pair).join('L')}`;

export const polygon = (points: readonly Point[]): string => `${line(points)}Z`;

/** A Catmull-Rom spline through the points, as cubic segments. */
export function curve(points: readonly Point[], closed = false): string {
  const first = points[0];
  if (first === undefined) return '';

  const count = points.length;
  const at = (index: number): Point =>
    points[closed ? (index + count) % count : Math.min(count - 1, Math.max(0, index))] ?? first;
  let path = `M${pair(first)}`;

  for (let index = 0; index < (closed ? count : count - 1); index += 1) {
    const [before, from, to, after] = [at(index - 1), at(index), at(index + 1), at(index + 2)];
    const leave: Point = [from[0] + (to[0] - before[0]) / 6, from[1] + (to[1] - before[1]) / 6];
    const arrive: Point = [to[0] - (after[0] - from[0]) / 6, to[1] - (after[1] - from[1]) / 6];
    path += `C${pair(leave)} ${pair(arrive)} ${pair(to)}`;
  }

  return closed ? `${path}Z` : path;
}

export function dot([x, y]: Point, radius: number): string {
  const r = fixed(radius);
  const across = fixed(radius * 2);

  return `M${pair([x - radius, y])}a${r} ${r} 0 1 0 ${across} 0a${r} ${r} 0 1 0 -${across} 0`;
}

export const polar = ([x, y]: Point, radius: number, angle: number): Point => [
  x + Math.cos(angle) * radius,
  y + Math.sin(angle) * radius,
];

/** Maps local (along, across) coordinates onto a direction at an origin. */
export const orient =
  (origin: Point, angle: number) =>
  (along: number, across: number): Point => [
    origin[0] + Math.cos(angle) * along - Math.sin(angle) * across,
    origin[1] + Math.sin(angle) * along + Math.cos(angle) * across,
  ];

/** Direction of travel along a parametric curve. */
export function heading(at: (t: number) => Point, t: number): number {
  const [ax, ay] = at(t - 0.005);
  const [bx, by] = at(t + 0.005);

  return Math.atan2(by - ay, bx - ax);
}

export const cubic =
  (a: Point, b: Point, c: Point, d: Point) =>
  (t: number): Point => {
    const u = 1 - t;
    const mix = (i: 0 | 1): number =>
      u * u * u * a[i] + 3 * u * u * t * b[i] + 3 * u * t * t * c[i] + t * t * t * d[i];

    return [mix(0), mix(1)];
  };

/** Builds a drawing's geometry the first time it is needed, then shares it between every copy. */
export function once<T>(build: () => T): () => T {
  let built: { value: T } | undefined;

  return () => (built ??= { value: build() }).value;
}
