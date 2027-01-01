import { Circle, G, Path } from 'react-native-svg';

import type { Landmark } from './plate';

/** The letterbox from Inbox's own page, with its flag up. */
export const letterbox: Landmark = {
  Scene: () => <Circle cx={80} cy={36} fill="#ffffff" opacity={0.7} r={10} />,
  Subject: ({ tones }) => (
    <G>
      <Path d="M-2 72Q24 58 50 66Q78 74 102 60V104H-2Z" fill={tones.light} />
      <Path d="M47 62H57V92H47Z" fill={tones.shade} />
      <Path d="M34 28H68Q84 28 84 45V66H34Z" fill={tones.deep} />
      <Path d="M17 66V45Q17 28 34 28Q51 28 51 45V66Z" fill={tones.paper} />
      <Path d="M23 64V46Q23 34 34 34Q45 34 45 46V64Z" fill={tones.shade} />
      <Path d="M12 46H41V65H12Z" fill="#ffffff" />
      <Path
        d="M12 46L26.500 57L41 46"
        fill="none"
        stroke={tones.deep}
        strokeLinejoin="round"
        strokeWidth={3}
      />
      <Path d="M65 49V10" stroke={tones.shade} strokeLinecap="round" strokeWidth={4.5} />
      <Path d="M65 9H84V23H65Z" fill={tones.glow} />
    </G>
  ),
  Foreground: ({ tones }) => <Path d="M-2 86Q28 74 52 81Q80 89 102 78V104H-2Z" fill={tones.mid} />,
};
