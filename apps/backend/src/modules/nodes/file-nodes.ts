import { emptyDocument } from '@raphael/content/schema';
import type { JsonObject } from '@raphael/contracts';
import { deriveSlug } from '@raphael/contracts/nodes';
import { eq } from 'drizzle-orm';
import { Either } from 'effect';

import { InvalidInput, UploadUnavailable } from './errors.ts';
import { claimUpload, loadClaimable, unlinkAndMarkForNode } from './file-store.ts';
import { clearArchiveCauses } from './lifecycle.ts';
import { lookupScope, validatePlacement } from './resolve.ts';
import { favorites, nodes } from './schema.ts';
import { classifyFailure, raise } from './storage-failures.ts';
import { safeRowId, type Orm } from './store.ts';
import type { StoredNode } from './types.ts';

export interface FileNodeInput {
  /** Resolved and active; the caller checked both. */
  readonly parent: StoredNode;
  readonly uploadId: number;
  readonly now: number;
  readonly field: 'attach' | 'upload';
  /** The entry of `attach`. */
  readonly index?: number;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly metadata?: JsonObject;
}

const EMPTY_BODY = JSON.stringify(emptyDocument());

/**
 * The one way a file node comes to exist: note create, note update and the file create all call it.
 * Inside the caller's write transaction. Returns the new node's id.
 *
 * Both names come from the upload's file name, which upload validation already proved usable, and the
 * body is the canonical empty document. The upload is loaded first, so an unavailable one is reported
 * before anything is written, and claimed last, which re-asserts it inside the transaction.
 */
export const createFileNode = (
  orm: Orm,
  input: FileNodeInput,
  operation: string,
): { readonly id: number; readonly slug: string } => {
  const { parent, uploadId, now, field, index } = input;
  const at = index === undefined ? {} : { index };

  const upload = loadClaimable(orm, uploadId);
  if (upload === undefined) return raise(new UploadUnavailable({ field, ...at }));

  const title = upload.fileName.trim();
  const slug = deriveSlug(upload.fileName);
  if (Either.isLeft(slug)) {
    return raise(new InvalidInput({ field, ...at, reason: 'file_name_unusable' }));
  }

  validatePlacement({ kind: 'node', node: parent }, { type: 'resource', kind: 'file' }, 'parent');

  let inserted;
  try {
    inserted = orm
      .insert(nodes)
      .values({
        type: 'resource',
        kind: 'file',
        parentId: parent.id,
        parentType: parent.type,
        slug: slug.right,
        revision: 1,
        title,
        description: input.description ?? '',
        body: EMPTY_BODY,
        bodyText: '',
        tags: JSON.stringify(input.tags ?? []),
        active: 0,
        metadata: JSON.stringify(input.metadata ?? {}),
        createdAt: now,
        updatedAt: now,
      })
      .run();
  } catch (cause) {
    return raise(
      classifyFailure(
        { operation, stage: 'write', slug: slug.right, parentId: parent.id, field, ...at },
        cause,
      ),
    );
  }
  const id = safeRowId(inserted.lastInsertRowid, operation);

  if (!claimUpload(orm, uploadId, id)) return raise(new UploadUnavailable({ field, ...at }));
  return { id, slug: slug.right };
};

/**
 * The one permanent file-node deletion routine: `files/delete`, `removeAttachments`, and `replaces`
 * on create and move all call it inside their own write transaction.
 *
 * Clears `archive_causes` and `favorites` and atomically unlinks + marks the `files` row before
 * deleting the node, satisfying all `ON DELETE restrict` foreign keys and `files_link_or_mark`.
 * The existing `nodes_fts_after_delete` trigger removes the row from search, and ordinary
 * collection later removes the stored bytes.
 */
export const deleteFileNode = (orm: Orm, fileNodeId: number, now: number): void => {
  clearArchiveCauses(orm, fileNodeId);
  orm.delete(favorites).where(eq(favorites.nodeId, fileNodeId)).run();
  unlinkAndMarkForNode(orm, fileNodeId, now);
  orm.delete(nodes).where(eq(nodes.id, fileNodeId)).run();
};

/**
 * Validates `replaces` against the destination parent inside a write transaction. Returns `true`
 * when the target file exists and should be deleted, or `false` when it is already gone. Refuses a
 * non-file, a file under another parent, or `forbiddenId` (self-replace on move) with
 * `invalid_input` on `replaces`.
 */
export const validateReplacedFile = (
  orm: Orm,
  replacesId: number,
  expectedParentId: number | null,
  operation: string,
  forbiddenId?: number,
): boolean => {
  if (forbiddenId !== undefined && replacesId === forbiddenId) {
    return raise(new InvalidInput({ field: 'replaces', reason: 'invalid' }));
  }
  const found = lookupScope(orm, { id: replacesId }, 'target', operation);
  if (found === undefined) return false;
  if (
    found.kind !== 'node' ||
    found.node.type !== 'resource' ||
    found.node.kind !== 'file' ||
    found.node.parentId !== expectedParentId
  ) {
    return raise(new InvalidInput({ field: 'replaces', reason: 'invalid' }));
  }
  return true;
};
