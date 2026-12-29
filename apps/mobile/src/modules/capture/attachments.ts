/**
 * A note's files as one list - what the server has, what just landed, and what is still on this phone -
 * and the names they hold.
 */

import type { NodeSummary } from '@raphael/contracts/nodes';

import {
  fileSlug,
  type AttachmentItem,
  type KnownName,
  type NameHolder,
  type NameTakenItem,
} from '../files';
import type { PendingFile, StoredFileChanges, UnsentRow } from '../unsent';
import type { CreateStanding, DraftProblem } from './copy.ts';

/** The new note's save is on its way with its files, so neither its text nor its files can change. */
export const isSavingFiles = (row: UnsentRow, fileCount: number): boolean =>
  row.op === 'create' &&
  (row.cancel === 'edit' ||
    row.jobId !== null ||
    (row.status === 'pending' && !row.failed && fileCount > 0));

/** Where a new note stands, first match first. */
export const createStanding = (input: {
  readonly row: UnsentRow;
  readonly problem: DraftProblem;
  /** Save was pressed here and has not been answered. */
  readonly saving: boolean;
  readonly fileCount: number;
  /** How many of its files have been sent whole. */
  readonly uploaded: number;
}): CreateStanding => {
  const { row, fileCount } = input;

  if (input.saving) return { kind: 'saving' };
  if (row.cancel === 'edit') return { kind: 'stopping' };
  if (row.status === 'refused') return { kind: 'refused', message: row.error ?? '' };
  if (row.failed) return { kind: 'stopped' };
  if (isSavingFiles(row, fileCount)) {
    return {
      kind: 'uploading',
      number: Math.min(input.uploaded + 1, Math.max(1, fileCount)),
      total: fileCount,
    };
  }
  if (row.status === 'pending') return { kind: 'retrying' };

  return { kind: 'draft', problem: input.problem };
};

export interface NoteFilesSource {
  /** What the last read of the note listed. Empty for a note the server does not have. */
  readonly stored: readonly NodeSummary[];
  readonly changes: StoredFileChanges;
  readonly pending: readonly PendingFile[];
}

interface StoredFile {
  readonly id: number;
  readonly slug: string;
  readonly fileName: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
}

/** What the server has, as far as this phone knows: the list, less what is going, plus what landed. */
const storedFiles = ({ stored, changes }: NoteFilesSource): readonly StoredFile[] => {
  const listed = stored.flatMap(({ id, slug, file }) =>
    file === undefined ? [] : [{ id, slug, ...file }],
  );
  const ids = new Set(listed.map((it) => it.id));

  return [
    ...listed,
    ...changes.landed
      .filter((it) => !ids.has(it.nodeId))
      .map(({ nodeId, slug, fileName, mediaType, sizeBytes }) => ({
        id: nodeId,
        slug,
        fileName,
        mediaType,
        sizeBytes,
      })),
  ].filter((it) => !changes.hidden.has(it.id));
};

export interface AttachmentItemsInput extends NoteFilesSource {
  readonly progress: Readonly<Record<string, number>>;
  /** The files' own note is being saved (`isSavingFiles`). */
  readonly saving: boolean;
  readonly isOpening: (item: { readonly nodeId: number } | { readonly fileId: string }) => boolean;
}

export const pendingState = (
  file: PendingFile,
  saving: boolean,
  progress: number | null,
): Extract<AttachmentItem, { kind: 'pending' }>['state'] => {
  if (file.status !== 'waiting') return file.status;
  if ('draftId' in file.owner && !saving) return 'staged';

  return file.unresolved || (progress !== null && progress >= 1) ? 'saving' : 'uploading';
};

/** Stored files first, in the server's order, then this phone's in the order they were added. */
export const attachmentItems = (input: AttachmentItemsInput): readonly AttachmentItem[] => [
  ...storedFiles(input).map((file): AttachmentItem => ({
    kind: 'server',
    // The key it had while pending, so its row does not start over when it lands.
    key: input.changes.rowKey(file.id),
    fileNodeId: file.id,
    fileName: file.fileName,
    mediaType: file.mediaType,
    sizeBytes: file.sizeBytes,
    opening: input.isOpening({ nodeId: file.id }),
  })),
  ...input.pending.map((file): AttachmentItem => {
    const progress = input.progress[file.id] ?? null;
    const state = pendingState(file, input.saving, progress);

    return {
      kind: 'pending',
      key: file.id,
      fileId: file.id,
      stagingKey: file.stagingKey,
      fileName: file.fileName,
      mediaType: file.mediaType,
      sizeBytes: file.sizeBytes,
      state,
      progress: state === 'uploading' ? progress : null,
      error: file.error,
      canRetry:
        file.status !== 'waiting' &&
        file.reason !== 'missing_local' &&
        file.reason !== 'name_taken',
      canRemove: !file.unresolved && !input.saving,
      nameTaken: file.reason === 'name_taken',
      opening: input.isOpening({ fileId: file.id }),
    };
  }),
];

export const isProblem = (item: AttachmentItem): boolean =>
  item.kind === 'pending' && (item.state === 'failed' || item.state === 'refused');

const slugOf = (file: PendingFile): string => fileSlug(file.fileName) ?? '';

export const pendingHolder = (file: PendingFile): NameHolder => ({
  kind: 'pending',
  id: file.id,
  stagingKey: file.stagingKey,
  mediaType: file.mediaType,
  removable: !file.unresolved,
});

/** Every name in use under the note. Files on their way out hold none. */
export const knownNames = (source: NoteFilesSource): readonly KnownName[] => [
  ...storedFiles(source).map(({ id, slug, mediaType }): KnownName => ({
    slug,
    holder: { kind: 'file', id, archived: false, mediaType },
  })),
  ...source.pending.map((file): KnownName => ({ slug: slugOf(file), holder: pendingHolder(file) })),
];

/** What a read of the holder's own node said, when there was one. */
export interface HolderFacts {
  readonly archived: boolean;
  readonly mediaType: string | undefined;
}

/**
 * A file the server refused for its name, for the name-taken sheet.
 *
 * What has the name is what the server said, or, for a new note's own files, which were never created,
 * another of them with the same name.
 */
export const lateClash = (
  file: PendingFile,
  siblings: readonly PendingFile[],
  facts: HolderFacts | undefined,
): NameTakenItem => {
  const named = file.clashHolder;
  const twin = siblings.find((other) => other.id !== file.id && slugOf(other) === slugOf(file));
  const holder: NameHolder =
    named === null
      ? twin === undefined
        ? { kind: 'unknown' }
        : pendingHolder(twin)
      : named.kind === 'file'
        ? {
            kind: 'file',
            id: named.id,
            archived: facts?.archived,
            mediaType: facts?.mediaType,
          }
        : { kind: named.kind };

  return {
    key: file.id,
    fileName: file.fileName,
    file: { mediaType: file.mediaType, stagingKey: file.stagingKey },
    holder,
  };
};
