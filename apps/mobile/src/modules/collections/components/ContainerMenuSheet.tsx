import { AlignLeft, Archive, ArchiveRestore, ChevronLeft, Pencil } from 'lucide-react-native';
import { useState } from 'react';
import { Text, View } from 'react-native';

import type { ContainerType } from '../../../infrastructure/api/contracts';
import {
  IconButton,
  PrimaryButton,
  Sheet,
  SheetBody,
  SheetHeader,
  StateLine,
  ActionRow,
} from '../../../ui';

/** The sheet's exit, after which it is safe to put it back to its first step. */
const CLOSE_MS = 240;

const KIND_WORD: Record<ContainerType, string> = { area: 'Area', project: 'Project' };

export interface ContainerMenuSheetProps {
  visible: boolean;
  onClose: () => void;
  kind: ContainerType;
  title: string;
  /** The one-line summary the server holds, usually an agent's. Read here, and not edited here. */
  description: string;
  /** What someone wrote about it, as Markdown source. Empty when nobody has. */
  body: string;
  onEdit: () => void;
  /** Edit stays listed but cannot be used, and this says why. */
  editUnavailable?: string | undefined;
  /** Archives it, or takes that back while `archived`. Left out while neither can be asked for. */
  onArchive?: (() => void) | undefined;
  /** The person's own archive is on it, so the row offers the way back. */
  archived?: boolean | undefined;
}

/**
 * What is done to an area or project rather than in it: read about it, edit it, archive it. The
 * description lives here and takes no room on the page, because these pages are mostly passed
 * through on the way to something inside them.
 */
export function ContainerMenuSheet({
  visible,
  onClose,
  kind,
  title,
  description,
  body,
  onEdit,
  editUnavailable,
  onArchive,
  archived = false,
}: ContainerMenuSheetProps) {
  const [reading, setReading] = useState(false);
  // Shown as its Markdown source, split on blank lines and otherwise not interpreted.
  const paragraphs = [description, ...body.split(/\n{2,}/)]
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== '');
  const written = paragraphs.length > 0;
  const canEdit = editUnavailable === undefined;

  const close = () => {
    onClose();
    setTimeout(() => {
      setReading(false);
    }, CLOSE_MS);
  };
  const edit = () => {
    close();
    onEdit();
  };

  return (
    <Sheet className="px-5 pb-2" label={`the ${kind} menu`} onClose={close} visible={visible}>
      <SheetHeader
        leading={
          reading ? (
            <IconButton
              icon={ChevronLeft}
              label="Back to the menu"
              onPress={() => {
                setReading(false);
              }}
            />
          ) : undefined
        }
        onClose={close}
        subtitle={reading ? title : KIND_WORD[kind]}
        title={reading ? 'About' : title}
      />
      {reading ? (
        <>
          <SheetBody className="mt-4" contentContainerStyle={{ gap: 12, paddingBottom: 16 }}>
            {written ? (
              paragraphs.map((paragraph, index) => (
                <Text
                  className="font-body text-[16px] leading-[24px] text-ink"
                  key={`${String(index)}:${paragraph.slice(0, 16)}`}
                >
                  {paragraph}
                </Text>
              ))
            ) : (
              <StateLine>{`Nothing written about this ${kind} yet.`}</StateLine>
            )}
          </SheetBody>
          {canEdit ? (
            <PrimaryButton label={body.trim() === '' ? 'Write something' : 'Edit'} onPress={edit} />
          ) : null}
        </>
      ) : (
        <View className="mt-4">
          <ActionRow
            detail={written ? 'Read what is written about it.' : 'Nothing is written about it yet.'}
            icon={AlignLeft}
            label={written ? `About this ${kind}` : `Write about this ${kind}`}
            // With nothing to read, straight to where it is written.
            onPress={() => {
              if (written) setReading(true);
              else edit();
            }}
            unavailable={!written && !canEdit}
            testID="container-about"
          />
          <ActionRow
            detail={editUnavailable ?? 'Title, text, tags and ID.'}
            icon={Pencil}
            label={`Edit ${kind}`}
            onPress={edit}
            testID="container-edit"
            unavailable={!canEdit}
          />
          {onArchive === undefined ? null : (
            <ActionRow
              detail={
                archived
                  ? 'Brings it back to lists and search.'
                  : 'Hides it from lists and search. Nothing is deleted.'
              }
              icon={archived ? ArchiveRestore : Archive}
              label={`${archived ? 'Restore' : 'Archive'} ${kind}`}
              onPress={() => {
                close();
                onArchive();
              }}
              testID="container-archive"
            />
          )}
        </View>
      )}
    </Sheet>
  );
}
