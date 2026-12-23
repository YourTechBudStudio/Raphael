import { Defs, G, Path, Rect } from 'react-native-svg';

import {
  createRandom,
  line,
  once,
  polygon,
  type PlateProps,
  type Point,
  Wash,
  BillowShape,
  billow,
} from '../../../../ui/illustration';
import { ground } from './scenery';

const geometry = once(() => {
  const random = createRandom(8);
  const petals = Array.from({ length: 15 }, () => {
    const [x, y, r] = [random() * 420, 52 + random() * 142, 2 + random() * 1.4];
    const turn = random() * 6.3;
    const at = (a: number, s: number): Point => [
      x + Math.cos(turn + a) * r * s,
      y + Math.sin(turn + a) * r * s,
    ];

    return polygon([at(0, 1.5), at(1.2, 0.8), at(3.14, 1.1), at(-1.2, 0.8)]);
  }).join('');
  const ripples = Array.from({ length: 9 }, () => {
    const [x, y, half] = [random() * 420, 154 + random() * 26, 8 + random() * 14];

    return line([
      [x - half, y],
      [x + half, y],
    ]);
  }).join('');

  return {
    petals,
    ripples,
    // A solitary volcano, concave on both flanks.
    peak: 'M150 150Q222 134 252 84L258 80L264 83L270 80L276 84Q306 134 384 150Z',
    snow: 'M238 105Q247 95 252 84L258 80L264 83L270 80L276 84Q281 95 290 105L283 102L278 110L271 101L264 113L257 102L250 110L246 102Z',
    side: 'M268 82L276 84Q306 134 384 150H282Q290 116 268 82Z',
    hills: ground([
      [-4, 142],
      [60, 136],
      [130, 146],
      [210, 143],
      [290, 147],
      [360, 140],
      [424, 134],
    ]),
    bank: ground([
      [-4, 184],
      [80, 188],
      [190, 196],
      [280, 190],
      [350, 178],
      [424, 170],
    ]),
    behind: billow(
      [
        [352, 72, 17],
        [378, 58, 20],
        [404, 66, 20],
        [334, 92, 12],
        [398, 92, 19],
        [10, 66, 20],
        [34, 82, 15],
      ],
      3,
    ),
    before: billow(
      [
        [368, 82, 15],
        [390, 78, 17],
        [414, 92, 20],
        [346, 100, 10],
        [380, 104, 11],
        [4, 90, 18],
        [26, 100, 11],
      ],
      9,
    ),
  };
});

/** Cherry trees in bloom across the water from a lone peak. */
export function Blossom({ tones, id }: PlateProps) {
  const { petals, ripples, peak, snow, side, hills, bank, behind, before } = geometry();

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-sky`}
          stops={[
            [0, tones.haze],
            [0.5, tones.glow],
            [0.75, tones.paper],
          ]}
        />
        <Wash
          id={`${id}-peak`}
          stops={[
            [0, tones.mid],
            [1, tones.haze],
          ]}
        />
        <Wash
          id={`${id}-lake`}
          stops={[
            [0, tones.haze],
            [1, tones.mid],
          ]}
        />
      </Defs>
      <Rect fill={`url(#${id}-sky)`} height={204} width={420} />
      <Path d={peak} fill={`url(#${id}-peak)`} />
      <Path d={side} fill={tones.deep} opacity={0.2} />
      <Path d={snow} fill="#ffffff" />
      <Path d={hills} fill={tones.light} />
      <Rect fill={`url(#${id}-lake)`} height={54} width={420} y={150} />
      <Path d="M204 151L264 184L330 151Z" fill={tones.mid} opacity={0.3} />
      <Path d={ripples} opacity={0.5} stroke="#ffffff" strokeLinecap="round" strokeWidth={1.5} />
      <BillowShape colors={[tones.light, tones.haze]} of={behind} />
      <Path
        d="M392 186Q400 150 391 124Q384 106 366 92L369 89Q386 98 394 112Q398 98 396 76L400 76Q404 98 401 118Q412 106 422 98L424 104Q408 118 405 132Q404 160 414 186Z"
        fill={tones.shade}
      />
      <Path
        d="M-4 190Q10 150 4 118Q16 104 30 92L32 95Q18 110 14 126Q16 160 16 190Z"
        fill={tones.shade}
      />
      <BillowShape colors={[tones.haze, '#ffffff']} of={before} />
      <Path d={bank} fill={tones.deep} />
      <Path d={petals} fill={tones.paper} />
    </G>
  );
}
