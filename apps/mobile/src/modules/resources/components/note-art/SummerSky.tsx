import { Defs, Ellipse, G, Path, Rect } from 'react-native-svg';

import {
  createRandom,
  line,
  once,
  type PlateProps,
  Wash,
  BillowShape,
  billow,
} from '../../../../ui/illustration';

const geometry = once(() => {
  const random = createRandom(4);
  const glitter = Array.from({ length: 14 }, () => {
    const depth = random();
    const y = 166 + depth * 34;
    const x = 330 + (random() - 0.5) * (50 + depth * 190);
    const half = 3 + depth * 7 * random();

    return line([
      [x - half, y],
      [x + half, y],
    ]);
  }).join('');

  return {
    glitter,
    back: billow(
      [
        [250, 142, 17],
        [276, 128, 21],
        [392, 124, 26],
        [418, 138, 24],
        [150, 146, 14],
        [170, 140, 16],
      ],
      3,
    ),
    tower: billow(
      [
        [338, 66, 17],
        [322, 80, 21],
        [352, 86, 22],
        [312, 104, 25],
        [344, 108, 28],
        [372, 114, 20],
      ],
      8,
    ),
    foot: billow(
      [
        [282, 140, 17],
        [306, 134, 22],
        [338, 138, 23],
        [368, 138, 21],
        [394, 146, 15],
        [66, 142, 18],
        [90, 134, 21],
        [116, 144, 16],
      ],
      5,
    ),
  };
});

/** A thunderhead standing over a summer sea. */
export function SummerSky({ tones, id }: PlateProps) {
  const { glitter, back, tower, foot } = geometry();

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-sky`}
          stops={[
            [0, tones.light],
            [0.35, tones.mid],
            [0.8, tones.haze],
          ]}
        />
        <Wash
          id={`${id}-sea`}
          stops={[
            [0, tones.mid],
            [1, tones.deep],
          ]}
        />
        <Wash
          id={`${id}-haze`}
          stops={[
            [0, tones.haze, 0],
            [1, tones.haze, 0.95],
          ]}
        />
      </Defs>
      <Rect fill={`url(#${id}-sky)`} height={166} width={420} />
      <G fill="#ffffff" opacity={0.5}>
        <Ellipse cx={262} cy={74} rx={30} ry={1.6} />
        <Ellipse cx={246} cy={80} rx={20} ry={1.2} />
        <Ellipse cx={120} cy={88} rx={44} ry={1.8} />
      </G>
      <BillowShape colors={[tones.haze, tones.paper]} of={back} />
      <BillowShape colors={[tones.paper, '#ffffff']} of={tower} />
      <BillowShape colors={[tones.haze, '#ffffff']} of={foot} />
      <Rect fill={`url(#${id}-haze)`} height={42} width={420} y={122} />
      <Rect fill={`url(#${id}-sea)`} height={40} width={420} y={163} />
      <Path d={glitter} opacity={0.6} stroke="#ffffff" strokeLinecap="round" strokeWidth={1.6} />
      <Path
        d="M246 98q4-4 7 0q3-4 7 0M262 90q3-3 5 0q2-3 5 0M236 88q2.4-2.4 4 0q1.8-2.4 4 0"
        fill="none"
        stroke={tones.shade}
        strokeLinecap="round"
        strokeWidth={1.1}
      />
    </G>
  );
}
