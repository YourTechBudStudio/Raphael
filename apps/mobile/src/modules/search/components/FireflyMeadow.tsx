import { useIsFocused } from 'expo-router';
import { StyleSheet } from 'react-native';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import Animated, {
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  useReducedMotion,
} from 'react-native-reanimated';
import { Circle, Defs, G, Path, RadialGradient, Rect, Stop } from 'react-native-svg';

import {
  apricot,
  Backdrop,
  BACKDROP,
  billow,
  BillowShape,
  createRandom,
  firs,
  once,
  periwinkle,
  sample,
  Sprite,
  Wash,
  type Motion,
  type PlateProps,
} from '../../../ui/illustration';

/** Slow enough that typing through a search with no matches reads as breathing, not blinking. */
const ENTER_MS = 420;
const EXIT_MS = 160;

/**
 * How much of the keyboard's height the scene rises by. All of it would push the hills up behind the
 * words; this much puts the meadow's edge and its fireflies just above the keys.
 */
const LIFT = 0.6;

const fixed = (value: number): string => value.toFixed(1);

/** One blade of grass: two curves from a narrow foot to a point. */
const blade = (x: number, foot: number, height: number, lean: number): string => {
  const bend = `${fixed(x + lean * 0.25)} ${fixed(foot - height * 0.6)}`;

  return `M${fixed(x - 1.3)} ${fixed(foot)}Q${bend} ${fixed(x + lean)} ${fixed(foot - height)}Q${fixed(x + lean * 0.25 + 1.9)} ${fixed(foot - height * 0.55)} ${fixed(x + 1.5)} ${fixed(foot)}Z`;
};

const nearRidge = (x: number): number => 316 + 9 * Math.sin(x * 0.011 + 1.2);

const geometry = once(() => {
  const random = createRandom(11);
  const grass = (count: number, foot: (x: number) => number, tall: number): string =>
    sample(count, (t) => [t * BACKDROP.width + (random() - 0.5) * 6, 0])
      .map(([x]) => blade(x, foot(x), tall * (0.45 + random() * 0.7), (random() - 0.4) * 9))
      .join('');

  return {
    woods: firs(262, 25, 9, BACKDROP.width),
    oak: billow(
      [
        [777, 215, 14],
        [796, 202, 20],
        [816, 212, 15],
      ],
      6,
    ),
    ridge: grass(420, (x) => nearRidge(x) + 3, 15),
    front: grass(260, (x) => 424 + 5 * Math.sin(x * 0.02), 46),
  };
});

/** A meadow just after the sun has gone, with the first stars out. */
function Meadow({ tones, id }: PlateProps) {
  const { width, height } = BACKDROP;
  const ridge = sample(28, (t) => [t * width, nearRidge(t * width)])
    .map(([x, y]) => `L${fixed(x)} ${fixed(y)}`)
    .join('');

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-sky`}
          stops={[
            [0, tones.paper],
            [0.32, tones.haze],
            [0.5, tones.paper],
            [0.64, tones.glow],
          ]}
        />
        <Wash
          id={`${id}-meadow`}
          stops={[
            [0, tones.mid],
            [1, tones.deep],
          ]}
        />
      </Defs>
      <Rect fill={`url(#${id}-sky)`} height={height} width={width} />
      {/* A new moon, and a few stars that only just show. */}
      <Path d="M622 172A20 20 0 1 0 640 201A17 17 0 0 1 622 172Z" fill="#ffffff" />
      <Path
        d="M700 168v7M696.500 171.500h7M842 158v7M838.500 161.500h7M562 214v6M559 217h6M742 206v5M739.500 208.500h5M590 150v5M587.500 152.500h5"
        stroke="#ffffff"
        strokeLinecap="round"
        strokeWidth={1.7}
      />
      <Path
        d="M0 252Q150 222 330 246Q470 264 600 240Q740 216 880 244Q1040 270 1180 238Q1300 222 1400 244V420H0Z"
        fill={tones.haze}
      />
      <Path d={geometry().woods} fill={tones.light} opacity={0.75} />
      <Path
        d="M0 292Q220 256 430 284Q600 304 760 268Q920 238 1100 272Q1260 298 1400 274V420H0Z"
        fill={tones.light}
      />
      {/* One oak on the rise, for the fireflies to have come from. */}
      <Path d="M770 271Q798 261 828 266Q808 275 770 271Z" fill={tones.mid} opacity={0.7} />
      <Path
        d="M787 270Q795 262 795.500 246L794 220H800L799.500 246Q800 261 809 268Q798 265 787 270Z"
        fill={tones.shade}
      />
      <BillowShape colors={[tones.deep, tones.mid]} of={geometry().oak} />
      <Path d={geometry().ridge} fill={tones.mid} />
      <Path d={`M0 420${ridge}V420Z`} fill={`url(#${id}-meadow)`} />
      <Path d={geometry().front} fill={tones.shade} opacity={0.55} />
    </G>
  );
}

