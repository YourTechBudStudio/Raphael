import { G, Path } from 'react-native-svg';

import type { Landmark } from './plate';

/** A folded document standing in the hills, for a file. */
export const fileLandmark: Landmark = {
  Scene: ({ tones }) => <Path d="M-2 60Q26 44 54 56Q80 66 102 48V104H-2Z" fill={tones.light} />,
  Subject: ({ tones }) => (
    <G transform="rotate(3 50 52)">
      {/* Soft shadow behind the sheet */}
      <Path
        d="M33 24H58L72 38V77Q72 82 67 82H38Q33 82 33 77V24Z"
        fill={tones.deep}
        opacity={0.32}
      />
      {/* Main document body with folded top-right corner */}
      <Path d="M29 21H54L68 35V74Q68 79 63 79H34Q29 79 29 74V21Z" fill="#ffffff" />
      {/* Folded corner flap */}
      <Path d="M54 21V31Q54 35 58 35H68Z" fill={tones.light} />
      {/* Minimal content band */}
      <Path d="M38 48H59M38 59H53" stroke={tones.deep} strokeLinecap="round" strokeWidth={4.4} />
    </G>
  ),
  Foreground: ({ tones }) => <Path d="M-2 82Q28 68 56 78Q80 86 102 72V104H-2Z" fill={tones.mid} />,
};
