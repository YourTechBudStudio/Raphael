import { Archive } from 'lucide-react-native';
import { View } from 'react-native';

import type { ContainerType } from '../../../infrastructure/api/contracts';
import { ParentPill, StatePill } from '../../../ui';
import { ARCHIVED_LABEL } from '../../lifecycle';
import type { NoteSummaryItem } from '../client/summary';
import { NOTE_ART_HEIGHT } from './note-art/frame';
import { NoteArt } from './note-art/NoteArt';
import { NoteCardShell } from './NoteCardShell';

/** The container a note sits in, as the hierarchy names it. */
export interface NoteLocation {
  readonly type: ContainerType;
  readonly id: number;
  readonly title: string;
}

export interface NoteCardProps {
  note: NoteSummaryItem;
  /**
   * The container this note sits in, or undefined when it is not known right now.
   *
   * Presentation only. It is read from the hierarchy the screen already loaded and is never stored,
   * because a title copied onto a note is a second copy of something the server owns, and it goes
   * wrong silently the moment someone renames the container.
   */
  location?: NoteLocation | undefined;
  onOpen?: (() => void) | undefined;
  /**
   * Draw the Archived pill when the note is archived. Only Search asks: an archived container's own
   * notes are all archived with it, and the toggle above them already says so.
   */
  markArchived?: boolean | undefined;
  testID?: string | undefined;
}

/**
 * A note the server holds, over an illustrated plate chosen by its id. Metadata sits on frosted
 * pills so it stays readable whatever the plate draws behind it.
 */
export function NoteCard({ note, location, onOpen, markArchived = false, testID }: NoteCardProps) {
  const archived = markArchived && note.archived;
  const excerpt = note.excerpt ?? '';
  const tags = note.tags ?? [];
  const spokenState = archived ? `${ARCHIVED_LABEL}. ` : '';
  const spokenExcerpt = excerpt === '' ? '' : `. ${excerpt}`;
  const spokenTags = tags.length === 0 ? '' : `. Tagged ${tags.join(', ')}`;
  const spokenLocation = location === undefined ? '' : `. In ${location.title}`;
  // Without a location there is nothing to add: on an area's or project's own page it is the page.
  const pill = archived ? (
    <StatePill icon={Archive} label={ARCHIVED_LABEL} testID="archived-pill" />
  ) : null;

  return (
    <NoteCardShell
      accessibilityLabel={`Note. ${spokenState}${note.title}${spokenExcerpt}${spokenTags}${spokenLocation}`}
      background={<NoteArt seed={note.id} />}
      backgroundHeight={NOTE_ART_HEIGHT}
      excerpt={note.excerpt}
      footer={
        location === undefined ? (
          pill
        ) : (
          <View className="flex-row items-center gap-1.5">
            <ParentPill
              frosted
              parent={{ kind: location.type, id: location.id, title: location.title }}
            />
            {pill}
          </View>
        )
      }
      onPress={onOpen}
      tags={note.tags}
      testID={testID}
      title={note.title}
    />
  );
}
