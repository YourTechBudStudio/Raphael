import { Defs, G, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import {
  createRandom,
  once,
  polygon,
  sample,
  type PlateProps,
  type Point,
  Wash,
  BillowShape,
  billow,
  scatter,
} from '../../../../ui/illustration';
import { tufts, ground } from './scenery';

/** An old trunk: near-straight above, flaring into roots where it meets the ground. */
function trunk(x: number, foot: number, half: number, seed: number) {
  const random = createRandom(seed);
  const lean = (random() - 0.5) * half * 1.6;
  const width = (t: number): number =>
    half * (0.72 + 0.28 * t + 1.7 * Math.max(0, t - 0.76) ** 1.3 * 2.2);
  const edge = (side: 1 | -1): Point[] =>
    sample(18, (t) => [
      x + lean * (1 - t) + side * width(t) + Math.sin(t * 17 + seed + side) * half * 0.06,
      -6 + t * (foot + 6),
    ]);
  const [left, right] = [edge(-1), edge(1)];
  const inner = right.map(([ex, ey], index): Point => {
    const other = left[index] ?? [ex, ey];

    return [other[0] + (ex - other[0]) * 0.56, ey];
  });

  return {
    body: polygon([...left, ...[...right].reverse()]),
    dark: polygon([...inner, ...[...right].reverse()]),
  };
}

const join = (trunks: readonly ReturnType<typeof trunk>[]) => ({
  body: trunks.map((t) => t.body).join(''),
  dark: trunks.map((t) => t.dark).join(''),
});

const geometry = once(() => ({
  far: join([40, 128, 170, 240, 312, 340].map((x, i) => trunk(x, 152, 6 + (i % 3) * 1.6, i + 1))),
  middle: join([
    trunk(84, 170, 11, 31),
    trunk(210, 168, 9, 32),
    trunk(276, 170, 10.5, 34),
    trunk(366, 168, 9, 36),
  ]),
  near: join([trunk(6, 196, 22, 41), trunk(410, 198, 23, 44)]),
  bushes: billow(
    [
      [232, 166, 11],
      [250, 170, 9],
      [330, 168, 10],
      [346, 164, 13],
      [372, 170, 11],
      [40, 168, 12],
      [120, 168, 12],
      [140, 171, 9],
      [180, 168, 10],
    ],
    6,
  ),
  path: ground([
    [-4, 172],
    [90, 166],
    [200, 172],
    [310, 166],
    [424, 172],
  ]),
  floor: ground([
    [-4, 188],
    [100, 185],
    [220, 190],
    [320, 186],
    [424, 184],
  ]),
  blades: tufts((x) => 187 + Math.sin(x * 0.03) * 2, 11, 5),
  fireflies: scatter(16, 12, [10, 76, 410, 176], [1.1, 2.5]),
}));

/** Light coming down through a forest older than anyone in it. */
export function GreatForest({ tones, id }: PlateProps) {
  const { far, middle, near, bushes, path, floor, blades, fireflies } = geometry();

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-air`}
          stops={[
            [0, tones.haze],
            [0.55, tones.glow],
            [1, tones.light],
          ]}
        />
        <Wash
          id={`${id}-mist`}
          stops={[
            [0, tones.glow, 0],
            [1, tones.glow, 0.8],
          ]}
        />
        <LinearGradient id={`${id}-ray`} x1={0} x2={0} y1={0} y2={1}>
          <Stop offset={0} stopColor="#ffffff" stopOpacity={0.85} />
          <Stop offset={1} stopColor="#ffffff" stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <Rect fill={`url(#${id}-air)`} height={204} width={420} />
      <Path d={far.body} fill={tones.light} />
      <Rect fill={`url(#${id}-mist)`} height={80} width={420} y={86} />
      <Path d={path} fill={tones.light} />
      <Path d={middle.body} fill={tones.mid} />
      <Path d={middle.dark} fill={tones.deep} opacity={0.5} />
      <BillowShape colors={[tones.mid, tones.light]} of={bushes} />
      <Path
        d="M330 -4L352 -4L286 186L232 186ZM372 -4L382 -4L334 184L308 184ZM150 -4L180 -4L120 186L62 186ZM206 -4L214 -4L184 180L160 180Z"
        fill={`url(#${id}-ray)`}
      />
      <Path d={near.body} fill={tones.deep} />
      <Path d={near.dark} fill={tones.shade} opacity={0.5} />
      <Path d={floor + blades} fill={tones.deep} />
      <Path d={fireflies} fill="#ffffff" opacity={0.95} />
    </G>
  );
}
