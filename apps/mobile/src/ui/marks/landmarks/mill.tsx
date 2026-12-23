import { Circle, G, Path } from 'react-native-svg';

import type { Landmark } from './plate';

const HUB = [48, 37] as const;
const SAILS = [18, 108, 198, 288];

/** The windmill from an area's own page. */
export const mill: Landmark = {
  Scene: () => (
    <G>
      <Circle cx={74} cy={40} fill="#ffffff" opacity={0.4} r={15} />
      <Circle cx={74} cy={40} fill="#ffffff" opacity={0.9} r={9} />
    </G>
  ),
  Subject: ({ tones }) => (
    <G>
      <Path d="M-2 68Q24 52 50 62Q78 72 102 56V104H-2Z" fill={tones.light} />
      <Path d="M36 82L41 38H55L60 82Z" fill="#ffffff" />
      <Path d="M50 38H55L60 82H51Z" fill={tones.haze} />
      <Path d="M38 40Q39 26 48 26Q57 26 58 40Z" fill={tones.deep} />
      {SAILS.map((turn) => (
        <G key={turn} transform={`rotate(${String(turn)} ${HUB.join(' ')})`}>
          <Path d="M48 31H57L56.500 9H48Z" fill="#ffffff" opacity={0.95} />
          <Path d="M48 37V8" stroke={tones.shade} strokeLinecap="round" strokeWidth={3} />
        </G>
      ))}
      <Circle cx={HUB[0]} cy={HUB[1]} fill={tones.shade} r={4} />
    </G>
  ),
  Foreground: ({ tones }) => (
    <G>
      <Path d="M-2 82Q28 68 52 77Q80 86 102 74V104H-2Z" fill={tones.mid} />
      <Path d="M44 77Q50 86 40 104H60Q62 86 52 77Z" fill={tones.paper} opacity={0.8} />
    </G>
  ),
};
