import { Ellipse, G, Path, Rect } from 'react-native-svg';

import { billow, BillowShape, createRandom, line, once } from '../../illustration';
import type { Landmark } from './plate';

const geometry = once(() => {
  const random = createRandom(4);

  return {
    tower: billow(
      [
        [56, 18, 10],
        [46, 29, 12.5],
        [65, 31, 13],
        [39, 44, 14],
        [58, 45, 16],
        [74, 48, 12],
      ],
      8,
    ),
    foot: billow(
      [
        [14, 68, 8],
        [26, 62, 10],
        [40, 63, 12],
        [57, 63, 13],
        [74, 63, 11],
        [88, 67, 9],
      ],
      5,
    ),
    glitter: Array.from({ length: 7 }, () => {
      const depth = random();
      const x = 56 + (random() - 0.5) * (40 + depth * 40);
      const half = 3.5 + depth * 5 * random();

      return line([
        [x - half, 78 + depth * 20],
        [x + half, 78 + depth * 20],
      ]);
    }).join(''),
  };
});

/** A summer cloud climbing off the sea. */
export const thunderhead: Landmark = {
  Scene: () => (
    <G fill="#ffffff" opacity={0.6}>
      <Ellipse cx={18} cy={42} rx={13} ry={1.4} />
      <Ellipse cx={24} cy={46} rx={8} ry={1.1} />
      <Ellipse cx={90} cy={36} rx={10} ry={1.3} />
    </G>
  ),
  Subject: ({ tones }) => <BillowShape colors={[tones.haze, '#ffffff']} of={geometry().tower} />,
  Foreground: ({ tones }) => (
    <G>
      <BillowShape colors={[tones.haze, '#ffffff']} of={geometry().foot} />
      <Rect fill={tones.deep} height={30} width={104} x={-2} y={74} />
      <Path d={geometry().glitter} stroke="#ffffff" strokeLinecap="round" strokeWidth={1.7} />
      <Path
        d="M13 54q3.5-3.5 6 0q2.5-3.5 6 0M24 48q2.5-2.5 4.5 0q2-2.5 4.5 0"
        fill="none"
        stroke={tones.shade}
        strokeLinecap="round"
        strokeWidth={1.3}
      />
    </G>
  ),
};
