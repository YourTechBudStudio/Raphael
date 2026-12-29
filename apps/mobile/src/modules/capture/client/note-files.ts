/**
 * Everything the composer and the editor do with one note's files: the list, attaching, taken names,
 * opening, trying again and removing.
 *
 * It also decides which of its sheets is up. iOS presents one at a time, so a sheet asked for while
 * another is on screen waits until that one is gone.
 */

import type { NodeSummary } from '@raphael/contracts/nodes';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard } from 'react-native';

import {
  detectNameClashes,
  OPEN_IN_LABEL,
  serverFileKey,
  stagedFileKey,
  useFileOpener,
  type AttachmentItem,
  type NameTakenAnswer,
  type NameTakenItem,
  type NormalizedPickedFile,
} from '../../files';
import {
  addFiles,
  announce,
  removePendingFile,
  removeStoredAttachment,
  retryFile,
  usePendingFiles,
  usePendingRemovals,
  useStoredFileChanges,
  useUploadProgress,
  type FileOwner,
  type StagedFileInput,
} from '../../unsent';
import { attachmentItems, isProblem, knownNames, lateClash } from '../attachments.ts';
import { CHOOSE_AGAIN_LABEL, NOT_KEPT_STATUS, notAttached, removedFile } from '../copy.ts';
import { settleLateClash } from './late-clash.ts';
import { useNodeFacts } from './node.ts';

/** Time to read what happened and decide, before the files it is about are left out. */
const CHOOSE_AGAIN_HOLD_MS = 10_000;

export type FilesSheet = 'files' | 'source' | 'names';

export interface FilesNotice {
  readonly message: string;
  readonly action?: { readonly label: string; readonly onPress: () => void } | undefined;
  readonly holdMs?: number | undefined;
}

type Asking =
  /** Picked just now, and not on this phone yet. */
  | {
      readonly kind: 'picked';
      readonly files: readonly NormalizedPickedFile[];
      /** One for each, as things stood when it was asked. */
      readonly items: readonly NameTakenItem[];
    }
  /** Refused by the server. */
  | { readonly kind: 'late'; readonly fileId: string };

export interface NoteFilesInput {
  readonly owner: FileOwner;
  /** What the note's own read listed. */
  readonly stored?: readonly NodeSummary[] | undefined;
  /** Archived: the files can be seen and opened, and nothing else. */
  readonly readOnly?: boolean | undefined;
  /** The note is being saved with its files, so they wait with it. */
  readonly saving?: boolean | undefined;
}

export interface NoteFiles {
  readonly items: readonly AttachmentItem[];
  readonly problems: number;
  /** Files on this phone, or removals, that the server does not know about yet. */
  readonly unsent: boolean;
  readonly readOnly: boolean;
  readonly saving: boolean;
  readonly notice: FilesNotice | null;
  readonly onNoticeHidden: () => void;
  readonly sheet: FilesSheet | null;
  readonly open: (sheet: FilesSheet) => void;
  readonly close: () => void;
  /** The sheet on screen is gone. */
  readonly closed: () => void;
  readonly onPicked: (files: readonly NormalizedPickedFile[]) => void;
  readonly onProblem: (message: string) => void;
  readonly onPress: (item: AttachmentItem) => void;
  readonly onRetry: (item: AttachmentItem) => void;
  readonly onRemove: (item: AttachmentItem) => void;
  readonly names: {
    readonly items: readonly NameTakenItem[];
    readonly taken: ReadonlySet<string>;
    readonly late: boolean;
    /** Files picked with these whose names were free, and which are already being attached. */
    readonly others: number;
  };
  readonly onNamesDone: (answers: readonly NameTakenAnswer[]) => void;
  /** Files are being copied onto this phone. */
  readonly copying: boolean;
  /** Once every copy so far has ended. Leaving or saving before that would lose the files. */
  readonly whenCopied: () => Promise<void>;
}

const NO_FILES: readonly NodeSummary[] = [];

