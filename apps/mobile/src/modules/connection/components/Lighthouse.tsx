import { useId } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import {
  Circle,
  Defs,
  Ellipse,
  G,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';

import { colors } from '../../../ui';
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
  Water,
  type Motion,
  type PlateProps,
  type Swell,
  type Tones,
} from '../../../ui/illustration';

/** Every connection scene is painted in this ink; a page carries its `mid` on below the picture. */
export const COAST = violet;

const HORIZON = 262;
const FOOT = [736, 298] as const;
/** The lamp, above the tower's foot. */
const LAMP_HEIGHT = 104;
const LAMP = [FOOT[0], FOOT[1] - LAMP_HEIGHT] as const;
const BEAM = 300;

/**
 * The lamp is the server: `lit` once it answers this phone, `out` while it does not, and `waking`
 * while the question is still in the air.
 */
export type Lamp = 'lit' | 'waking' | 'out';

const geometry = once(() => ({
  near: billow(
    [
      [590, 196, 9],
      [608, 189, 14],
      [628, 193, 11],
      [643, 198, 7],
    ],
    5,
  ),
  far: billow(
    [
      [1040, 208, 20],
      [1078, 196, 28],
      [1112, 208, 19],
    ],
    6,
  ),
}));

/** The tower alone, its foot at the origin. */
function Tower({ tones }: { tones: Tones }) {
  return (
    <G>
      <Path d="M-15 0L-9.500 -92H9.500L15 0Q0 4 -15 0Z" fill="#ffffff" />
      <Path
        d="M-13.700 -22L-12.200 -46H12.200L13.700 -22ZM-10.900 -68L-9.700 -88H9.700L10.900 -68Z"
        fill={tones.deep}
      />
      {/* The side away from the evening light. */}
      <Path d="M3 -92H9.500L15 0Q10 2 5 2.400Z" fill={tones.shade} opacity={0.24} />
      <Path d="M-4 1.800V-10Q-4 -15 0 -15Q4 -15 4 -10V1.800Z" fill={tones.shade} />
      <Path d="M-2.500 -52V-58Q-2.500 -61 0 -61Q2.500 -61 2.500 -58V-52Z" fill={tones.shade} />
      <Rect fill={tones.light} height={16} width={14} x={-7} y={-112} />
      <Path
        d="M-7 -112V-96M-2.300 -112V-96M2.300 -112V-96M7 -112V-96"
        stroke={tones.shade}
        strokeWidth={1.2}
      />
      <Path d="M-13 -97H13L10.500 -91H-10.500Z" fill={tones.shade} />
      <Path
        d="M-12.500 -97V-103M12.500 -97V-103M-12.500 -103H-7M7 -103H12.500"
        stroke={tones.shade}
        strokeWidth={1.2}
      />
      <Path d="M-10 -111Q-8 -123 0 -124Q8 -123 10 -111Z" fill={tones.shade} />
      <Path d="M0 -123V-131" stroke={tones.shade} strokeLinecap="round" strokeWidth={1.8} />
    </G>
  );
}

