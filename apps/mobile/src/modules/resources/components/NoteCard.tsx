import type { SystemRole } from '@raphael/contracts/nodes';
import { Paperclip } from 'lucide-react-native';
import { Text, View } from 'react-native';

import type { ContainerType } from '../../../infrastructure/api/contracts';
import { colors, ParentPill } from '../../../ui';
import type { NoteSummaryItem } from '../client/summary';
import { NOTE_ART_HEIGHT } from './note-art/frame';
import { NoteArt } from './note-art/NoteArt';
import { NoteCardShell } from './NoteCardShell';

/** The container a note sits in, as the hierarchy names it. */
export interface NoteLocation {
  readonly type: ContainerType;
  readonly systemRole?: SystemRole | undefined;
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
  /** Holding it selects it. */
  onLongPress?: (() => void) | undefined;
  selected?: boolean | undefined;
  testID?: string | undefined;
}

/**
 * A note the server holds, over an illustrated plate chosen by its id. Metadata sits on frosted
 * pills so it stays readable whatever the plate draws behind it.
 */
export function NoteCard({ note, location, onOpen, onLongPress, selected, testID }: NoteCardProps) {
  const attachments = note.attachmentCount ?? 0;
  const excerpt = note.excerpt ?? '';
  const tags = note.tags ?? [];
  const spokenExcerpt = excerpt === '' ? '' : `. ${excerpt}`;
  const spokenTags = tags.length === 0 ? '' : `. Tagged ${tags.join(', ')}`;
  const spokenLocation = location === undefined ? '' : `. In ${location.title}`;
  const files =
    attachments === 0 ? null : (
      <View
        className="flex-row items-center gap-1 rounded-full px-2 py-0.5"
        style={{ backgroundColor: colors.tagPill }}
      >
        <Paperclip color={colors.primary} size={13} strokeWidth={2.25} />
        <Text className="font-body-semibold text-[13px] text-ink">{attachments}</Text>
      </View>
    );
  const spokenFiles =
    attachments === 0 ? '' : `. ${String(attachments)} ${attachments === 1 ? 'file' : 'files'}`;

  return (
    <NoteCardShell
      accessibilityLabel={`Note. ${note.title}${spokenExcerpt}${spokenTags}${spokenFiles}${spokenLocation}`}
      background={<NoteArt seed={note.id} />}
      backgroundHeight={NOTE_ART_HEIGHT}
      excerpt={note.excerpt}
      footer={
        location === undefined ? (
          files
        ) : (
          <View className="flex-row items-center gap-1.5">
            <ParentPill
              frosted
              parent={{
                kind: location.systemRole ?? location.type,
                id: location.id,
                title: location.title,
              }}
            />
            {files}
          </View>
        )
      }
      onLongPress={onLongPress}
      onPress={onOpen}
      selected={selected}
      tags={note.tags}
      testID={testID}
      title={note.title}
    />
  );
}
