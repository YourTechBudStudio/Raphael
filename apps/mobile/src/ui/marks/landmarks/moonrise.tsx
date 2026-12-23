import { Circle, Defs, G, Path, RadialGradient, Rect, Stop } from 'react-native-svg';

import { billow, BillowShape, createRandom, line, once, scatter } from '../../illustration';
import type { Landmark } from './plate';

const geometry = once(() => {
  const random = createRandom(7);

  return {
    stars: scatter(12, 3, [2, 10, 98, 60], [0.8, 1.6]),
    glitter: Array.from({ length: 7 }, () => {
      const depth = random();
      const x = 54 + (random() - 0.5) * (24 + depth * 30);
      const half = 3.5 + depth * 5 * random();

      return line([
        [x - half, 77 + depth * 22],
        [x + half, 77 + depth * 22],
      ]);
    }).join(''),
    clouds: billow(
      [
        [14, 70, 7],
        [24, 66, 9],
        [35, 71, 7],
        [72, 72, 6],
        [82, 68, 9],
        [94, 71, 7],
      ],
      4,
    ),
  };
});

/** A moon far too large, coming up out of the sea. */
export const moonrise: Landmark = {
  Scene: ({ tones }) => (
    <G>
      <Path d={geometry().stars} fill="#ffffff" />
      <Circle cx={54} cy={39} fill={tones.light} opacity={0.3} r={40} />
    </G>
  ),
  Subject: ({ tones, id }) => (
    <G>
      <Defs>
        <RadialGradient cx={44} cy={28} gradientUnits="userSpaceOnUse" id={`${id}-moon`} r={52}>
          <Stop offset={0} stopColor="#ffffff" />
          <Stop offset={0.5} stopColor={tones.glow} />
          <Stop offset={1} stopColor={tones.light} />
        </RadialGradient>
      </Defs>
      <Circle
        cx={54}
        cy={39}
        fill={`url(#${id}-moon)`}
        r={33}
        stroke={tones.light}
        strokeWidth={0.6}
      />
      <G fill={tones.light} opacity={0.6}>
        <Circle cx={45} cy={29} r={7} />
        <Circle cx={67} cy={40} r={5} />
        <Circle cx={47} cy={51} r={4} />
      </G>
    </G>
  ),
  Foreground: ({ tones }) => (
    <G>
      <BillowShape colors={[tones.mid, tones.light]} of={geometry().clouds} />
      <Rect fill={tones.deep} height={30} width={104} x={-2} y={74} />
      <Rect fill={tones.light} height={0.8} width={104} x={-2} y={73.7} />
      <Path d={geometry().glitter} stroke={tones.glow} strokeLinecap="round" strokeWidth={1.7} />
    </G>
  ),
};
