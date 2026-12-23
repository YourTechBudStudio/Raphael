import { polar, polygon, sample } from '../illustration';

/** A soft lobed outline in the badge's 100-unit square, leaning a little so a list never looks stamped. */
export const lobed = (id: number, lobes: number, depth: number): string => {
  const tilt = ((((Math.abs(Math.trunc(id)) * 37) % 30) - 15) * Math.PI) / 180;

  return polygon(
    sample(120, (t) => {
      const angle = t * Math.PI * 2;

      return polar([50, 54], 41 * (1 + depth * Math.cos(lobes * angle)), angle + tilt);
    }),
  );
};