/** A headland over the open sea at dusk, with the light on its point. */
function Coast({ tones, id, fog = false }: PlateProps & { fog?: boolean }) {
  const { width, height } = BACKDROP;

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-sky`}
          stops={[
            [0, tones.paper],
            [0.36, tones.haze],
            [0.66, fog ? tones.haze : tones.light, 0.85],
            [0.86, tones.haze],
            [1, fog ? tones.paper : tones.glow],
          ]}
        />
        <Wash
          id={`${id}-sea`}
          stops={[
            [0, tones.haze],
            [0.7, tones.light],
            [1, tones.mid],
          ]}
        />
      </Defs>
      <Rect fill={`url(#${id}-sky)`} height={HORIZON + 2} width={width} />
      {fog ? null : (
        <G>
          <Circle cx={636} cy={HORIZON - 6} fill="#ffffff" opacity={0.4} r={48} />
          <Circle cx={636} cy={HORIZON - 6} fill="#ffffff" opacity={0.8} r={29} />
        </G>
      )}
      <BillowShape colors={[tones.haze, '#ffffff']} of={geometry().far} />
      {/* The next headland along, and the coast going on behind this one. */}
      <Path
        d="M380 263Q430 262 452 250Q486 240 520 252Q540 262 580 263ZM780 263Q830 236 900 244Q990 216 1090 236Q1240 214 1400 226V270H780Z"
        fill={tones.light}
        opacity={0.75}
      />
      <Rect fill={`url(#${id}-sea)`} height={height - HORIZON} width={width} y={HORIZON} />
      {/* Rock, then the grass lying over its edge. */}
      <Path
        d="M520 420Q600 396 634 366Q650 350 662 344Q668 326 680 320Q684 304 700 300Q760 290 830 296Q960 292 1090 268Q1240 246 1400 262V420Z"
        fill={tones.mid}
      />
      <Path
        d="M680 320Q684 304 700 300Q760 290 830 296Q960 292 1090 268Q1240 246 1400 262V318Q1240 300 1100 322Q980 344 880 324Q850 316 822 322Q800 312 778 318Q756 308 734 316Q712 308 698 317Q688 314 680 320Z"
        fill={tones.light}
      />
      <Path
        d="M706 326L696 350M742 326L736 356L724 372M786 328L780 348M838 332L826 362"
        fill="none"
        stroke={tones.deep}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2.4}
        opacity={0.45}
      />
      <Path
        d="M737 299Q742 306 768 304Q800 302 806 308Q812 316 850 312"
        fill="none"
        stroke={tones.paper}
        strokeLinecap="round"
        strokeWidth={4.5}
      />
      {/* The keeper's cottage. */}
      <Path d="M806 268H812V282H806Z" fill={tones.shade} />
      <Path d="M778 284H818V303Q798 305 778 303Z" fill="#ffffff" />
      <Path d="M806 284H818V303Q812 304 806 304Z" fill={tones.haze} />
      <Path d="M773 286L783 271H813L823 286Z" fill={tones.deep} />
      <Path d="M784 290H791V297H784Z" fill={tones.shade} />
      <G transform={`translate(${FOOT.join(' ')})`}>
        <Tower tones={tones} />
      </G>
      {fog ? <Rect fill={colors.canvas} height={height} opacity={0.34} width={width} /> : null}
    </G>
  );
}

function FoggyCoast(props: PlateProps) {
  return <Coast {...props} fog />;
}

const MIDDLE: Swell = { y: 352, rise: 3.2, length: 150, speed: 10 };
const NEAR: Swell = { y: 382, rise: 4.2, length: 200, speed: 15 };

/** Light on the water, coming and going. */
const shimmer =
  (phase: number): Motion =>
  (seconds) => {
    'worklet';

    return {
      x: 6 * Math.sin(seconds * 0.3 + phase),
      opacity: 0.55 + 0.25 * Math.sin(seconds * 0.7 + phase),
    };
  };

/** How far round the lamp is. It starts just past broadside, which is the picture held at rest. */
const TURN = (Math.PI * 2) / 26;
const START = 0.35;

/**
 * The beams are drawn upright and laid on their side, so shortening them is what `flip` does: seen
 * from the shore, a lamp going round is a beam that draws in, passes over, and runs out again.
 */
const sweep: Motion = (seconds) => {
  'worklet';
  const across = Math.cos(START + seconds * TURN);

  return { turn: 90, flip: across, opacity: 0.25 + 0.75 * Math.abs(across) };
};

/** Brightest as the beam comes past the person looking. */
const flare: Motion = (seconds) => {
  'worklet';

  return { opacity: 0.62 + 0.38 * Math.sin(START + seconds * TURN) ** 2 };
};

const flicker: Motion = (seconds) => {
  'worklet';

  return { opacity: 0.55 - 0.3 * Math.cos(seconds * 2.6) };
};

function Glow({ id, inner }: { id: string; inner: string }) {
  const [x, y] = LAMP;

  return (
    <G>
      <Defs>
        <RadialGradient cx={x} cy={y} gradientUnits="userSpaceOnUse" id={`${id}-glow`} r={56}>
          <Stop offset={0} stopColor="#ffffff" />
          <Stop offset={0.16} stopColor={inner} stopOpacity={0.95} />
          <Stop offset={0.45} stopColor={inner} stopOpacity={0.4} />
          <Stop offset={1} stopColor={inner} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Circle cx={x} cy={y} fill={`url(#${id}-glow)`} r={56} />
    </G>
  );
}

function Beams({ id }: { id: string }) {
  const [x, y] = LAMP;
  const cone = (way: 1 | -1): string => {
    const end = String(y + way * BEAM);

    return `M${String(x - 4)} ${String(y)}L${String(x - 40)} ${end}H${String(x + 40)}L${String(x + 4)} ${String(y)}Z`;
  };

  return (
    <G>
      <Defs>
        <LinearGradient
          gradientUnits="userSpaceOnUse"
          id={`${id}-beam`}
          x1={x}
          x2={x}
          y1={y - BEAM}
          y2={y + BEAM}
        >
          <Stop offset={0} stopColor="#ffffff" stopOpacity={0} />
          <Stop offset={0.3} stopColor="#ffffff" stopOpacity={0.6} />
          <Stop offset={0.5} stopColor="#ffffff" />
          <Stop offset={0.7} stopColor="#ffffff" stopOpacity={0.6} />
          <Stop offset={1} stopColor="#ffffff" stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <Path d={cone(-1) + cone(1)} fill={`url(#${id}-beam)`} />
    </G>
  );
}

