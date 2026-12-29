/**
 * Files that did not make it to something that already exists: where each one is, and what can be done
 * about it. A draft's own files are part of its row instead.
 */

import { useRef, useState } from 'react';

import type { ParentPillProps, SnackbarAction } from '../../../ui';
import {
  fileSlug,
  OPEN_IN_LABEL,
  stagedFileKey,
  useFileOpener,
  type NameTakenAnswer,
  type NameTakenItem,
} from '../../files';
import { removePendingFile, retryFile, useUnfinishedFiles, type PendingFile } from '../../unsent';
import { lateClash } from '../attachments.ts';
import { IN_A_NOTE, namesSubtitle, NOT_KEPT_STATUS, removedFile } from '../copy.ts';
import { useDestinationName } from './destinations.ts';
import { settleLateClash } from './late-clash.ts';
import { useNodeFacts } from './node.ts';

const parentOf = (file: PendingFile) => ('parent' in file.owner ? file.owner.parent : null);

export interface FileNames {
  readonly visible: boolean;
  readonly items: readonly NameTakenItem[];
  readonly taken: ReadonlySet<string>;
  readonly subtitle: string;
  readonly onClose: () => void;
  readonly onDone: (answers: readonly NameTakenAnswer[]) => void;
}

export interface FilesToFix {
  readonly files: readonly PendingFile[];
  readonly placeOf: (file: PendingFile) => ParentPillProps['parent'] | undefined;
  readonly isOpening: (file: PendingFile) => boolean;
  /** Opens it, or the name choices when that is what is wrong. */
  readonly press: (file: PendingFile) => void;
  readonly retry: (file: PendingFile) => void;
  readonly remove: (file: PendingFile) => void;
  readonly names: FileNames;
  readonly notice: {
    readonly message: string | null;
    readonly action: SnackbarAction | undefined;
    readonly onHidden: () => void;
  };
}

export const useFilesToFix = (): FilesToFix => {
  const files = useUnfinishedFiles();
  const nameOf = useDestinationName();
  const opener = useFileOpener();
  const [asking, setAsking] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const [snack, setSnack] = useState<string | null>(null);

  const asked = files.find((file) => file.id === asking);
  const parent = asked === undefined ? null : parentOf(asked);
  const holderId = asked?.clashHolder?.kind === 'file' ? asked.clashHolder.id : null;
  const facts = useNodeFacts([
    ...files.flatMap((file) => {
      const note = parentOf(file);

      return note?.type === 'note' ? [note.id] : [];
    }),
    ...(holderId === null ? [] : [holderId]),
  ]);

  const placeOf = (file: PendingFile): ParentPillProps['parent'] | undefined => {
    const at = parentOf(file);

    if (at === null) return undefined;
    if (at.type === 'note') {
      return { kind: 'note', id: at.id, title: facts.get(at.id)?.title ?? IN_A_NOTE };
    }
    const { leaf } = nameOf({ type: at.type, id: at.id });

    return leaf === null ? undefined : { kind: at.type, id: at.id, title: leaf };
  };

  // In an area or project this phone may not know every name. The server refuses a wrong guess, and
  // the card asks again.
  const taken = new Set(
    [
      ...files
        .filter((file) => parent !== null && parentOf(file)?.id === parent.id)
        .map((file) => fileSlug(file.fileName)),
      ...((parent === null ? undefined : facts.get(parent.id)?.fileSlugs) ?? []),
    ].filter((slug) => slug !== null),
  );

  const asksAbout =
    asked === undefined
      ? null
      : {
          item: lateClash(asked, [], holderId === null ? undefined : facts.get(holderId)),
          subtitle: namesSubtitle({
            late: true,
            place: parent?.type === 'note' ? null : (placeOf(asked)?.title ?? null),
            others: 0,
          }),
        };
  // The file goes with its answer, and the sheet takes a moment longer to leave.
  const last = useRef(asksAbout);
  if (asksAbout !== null) last.current = asksAbout;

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
    isOpening: (file) => opener.isBusy(stagedFileKey(file.id)),
    press: (file) => {
      if (file.reason === 'name_taken') {
        setAsking(file.id);
        setVisible(true);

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
    names: {
      visible,
      items: last.current === null ? [] : [last.current.item],
      subtitle: last.current?.subtitle ?? '',
      taken,
      onClose: () => {
        setVisible(false);
      },
      onDone: (answers) => {
        const answer = answers[0];

        setVisible(false);
        if (answer !== undefined) void settleLateClash(answer).then(keptOrSay);
      },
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
