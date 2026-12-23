import { Circle, G, Path } from 'react-native-svg';

import { fir, firs, once } from '../../illustration';
import type { Landmark } from './plate';

const geometry = once(() => ({
  far: firs(76, 11, 5, 100),
  near: fir(80, 86, 80),
  second: fir(66, 88, 48),
}));

/** A river running out toward the sunrise, two pines keeping watch. */
export const riverValley: Landmark = {
  Scene: ({ tones }) => (
    <G>
      <Circle cx={40} cy={48} fill="#ffffff" opacity={0.4} r={21} />
      <Circle cx={40} cy={48} fill="#ffffff" r={12} />
      <Path
        d="M-2 40Q14 38 26 50Q34 57 42 59Q54 56 64 46Q80 34 102 38V104H-2Z"
        fill={tones.light}
      />
      <Path d="M-2 54Q18 54 36 63Q52 64 70 55Q86 48 102 52V104H-2Z" fill={tones.mid} />
      <Path d={geometry().far} fill={tones.deep} opacity={0.75} />
      <Path
        d="M41 62Q50 66 42 70Q26 75 44 80Q64 86 34 104H74Q84 86 58 78Q44 74 52 70Q58 66 43 62Z"
        fill={tones.glow}
      />
    </G>
  ),
  Subject: ({ tones }) => (
    <G>
      <Path d={geometry().second} fill={tones.deep} />
      <Path d={geometry().near} fill={tones.shade} />
    </G>
  ),
  Foreground: ({ tones }) => (
    <Path d="M52 104Q58 86 72 82Q88 78 102 82V104ZM-2 84Q16 82 26 104H-2Z" fill={tones.shade} />
  ),
};
