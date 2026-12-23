import { createRandom, curve, polygon, type Point } from './geometry';

export type Island = ReturnType<typeof island>;

/** A slab of land torn loose: turf above, broken rock tapering to a point below. */
export function island(cx: number, cy: number, half: number, depth: number, seed: number) {
  const random = createRandom(seed);
  const under = Array.from({ length: 7 }, (_, index): Point => {
    const u = 1 - (index / 6) * 2;
    const fall = (1 - Math.abs(u) ** 1.25) * depth * (0.72 + random() * 0.42);

    return [cx + u * half * 0.97 + (random() - 0.5) * 3, cy + 2 + fall];
  });
  const top: Point[] = [
    [cx - half, cy + 1],
    [cx - half * 0.6, cy - 3],
    [cx, cy - 5],
    [cx + half * 0.55, cy - 3],
    [cx + half, cy + 1],
  ];
  // Turf hangs over the rock in a ragged fringe.
  const fringe = Array.from({ length: 9 }, (_, index): Point => [
    cx + half - (index / 8) * half * 2,
    cy + (index % 2 === 0 ? 2 : 5 + random() * 2),
  ]);

  return {
    rock: polygon([...top, ...under]),
    dark: polygon([[cx + half * 0.1, cy], [cx + half, cy + 1], ...under.slice(0, 4)]),
    turf: `${curve(top)}L${fringe.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`,
  };
}
