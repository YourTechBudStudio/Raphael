import { Badge } from './Badge';
import { areaInk, noteInk, projectInk } from './inks';
import { LANDMARKS } from './landmarks';
import { mill } from './landmarks/mill';
import { page } from './landmarks/page';
import { lobed } from './lobed';

/** What a mark can stand for. A note is the one resource kind the app draws. */
export type MarkKind = 'area' | 'project' | 'note';

export interface NodeMarkProps {
  kind: MarkKind;
  /** The node's id. It picks the drawing, ink and lean, so a node looks the same everywhere. */
  id: number;
  size?: number | undefined;
}

/** A note's outline: a soft square, where areas are scalloped and projects are clovers. */
const SQUARE = 'M30 13H70Q91 13 91 34V74Q91 95 70 95H30Q9 95 9 74V34Q9 13 30 13Z';

/**
 * The one picture of an area, project or note, at any size: a windmill on a scalloped cookie, a
 * landmark on a clover, a page on a soft square. The kind is in both the outline and the drawing, so
 * color never carries it alone.
 *
 * Decorative. It carries no label: whatever it sits in names the title and the kind.
 */
export function NodeMark({ kind, id, size = 54 }: NodeMarkProps) {
  if (kind === 'area') {
    return (
      <Badge
        {...mill}
        outline={lobed(id, 9, 0.06)}
        size={size}
        testID="mark-area"
        tones={areaInk(id)}
      />
    );
  }
  if (kind === 'note') {
    return <Badge {...page} outline={SQUARE} size={size} testID="mark-note" tones={noteInk(id)} />;
  }

  const landmark = LANDMARKS[Math.abs(Math.trunc(id)) % LANDMARKS.length] ?? LANDMARKS[0];

  return (
    <Badge
      {...landmark}
      outline={lobed(id, 4, 0.11)}
      size={size}
      testID="mark-project"
      tones={projectInk(id)}
    />
  );
}
