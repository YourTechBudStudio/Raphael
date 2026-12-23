import { createRandom, dot, polygon, type Point } from './geometry';

/** Pieces both landscapes and badges are built from. */

export interface Billow {
  readonly body: string;
  readonly light: string;
}

export type Lobe = readonly [x: number, y: number, radius: number];

/** A soft rounded mass in two flat tones, for clouds and foliage. Each lobe grows a few more. */
export function billow(lobes: readonly Lobe[], seed: number): Billow {
  const random = createRandom(seed);
  const all = lobes.flatMap(([x, y, r]): Lobe[] => [
    [x, y, r],
    ...[-2.7, -1.6, -0.5].map((angle): Lobe => {
      const turn = angle + (random() - 0.5) * 0.4;

      return [x + Math.cos(turn) * r * 0.55, y + Math.sin(turn) * r * 0.55, r * 0.62];
    }),
  ]);
  const layer = (shift: number, scale: number): string =>
    all.map(([x, y, r]) => dot([x - r * shift, y - r * shift], r * scale)).join('');

  return { body: layer(0, 1), light: layer(0.13, 0.85) };
}

/** A rank of plain firs along a rolling line. */
export function firs(base: number, tall: number, seed: number, width = 420): string {
  const grow = createRandom(seed);
  let trees = '';
  for (let tx = -4; tx < width + 4; tx += tall * (0.42 + grow() * 0.3)) {
    const height = tall * (0.7 + grow() * 0.45);
    trees += fir(tx, base + Math.sin(tx * 0.022 + seed) * 9 + 2, height);
  }
  const floor = Array.from({ length: Math.ceil(width / 10) + 2 }, (_, step): Point => {
    const gx = step * 10 - 4;

    return [gx, base - 2 + Math.sin(gx * 0.022 + seed) * 9];
  });

  return trees + polygon([...floor, [width + 6, base + 60], [-4, base + 60]]);
}

/** One fir: three tiers of boughs. */
export function fir(x: number, foot: number, height: number): string {
  const at = (across: number, up: number): Point => [x + across * height, foot - up * height];
  const right: Point[] = [
    at(0.12, 0.62),
    at(0.07, 0.62),
    at(0.17, 0.32),
    at(0.1, 0.32),
    at(0.22, 0),
  ];

  return polygon([
    at(0, 1),
    ...right,
    ...right.map(([px, py]): Point => [2 * x - px, py]).reverse(),
  ]);
}

export function scatter(
  count: number,
  seed: number,
  [left, top, right, bottom]: readonly [number, number, number, number],
  [small, large]: readonly [number, number],
): string {
  const random = createRandom(seed);

  return Array.from({ length: count }, () =>
    dot(
      [left + random() * (right - left), top + random() * (bottom - top)],
      small + random() ** 2 * (large - small),
    ),
  ).join('');
}
