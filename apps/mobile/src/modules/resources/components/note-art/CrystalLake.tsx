import { Defs, Ellipse, G, Path, RadialGradient, Rect, Stop } from 'react-native-svg';

import {
  createRandom,
  line,
  once,
  type PlateProps,
  Wash,
  scatter,
  crystals,
  CrystalFaces,
} from '../../../../ui/illustration';

const SHORE = 158;

/** Tallest first, so small ones overlap. */
const SPIRES = [
  [322, 112, 13, -0.06],
  [362, 88, 12, 0.2],
  [288, 80, 11, -0.26],
  [394, 60, 9.5, 0.36],
  [342, 58, 9, 0.08],
  [96, 72, 11, -0.12],
  [122, 52, 9, 0.22],
  [72, 40, 8, -0.34],
  [168, 26, 6, 0.1],
] as const;

const geometry = once(() => {
  const faces = crystals(SPIRES, SHORE + 3);
  const random = createRandom(6);
  const ripples = Array.from({ length: 10 }, () => {
    const y = SHORE + 5 + random() * 36;
    const x = random() * 420;
    const half = 8 + random() * 14;

    return line([
      [x - half, y],
      [x + half, y],
    ]);
  }).join('');

  return { faces, ripples, motes: scatter(14, 9, [10, 50, 415, 145], [1, 2.2]) };
});

/** Spires of crystal lighting a still lake. */
export function CrystalLake({ tones, id }: PlateProps) {
  const { faces, ripples, motes } = geometry();
  const spires = <CrystalFaces faces={faces} id={id} tones={tones} />;

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-air`}
          stops={[
            [0, tones.haze],
            [0.6, tones.light],
            [1, tones.mid],
          ]}
        />
        <Wash
          id={`${id}-lake`}
          stops={[
            [0, tones.mid],
            [1, tones.shade],
          ]}
        />
        <RadialGradient cx={328} cy={130} gradientUnits="userSpaceOnUse" id={`${id}-glow`} r={120}>
          <Stop offset={0} stopColor={tones.glow} stopOpacity={0.95} />
          <Stop offset={1} stopColor={tones.glow} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Rect fill={`url(#${id}-air)`} height={SHORE + 2} width={420} />
      <Path
        d="M-4 160L-4 104L40 120L86 98L140 126L196 112L238 130L290 104L350 122L424 92V160Z"
        fill={tones.mid}
        opacity={0.45}
      />
      <Rect fill={`url(#${id}-glow)`} height={SHORE} width={420} />
      <Rect fill={`url(#${id}-lake)`} height={46} width={420} y={SHORE} />
      <G opacity={0.36} transform={`translate(0 ${String(SHORE * 1.55)}) scale(1 -0.55)`}>
        {spires}
      </G>
      <Path
        d={ripples}
        opacity={0.45}
        stroke={tones.haze}
        strokeLinecap="round"
        strokeWidth={1.5}
      />
      {spires}
      <Ellipse cx={330} cy={SHORE + 2} fill={tones.glow} opacity={0.5} rx={86} ry={2.6} />
      <Ellipse cx={106} cy={SHORE + 2} fill={tones.glow} opacity={0.5} rx={52} ry={2.2} />
      <Path d={motes} fill="#ffffff" opacity={0.9} />
    </G>
  );
}
