import { useIsFocused } from 'expo-router';
import { Circle, Defs, G, Path, Rect } from 'react-native-svg';

import {
  Backdrop,
  BACKDROP,
  billow,
  BillowShape,
  drift,
  once,
  rose,
  Sprite,
  Wash,
  type Motion,
  type PlateProps,
} from '../../../ui/illustration';

const geometry = once(() => ({
  cloud: billow(
    [
      [778, 186, 10],
      [796, 178, 16],
      [818, 184, 12],
    ],
    5,
  ),
}));

/** A letterbox at the side of a country path: open with post in it, or shut with none. */
function Lane({ tones, id, empty = false }: PlateProps & { empty?: boolean }) {
  const { width, height } = BACKDROP;

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-sky`}
          stops={[
            [0, tones.paper],
            [0.4, tones.haze],
            [0.56, tones.paper],
            [0.74, tones.glow],
          ]}
        />
      </Defs>
      <Rect fill={`url(#${id}-sky)`} height={height} width={width} />
      <Circle cx={776} cy={238} fill="#ffffff" opacity={0.4} r={48} />
      <Circle cx={776} cy={238} fill="#ffffff" opacity={0.7} r={30} />
      <Path
        d="M0 296Q180 250 350 284Q510 312 650 280Q790 250 930 282Q1090 314 1240 278Q1330 262 1400 280V420H0Z"
        fill={tones.haze}
      />
      <Path
        d="M0 336Q200 302 400 322Q580 338 720 318Q900 296 1060 324Q1220 342 1400 320V420H0Z"
        fill={tones.light}
      />
      {/* The path, coming over the rise and past the post. */}
      <Path
        d="M790 311Q812 322 790 332Q748 346 752 364Q756 384 720 420H842Q836 380 826 362Q818 346 832 332Q838 320 802 311Z"
        fill={tones.paper}
        opacity={0.75}
      />
      <Path
        d="M0 378Q240 346 440 358Q600 366 690 354Q744 352 756 372Q760 392 724 420H0ZM838 420Q850 382 980 368Q1180 348 1400 374V420Z"
        fill={tones.mid}
      />
      {/* The post, then the box, its door down or shut. */}
      <Path d="M693 284H709V360Q701 364 693 360Z" fill={tones.shade} />
      <Path d="M658 230H728Q752 230 752 256V290H658Z" fill={tones.deep} />
      <Path d="M664 235H726Q742 235 746 248Q738 241 724 241H672Z" fill={tones.light} />
      <Path d="M634 290V255Q634 230 658 230Q682 230 682 255V290Z" fill={tones.paper} />
      {empty ? (
        <>
          <Path d="M639 290V256Q639 235 658 235Q677 235 677 256V290Z" fill={tones.haze} />
          <Path d="M652 250H664" stroke={tones.shade} strokeLinecap="round" strokeWidth={3.4} />
        </>
      ) : (
        <>
          <Path d="M639 288V256Q639 235 658 235Q677 235 677 256V288Z" fill={tones.shade} />
          <G transform="rotate(-9 652 266)">
            <Path d="M626 250H668V277H626Z" fill={tones.haze} />
            <Path d="M626 250L647 266L668 250" fill="none" stroke={tones.deep} strokeWidth={1.6} />
          </G>
          <G transform="rotate(5 652 278)">
            <Path d="M622 262H668V288H622Z" fill="#ffffff" />
            <Path d="M622 262L645 278L668 262" fill="none" stroke={tones.mid} strokeWidth={1.6} />
          </G>
          <Path d="M632 288H683L677 298H622Z" fill={tones.paper} />
        </>
      )}
    </G>
  );
}

/** Everything collected, and the door shut. */
function EmptyLane(props: PlateProps) {
  return <Lane {...props} empty />;
}

/** Just enough breeze to move the flag. */
const waft: Motion = (seconds) => {
  'worklet';

  return { turn: 1.8 * Math.sin(seconds * 0.7) + 0.8 * Math.sin(seconds * 1.3) };
};

interface Petal {
  readonly y: number;
  readonly start: number;
  readonly speed: number;
}

const PETALS: readonly Petal[] = [
  { y: 196, start: 0.16, speed: 9 },
  { y: 168, start: 0.4, speed: 12 },
  { y: 200, start: 0.84, speed: 10 },
];

const float =
  ({ start, speed }: Petal): Motion =>
  (seconds, reach) => {
    'worklet';
    // Past both edges, so starting over is never seen.
    const way = reach + 40;

    return {
      x: ((start * way + seconds * speed) % way) - way / 2,
      y: 9 * Math.sin(seconds * 0.4 + start * 20),
      turn: 30 * Math.sin(seconds * 0.5 + start * 20),
    };
  };

const still: Motion = () => {
  'worklet';

  return {};
};

/**
 * Inbox's scene: letters keep in the box until someone comes for them. The flag is up while there is
 * post, and down once it has all been collected.
 */
export function Letterbox({ fit, empty = false }: { fit?: 'screen' | 'slot'; empty?: boolean }) {
  const playing = useIsFocused();
  const tones = rose;

  return (
    <Backdrop Art={empty ? EmptyLane : Lane} fit={fit} playing={playing} tones={tones}>
      <Sprite box={[762, 156, 76, 46]} motion={drift(-12, 58)}>
        <BillowShape colors={[tones.haze, '#ffffff']} of={geometry().cloud} />
      </Sprite>
      {PETALS.map((petal) => (
        <Sprite box={[692, petal.y - 8, 16, 16]} key={petal.start} motion={float(petal)}>
          <Path d={`M694 ${String(petal.y)}q6 -7 12 0q-6 5 -12 0Z`} fill={tones.mid} />
        </Sprite>
      ))}
      {empty ? (
        <Sprite box={[684, 254, 60, 32]} motion={still}>
          <Path d="M692 262H740" stroke={tones.shade} strokeLinecap="round" strokeWidth={4} />
          <Path d="M714 262H740V282L727 276L714 282Z" fill={tones.glow} />
          <Circle cx={692} cy={262} fill={tones.shade} r={4} />
        </Sprite>
      ) : (
        <Sprite box={[716, 196, 46, 74]} motion={waft} pivot={[724, 264]}>
          <Path d="M724 264V204" stroke={tones.shade} strokeLinecap="round" strokeWidth={4} />
          <Path d="M724 204H752L745 213L752 222H724Z" fill={tones.glow} />
          <Circle cx={724} cy={264} fill={tones.shade} r={4} />
        </Sprite>
      )}
    </Backdrop>
  );
}
