import { Circle, G, Path, Rect } from 'react-native-svg';

import { CrystalFaces, crystals, once, scatter } from '../../illustration';
import type { Landmark } from './plate';

const geometry = once(() => ({
  spires: crystals(
    [
      [50, 73, 9.5, -0.04],
      [69, 54, 8, 0.24],
      [31, 50, 8, -0.28],
      [80, 28, 5.5, 0.34],
      [21, 25, 5.5, -0.36],
    ],
    79,
  ),
  motes: scatter(9, 9, [10, 20, 90, 66], [0.9, 1.7]),
}));

/** Crystal spires lit from within, standing in still water. */
export const crystalSpires: Landmark = {
  Scene: ({ tones }) => (
    <G>
      <Circle cx={50} cy={64} fill={tones.glow} opacity={0.3} r={38} />
      <Circle cx={50} cy={68} fill={tones.glow} opacity={0.45} r={24} />
      <Path d={geometry().motes} fill="#ffffff" />
    </G>
  ),
  Subject: ({ tones, id }) => <CrystalFaces faces={geometry().spires} id={id} tones={tones} />,
  Foreground: ({ tones, id }) => (
    <G>
      <Rect fill={tones.deep} height={30} width={104} x={-2} y={77} />
      <G opacity={0.4} transform="translate(0 121) scale(1 -0.56)">
        <CrystalFaces faces={geometry().spires} id={`${id}-below`} tones={tones} />
      </G>
      <Path
        d="M18 78H84M26 84H44M56 86H78M36 91H60"
        stroke={tones.glow}
        strokeLinecap="round"
        strokeWidth={1.4}
      />
    </G>
  ),
};