function Light({ lamp, id }: { lamp: 'lit' | 'waking'; id: string }) {
  const [x, y] = LAMP;
  const halo = [x - 58, y - 58, 116, 116] as const;

  // Keyed by its state, so the lamp coming on is a fade rather than a cut.
  return (
    <Animated.View
      entering={FadeIn.duration(500)}
      exiting={FadeOut.duration(300)}
      key={lamp}
      style={StyleSheet.absoluteFill}
    >
      {lamp === 'waking' ? (
        <Sprite box={halo} motion={flicker}>
          <Glow id={id} inner={COAST.glow} />
        </Sprite>
      ) : (
        <>
          <Sprite box={[x - 42, y - BEAM, 84, BEAM * 2]} motion={sweep}>
            <Beams id={id} />
          </Sprite>
          <Sprite box={halo} motion={flare}>
            <Glow id={id} inner={COAST.glow} />
          </Sprite>
          {/* Somebody is home. */}
          <Sprite box={[782, 288, 11, 11]} motion={flare}>
            <Path d="M784 290H791V297H784Z" fill={COAST.glow} />
          </Sprite>
        </>
      )}
    </Animated.View>
  );
}

/** Banks lying across the water, each going its own way. */
const FOG = [
  { box: [430, 214, 420, 62], motion: drift(26, 48), opacity: 0.8 },
  { box: [600, 262, 480, 70], motion: drift(-32, 60), opacity: 0.85 },
  { box: [360, 300, 440, 74], motion: drift(30, 70, 1), opacity: 0.8 },
] as const;

function Fog({ id }: { id: string }) {
  return FOG.map(({ box, motion, opacity }, index) => {
    const [x, y, width, height] = box;
    const fill = `${id}-fog${String(index)}`;

    return (
      <Sprite box={box} key={fill} motion={motion}>
        <Defs>
          <RadialGradient cx="50%" cy="50%" id={fill} rx="50%" ry="50%">
            <Stop offset={0} stopColor={colors.canvas} stopOpacity={opacity} />
            <Stop offset={0.5} stopColor={colors.canvas} stopOpacity={opacity * 0.65} />
            <Stop offset={1} stopColor={colors.canvas} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Ellipse
          cx={x + width / 2}
          cy={y + height / 2}
          fill={`url(#${fill})`}
          rx={width / 2}
          ry={height / 2}
        />
      </Sprite>
    );
  });
}

export interface LighthouseProps {
  lamp: Lamp;
  /** Fog off the sea, for when the light cannot be made out from here. */
  fog?: boolean | undefined;
  fit?: 'screen' | 'slot' | undefined;
  /**
   * Passed in rather than read from the route: the connection's gates draw this outside any screen,
   * where nothing has focus.
   */
  playing?: boolean | undefined;
}

/** The connection's scene: the server is the light this phone looks for. */
export function Lighthouse({ lamp, fog = false, fit, playing = true }: LighthouseProps) {
  const id = useId().replaceAll(/[^a-zA-Z0-9]/g, '');
  const tones = COAST;

  return (
    <Backdrop Art={fog ? FoggyCoast : Coast} fit={fit} playing={playing} tones={tones}>
      <Sprite box={[570, 164, 86, 44]} motion={drift(13, 54)}>
        <BillowShape colors={[tones.haze, '#ffffff']} of={geometry().near} />
      </Sprite>
      {lamp === 'out' ? null : <Light id={id} key={lamp} lamp={lamp} />}
      <Sprite box={[560, 264, 120, 70]} motion={shimmer(0)}>
        <Path
          d="M622 270H652M606 279H634M640 288H660M598 304H616M630 316H650"
          stroke="#ffffff"
          strokeLinecap="round"
          strokeWidth={2.4}
        />
      </Sprite>
      <Water fill={tones.mid} opacity={0.75} swell={MIDDLE} />
      <Sprite box={[560, 334, 300, 50]} motion={shimmer(2.4)}>
        <Path
          d="M646 351H684M700 356H722M592 362H612M776 354H812"
          stroke="#ffffff"
          strokeLinecap="round"
          strokeWidth={2.4}
        />
      </Sprite>
      <Water fill={tones.deep} opacity={0.32} swell={NEAR} />
      {fog ? <Fog id={id} /> : null}
    </Backdrop>
  );
}
