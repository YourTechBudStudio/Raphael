import { createHash } from 'node:crypto';

import { and, asc, eq, gt, isNotNull, isNull, lte, sql, type SQL } from 'drizzle-orm';

import { files } from './schema.ts';
import type { Orm } from './store.ts';

/**
 * Every statement on `files`, and the only module that names that table (ADR 0008). Every function
 * runs inside the caller's transaction.
 *
 * A row is an upload: its bytes are stored under `storageKey`, and it stays unlinked until a file
 * node claims it. Claiming and collection share one eligibility predicate, so a row a mutation could
 * still claim is exactly a row collection may not yet delete.
 */

export type PreviewState = 'ready' | 'unavailable';

export interface StoredContent {
  readonly id: number;
  readonly nodeId: number | null;
  readonly storageKey: string;
  readonly fileName: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly createdAt: number;
  readonly previewState: PreviewState | null;
  readonly previewSizeBytes: number | null;
}

/**
 * Deterministic derived storage key for a file's photo preview: 32 lowercase hex characters,
 * distinct from `storageKey`, so collection removes both keys without storing a second key column.
 */
export const previewStorageKey = (storageKey: string): string =>
  createHash('sha256').update(`preview:v1:${storageKey}`).digest('hex').slice(0, 32);

/** Claim eligibility: the one predicate note mutations and collection share. */
const eligible = and(isNull(files.nodeId), isNull(files.markedAt));

/** Marks every eligible row created at or before `cutoff`, in one statement. Returns the count. */
export const markExpired = (orm: Orm, cutoff: number, now: number): number =>
  orm
    .update(files)
    .set({ markedAt: now })
    .where(and(eligible, lte(files.createdAt, cutoff)))
    .run().changes;

/** Marked, unlinked rows with `id > afterId`, ascending, at most `limit`. */
export const markedPage = (
  orm: Orm,
  afterId: number,
  limit: number,
): readonly { readonly id: number; readonly storageKey: string }[] =>
  orm
    .select({ id: files.id, storageKey: files.storageKey })
    .from(files)
    .where(and(isNull(files.nodeId), isNotNull(files.markedAt), gt(files.id, afterId)))
    .orderBy(asc(files.id))
    .limit(limit)
    .all();

/** Deletes the row only while it is still unlinked and marked. `true` when it did. */
export const deleteCollected = (orm: Orm, id: number): boolean =>
  orm
    .delete(files)
    .where(and(eq(files.id, id), isNull(files.nodeId), isNotNull(files.markedAt)))
    .run().changes === 1;

const CONTENT_COLUMNS = {
  id: files.id,
  nodeId: files.nodeId,
  storageKey: files.storageKey,
  fileName: files.fileName,
  mediaType: files.mediaType,
  sizeBytes: files.sizeBytes,
  createdAt: files.createdAt,
  previewState: files.previewState,
  previewSizeBytes: files.previewSizeBytes,
} as const;

const toStoredContent = (
  row:
    | {
        readonly id: number;
        readonly nodeId: number | null;
        readonly storageKey: string;
        readonly fileName: string;
        readonly mediaType: string;
        readonly sizeBytes: number;
        readonly createdAt: number;
        readonly previewState: string | null;
        readonly previewSizeBytes: number | null;
      }
    | undefined,
): StoredContent | undefined =>
  row === undefined
    ? undefined
    : {
        ...row,
        previewState:
          row.previewState === 'ready' || row.previewState === 'unavailable'
            ? row.previewState
            : null,
      };

/** Records an unlinked upload and returns its id, the upload ID. */
export const recordUpload = (
  orm: Orm,
  row: Omit<StoredContent, 'id' | 'nodeId' | 'previewState' | 'previewSizeBytes'>,
): number =>
  orm
    .insert(files)
    .values({
      storageKey: row.storageKey,
      fileName: row.fileName,
      mediaType: row.mediaType,
      sizeBytes: row.sizeBytes,
      createdAt: row.createdAt,
    })
    .returning({ id: files.id })
    .get().id;

