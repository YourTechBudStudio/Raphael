import { useIsFocused } from 'expo-router';
import { Circle, Defs, Ellipse, G, Path, RadialGradient, Rect, Stop } from 'react-native-svg';

import {
  apricot,
  Backdrop,
  BACKDROP,
  fir,
  firs,
  once,
  Sprite,
  Wash,
  type Motion,
  type PlateProps,
  type Tones,
} from '../../../ui/illustration';

/** Where the fire sits. */
const FIRE = [768, 338] as const;

const geometry = once(() => ({
  ridge: firs(296, 34, 5, BACKDROP.width),
  left: fir(560, 340, 118) + fir(598, 336, 84) + fir(520, 344, 92),
  right: fir(858, 338, 104) + fir(892, 344, 132) + fir(930, 342, 88),
}));

/** A clearing at dusk, with the trail going on over the hills behind it. */
function Clearing({ tones, id }: PlateProps) {
  const { width, height } = BACKDROP;

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-sky`}
          stops={[
            [0, tones.paper],
            [0.4, tones.haze],
            [0.55, tones.paper],
            [0.72, tones.glow],
          ]}
        />
      </Defs>
      <Rect fill={`url(#${id}-sky)`} height={height} width={width} />
      <Circle cx={742} cy={206} fill="#ffffff" opacity={0.35} r={46} />
      <Circle cx={742} cy={206} fill="#ffffff" opacity={0.7} r={28} />
      <Path
        d="M0 280Q160 226 330 262Q470 292 600 250Q700 220 800 254Q940 296 1080 252Q1240 210 1400 262V420H0Z"
        fill={tones.haze}
      />
      <Path d={geometry().ridge} fill={tones.light} />
      <Path d={geometry().left + geometry().right} fill={tones.mid} />
      <Path d="M0 356Q360 322 700 326Q1040 322 1400 356V420H0Z" fill={tones.mid} />
      {/* The tent: lit side, shaded side, and the way in. */}
      <Path d="M596 344L664 246L692 344Z" fill={tones.paper} />
      <Path d="M664 246L726 340L692 344Z" fill={tones.haze} />
      <Path d="M664 246L632 344H674Z" fill={tones.deep} />
      <Path d="M664 246L632 344H640Q658 306 664 246Z" fill="#ffffff" />
      <Path
        d="M664 246L660 238M596 344L586 348M726 340L738 345"
        stroke={tones.shade}
        strokeLinecap="round"
        strokeWidth={2.2}
      />
    </G>
  );
}

/** Two rhythms that do not line up, so the fire never visibly repeats. */
const flicker =
  (quickness: number, depth: number): Motion =>
  (seconds) => {
    'worklet';
    const beat =
      Math.sin(seconds * quickness) * 0.6 + Math.sin(seconds * quickness * 1.63 + 1) * 0.4;

    return { flip: 1 + depth * beat, turn: 2.6 * Math.sin(seconds * quickness * 0.71) };
  };

const glow: Motion = (seconds) => {
  'worklet';

  return { opacity: 0.8 + 0.12 * Math.sin(seconds * 1.9) + 0.08 * Math.sin(seconds * 3.1) };
};

interface Spark {
  readonly start: number;
  /** Seconds from the fire to nothing. */
  readonly life: number;
  readonly lean: number;
  readonly size: number;
}

const SPARKS: readonly Spark[] = [
  { start: 0.1, life: 7, lean: 14, size: 1.7 },
  { start: 0.42, life: 8.5, lean: -10, size: 1.3 },
  { start: 0.66, life: 6.4, lean: 22, size: 1.5 },
  { start: 0.86, life: 9.4, lean: 6, size: 1.9 },
];

const rise =
  ({ start, life, lean }: Spark): Motion =>
  (seconds) => {
    'worklet';
    const age = (seconds / life + start) % 1;

    return {
      x: lean * age + 5 * Math.sin(age * 9 + start * 20),
      y: -96 * age,
      // In quickly, out slowly, and gone at both ends so starting over is never seen.
      opacity: Math.min(age * 8, 1) * (1 - age),
    };
  };

function Fire({ tones }: { tones: Tones }) {
  const [x, y] = FIRE;

  return (
    <>
      <Sprite box={[x - 70, y - 62, 140, 100]} motion={glow}>
        <Defs>
          <RadialGradient cx={x} cy={y - 10} gradientUnits="userSpaceOnUse" id="campfire" r={48}>
            <Stop offset={0} stopColor={apricot.glow} stopOpacity={0.9} />
            <Stop offset={1} stopColor={apricot.glow} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Circle cx={x} cy={y - 10} fill="url(#campfire)" r={48} />
        <Ellipse cx={x} cy={y + 5} fill={apricot.glow} opacity={0.4} rx={42} ry={6} />
      </Sprite>
      {SPARKS.map((spark) => (
        <Sprite box={[x - 3, y - 27, 6, 6]} key={spark.start} motion={rise(spark)}>
          <Circle cx={x} cy={y - 24} fill={apricot.deep} r={spark.size} />
        </Sprite>
      ))}
      <Sprite box={[x - 20, y - 46, 40, 50]} motion={flicker(2.3, 0.09)} pivot={[x, y + 2]}>
        <G transform={`translate(${String(x)} ${String(y)})`}>
          <Path
            d="M0 3C-13 3 -15 -8 -10 -16C-8 -11 -6 -11 -5 -14C-6 -24 1 -30 3 -37C5 -28 14 -22 14 -9C14 -1 9 3 0 3Z"
            fill={apricot.mid}
          />
        </G>
      </Sprite>
      <Sprite box={[x - 12, y - 26, 24, 30]} motion={flicker(3.1, 0.12)} pivot={[x, y + 2]}>
        <G transform={`translate(${String(x)} ${String(y)})`}>
          <Path
            d="M0 3C-7 3 -8 -4 -5 -9C-3 -7 -2 -8 -1 -11C-1 -15 1 -18 2 -21C4 -15 8 -12 8 -5C8 0 5 3 0 3Z"
            fill={apricot.glow}
          />
        </G>
      </Sprite>
      <Sprite box={[x - 24, y - 6, 48, 16]} motion={still}>
        <G transform={`translate(${String(x)} ${String(y)})`}>
          <Path
            d="M-16 5L15 -1M-15 -1L16 5"
            stroke={tones.shade}
            strokeLinecap="round"
            strokeWidth={5}
          />
        </G>
      </Sprite>
    </>
  );
}

/** For the logs, which only need to be in front of the fire. */
const still: Motion = () => {
  'worklet';

  return {};
};

/** A project's scene: camp is made and the fire is lit, because a project is a way to somewhere. */
export function Campsite({ tones }: { tones: Tones; clear?: boolean }) {
  const playing = useIsFocused();

  return (
    <Backdrop Art={Clearing} fit="slot" playing={playing} tones={tones}>
      <Fire tones={tones} />
    </Backdrop>
  );
}
