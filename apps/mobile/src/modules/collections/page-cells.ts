/**
 * One page's cards: what the server listed, and what this phone knows that the list does not yet.
 *
 * Pure. Nothing may vanish or show twice while a file goes from pending to stored, so each change
 * made here is measured against when the read it is laid over started.
 */

import type { FileCardState, ResourceCell, ResourceFeedView } from '../resources';
import type { LandedFile, PendingFile, RemovedFile } from '../unsent';

export interface StoredCellsInput {
  readonly view: Pick<ResourceFeedView, 'items' | 'firstReadAt'>;
  /** Files going to this page's places, newest last. */
  readonly pending: readonly PendingFile[];
  readonly landed: readonly LandedFile[];
  readonly removed: readonly RemovedFile[];
  readonly rowKeys: Readonly<Record<number, string>>;
  /** Notes this phone still has changes to send for. */
  readonly notesWithLocalWork: ReadonlySet<number>;
  /** Null is Home, which shows every place but leaves what is on a note to that note. */
  readonly parentId: number | null;
}

/** What the server has. A file that has just landed leads, where the next read will put it. */
export const storedCells = (input: StoredCellsInput): readonly ResourceCell[] => {
  const { view, landed, notesWithLocalWork, parentId, pending, removed, rowKeys } = input;
  const keyOf = (id: number) => rowKeys[id] ?? `file:${String(id)}`;
  const listed = new Set(view.items.map((item) => item.id));
  const pendingIds = new Set(pending.map((file) => file.id));
  // Its place is taken by a pending card already.
  const replacing = new Set(pending.map((file) => file.replaces));
  const gone = new Map<number, number>();

  for (const it of removed) gone.set(it.nodeId, it.at);
  for (const it of landed) if (it.replaces !== null) gone.set(it.replaces, it.at);

  const leading = landed
    .filter(
      (it) =>
        (parentId === null ? it.parentType !== 'note' : it.parentId === parentId) &&
        it.at > (view.firstReadAt ?? -1) &&
        !listed.has(it.nodeId) &&
        !pendingIds.has(it.fileId) &&
        !replacing.has(it.nodeId) &&
        !gone.has(it.nodeId),
    )
    .map((it): ResourceCell => ({
      kind: 'file',
      key: keyOf(it.nodeId),
      id: it.nodeId,
      parentId: it.parentId,
      title: it.fileName,
      fileName: it.fileName,
      mediaType: it.mediaType,
      sizeBytes: it.sizeBytes,
      file: null,
    }))
    .toReversed();

  return [
    ...leading,
    ...view.items.flatMap((item): ResourceCell[] => {
      if (replacing.has(item.id) || (gone.get(item.id) ?? -1) > item.readAt) return [];
      if (item.kind === 'note') {
        return [
          {
            kind: 'note',
            key: `note:${String(item.id)}`,
            parentId: item.note.parentId,
            note: item.note,
            unsent: notesWithLocalWork.has(item.id),
          },
        ];
      }

      return [
        {
          kind: 'file',
          key: keyOf(item.id),
          id: item.id,
          parentId: item.file.parentId,
          title: item.file.title,
          ...item.file.file,
          file: item.file,
        },
      ];
    }),
  ];
};

const stateOf = (file: PendingFile, progress: number | null): FileCardState =>
  file.reason === 'name_taken'
    ? { kind: 'name_taken' }
    : file.status === 'waiting'
      ? { kind: 'uploading', progress }
      : {
          kind: 'failed',
          // A failure says it did not upload already; a refusal has the server's reason.
          message: file.status === 'refused' ? (file.error ?? undefined) : undefined,
          canRetry: file.reason !== 'missing_local',
        };

/** What is still on its way, newest first. */
export const pendingCells = (
  pending: readonly PendingFile[],
  progress: Readonly<Record<string, number>>,
): readonly ResourceCell[] =>
  pending
    .flatMap((file): ResourceCell[] =>
      'parent' in file.owner
        ? [
            {
              kind: 'pending',
              key: file.id,
              id: file.id,
              parentId: file.owner.parent.id,
              fileName: file.fileName,
              mediaType: file.mediaType,
              sizeBytes: file.sizeBytes,
              stagingKey: file.stagingKey,
              state: stateOf(file, progress[file.id] ?? null),
              canRemove: !file.unresolved,
            },
          ]
        : [],
    )
    .toReversed();
