import { useIsFocused } from 'expo-router';
import { Circle, Defs, G, Path, Rect } from 'react-native-svg';

import {
  Backdrop,
  BACKDROP,
  billow,
  BillowShape,
  drift,
  once,
  periwinkle,
  Sprite,
  Wash,
  Water,
  type Motion,
  type PlateProps,
  type Swell,
} from '../../../ui/illustration';

const HORIZON = 244;

const geometry = once(() => ({
  left: billow(
    [
      [560, 240, 14],
      [584, 232, 19],
      [610, 240, 14],
    ],
    7,
  ),
  right: billow(
    [
      [812, 238, 16],
      [838, 228, 21],
      [868, 238, 16],
    ],
    8,
  ),
  far: billow(
    [
      [300, 236, 22],
      [336, 226, 28],
      [1080, 236, 22],
      [1120, 224, 30],
    ],
    7,
  ),
}));

/** Open water with the sun going down into it. */
function Sea({ tones, id, clear = false }: PlateProps & { clear?: boolean }) {
  const { width, height, center } = BACKDROP;

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-sky`}
          stops={[
            [0, tones.paper],
            [0.55, tones.haze],
            [0.8, tones.paper],
            [1, tones.glow],
          ]}
        />
        <Wash
          id={`${id}-sea`}
          stops={[
            [0, tones.light],
            [1, tones.mid],
          ]}
        />
      </Defs>
      <Rect fill={`url(#${id}-sky)`} height={HORIZON + 2} width={width} />
      <Circle cx={center} cy={HORIZON - 14} fill="#ffffff" opacity={0.4} r={78} />
      <Circle cx={center} cy={HORIZON - 14} fill="#ffffff" opacity={0.75} r={50} />
      {clear ? null : <BillowShape colors={[tones.haze, '#ffffff']} of={geometry().far} />}
      <Rect fill={`url(#${id}-sea)`} height={height - HORIZON} width={width} y={HORIZON} />
    </G>
  );
}

/** The same sea without its far clouds, for a sky with a title in it. */
function ClearSea(props: PlateProps) {
  return <Sea {...props} clear />;
}

/**
 * Nearer water is taller, longer and quicker, which is what gives the sea its depth. It runs left, so
 * the boat reads as sailing right.
 */
const FAR: Swell = { y: 262, rise: 1.6, length: 90, speed: -6 };
const MIDDLE: Swell = { y: 284, rise: 2.4, length: 120, speed: -10 };
const UNDER_BOAT: Swell = { y: 311, rise: 3.2, length: 150, speed: -16 };
const NEAR: Swell = { y: 352, rise: 4.5, length: 200, speed: -24 };

/** Rides the same swell the water in front of it is drawn from, and leans into its slope. */
const sail: Motion = (seconds) => {
  'worklet';
  const { rise, length, speed } = UNDER_BOAT;
  const wander = 16 * Math.sin(seconds * 0.17);
  const angle = ((BACKDROP.center + wander - seconds * speed) / length) * Math.PI * 2;

  return { x: wander, y: rise * Math.sin(angle), turn: 3.2 * Math.cos(angle) };
};

/** Light on the water, coming and going. */
const shimmer =
  (phase: number): Motion =>
  (seconds) => {
    'worklet';

    return {
      x: 7 * Math.sin(seconds * 0.3 + phase),
      opacity: 0.5 + 0.25 * Math.sin(seconds * 0.7 + phase),
    };
  };

function Glints({ d, phase }: { d: string; phase: number }) {
  return (
    <Sprite box={[540, 246, 330, 114]} motion={shimmer(phase)}>
      <Path d={d} stroke="#ffffff" strokeLinecap="round" strokeWidth={2.6} />
    </Sprite>
  );
}

/** A paper boat taking its time across the evening. */
export function SafeHarbor({ fit }: { fit?: 'screen' | 'slot' }) {
  const playing = useIsFocused();
  const tones = periwinkle;
  const { left, right } = geometry();
  const cloud = [tones.haze, '#ffffff'] as const;

  return (
    <Backdrop Art={fit === 'slot' ? ClearSea : Sea} fit={fit} playing={playing} tones={tones}>
      {/* The boxes end at the horizon, which is where the sea hides the clouds. */}
      {fit === 'slot' ? null : (
        <Sprite box={[540, 200, 92, HORIZON - 200]} motion={drift(12, 52)}>
          <BillowShape colors={cloud} of={left} />
        </Sprite>
      )}
      <Sprite box={[790, 194, 100, HORIZON - 194]} motion={drift(-14, 64)}>
        <BillowShape colors={cloud} of={right} />
      </Sprite>
      <Water fill={tones.mid} opacity={0.22} swell={FAR} />
      <Glints d="M664 253H736M560 290H588" phase={0} />
      <Water fill={tones.mid} opacity={0.3} swell={MIDDLE} />
      <Glints d="M646 270H684M716 274H758M822 298H852" phase={2.4} />
      <Sprite box={[640, 254, 120, 68]} motion={sail} pivot={[700, 312]}>
        {/* The sail, then the two folds of the hull. */}
        <Path d="M700 258L729 298H671Z" fill="#ffffff" />
        <Path d="M700 258L729 298H700Z" fill={tones.haze} />
        <Path d="M644 290L672 318H728L756 290L700 299Z" fill={tones.paper} />
        <Path d="M700 299L756 290L728 318H700Z" fill={tones.haze} />
        <Path d="M700 299L729 294.300" stroke={tones.light} strokeWidth={1.4} />
      </Sprite>
      <Water fill={tones.mid} opacity={0.82} swell={UNDER_BOAT} />
      <Glints d="M628 330H664M738 336H784" phase={4.1} />
      <Water fill={tones.deep} opacity={0.3} swell={NEAR} />
    </Backdrop>
  );
}
