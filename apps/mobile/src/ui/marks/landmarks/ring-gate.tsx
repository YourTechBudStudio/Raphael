import { Circle, Defs, G, Path, RadialGradient, Stop } from 'react-native-svg';

import { dot, line, once, polar, scatter, type Point } from '../../illustration';
import type { Landmark } from './plate';

const CENTRE: Point = [50, 42];

const geometry = once(() => {
  const corner = (index: number): Point => polar(CENTRE, 24, -Math.PI / 2 + (index * Math.PI) / 4);

  return {
    star: Array.from({ length: 8 }, (_, index) => line([corner(index), corner(index + 3)])).join(
      '',
    ),
    seats: Array.from({ length: 8 }, (_, index) => dot(corner(index), 2.6)).join(''),
    motes: scatter(9, 13, [8, 12, 92, 80], [0.9, 1.7]),
  };
});

/** A ring of light standing open between two old stones. */
export const ringGate: Landmark = {
  Scene: ({ tones }) => (
    <G>
      <Path d={geometry().motes} fill="#ffffff" />
      <Path d="M-2 78Q20 66 44 74Q70 82 102 68V104H-2Z" fill={tones.mid} opacity={0.7} />
    </G>
  ),
  Subject: ({ tones, id }) => (
    <G>
      <Defs>
        <RadialGradient cx={50} cy={42} gradientUnits="userSpaceOnUse" id={`${id}-light`} r={34}>
          <Stop offset={0} stopColor="#ffffff" />
          <Stop offset={0.45} stopColor={tones.glow} />
          <Stop offset={1} stopColor={tones.mid} />
        </RadialGradient>
      </Defs>
      <Circle
        cx={50}
        cy={42}
        fill={`url(#${id}-light)`}
        r={35.5}
        stroke={tones.shade}
        strokeWidth={4.4}
      />
      <G fill="none" strokeLinecap="round">
        <Circle cx={50} cy={42} r={35.5} stroke={tones.glow} strokeWidth={2.4} />
        <Path d={geometry().star} stroke={tones.deep} strokeWidth={1.2} />
        <Circle cx={50} cy={42} r={24} stroke={tones.deep} strokeWidth={1.2} />
        <Circle cx={50} cy={42} r={9} stroke={tones.deep} strokeWidth={1.2} />
      </G>
      <Path d={geometry().seats} fill="#ffffff" stroke={tones.deep} strokeWidth={1.2} />
      <Circle cx={50} cy={42} fill="#ffffff" r={4.5} />
    </G>
  ),
  Foreground: ({ tones }) => (
    <G>
      <Path d="M34 82L40 72H60L66 82Z" fill={tones.glow} opacity={0.8} />
      <Path d="M14 88L16 58L24 55L28 60L29 88ZM72 88L73 61L79 56L86 60L88 88Z" fill={tones.deep} />
      <Path d="M24 55L28 60L29 88H23ZM72 88L73 61L79 56L78 88Z" fill={tones.light} opacity={0.6} />
      <Path d="M-2 86Q26 78 50 81Q76 78 102 87V104H-2Z" fill={tones.shade} />
      <Path d="M40 104L46 81H54L64 104Z" fill={tones.light} opacity={0.45} />
    </G>
  ),
};
