import { Path } from 'react-native-svg';

import { BACKDROP } from './backdrop-frame';
import { curve, sample } from './geometry';
import type { Motion } from './motion';
import { Sprite } from './Sprite';
import { useStage } from './stage';

export interface Swell {
  readonly y: number;
  readonly rise: number;
  /** Crest to crest. */
  readonly length: number;
  /** Scene units a second: right when positive, left when negative. */
  readonly speed: number;
}

/** One wavelength, over and over, so there is no seam to notice. */
const roll =
  ({ length, speed }: Swell): Motion =>
  (seconds) => {
    'worklet';

    return { x: (seconds * speed) % length };
  };

/** One layer of rolling water, from its crests down to the foot of the scene. */
export function Water({ swell, fill, opacity }: { swell: Swell; fill: string; opacity: number }) {
  const { reach } = useStage();
  const { y, rise, length, speed } = swell;
  // A wavelength to spare on the side the water comes from.
  const left = BACKDROP.center - reach / 2 - 2 - (speed > 0 ? length : 0);
  const width = reach + length + 4;
  const steps = Math.ceil(width / (length / 12));
  const crest = sample(steps, (t) => {
    const x = left + t * width;

    return [x, y + rise * Math.sin((x / length) * Math.PI * 2)];
  });
  const [right, foot] = [String(left + width), String(BACKDROP.height)];

  return (
    <Sprite box={[left, y - rise - 1, width, BACKDROP.height - y + rise + 1]} motion={roll(swell)}>
      <Path
        d={`${curve(crest)}L${right} ${foot}L${String(left)} ${foot}Z`}
        fill={fill}
        opacity={opacity}
      />
    </Sprite>
  );
}
