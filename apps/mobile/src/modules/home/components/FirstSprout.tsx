import { useIsFocused } from 'expo-router';
import { Circle, Defs, G, Path, Rect } from 'react-native-svg';

import {
  Backdrop,
  BACKDROP,
  billow,
  BillowShape,
  drift,
  once,
  Sprite,
  violet,
  Wash,
  type Motion,
  type PlateProps,
  type Tones,
} from '../../../ui/illustration';

const geometry = once(() => ({
  left: billow(
    [
      [548, 178, 12],
      [568, 170, 19],
      [594, 175, 15],
      [612, 181, 9],
    ],
    4,
  ),
  right: billow(
    [
      [800, 146, 10],
      [818, 139, 16],
      [840, 144, 12],
    ],
    5,
  ),
  far: billow(
    [
      [300, 150, 18],
      [330, 140, 26],
      [364, 150, 18],
      [1040, 168, 18],
      [1070, 158, 26],
      [1104, 168, 18],
    ],
    4,
  ),
}));

/** A hilltop with the morning behind it. */
function Hilltop({ tones, id }: PlateProps) {
  const { width, height, center } = BACKDROP;

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-sky`}
          stops={[
            [0, tones.paper],
            [0.36, tones.haze],
            [0.48, tones.paper],
            [0.64, tones.glow],
          ]}
        />
      </Defs>
      <Rect fill={`url(#${id}-sky)`} height={height} width={width} />
      <Circle cx={center} cy={214} fill="#ffffff" opacity={0.35} r={92} />
      <Circle cx={center} cy={214} fill="#ffffff" opacity={0.6} r={62} />
      <BillowShape colors={[tones.haze, '#ffffff']} of={geometry().far} />
      <Path
        d="M0 262Q120 214 250 246Q380 278 520 244Q600 226 690 256Q800 288 900 242Q1040 200 1180 246Q1300 280 1400 240V420H0Z"
        fill={tones.haze}
      />
      <Path
        d="M0 300Q160 262 330 292Q470 314 580 276Q640 255 720 288Q830 316 960 280Q1120 246 1400 300V420H0Z"
        fill={tones.light}
      />
      <Path d="M0 400Q360 286 700 286Q1040 286 1400 400V420H0Z" fill={tones.mid} />
      <Path d="M672 291Q688 281 700 281Q712 281 728 291Z" fill={tones.deep} />
    </G>
  );
}

/** The great tree of the project badges, on day one. */
function Plant({ tones }: { tones: Tones }) {
  return (
    <G>
      {/* Each leaf is two halves meeting at a vein, and the vein is the stem carrying on. */}
      <Path
        d="M705 238C708 230 706 224 710 216C718 200 734 191 756 192C734 202 716 218 705 238Z"
        fill={tones.deep}
      />
      <Path
        d="M705 238C716 218 734 202 756 192C756 212 746 226 730 231C722 233.500 714 231 707.500 238Z"
        fill={tones.shade}
      />
      <Path
        d="M682 243.500C675 238 676 232 670 227C662 220 650 220 640 224C656 228 670 235 682 243.500Z"
        fill={tones.mid}
      />
      <Path
        d="M682 243.500C670 235 656 228 640 224C642 234 649 242 660 244.500C669 246.500 674 241 682 243.500Z"
        fill={tones.deep}
      />
      <Path
        d="M640 224C657 227.500 671 233.500 682 241.500C692 246 698 253 698.800 262C699.500 252 702 244 705 237.500L708 237C700.500 254 701 278 708 288Q700 290 692 288C695 281 696 275 695.500 269C695 256 689 249 680 244C669 236.500 656 229.500 640 224Z"
        fill={tones.shade}
      />
    </G>
  );
}

/** Bends from the root in a light wind that never quite repeats. */
const breathe: Motion = (seconds) => {
  'worklet';

  return { turn: 1.7 * Math.sin(seconds * 0.8) + 0.8 * Math.sin(seconds * 1.7) };
};

interface Leaf {
  /** Height it floats around, in scene units. */
  readonly y: number;
  /** Where along the way it starts, 0 to 1. */
  readonly start: number;
  /** Scene units a second. */
  readonly speed: number;
  readonly size: number;
  readonly ink: 'light' | 'mid' | 'deep';
}

/** Small, pale and slow reads as far away. */
const LEAVES: readonly Leaf[] = [
  { y: 150, start: 0.06, speed: 11, size: 0.5, ink: 'light' },
  { y: 232, start: 0.2, speed: 17, size: 0.8, ink: 'mid' },
  { y: 112, start: 0.33, speed: 13, size: 0.62, ink: 'mid' },
  { y: 190, start: 0.47, speed: 12, size: 0.5, ink: 'light' },
  { y: 262, start: 0.62, speed: 20, size: 1, ink: 'deep' },
  { y: 134, start: 0.74, speed: 16, size: 0.75, ink: 'deep' },
  { y: 212, start: 0.88, speed: 14, size: 0.62, ink: 'mid' },
];

/** Carried across on the wind: rising, sinking, and turning over as it goes. */
const float =
  ({ start, speed }: Leaf): Motion =>
  (seconds, reach) => {
    'worklet';
    // Far enough past both edges that a leaf is out of sight when it starts over.
    const way = reach + 60;
    const phase = start * 21;
    const gust = 9 * Math.sin(seconds * 0.35 + phase);

    return {
      x: ((((start * way + seconds * speed + gust) % way) + way) % way) - way / 2,
      y: 13 * Math.sin(seconds * 0.45 + phase) + 5 * Math.sin(seconds * 1.1 + phase * 2),
      turn: 28 * Math.sin(seconds * 0.55 + phase) - 12,
      flip: 0.62 + 0.38 * Math.cos(seconds * 0.8 + phase),
    };
  };

function FloatingLeaf({ leaf, tones }: { leaf: Leaf; tones: Tones }) {
  const { y, size, ink } = leaf;
  const under = { light: tones.haze, mid: tones.light, deep: tones.mid }[ink];

  return (
    <Sprite box={[BACKDROP.center - 15, y - 10, 30, 20]} motion={float(leaf)}>
      <G transform={`translate(${String(BACKDROP.center)} ${String(y)}) scale(${String(size)})`}>
        <Path
          d="M-14 1.500C-9 1 -8 -5 1 -6C8 -6.500 12 -3 14 -1C5 -2 -4 -1 -14 1.500Z"
          fill={under}
        />
        <Path
          d="M-14 1.500C-4 -1 5 -2 14 -1C10 4 4 7 -2 6C-8 5 -8 1.500 -14 1.500Z"
          fill={tones[ink]}
        />
      </G>
    </Sprite>
  );
}

/** One sprout on a hill, and leaves going by on the wind. */
export function FirstSprout() {
  const playing = useIsFocused();
  const { left, right } = geometry();
  const cloud = [violet.haze, '#ffffff'] as const;

  return (
    <Backdrop Art={Hilltop} playing={playing} tones={violet}>
      <Sprite box={[530, 140, 96, 56]} motion={drift(14, 46)}>
        <BillowShape colors={cloud} of={left} />
      </Sprite>
      <Sprite box={[784, 112, 74, 50]} motion={drift(-11, 58)}>
        <BillowShape colors={cloud} of={right} />
      </Sprite>
      <Sprite box={[630, 180, 136, 112]} motion={breathe} pivot={[700, 287]}>
        <Plant tones={violet} />
      </Sprite>
      {LEAVES.map((leaf) => (
        <FloatingLeaf key={leaf.start} leaf={leaf} tones={violet} />
      ))}
    </Backdrop>
  );
}
