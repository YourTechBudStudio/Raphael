import {
  Circle,
  Defs,
  G,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';

import {
  once,
  type PlateProps,
  type Point,
  Wash,
  BillowShape,
  billow,
  scatter,
} from '../../../../ui/illustration';
import { ground } from './scenery';

const HILL: readonly Point[] = [
  [-4, 178],
  [70, 168],
  [150, 182],
  [240, 184],
  [310, 168],
  [366, 160],
  [424, 168],
];

const geometry = once(() => ({
  stars: scatter(34, 3, [0, 20, 420, 140], [0.7, 1.7]),
  far: ground([
    [-4, 158],
    [60, 146],
    [130, 156],
    [210, 142],
    [280, 154],
    [350, 140],
    [424, 150],
  ]),
  hill: ground(HILL),
  crown: billow(
    [
      [352, 138, 11],
      [366, 129, 13],
      [380, 138, 11],
      [366, 142, 12],
    ],
    5,
  ),
  glowClouds: billow(
    [
      [232, 150, 9],
      [246, 146, 11],
      [262, 151, 8],
      [30, 148, 11],
      [48, 144, 13],
      [68, 150, 9],
    ],
    2,
  ),
}));

/** A comet over sleeping hills. */
export function Comet({ tones, id }: PlateProps) {
  const { stars, far, hill, crown, glowClouds } = geometry();

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-sky`}
          stops={[
            [0, tones.mid],
            [0.42, tones.deep],
            [0.68, tones.mid],
            [0.82, tones.glow],
          ]}
        />
        <LinearGradient
          gradientUnits="userSpaceOnUse"
          id={`${id}-tail`}
          x1={266}
          x2={418}
          y1={112}
          y2={26}
        >
          <Stop offset={0} stopColor="#ffffff" />
          <Stop offset={0.3} stopColor={tones.glow} stopOpacity={0.75} />
          <Stop offset={1} stopColor={tones.light} stopOpacity={0} />
        </LinearGradient>
        <RadialGradient cx={266} cy={112} gradientUnits="userSpaceOnUse" id={`${id}-head`} r={17}>
          <Stop offset={0} stopColor="#ffffff" />
          <Stop offset={0.3} stopColor="#ffffff" stopOpacity={0.65} />
          <Stop offset={1} stopColor="#ffffff" stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Rect fill={`url(#${id}-sky)`} height={204} width={420} />
      <Path d={stars} fill="#ffffff" />
      <G transform="translate(12 -18)">
        <Path
          d="M264 109Q330 62 424 4L424 46Q340 82 268 115Z"
          fill={`url(#${id}-tail)`}
          opacity={0.75}
        />
        <Path
          d="M264 110Q320 86 424 62L424 72Q336 98 267 115Z"
          fill={`url(#${id}-tail)`}
          opacity={0.55}
        />
        <Path d="M265 110Q336 66 420 22L420 30Q338 74 267 114Z" fill={`url(#${id}-tail)`} />
        <Circle cx={266} cy={112} fill={`url(#${id}-head)`} r={17} />
        <Circle cx={266} cy={112} fill="#ffffff" r={3.4} />
      </G>
      <BillowShape colors={[tones.light, tones.glow]} of={glowClouds} />
      <Path d={far} fill={tones.deep} />
      <Path d={hill} fill={tones.shade} />
      <Path d="M364 166Q366 152 365 140L369 140Q368 153 371 166Z" fill={tones.shade} />
      <BillowShape colors={[tones.shade, tones.deep]} of={crown} />
    </G>
  );
}