export const useNoteFiles = ({
  owner,
  stored = NO_FILES,
  readOnly = false,
  saving = false,
}: NoteFilesInput): NoteFiles => {
  const parentId = 'parent' in owner ? owner.parent.id : null;
  const pending = usePendingFiles(owner);
  const removals = usePendingRemovals(parentId);
  // A new note has nothing on the server, so nothing there can have changed. -1 is no node.
  const changes = useStoredFileChanges(parentId ?? -1);
  const progress = useUploadProgress(owner);
  const opener = useFileOpener();

  const [sheet, setSheet] = useState<FilesSheet | null>(null);
  /** The sheet still on screen, which outlasts `sheet` while it leaves. */
  const up = useRef<FilesSheet | null>(null);
  const next = useRef<FilesSheet | null>(null);
  const [snack, setSnack] = useState<FilesNotice | null>(null);
  const [asking, setAsking] = useState<Asking>({ kind: 'picked', files: [], items: [] });
  const [others, setOthers] = useState(0);
  const [copies, setCopies] = useState(0);
  const copied = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  const source = { stored, changes, pending };
  const known = knownNames(source);
  // Read again after a copy, when what is known may have moved on.
  const latest = useRef(known);
  latest.current = known;

  const items = attachmentItems({
    ...source,
    progress,
    saving,
    isOpening: (it) =>
      opener.isBusy('nodeId' in it ? serverFileKey(it.nodeId) : stagedFileKey(it.fileId)),
  });

  const lateFile =
    asking.kind === 'late' ? pending.find((file) => file.id === asking.fileId) : undefined;
  const holderId = lateFile?.clashHolder?.kind === 'file' ? lateFile.clashHolder.id : null;
  const facts = useNodeFacts(holderId === null ? [] : [holderId]);

  const open = useCallback((which: FilesSheet) => {
    Keyboard.dismiss();
    if (up.current === null) {
      up.current = which;
      setSheet(which);

      return;
    }
    next.current = which;
    setSheet(null);
  }, []);

  const close = useCallback(() => {
    setSheet(null);
  }, []);

  const closed = useCallback(() => {
    up.current = null;
    if (next.current === null) return;

    const which = next.current;

    next.current = null;
    up.current = which;
    setSheet(which);
  }, []);

  const say = (notice: FilesNotice) => {
    if (mounted.current) setSnack(notice);
    // The screen has gone; Home, or the next note, says it instead.
    else announce(notice.message);
  };

  const add = (inputs: readonly StagedFileInput[]) => {
    if (inputs.length === 0) return;

    setCopies((count) => count + 1);
    const copy = addFiles(owner, inputs).then(({ failed }) => {
      const first = failed[0];

      if (mounted.current) setCopies((count) => count - 1);
      if (first === undefined) return;

      const again = failed.flatMap(({ holderChanged, index }) => {
        const input = holderChanged ? inputs[index] : undefined;

        return input === undefined
          ? []
          : [{ sourceUri: input.sourceUri, fileName: input.fileName, mediaType: input.mediaType }];
      });

      say(
        again.length > 0 && mounted.current
          ? {
              message: first.error,
              holdMs: CHOOSE_AGAIN_HOLD_MS,
              action: {
                label: CHOOSE_AGAIN_LABEL,
                onPress: () => {
                  setSnack(null);
                  offer(again);
                },
              },
            }
          : { message: notAttached(failed.length, first.error) },
      );
    });

    copied.current = Promise.all([copied.current, copy]).then(() => undefined);
  };

  /** Free names go straight in; the rest wait for an answer about theirs. */
  const offer = (files: readonly NormalizedPickedFile[]) => {
    const { clashes, resolvedNames } = detectNameClashes(
      files.map((file) => file.fileName),
      latest.current,
    );
    const clashing = new Set(clashes.map((it) => it.index));
    const free = files.flatMap((file, index) =>
      clashing.has(index) ? [] : [{ ...file, fileName: resolvedNames[index] ?? file.fileName }],
    );

    add(free);
    if (clashes.length === 0) return;

    setOthers(free.length);
    setAsking({
      kind: 'picked',
      files: files.filter((_, index) => clashing.has(index)),
      items: clashes.map(({ index, clash }, at) => ({
        key: String(at),
        fileName: clash.fileName,
        file: {
          mediaType: files[index]?.mediaType ?? '',
          pickedUri: files[index]?.sourceUri ?? null,
        },
        holder: clash.holder,
      })),
    });
    open('names');
  };

  const nameItems =
    asking.kind === 'picked'
      ? asking.items
      : lateFile === undefined
        ? []
        : [lateClash(lateFile, pending, holderId === null ? undefined : facts.get(holderId))];
  // The file goes with its answer, and the sheet takes a moment longer to leave.
  const lastNames = useRef(nameItems);
  if (nameItems.length > 0) lastNames.current = nameItems;

  const answer = (answers: readonly NameTakenAnswer[]) => {
    close();
    if (asking.kind === 'late') {
      const only = answers[0];

      if (only === undefined) return;
      void settleLateClash(only).then((kept) => {
        if (!kept) say({ message: `${NOT_KEPT_STATUS.text}.` });
      });

      return;
    }

    add(
      answers.flatMap(({ key, choice, fileName, holder }): StagedFileInput[] => {
        const file = asking.files[Number(key)];

        if (file === undefined || choice === 'skip') return [];
        if (choice === 'both') return [{ ...file, fileName }];
        if (holder.kind === 'file') return [{ ...file, replaces: holder.id }];

        return holder.kind === 'pending' ? [{ ...file, replacesPending: holder.id }] : [];
      }),
    );
  };

  const openError =
    opener.error !== null &&
    items.some(
      (item) =>
        opener.error?.key ===
        (item.kind === 'server' ? serverFileKey(item.fileNodeId) : stagedFileKey(item.fileId)),
    )
      ? opener.error
      : null;

  return {
    items,
    problems: items.filter(isProblem).length,
    unsent: pending.length > 0 || removals.length > 0,
    readOnly,
    saving,
    notice:
      openError === null
        ? snack
        : {
            message: openError.message,
            action: openError.canOpenIn
              ? {
                  label: OPEN_IN_LABEL,
                  onPress: () => {
                    opener.openIn(openError.key);
                  },
                }
              : undefined,
          },
    onNoticeHidden: () => {
      if (openError === null) setSnack(null);
      else opener.dismissError();
    },
    sheet,
    open,
    close,
    closed,
    onPicked: offer,
    onProblem: (message) => {
      say({ message });
    },
    onPress: (item) => {
      setSnack(null);
      if (item.kind === 'server') {
        opener.openServerFile({
          id: item.fileNodeId,
          fileName: item.fileName,
          mediaType: item.mediaType,
          sizeBytes: item.sizeBytes,
        });
      } else if (item.nameTaken && !readOnly && !saving) {
        setAsking({ kind: 'late', fileId: item.fileId });
        setOthers(0);
        open('names');
      } else {
        opener.openStagedFile({
          id: item.fileId,
          stagingKey: item.stagingKey,
          fileName: item.fileName,
          mediaType: item.mediaType,
        });
      }
    },
    onRetry: (item) => {
      if (item.kind === 'pending') void retryFile(item.fileId);
    },
    onRemove: (item) => {
      const slug =
        item.kind === 'server'
          ? known.find(({ holder }) => holder.kind === 'file' && holder.id === item.fileNodeId)
              ?.slug
          : undefined;

      void (
        item.kind === 'pending'
          ? removePendingFile(item.fileId)
          : parentId === null || slug === undefined
            ? Promise.resolve(false)
            : removeStoredAttachment(item.fileNodeId, parentId, slug)
      ).then((removed) => {
        say({ message: removed ? removedFile(item.fileName) : `${NOT_KEPT_STATUS.text}.` });
      });
    },
    names: {
      items: lastNames.current,
      taken: new Set(known.map((it) => it.slug)),
      late: asking.kind === 'late',
      others,
    },
    onNamesDone: answer,
    copying: copies > 0,
    whenCopied: () => copied.current,
  };
};
