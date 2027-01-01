import { rose } from '../illustration';
import { Badge } from './Badge';
import { letterbox } from './landmarks/letterbox';
import { lobed } from './lobed';

/** An area's scalloped outline, standing straight because there is only ever one. */
const OUTLINE = lobed(15, 9, 0.06);

/** Inbox's own picture: an area in outline, and a letterbox where every other area has its mill. */
export function InboxMark({ size = 54 }: { size?: number | undefined }) {
  return <Badge {...letterbox} outline={OUTLINE} size={size} testID="mark-inbox" tones={rose} />;
}
