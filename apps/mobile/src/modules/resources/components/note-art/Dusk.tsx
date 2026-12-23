import { Circle, Defs, G, Path, RadialGradient, Rect, Stop } from 'react-native-svg';

import {
  curve,
  line,
  once,
  type PlateProps,
  type Point,
  Wash,
  BillowShape,
  billow,
} from '../../../../ui/illustration';
import { tufts, ground } from './scenery';

/** Poles marching toward the vanishing point: x, foot, height. */
const POLES = [
  [396, 186, 128],
  [330, 174, 84],
  [292, 168, 57],
  [268, 164, 39],
  [252, 161, 27],
] as const;

const geometry = once(() => {
  let posts = '';
  let wires = '';
  POLES.forEach(([x, foot, height], index) => {
    const top = foot - height;
    const arm = height * 0.12;
    posts += line([
      [x, foot],
      [x, top],
    ]);
    for (const drop of [0.08]) {
      posts += line([
        [x - arm, top + height * drop],
        [x + arm, top + height * drop],
      ]);
    }
    const next = POLES[index + 1];
    for (const [side, drop] of [
      [-1, 0.07],
      [1, 0.07],
    ] as const) {
      const from: Point = [x + arm * side, top + height * drop];
      if (index === 0) wires += curve([from, [from[0] + 20, from[1] + 5], [430, from[1] - 2]]);
      if (next === undefined) continue;
      const reach = next[2] * 0.12;
      const to: Point = [next[0] + reach * side, next[1] - next[2] + next[2] * drop];
      wires += curve([from, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2 + height * 0.08], to]);
    }
  });

  return {
    posts,
    wires,
    clouds: billow(
      [
        [232, 128, 9],
        [250, 122, 13],
        [272, 126, 10],
        [352, 104, 12],
        [374, 96, 16],
        [398, 102, 13],
        [90, 112, 15],
        [116, 104, 19],
        [144, 112, 14],
      ],
      11,
    ),
    far: ground([
      [-4, 158],
      [70, 150],
      [150, 157],
      [240, 160],
      [320, 152],
      [424, 148],
    ]),
    field: ground([
      [-4, 168],
      [110, 164],
      [240, 161],
      [330, 171],
      [424, 182],
    ]),
    front:
      ground([
        [-4, 190],
        [120, 186],
        [260, 191],
        [424, 187],
      ]) + tufts((x) => 188 + Math.sin(x * 0.02) * 2, 15, 9),
  };
});

/** The walk home: power lines, tall grass, and the sun nearly gone. */
export function Dusk({ tones, id }: PlateProps) {
  const { posts, wires, clouds, far, field, front } = geometry();

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-sky`}
          stops={[
            [0, tones.haze],
            [0.4, tones.light],
            [0.62, tones.mid],
            [0.8, tones.glow],
          ]}
        />
        <Wash
          id={`${id}-field`}
          stops={[
            [0, tones.mid],
            [1, tones.deep],
          ]}
        />
        <RadialGradient cx={284} cy={127} gradientUnits="userSpaceOnUse" id={`${id}-sun`} r={92}>
          <Stop offset={0} stopColor="#ffffff" />
          <Stop offset={0.28} stopColor={tones.glow} stopOpacity={0.9} />
          <Stop offset={1} stopColor={tones.glow} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Rect fill={`url(#${id}-sky)`} height={204} width={420} />
      <BillowShape colors={[tones.light, tones.glow]} of={clouds} />
      <Circle cx={284} cy={127} fill={`url(#${id}-sun)`} r={92} />
      <Circle cx={284} cy={127} fill="#ffffff" r={13} />
      <Path d={far} fill={tones.mid} opacity={0.75} />
      <Path d={field} fill={`url(#${id}-field)`} />
      <Path d={wires} fill="none" opacity={0.8} stroke={tones.shade} strokeWidth={0.6} />
      <Path d={posts} stroke={tones.shade} strokeLinecap="round" strokeWidth={1.7} />
      <Path d={front} fill={tones.deep} />
    </G>
  );
}