interface Firefly {
  readonly x: number;
  readonly y: number;
  readonly size: number;
  /** Sets its path and its pulse apart from the others'. */
  readonly phase: number;
}

/** Most keep to the dark of the meadow, where they glow; a few have wandered up past the oak. */
const FIREFLIES: readonly Firefly[] = [
  { x: 592, y: 286, size: 0.8, phase: 0.4 },
  { x: 628, y: 322, size: 1, phase: 2.1 },
  { x: 664, y: 270, size: 0.7, phase: 1.2 },
  { x: 694, y: 304, size: 1.15, phase: 1.7 },
  { x: 728, y: 252, size: 0.65, phase: 3 },
  { x: 748, y: 336, size: 0.95, phase: 0.9 },
  { x: 786, y: 296, size: 0.85, phase: 2.6 },
  { x: 826, y: 318, size: 1.05, phase: 1.4 },
  { x: 648, y: 362, size: 1.2, phase: 0.2 },
  { x: 802, y: 368, size: 1.1, phase: 5.8 },
  { x: 470, y: 312, size: 1, phase: 1.9 },
  { x: 930, y: 300, size: 1, phase: 0.7 },
];

/** A loose loop that never quite closes, brightening and dimming as it goes. */
const wander =
  ({ phase }: Firefly): Motion =>
  (seconds) => {
    'worklet';

    return {
      x: 15 * Math.sin(seconds * 0.23 + phase) + 6 * Math.sin(seconds * 0.61 + phase * 2),
      y: 9 * Math.sin(seconds * 0.31 + phase * 3) + 4 * Math.cos(seconds * 0.73 + phase),
      opacity: 0.7 + 0.3 * Math.sin(seconds * 0.85 + phase),
    };
  };

function Glow({ firefly }: { firefly: Firefly }) {
  const { x, y, size } = firefly;
  const reach = 17 * size;
  const id = `firefly-${String(x)}`;

  return (
    <Sprite box={[x - reach, y - reach, reach * 2, reach * 2]} motion={wander(firefly)}>
      <Defs>
        <RadialGradient id={id}>
          <Stop offset={0} stopColor={apricot.glow} stopOpacity={0.95} />
          <Stop offset={0.3} stopColor={apricot.glow} stopOpacity={0.5} />
          <Stop offset={1} stopColor={apricot.glow} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Circle cx={x} cy={y} fill={`url(#${id})`} r={reach} />
      <Circle cx={x} cy={y} fill="#ffffff" r={2.4 * size} />
    </Sprite>
  );
}

/** What is behind Search while there is nothing to list: small lights, out in the dusk. */
export function FireflyMeadow() {
  const playing = useIsFocused();
  const reducedMotion = useReducedMotion();
  const keyboard = useReanimatedKeyboardAnimation();
  // The field takes focus as the screen opens, so the keyboard is usually up. The scene rides with
  // it rather than being laid out again. `height` runs from zero to minus the keyboard's.
  const lifted = useAnimatedStyle(() => ({
    transform: [{ translateY: keyboard.height.value * LIFT }],
  }));
  const motion = reducedMotion
    ? {}
    : { entering: FadeIn.duration(ENTER_MS), exiting: FadeOut.duration(EXIT_MS) };

  return (
    <Animated.View {...motion} pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Animated.View style={[StyleSheet.absoluteFill, lifted]} testID="search-scene">
        <Backdrop Art={Meadow} playing={playing} tones={periwinkle}>
          {FIREFLIES.map((firefly) => (
            <Glow firefly={firefly} key={firefly.x} />
          ))}
        </Backdrop>
      </Animated.View>
    </Animated.View>
  );
}
