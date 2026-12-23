import { Defs, G, Path } from 'react-native-svg';

import type { Crystals } from './crystals';
import type { PlateProps } from './plate';
import { Wash } from './Wash';

export function CrystalFaces({ faces, tones, id }: PlateProps & { faces: Crystals }) {
  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-lit`}
          stops={[
            [0, '#ffffff'],
            [1, tones.light],
          ]}
        />
        <Wash
          id={`${id}-front`}
          stops={[
            [0, tones.haze],
            [1, tones.mid],
          ]}
        />
      </Defs>
      <Path d={faces.dark} fill={tones.deep} />
      <Path d={faces.front} fill={`url(#${id}-front)`} />
      <Path d={faces.lit} fill={`url(#${id}-lit)`} />
    </G>
  );
}
