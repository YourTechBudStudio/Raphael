import { Defs, G, Path, Rect } from 'react-native-svg';

import {
  createRandom,
  once,
  type PlateProps,
  Wash,
  BillowShape,
  billow,
  type Lobe,
  island,
  IslandRock,
} from '../../../../ui/illustration';

const crowns = (cx: number, cy: number, size: number, count: number, seed: number): Lobe[] => {
  const random = createRandom(seed);

  return Array.from({ length: count }, (_, index): Lobe => [
    cx + (index - (count - 1) / 2) * size * 1.35,
    cy - size * (0.45 + random() * 0.5),
    size * (0.8 + random() * 0.4),
  ]);
};

const geometry = once(() => ({
  far: [island(258, 78, 17, 20, 3), island(392, 66, 20, 24, 5), island(196, 96, 22, 26, 8)],
  main: island(330, 104, 53, 58, 12),
  second: island(92, 112, 38, 40, 21),
  trees: billow(
    [...crowns(303, 100, 8, 4, 2), ...crowns(362, 101, 6.5, 3, 6), ...crowns(82, 109, 7, 4, 9)],
    4,
  ),
  farTrees: billow(
    [...crowns(258, 76, 3.6, 4, 2), ...crowns(392, 64, 4, 4, 7), ...crowns(196, 94, 4.4, 4, 3)],
    4,
  ),
  clouds: billow(
    [
      [222, 188, 17],
      [250, 182, 21],
      [284, 190, 19],
      [320, 186, 17],
      [352, 190, 20],
      [386, 180, 23],
      [416, 188, 20],
      [20, 186, 22],
      [58, 190, 18],
      [104, 188, 21],
      [150, 184, 20],
      [188, 190, 18],
    ],
    7,
  ),
}));

/** Islands adrift above the clouds, one shedding a waterfall into them. */
export function FloatingIslands({ tones, id }: PlateProps) {
  const { far, main, second, trees, farTrees, clouds } = geometry();

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-sky`}
          stops={[
            [0, tones.haze],
            [0.55, tones.light],
            [1, tones.glow],
          ]}
        />
        <Wash
          id={`${id}-fall`}
          stops={[
            [0, '#ffffff'],
            [0.6, '#ffffff', 0.75],
            [1, '#ffffff', 0],
          ]}
        />
      </Defs>
      <Rect fill={`url(#${id}-sky)`} height={204} width={420} />
      <G opacity={0.5}>
        {far.map((shape) => (
          <IslandRock key={shape.rock} shape={shape} tones={tones} />
        ))}
        <BillowShape colors={[tones.mid, tones.light]} of={farTrees} />
      </G>
      <IslandRock shape={second} tones={tones} />
      <IslandRock shape={main} tones={tones} />
      <BillowShape colors={[tones.deep, tones.mid]} of={trees} />
      {/* A slender ruin, its windows still lit. */}
      <Path d="M333 101V74L336 66L339 74V101ZM341 101V84L343.5 78L346 84V101Z" fill={tones.shade} />
      <Path
        d="M335.2 78h1.6v3h-1.6ZM335.2 86h1.6v3h-1.6ZM342.8 88h1.4v2.6h-1.4Z"
        fill={tones.glow}
      />
      <Path
        d="M351 101Q357 102 358 108L361 186H350L352.5 108Q352 104 351 101Z"
        fill={`url(#${id}-fall)`}
      />
      <BillowShape colors={[tones.paper, '#ffffff']} of={clouds} />
    </G>
  );
}