/** The upload, while it is still claimable: unlinked and not marked for collection. */
export const loadClaimable = (orm: Orm, uploadId: number): StoredContent | undefined =>
  toStoredContent(
    orm
      .select(CONTENT_COLUMNS)
      .from(files)
      .where(and(eq(files.id, uploadId), eligible))
      .get(),
  );

/**
 * Links the upload to its file node. `true` when exactly one row changed, which re-asserts the claim
 * inside the caller's serialized transaction.
 */
export const claimUpload = (orm: Orm, uploadId: number, nodeId: number): boolean =>
  orm
    .update(files)
    .set({ nodeId })
    .where(and(eq(files.id, uploadId), eligible))
    .run().changes === 1;

/** The stored content of a file node. */
export const contentOf = (orm: Orm, nodeId: number): StoredContent | undefined =>
  toStoredContent(orm.select(CONTENT_COLUMNS).from(files).where(eq(files.nodeId, nodeId)).get());

/** The stored content row by `files.id`, for re-checking state inside a preview slot. */
export const fileById = (orm: Orm, fileId: number): StoredContent | undefined =>
  toStoredContent(orm.select(CONTENT_COLUMNS).from(files).where(eq(files.id, fileId)).get());

/**
 * Resets a linked, unmarked file row's preview state back to `NULL` before regenerating a missing
 * preview object, so the row never claims `ready` over an in-progress or partial write.
 */
export const clearPreviewState = (orm: Orm, fileId: number): boolean =>
  orm
    .update(files)
    .set({ previewState: null, previewSizeBytes: null })
    .where(and(eq(files.id, fileId), isNotNull(files.nodeId), isNull(files.markedAt)))
    .run().changes === 1;

/**
 * Marks a linked, unmarked file row's preview as ready with its byte size. Returns `true` iff the
 * row still existed, was linked, and was not marked for collection.
 */
export const markPreviewReady = (orm: Orm, fileId: number, sizeBytes: number): boolean =>
  orm
    .update(files)
    .set({ previewState: 'ready', previewSizeBytes: sizeBytes })
    .where(and(eq(files.id, fileId), isNotNull(files.nodeId), isNull(files.markedAt)))
    .run().changes === 1;

/**
 * Permanently records that a linked, unmarked file cannot produce a preview (wrong signature,
 * corrupt data, or exceeding size/pixel limits). Returns `true` iff the row was updated.
 */
export const markPreviewUnavailable = (orm: Orm, fileId: number): boolean =>
  orm
    .update(files)
    .set({ previewState: 'unavailable', previewSizeBytes: null })
    .where(and(eq(files.id, fileId), isNotNull(files.nodeId), isNull(files.markedAt)))
    .run().changes === 1;

/**
 * Unlinks a file node's stored object and marks it for collection in one statement so the
 * `files_link_or_mark` CHECK is preserved and the upload can never be claimed again.
 */
export const unlinkAndMarkForNode = (orm: Orm, nodeId: number, now: number): void => {
  orm.update(files).set({ nodeId: null, markedAt: now }).where(eq(files.nodeId, nodeId)).run();
};

/**
 * Correlated scalar subqueries over the unique `node_id`, for both projection spellings.
 *
 * `outerNodeId` must be a qualified SQL fragment naming the outer row, never a Drizzle column: Drizzle
 * renders a column of a single-table select unqualified, and an unqualified `"id"` inside the subquery
 * binds to `files.id`.
 */
export const fileDescriptorColumns = (outerNodeId: SQL) => ({
  fileName: sql<string | null>`(SELECT f.file_name FROM files f WHERE f.node_id = ${outerNodeId})`,
  mediaType: sql<
    string | null
  >`(SELECT f.media_type FROM files f WHERE f.node_id = ${outerNodeId})`,
  sizeBytes: sql<
    number | null
  >`(SELECT f.size_bytes FROM files f WHERE f.node_id = ${outerNodeId})`,
});
