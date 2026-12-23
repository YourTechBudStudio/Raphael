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
  Wash,
  type Motion,
  type PlateProps,
  type Tones,
} from '../../../ui/illustration';

const geometry = once(() => ({
  cloud: billow(
    [
      [820, 236, 10],
      [838, 227, 15],
      [858, 233, 11],
    ],
    5,
  ),
  woods: firs(338, 22, 5, BACKDROP.width),
}));

/** Open air over low hills, with the way the plane has come. */
function Morning({ tones, id }: PlateProps) {
  const { width, height } = BACKDROP;

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-sky`}
          stops={[
            [0, tones.paper],
            [0.45, tones.haze],
            [0.62, tones.paper],
            [0.82, tones.glow],
          ]}
        />
      </Defs>
      <Rect fill={`url(#${id}-sky)`} height={height} width={width} />
      <Circle cx={790} cy={312} fill="#ffffff" opacity={0.4} r={48} />
      <Circle cx={790} cy={312} fill="#ffffff" opacity={0.75} r={31} />
      <Path d="M0 322Q200 296 420 316Q620 334 800 312Q1010 288 1400 322V420H0Z" fill={tones.haze} />
      <Path d={geometry().woods} fill={tones.light} />
      <Path
        d="M0 352Q220 326 460 344Q680 360 860 338Q1080 314 1400 350V420H0Z"
        fill={tones.light}
      />
      <Path d="M0 392Q260 366 520 380Q760 394 960 374Q1200 354 1400 384V420H0Z" fill={tones.mid} />
      <Path
        d="M470 300Q540 330 596 304Q632 284 610 262Q590 248 582 270Q578 300 630 292Q656 288 680 274"
        fill="none"
        stroke={tones.mid}
        strokeDasharray="1 9"
        strokeLinecap="round"
        strokeWidth={3}
      />
    </G>
  );
}

/** Held up by nothing much, which is most of what makes it look like paper. */
const glide: Motion = (seconds) => {
  'worklet';

  return {
    x: 9 * Math.sin(seconds * 0.42),
    y: 6 * Math.sin(seconds * 0.7 + 1),
    turn: 3 * Math.sin(seconds * 0.55 + 0.6),
  };
};

/** A new note's scene: a sheet of paper, on its way somewhere not decided yet. */
export function PaperPlane({ tones }: { tones: Tones }) {
  const playing = useIsFocused();

  return (
    <Backdrop Art={Morning} fit="slot" playing={playing} tones={tones}>
      <Sprite box={[806, 208, 66, 40]} motion={drift(-12, 54)}>
        <BillowShape colors={[tones.haze, '#ffffff']} of={geometry().cloud} />
      </Sprite>
      <Sprite box={[684, 206, 108, 84]} motion={glide} pivot={[736, 250]}>
        <Path d="M786 212L690 240L724 254Z" fill="#ffffff" />
        <Path d="M786 212L724 254L722 284Z" fill={tones.deep} />
        <Path d="M786 212L734 260L764 276Z" fill={tones.paper} />
        <Path d="M786 212L734 260L722 284Z" fill={tones.light} />
      </Sprite>
    </Backdrop>
  );
}
