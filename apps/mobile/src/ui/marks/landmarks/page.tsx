import { G, Path, Rect } from 'react-native-svg';

import type { Landmark } from './plate';

/** A written page standing in the hills, for a note. */
export const page: Landmark = {
  Scene: ({ tones }) => <Path d="M-2 58Q22 40 48 54Q76 68 102 46V104H-2Z" fill={tones.light} />,
  Subject: ({ tones }) => (
    <G transform="rotate(-5 50 52)">
      <Rect fill={tones.deep} height={56} opacity={0.35} rx={7} width={42} x={32} y={25} />
      <Rect fill="#ffffff" height={56} rx={7} width={42} x={29} y={22} />
      <Path
        d="M38 36H62M38 47H62M38 58H52"
        stroke={tones.deep}
        strokeLinecap="round"
        strokeWidth={4.6}
      />
    </G>
  ),
  Foreground: ({ tones }) => <Path d="M-2 80Q26 66 52 76Q78 86 102 70V104H-2Z" fill={tones.mid} />,
};
