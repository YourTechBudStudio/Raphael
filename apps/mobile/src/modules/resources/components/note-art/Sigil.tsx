import { Circle, Defs, G, Path, RadialGradient, Rect, Stop } from 'react-native-svg';

import {
  dot,
  line,
  once,
  polar,
  polygon,
  type PlateProps,
  type Point,
  Wash,
  firs,
  scatter,
} from '../../../../ui/illustration';
import { ground } from './scenery';

const CENTRE: Point = [326, 104];

const geometry = once(() => {
  const star = (points: number, skip: number, radius: number, turn: number): string =>
    Array.from({ length: points }, (_, index) =>
      line([
        polar(CENTRE, radius, turn + (index / points) * Math.PI * 2),
        polar(CENTRE, radius, turn + ((index + skip) / points) * Math.PI * 2),
      ]),
    ).join('');
  const seats = Array.from({ length: 8 }, (_, index) =>
    polar(CENTRE, 43, -Math.PI / 2 + (index / 8) * Math.PI * 2),
  );

  return {
    lines: star(8, 3, 43, -Math.PI / 2),
    seats: seats.map((seat) => dot(seat, 4.6)).join(''),
    cores: seats.map((seat) => dot(seat, 1.8)).join(''),
    far: ground([
      [-4, 160],
      [70, 150],
      [150, 162],
      [230, 156],
      [320, 164],
      [424, 152],
    ]),
    trees: firs(180, 25, 4),
    hill: ground([
      [-4, 196],
      [120, 192],
      [240, 186],
      [326, 178],
      [424, 190],
    ]),
    // Standing stones, a ring seen from its own height.
    stones: [
      [284, 184, 6, 17],
      [300, 181, 5, 13],
      [350, 181, 5, 14],
      [368, 184, 6.5, 19],
    ]
      .map(([x = 0, y = 0, w = 0, h = 0]) =>
        polygon([
          [x - w / 2, y + 3],
          [x - w * 0.42, y - h],
          [x + w * 0.3, y - h - 2],
          [x + w / 2, y + 3],
        ]),
      )
      .join(''),
    motes:
      scatter(14, 13, [236, 60, 416, 170], [0.9, 2]) +
      scatter(8, 14, [0, 50, 236, 140], [0.9, 1.6]),
  };
});

/** A great circle of light opening above a ring of standing stones. */
export function Sigil({ tones, id }: PlateProps) {
  const { lines, seats, cores, far, trees, hill, stones, motes } = geometry();
  const [cx, cy] = CENTRE;

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-sky`}
          stops={[
            [0, tones.light],
            [0.5, tones.mid],
            [0.85, tones.light],
          ]}
        />
        <Wash
          id={`${id}-beam`}
          stops={[
            [0, '#ffffff', 0.05],
            [1, '#ffffff', 0.7],
          ]}
        />
        <RadialGradient cx={cx} cy={cy} gradientUnits="userSpaceOnUse" id={`${id}-glow`} r={96}>
          <Stop offset={0} stopColor={tones.glow} stopOpacity={0.95} />
          <Stop offset={0.6} stopColor={tones.glow} stopOpacity={0.35} />
          <Stop offset={1} stopColor={tones.glow} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Rect fill={`url(#${id}-sky)`} height={204} width={420} />
      <Circle cx={cx} cy={cy} fill={`url(#${id}-glow)`} r={96} />
      <Path d={far} fill={tones.mid} />
      <G fill="none" stroke="#ffffff" strokeLinecap="round">
        <Circle cx={cx} cy={cy} r={58} strokeWidth={2} />
        <Circle cx={cx} cy={cy} r={43} strokeWidth={1.4} />
        <Circle cx={cx} cy={cy} r={12} strokeWidth={1.6} />
        <Path d={lines} strokeWidth={1.3} />
      </G>
      <Path d={seats} fill={tones.light} stroke="#ffffff" strokeWidth={1.1} />
      <Path d={cores} fill="#ffffff" />
      <Circle cx={cx} cy={cy} fill="#ffffff" r={5} />
      <Path d="M306 60H346L358 182H294Z" fill={`url(#${id}-beam)`} opacity={0.6} />
      <Path d={trees} fill={tones.deep} />
      <Path d={hill + stones} fill={tones.shade} />
      <Path d={motes} fill="#ffffff" opacity={0.9} />
    </G>
  );
}
