/**
 * Files that did not make it to something that already exists: where each one is, and what can be done
 * about it. A draft's own files are part of its row instead.
 */

import { useState } from 'react';

import type { ParentPillProps, SnackbarAction } from '../../../ui';
import { OPEN_IN_LABEL, stagedFileKey, useFileOpener } from '../../files';
import { useSheetsStore } from '../../navigation';
import { removePendingFile, retryFile, useUnfinishedFiles, type PendingFile } from '../../unsent';
import { IN_A_NOTE, NOT_KEPT_STATUS, removedFile } from '../copy.ts';
import { useDestinationName, usePlaceMark } from './destinations.ts';
import { useNodeFacts } from './node.ts';

const parentOf = (file: PendingFile) => ('parent' in file.owner ? file.owner.parent : null);

export interface FilesToFix {
  readonly files: readonly PendingFile[];
  readonly placeOf: (file: PendingFile) => ParentPillProps['parent'] | undefined;
  readonly isOpening: (file: PendingFile) => boolean;
  /** Opens it, or the name choices when that is what is wrong. */
  readonly press: (file: PendingFile) => void;
  readonly retry: (file: PendingFile) => void;
  readonly remove: (file: PendingFile) => void;
  readonly notice: {
    readonly message: string | null;
    readonly action: SnackbarAction | undefined;
    readonly onHidden: () => void;
  };
}

export const useFilesToFix = (): FilesToFix => {
  const files = useUnfinishedFiles();
  const nameOf = useDestinationName();
  const markOf = usePlaceMark();
  const opener = useFileOpener();
  const opening = useSheetsStore((state) => state.open);
  const openLateClash = useSheetsStore((state) => state.openLateClash);
  const [snack, setSnack] = useState<string | null>(null);

  const facts = useNodeFacts([
    ...files.flatMap((file) => {
      const note = parentOf(file);

      return note?.type === 'note' ? [note.id] : [];
    }),
  ]);

  const placeOf = (file: PendingFile): ParentPillProps['parent'] | undefined => {
    const at = parentOf(file);

    if (at === null) return undefined;
    if (at.type === 'note') {
      return { kind: 'note', id: at.id, title: facts.get(at.id)?.title ?? IN_A_NOTE };
    }
    const ref = { type: at.type, id: at.id } as const;
    const { leaf } = nameOf(ref);
    const mark = markOf(ref);

    return leaf === null || mark === undefined
      ? undefined
      : { kind: mark.kind, id: at.id, title: leaf };
  };

  const error =
    opener.error !== null && files.some((file) => stagedFileKey(file.id) === opener.error?.key)
      ? opener.error
      : null;
  const keptOrSay = (kept: boolean) => {
    if (!kept) setSnack(`${NOT_KEPT_STATUS.text}.`);
  };

  return {
    files,
    placeOf,
    isOpening: (file) =>
      opener.isBusy(stagedFileKey(file.id)) ||
      (opening?.kind === 'late-clash' && opening.fileId === file.id),
    press: (file) => {
      if (file.reason === 'name_taken') {
        openLateClash(file.id);

        return;
      }
      opener.openStagedFile({
        id: file.id,
        stagingKey: file.stagingKey,
        fileName: file.fileName,
        mediaType: file.mediaType,
      });
    },
    retry: (file) => {
      void retryFile(file.id);
    },
    remove: (file) => {
      void removePendingFile(file.id).then((removed) => {
        if (removed) setSnack(removedFile(file.fileName));
        else keptOrSay(false);
      });
    },
    notice: {
      message: error?.message ?? snack,
      action:
        error?.canOpenIn === true
          ? {
              label: OPEN_IN_LABEL,
              onPress: () => {
                opener.openIn(error.key);
              },
            }
          : undefined,
      onHidden: () => {
        if (error === null) setSnack(null);
        else opener.dismissError();
      },
    },
  };
};
