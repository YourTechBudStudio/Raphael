import { Circle, G, Path, Rect } from 'react-native-svg';

import { billow, BillowShape, firs, once } from '../../illustration';
import type { Landmark } from './plate';

const geometry = once(() => ({
  clouds: billow(
    [
      [8, 66, 7],
      [20, 62, 9],
      [32, 67, 7],
      [74, 68, 7],
      [86, 63, 9],
      [97, 67, 7],
    ],
    6,
  ),
  back: firs(86, 17, 2, 100),
  front: firs(97, 24, 7, 100),
}));

/** A single peak, taller than its own sky. */
export const summit: Landmark = {
  Scene: ({ tones }) => (
    <G>
      <Circle cx={76} cy={36} fill="#ffffff" opacity={0.35} r={16} />
      <Circle cx={76} cy={36} fill="#ffffff" opacity={0.95} r={9} />
      <Path d="M-2 66L12 50L22 58L34 44L52 64L70 52L84 60L102 46V104H-2Z" fill={tones.light} />
    </G>
  ),
  Subject: ({ tones }) => (
    <G>
      <Path
        d="M12 86L24 66L29 62L37 41L42 34L50 6L56 20L60 24L66 41L72 47L80 66L90 86Z"
        fill={tones.mid}
      />
      <Path
        d="M50 6L56 20L60 24L66 41L72 47L80 66L90 86H57L50 72L56 58L47 46L53 32L48 22Z"
        fill={tones.deep}
      />
      <Path d="M50 6L56 20L60 24L64 36L59 32L57 39L52 31L48 40L44 33L39 40L42 34Z" fill="#ffffff" />
      <Path d="M50 6L56 20L60 24L64 36L59 32L57 39L52 31L48 22Z" fill={tones.haze} />
    </G>
  ),
  Foreground: ({ tones }) => (
    <G>
      <BillowShape colors={[tones.haze, '#ffffff']} of={geometry().clouds} />
      <Rect fill={tones.haze} height={24} opacity={0.45} width={104} x={-2} y={70} />
      <Path d={geometry().back} fill={tones.mid} />
      <Path d={geometry().front} fill={tones.shade} />
    </G>
  ),
};
