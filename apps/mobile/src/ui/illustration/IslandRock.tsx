import { G, Path } from 'react-native-svg';

import type { Island } from './island';
import type { Tones } from './tones';

export function IslandRock({ shape, tones }: { shape: Island; tones: Tones }) {
  return (
    <G>
      <Path d={shape.rock} fill={tones.mid} />
      <Path d={shape.dark} fill={tones.deep} />
      <Path d={shape.turf} fill={tones.paper} />
    </G>
  );
}
