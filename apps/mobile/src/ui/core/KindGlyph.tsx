import Svg, { Circle, G, Path } from 'react-native-svg';

import { apricot, rose } from '../illustration/tones';
import { colors } from '../theme';

export interface KindGlyphProps {
  /** A folder for an area, a target for a project, a page and pencil for a note. */
  kind: 'area' | 'project' | 'note';
  size?: number | undefined;
}

/**
 * The icon of a kind, filled in the two flat tones the pictures are drawn in.
 *
 * For the buttons that make one, where a plain outline looks thin beside the pictures. It is the same
 * object as in `KIND_ICONS`, which small controls and lists of choices keep using. The note's is
 * drawn for a violet ground.
 */
export function KindGlyph({ kind, size = 26 }: KindGlyphProps) {
  return (
    <Svg height={size} viewBox="0 0 28 28" width={size}>
      {kind === 'area' ? <Folder /> : kind === 'project' ? <Target /> : <Page />}
    </Svg>
  );
}

function Folder() {
  return (
    <>
      <Path
        d="M3 8.2A3.2 3.2 0 0 1 6.2 5h4.5c.9 0 1.8.4 2.4 1.1l1.2 1.4h7.5A3.2 3.2 0 0 1 25 10.7v8H3Z"
        fill={apricot.deep}
      />
      <Path d="M6.5 9.5h15a1 1 0 0 1 1 1V15h-17v-4.5a1 1 0 0 1 1-1Z" fill={apricot.glow} />
      <Path
        d="M3 14.7A2.7 2.7 0 0 1 5.7 12h16.6a2.7 2.7 0 0 1 2.7 2.7v5.1a3.2 3.2 0 0 1-3.2 3.2H6.2A3.2 3.2 0 0 1 3 19.8Z"
        fill={apricot.light}
      />
    </>
  );
}

function Target() {
  return (
    <>
      <Circle cx={13} cy={15} fill={rose.deep} r={10.5} />
      <Circle cx={13} cy={15} fill={rose.paper} r={7.3} />
      <Circle cx={13} cy={15} fill={rose.deep} r={4.2} />
      <Path d="M13 15 21.5 6.5" stroke={colors.ink} strokeLinecap="round" strokeWidth={2} />
      <Path d="M20 8V4.6L23 1.8 23.6 4.4 26.2 5 23.4 8Z" fill={colors.primary} />
    </>
  );
}

function Page() {
  return (
    <>
      <Path
        d="M4 7.2A3.2 3.2 0 0 1 7.2 4h11.6A3.2 3.2 0 0 1 22 7.2v13.6a3.2 3.2 0 0 1-3.2 3.2H7.2A3.2 3.2 0 0 1 4 20.8Z"
        fill={colors.onPrimary}
      />
      <Path
        d="M8.2 9.5h8.6M8.2 13.5h5"
        stroke={colors.lilac}
        strokeLinecap="round"
        strokeWidth={2}
      />
      <G transform="translate(11.5 21.5) rotate(-45)">
        {/* A violet edge parts the pencil from the page it lies on. */}
        <Path
          d="M0 0 4.5-2.7H16a1.5 1.5 0 0 1 1.5 1.5v2.4A1.5 1.5 0 0 1 16 2.7H4.5Z"
          fill={colors.peach}
          stroke={colors.primary}
          strokeLinejoin="round"
          strokeWidth={1.6}
        />
        <Path d="M0 0 4.5-2.7v5.4Z" fill={colors.ink} />
      </G>
    </>
  );
}
