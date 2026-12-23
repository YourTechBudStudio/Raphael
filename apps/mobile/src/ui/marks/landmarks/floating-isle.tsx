import { Defs, Ellipse, G, Path } from 'react-native-svg';

import { billow, BillowShape, island, IslandRock, once, Wash } from '../../illustration';
import type { Landmark } from './plate';

const geometry = once(() => ({
  main: island(50, 40, 33, 40, 12),
  far: island(17, 34, 9, 12, 5),
  trees: billow(
    [
      [27, 34, 6],
      [35, 30, 7.5],
      [43, 33, 6],
      [72, 34, 5.5],
    ],
    4,
  ),
  clouds: billow(
    [
      [14, 88, 10],
      [31, 91, 11],
      [48, 87, 10],
      [66, 90, 12],
      [84, 85, 11],
      [50, 98, 14],
    ],
    7,
  ),
}));

/** An island adrift, spilling a waterfall into the clouds below. */
export const floatingIsle: Landmark = {
  Scene: ({ tones }) => (
    <G opacity={0.6}>
      <Ellipse cx={82} cy={58} fill="#ffffff" rx={14} ry={2.4} />
      <Ellipse cx={14} cy={62} fill="#ffffff" rx={12} ry={2} />
      <IslandRock shape={geometry().far} tones={tones} />
    </G>
  ),
  Subject: ({ tones, id }) => (
    <G>
      <Defs>
        <Wash
          id={`${id}-fall`}
          stops={[
            [0, '#ffffff'],
            [0.65, '#ffffff', 0.9],
            [1, '#ffffff', 0.2],
          ]}
        />
      </Defs>
      <IslandRock shape={geometry().main} tones={tones} />
      <Path d="M52 37V13L56 5L60 13V37ZM61 37V22L64.5 15L68 22V37Z" fill={tones.shade} />
      <Path d="M55 17H57V21H55ZM55 26H57V30H55ZM63.7 26H65.300V29H63.700Z" fill={tones.glow} />
      <BillowShape colors={[tones.deep, tones.mid]} of={geometry().trees} />
      <Path d="M61 37Q68 38 69 45L71 88H60L62.5 45Q62 40 61 37Z" fill={`url(#${id}-fall)`} />
    </G>
  ),
  Foreground: ({ tones }) => (
    <BillowShape colors={[tones.haze, '#ffffff']} of={geometry().clouds} />
  ),
};
