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
  Wash,
  type Motion,
  type PlateProps,
  type Tones,
} from '../../../ui/illustration';

const HUB = [672, 216] as const;
const REACH = 78;

const geometry = once(() => ({
  near: billow(
    [
      [784, 190, 11],
      [804, 182, 17],
      [828, 187, 14],
      [846, 193, 8],
    ],
    3,
  ),
  far: billow(
    [
      [330, 200, 20],
      [366, 188, 28],
      [402, 200, 19],
      [1030, 206, 20],
      [1066, 194, 28],
      [1100, 206, 19],
    ],
    6,
  ),
  // A cross of four: each a spar with a slatted sail along one side of it.
  sails: [0, 90, 180, 270].map((turn) => `rotate(${String(turn + 24)} ${HUB.join(' ')})`),
}));

/** Open meadow on a mild afternoon, and a path up to the mill. */
function Meadow({ tones, id, clear = false }: PlateProps & { clear?: boolean }) {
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
            [0.72, tones.glow],
          ]}
        />
      </Defs>
      <Rect fill={`url(#${id}-sky)`} height={height} width={width} />
      <Circle cx={790} cy={232} fill="#ffffff" opacity={0.4} r={48} />
      <Circle cx={790} cy={232} fill="#ffffff" opacity={0.7} r={30} />
      {clear ? null : <BillowShape colors={[tones.haze, '#ffffff']} of={geometry().far} />}
      <Path
        d="M0 292Q180 252 340 282Q500 312 640 280Q780 248 920 278Q1080 312 1220 280Q1320 258 1400 276V420H0Z"
        fill={tones.haze}
      />
      <Path
        d="M0 334Q160 300 320 318Q440 332 540 322Q620 306 690 306Q780 308 880 326Q1040 350 1400 318V420H0Z"
        fill={tones.light}
      />
      <Path
        d="M676 308Q690 322 720 330Q768 342 744 358Q716 372 700 420H812Q808 376 806 358Q802 338 744 326Q704 318 686 308Z"
        fill={tones.paper}
        opacity={0.75}
      />
      <Path d="M652 308L659 222H685L692 308Q672 314 652 308Z" fill={tones.paper} />
      <Path d="M676 222H685L692 308Q686 311 678 311.500Z" fill={tones.haze} />
      <Path d="M654 224Q656 200 672 199Q688 200 690 224Z" fill={tones.deep} />
      <Path d="M665 311V295Q665 288 671 288Q677 288 677 295V311.500Z" fill={tones.shade} />
      <Path d="M669 250Q669 245 672.500 245Q676 245 676 250V257H669Z" fill={tones.deep} />
      <Path
        d="M0 384Q240 352 430 366Q560 376 660 400Q700 410 720 420H0ZM800 420Q850 388 960 374Q1180 350 1400 380V420Z"
        fill={tones.mid}
      />
    </G>
  );
}

/** The same meadow without its far clouds, for a sky with a title in it. */
function ClearMeadow(props: PlateProps) {
  return <Meadow {...props} clear />;
}

/** One turn in about half a minute: slow enough to notice only when you stop to look. */
const turning: Motion = (seconds) => {
  'worklet';

  return { turn: (seconds * 12) % 360 };
};

function Sails({ tones }: { tones: Tones }) {
  const [x, y] = HUB;

  return (
    <G>
      {geometry().sails.map((turn) => (
        <G key={turn} transform={turn}>
          <Path
            d={`M${String(x)} ${String(y - 17)}h15l-1 -54h-14Z`}
            fill="#ffffff"
            opacity={0.92}
          />
          <Path
            d={`M${String(x)} ${String(y - 30)}h14.700M${String(x)} ${String(y - 44)}h14.500M${String(x)} ${String(y - 58)}h14.200M${String(x + 7.5)} ${String(y - 17)}l-0.500 -54`}
            stroke={tones.light}
            strokeWidth={1.4}
          />
          <Path
            d={`M${String(x)} ${String(y)}v-73`}
            stroke={tones.shade}
            strokeLinecap="round"
            strokeWidth={2.6}
          />
        </G>
      ))}
      <Circle cx={x} cy={y} fill={tones.shade} r={5} />
    </G>
  );
}

/** An area's scene: a mill that keeps turning, because an area is something you keep tending. */
export function Windmill({ tones, clear = false }: { tones: Tones; clear?: boolean }) {
  const playing = useIsFocused();
  const [x, y] = HUB;

  return (
    <Backdrop Art={clear ? ClearMeadow : Meadow} fit="slot" playing={playing} tones={tones}>
      <Sprite box={[764, 156, 98, 50]} motion={drift(-13, 56)}>
        <BillowShape colors={[tones.haze, '#ffffff']} of={geometry().near} />
      </Sprite>
      <Sprite box={[x - REACH, y - REACH, REACH * 2, REACH * 2]} motion={turning}>
        <Sails tones={tones} />
      </Sprite>
    </Backdrop>
  );
}
