import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { apricot, periwinkle } from '../../../ui/illustration';

/** A picture in front of a page, in the flat tones of the other kinds' glyphs. */
export function FilesGlyph() {
  return (
    <Svg height={26} viewBox="0 0 28 28" width={26}>
      <Rect fill={periwinkle.deep} height={18} rx={3.2} width={15} x={10.5} y={2.5} />
      <Path
        d="M14.5 7.5H21.5M14.5 11H21.5"
        stroke={periwinkle.paper}
        strokeLinecap="round"
        strokeWidth={1.8}
      />
      <Rect fill={apricot.glow} height={15} rx={3.2} width={18} x={2.5} y={10.5} />
      <Circle cx={7.6} cy={15} fill="#ffffff" r={1.9} />
      <Path
        d="M2.5 22.4 8 18.2 11.2 20.6 15 16.4 20.5 21.4V22.3A3.2 3.2 0 0 1 17.3 25.5H5.7A3.2 3.2 0 0 1 2.5 22.3Z"
        fill={apricot.deep}
      />
    </Svg>
  );
}
