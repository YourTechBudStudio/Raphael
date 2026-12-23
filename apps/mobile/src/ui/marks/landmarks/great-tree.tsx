import { Circle, G, Path } from 'react-native-svg';

import { billow, BillowShape, once, scatter } from '../../illustration';
import type { Landmark } from './plate';

const geometry = once(() => ({
  crown: billow(
    [
      [34, 38, 11],
      [67, 37, 11.5],
      [27, 29, 9],
      [74, 28, 9],
      [50, 37, 12],
      [38, 22, 11],
      [62, 21, 11],
      [50, 17, 11.5],
    ],
    5,
  ),
  lights: scatter(8, 12, [18, 48, 84, 84], [1, 1.7]),
}));

/** One vast tree on a hill, the sun behind it. */
export const greatTree: Landmark = {
  Scene: ({ tones }) => (
    <G>
      <Circle cx={50} cy={58} fill="#ffffff" opacity={0.35} r={31} />
      <Circle cx={50} cy={58} fill="#ffffff" opacity={0.55} r={20} />
      <Path
        d="M-2 78Q14 66 30 73Q50 80 70 71Q88 64 102 74V104H-2Z"
        fill={tones.mid}
        opacity={0.65}
      />
    </G>
  ),
  Subject: ({ tones }) => (
    <G>
      <Path
        d="M36 86Q45 80 45.5 66Q45 55 32 43L35 41Q44 48 48 54Q49 44 48 34H52.500Q52 45 53 53Q58 47 66 40L68.5 42.500Q56 55 55.5 66Q56 80 66 86Z"
        fill={tones.shade}
      />
      <Path d="M44 84Q49 76 48.5 62L51 58Q51 74 50 84Z" fill={tones.mid} opacity={0.6} />
      <BillowShape colors={[tones.mid, tones.light]} of={geometry().crown} />
    </G>
  ),
  Foreground: ({ tones }) => (
    <G>
      <Path d="M-2 90Q24 79 50 82Q78 79 102 89V104H-2Z" fill={tones.shade} />
      <Path d={geometry().lights} fill="#ffffff" />
    </G>
  ),
};
