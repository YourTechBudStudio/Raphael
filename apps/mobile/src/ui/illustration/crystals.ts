import { orient, polygon } from './geometry';

/** Position along the base, height, half-width, and lean in radians. */
export type Spire = readonly [x: number, height: number, half: number, lean: number];

export type Crystals = ReturnType<typeof crystals>;

/** Pointed crystals rising from a line, each cut into a lit, a front and a shaded face. */
export function crystals(spires: readonly Spire[], base: number) {
  const faces = { lit: '', front: '', dark: '' };
  for (const [x, height, half, lean] of spires) {
    // Local axes: along the spire, then across it.
    const at = orient([x, base], lean - Math.PI / 2);
    const shoulder = height * 0.8;
    const tip = at(height, half * 0.1);
    faces.lit += polygon([
      at(0, -half),
      at(shoulder * 0.96, -half),
      tip,
      at(shoulder, -half * 0.3),
      at(0, -half * 0.35),
    ]);
    faces.front += polygon([
      at(0, -half * 0.35),
      at(shoulder, -half * 0.3),
      tip,
      at(shoulder * 0.93, half * 0.5),
      at(0, half * 0.45),
    ]);
    faces.dark += polygon([
      at(0, half * 0.45),
      at(shoulder * 0.93, half * 0.5),
      tip,
      at(shoulder * 0.88, half),
      at(0, half),
    ]);
  }

  return faces;
}
