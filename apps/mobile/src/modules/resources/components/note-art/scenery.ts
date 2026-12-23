import { createRandom, curve, polygon, type Point } from '../../../../ui/illustration';
import { FRAME } from './frame';

/** Ground and grass, sized to the frame. Each returns path data in frame coordinates. */

export const FLOOR = FRAME.height + 4;

/** Everything below a line, down past the foot of the frame. */
export const ground = (crest: readonly Point[]): string =>
  `${curve(crest)}L${String(FRAME.width + 4)} ${String(FLOOR)}L-4 ${String(FLOOR)}Z`;

/** Scattered tufts of grass leaning with the wind, rooted along a line. */
export function tufts(rootAt: (x: number) => number, tall: number, seed: number): string {
  const random = createRandom(seed);
  let blades = '';
  for (let x = 4; x < FRAME.width; x += 20 + random() * 22) {
    const y = rootAt(x) + 3;
    for (const [offset, share, lean] of [
      [-2.4, 0.7, -0.1],
      [0, 1, 0.22],
      [2.6, 0.65, 0.5],
    ] as const) {
      const height = tall * share * (0.8 + random() * 0.3);
      blades += polygon([
        [x + offset - 1.3, y],
        [x + offset + height * lean, y - height],
        [x + offset + 1.3, y],
      ]);
    }
  }

  return blades;
}
