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

export interface StoredContent {
  readonly id: number;
  readonly nodeId: number | null;
  readonly storageKey: string;
  readonly fileName: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly createdAt: number;
}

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
} as const;

/** Records an unlinked upload and returns its id, the upload ID. */
export const recordUpload = (orm: Orm, row: Omit<StoredContent, 'id' | 'nodeId'>): number =>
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
  orm
    .select(CONTENT_COLUMNS)
    .from(files)
    .where(and(eq(files.id, uploadId), eligible))
    .get();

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
  orm.select(CONTENT_COLUMNS).from(files).where(eq(files.nodeId, nodeId)).get();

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
