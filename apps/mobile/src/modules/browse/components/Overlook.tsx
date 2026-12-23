import { useIsFocused } from 'expo-router';
import { Circle, Defs, G, Path, Rect } from 'react-native-svg';

import {
  Backdrop,
  BACKDROP,
  billow,
  BillowShape,
  drift,
  firs,
  once,
  Sprite,
  violet,
  Wash,
  type Motion,
  type PlateProps,
} from '../../../ui/illustration';

const HUB = [636, 246] as const;
const REACH = 34;

const geometry = once(() => ({
  cloud: billow(
    [
      [586, 176, 9],
      [602, 169, 13],
      [622, 173, 11],
      [637, 178, 7],
    ],
    4,
  ),
  woods: firs(316, 26, 4, BACKDROP.width),
}));

/** The whole country from above: the mill, the camp, and the trail joining them under the peaks. */
function Country({ tones, id }: PlateProps) {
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
      <Circle cx={690} cy={226} fill="#ffffff" opacity={0.4} r={44} />
      <Circle cx={690} cy={226} fill="#ffffff" opacity={0.75} r={28} />
      <Path
        d="M700 300L748 226L764 238L806 158L842 212L858 200L920 300ZM1060 300L1140 206L1180 246L1230 210L1310 300Z"
        fill={tones.light}
      />
      <Path d="M806 158L842 212L826 218L816 208L804 226L792 212L780 210Z" fill="#ffffff" />
      <Path
        d="M0 300Q180 262 360 288Q520 306 640 280Q760 258 900 286Q1080 312 1240 280Q1330 266 1400 282V420H0Z"
        fill={tones.haze}
      />
      <Path d={geometry().woods} fill={tones.light} />
      <Path d="M0 338Q200 306 420 326Q600 342 760 318Q960 296 1400 334V420H0Z" fill={tones.light} />
      {/* The mill's tower, small enough to be a place on a map rather than the subject. */}
      <Path d="M626 290L630 248H642L646 290Z" fill="#ffffff" />
      <Path d="M637 248H642L646 290H639Z" fill={tones.haze} />
      <Path d="M627 250Q628 238 636 238Q644 238 645 250Z" fill={tones.deep} />
      {/* The trail. */}
      <Path
        d="M640 290Q668 304 720 306Q752 310 730 326Q690 342 732 358Q772 372 752 420"
        fill="none"
        stroke={tones.paper}
        strokeLinecap="round"
        strokeWidth={8}
      />
      {/* The camp. */}
      <Path d="M758 322L782 284L806 322Z" fill="#ffffff" />
      <Path d="M782 284L806 322H790Z" fill={tones.haze} />
      <Path d="M782 284L773 322H788Z" fill={tones.deep} />
      <Path
        d="M0 384Q240 356 460 372Q600 384 690 420H0ZM800 420Q860 382 1000 372Q1200 356 1400 380V420Z"
        fill={tones.mid}
      />
    </G>
  );
}

const turning: Motion = (seconds) => {
  'worklet';

  return { turn: (seconds * 12) % 360 };
};

/** Browse's scene. Everything filed anywhere is somewhere in it. */
export function Overlook() {
  const playing = useIsFocused();
  const tones = violet;
  const [x, y] = HUB;

  return (
    <Backdrop Art={Country} fit="slot" playing={playing} tones={tones}>
      <Sprite box={[572, 150, 76, 40]} motion={drift(14, 58)}>
        <BillowShape colors={[tones.haze, '#ffffff']} of={geometry().cloud} />
      </Sprite>
      <Sprite box={[x - REACH, y - REACH, REACH * 2, REACH * 2]} motion={turning}>
        {[24, 114, 204, 294].map((turn) => (
          <G key={turn} transform={`rotate(${String(turn)} ${String(x)} ${String(y)})`}>
            <Path d={`M${String(x)} ${String(y - 6)}h6v-22h-6Z`} fill="#ffffff" opacity={0.95} />
            <Path
              d={`M${String(x)} ${String(y)}v-30`}
              stroke={tones.shade}
              strokeLinecap="round"
              strokeWidth={1.8}
            />
          </G>
        ))}
        <Circle cx={x} cy={y} fill={tones.shade} r={2.8} />
      </Sprite>
    </Backdrop>
  );
}
