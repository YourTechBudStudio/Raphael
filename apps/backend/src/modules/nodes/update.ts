import type { CanonicalDocument } from '@raphael/content';
import { deriveText } from '@raphael/content/schema';
import type { JsonObject } from '@raphael/contracts';
import {
  decodeUpdateRequest,
  type BodyFormat,
  type NodeSummary,
  type UpdateRequest,
  type UpdateResponse,
} from '@raphael/contracts/nodes';
import type Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { Effect, Either, type Clock } from 'effect';

import { Db } from '../../infrastructure/database/index.ts';
import { embedded, loadAttachments } from './attachments.ts';
import { convertBody, type PreparedBody } from './content.ts';
import { invalidInputFrom } from './diagnostics.ts';
import { InvalidInput, RevisionConflict, type NodeError } from './errors.ts';
import { createFileNode, deleteFileNode } from './file-nodes.ts';
import { requireActive } from './lifecycle.ts';
import { pathOf } from './paths.ts';
import { bodyProjection, entityProjection, storedBody } from './projection.ts';
import { checkRequestId, recordLandedRequest } from './requests.ts';
import {
  loadEntity,
  lookupScope,
  placeableOf,
  requireNotSystemNode,
  withSlugHolder,
  type Selector,
} from './resolve.ts';
import { nodes } from './schema.ts';
import { classifyFailure, raise, unwrapFailure } from './storage-failures.ts';
import { orm, sampleNow, writeTransaction } from './store.ts';
import type { StoredEntity, StoredNode } from './types.ts';

const OPERATION = 'nodes.update';

/**
 * Changes one entity against the revision the caller last read. One write transaction checks the
 * revision and lifecycle, writes, and reads the row back for the answer.
 *
 * The body is converted before the transaction opens, and a content refusal is raised inside it
 * after the target guards.
 *
 * An update whose every submitted value equals the stored one writes nothing: the revision and update
 * time stay, and the answer says `changed: false`. The body is compared in its stored canonical form,
 * after conversion, so Markdown that converts to the stored document is no change. System-node
 * protection and the revision are still checked first, and an archived target is still refused, so a
 * no-op is never an answer about a protected node or a state the caller did not read. A title change
 * never re-derives the slug (ADR 0004).
 *
 * A note may also gain files (`attach`) and lose them (`removeAttachments`, which deletes each
 * permanently and marks its bytes for collection). Attachment changes do not advance the note's
 * revision or update time unless the note's own fields also change; the submitted revision is still
 * checked. The refusal order is: request ID, system-node protection, revision, then the `active` and
 * archived checks, then the attachment and body guards (the body's content after the file guard),
 * then removals in order, then attachments in order, then the note's own slug clash, because the
 * note's own field write comes last and happens once.
 */
export const updateNode = (input: unknown): Effect.Effect<UpdateResponse, NodeError, Db> =>
  Effect.clockWith((clock) =>
    Effect.gen(function* () {
      const { db } = yield* Db;

      const prepared = yield* Effect.try({
        try: () => {
          const request = decodeUpdateRequest(input);
          if (Either.isLeft(request)) {
            return raise(invalidInputFrom(request.left, input));
          }
          return prepareUpdate(request.right);
        },
        catch: (cause) =>
          unwrapFailure({ operation: OPERATION, stage: 'request preparation' }, cause),
      });

      // Converted outside the transaction, but a refusal waits for the target guards, so a stale
      // revision or a file target is reported before anything about the body's content.
      const content =
        prepared.body === undefined
          ? undefined
          : yield* Effect.either(
              convertBody(prepared.body, OPERATION).pipe(
                Effect.flatMap((converted) =>
                  Effect.try({
                    try: () => ({
                      converted,
                      stored: JSON.stringify(converted),
                      text: deriveText(converted),
                    }),
                    catch: (cause) =>
                      unwrapFailure({ operation: OPERATION, stage: 'body projection' }, cause),
                  }),
                ),
              ),
            );

      const written = yield* Effect.try({
        try: () => writeTransaction(db, () => commit(db, prepared, content, clock)),
        // The slug clash is classified inside `commit`, around the one statement that can raise it.
        catch: (cause) => unwrapFailure({ operation: OPERATION, stage: 'write' }, cause),
      }).pipe(Effect.mapError((error) => withSlugHolder(orm(db), error)));

      return yield* Effect.try({
        try: () => ({
          // Not archived: the write required an active target.
          entity: entityProjection(
            written.entity,
            bodyProjection(written.converted ?? storedBody(written.entity.body), prepared.format),
            [],
            written.path,
            written.attachments,
          ),
          changed: written.changed,
          ...(written.previousPath === undefined ? {} : { previousPath: written.previousPath }),
        }),
        catch: (cause) =>
          unwrapFailure({ operation: OPERATION, stage: 'response projection' }, cause),
      });
    }),
  );

interface ConvertedBody {
  readonly converted: CanonicalDocument;
  readonly stored: string;
  readonly text: string;
}

/** Each optional is `undefined` exactly when the caller omitted it, so `description: ''` clears. */
interface PreparedUpdate {
  readonly target: Selector;
  readonly revision: number;
  readonly title: string | undefined;
  readonly description: string | undefined;
  readonly slug: string | undefined;
  readonly body: PreparedBody | undefined;
  /** The full resulting list. */
  readonly tags: readonly string[] | undefined;
  readonly active: boolean | undefined;
  readonly format: BodyFormat;
  readonly includePaths: boolean;
  readonly requestId?: string;
  /** Present exactly when the request carried it: an explicit empty list counts as sent. */
  readonly attach?: readonly number[];
  readonly removeAttachments?: readonly number[];
}

const prepareUpdate = (request: UpdateRequest): PreparedUpdate => ({
  target: 'id' in request.target ? { id: request.target.id } : { path: request.target.path },
  revision: request.revision,
  title: request.title === undefined ? undefined : request.title.trim(),
  description: request.description,
  slug: request.slug,
  body:
    request.body === undefined
      ? undefined
      : request.body.format === 'tiptap'
        ? { format: 'tiptap', value: request.body.value as JsonObject }
        : { format: 'markdown', value: request.body.value },
  tags: request.tags,
  active: request.active,
  format: request.format,
  includePaths: request.includePaths,
  ...(request.requestId === undefined ? {} : { requestId: request.requestId }),
  ...(request.attach === undefined ? {} : { attach: request.attach }),
  ...(request.removeAttachments === undefined
    ? {}
    : { removeAttachments: request.removeAttachments }),
});

const commit = (
  db: Database.Database,
  prepared: PreparedUpdate,
  body: Either.Either<ConvertedBody, NodeError> | undefined,
  clock: Clock.Clock,
): {
  readonly entity: StoredEntity;
  readonly converted?: CanonicalDocument;
  readonly changed: boolean;
  readonly path?: string;
  readonly previousPath?: string;
  readonly attachments?: readonly NodeSummary[];
} => {
  const handle = orm(db);
  checkRequestId(handle, prepared.requestId, OPERATION);
  const now = sampleNow(clock, OPERATION);

  const row = loadEntity(handle, prepared.target, 'target', OPERATION);
  requireNotSystemNode(row);
  if (row.revision !== prepared.revision) {
    return raise(new RevisionConflict({ current: row.revision }));
  }
  // Mentioning `active` at all is refused for anything but a project.
  if (prepared.active !== undefined && row.type !== 'project') {
    return raise(new InvalidInput({ field: 'active', reason: 'active_requires_project' }));
  }
  requireActive(handle, row, 'target', OPERATION);

  const node = placeableOf(row);
  const isNote = node.type === 'resource' && node.kind === 'note';
  const { attach, removeAttachments } = prepared;
  if ((attach !== undefined || removeAttachments !== undefined) && !isNote) {
    return raise(
      new InvalidInput({
        field: attach !== undefined ? 'attach' : 'removeAttachments',
        reason: 'attachments_require_note',
      }),
    );
  }
  if (prepared.body !== undefined && node.kind === 'file') {
    return raise(new InvalidInput({ field: 'body', reason: 'file_has_no_body' }));
  }
  if (body !== undefined && Either.isLeft(body)) {
    return raise(body.left);
  }
  const content = body?.right;
  const converted = content === undefined ? {} : { converted: content.converted };

  // Computed before the write, as a move does, so a slug change can say where the item was.
  const previousPath = prepared.includePaths ? pathOf(handle, row, OPERATION) : undefined;
  const paths = (path: string | undefined) =>
    previousPath === undefined || path === undefined ? {} : { path, previousPath };
  // Loaded inside this transaction for either answer; the note is active, so they are too.
  const attachments = (path: string | undefined) =>
    embedded(loadAttachments(handle, row, false, path, OPERATION));

  let removed = false;
  for (const [index, id] of (removeAttachments ?? []).entries()) {
    const found = lookupScope(handle, { id }, 'target', OPERATION);
    const file = found?.kind === 'node' ? found.node : undefined;
    if (
      file === undefined ||
      file.type !== 'resource' ||
      file.kind !== 'file' ||
      file.parentId !== row.id
    ) {
      return raise(
        new InvalidInput({ field: 'removeAttachments', index, reason: 'not_attachment' }),
      );
    }
    deleteFileNode(handle, file.id, now);
    removed = true;
  }

  const parent = {
    ...node,
    id: row.id,
    parentId: row.parentId,
    slug: row.slug,
    systemRole: row.systemRole,
  } as StoredNode;
  const attached = (attach ?? []).map((uploadId, index) =>
    createFileNode(handle, { parent, uploadId, now, field: 'attach', index }, OPERATION),
  );

  // Attachment changes leave the note's revision and `updatedAt` alone; `changed` still reports
  // whether any file was attached or removed.
  if (!differsFromStored(prepared, content, row)) {
    recordLandedRequest(
      handle,
      prepared.requestId,
      { id: row.id, slug: row.slug, revision: row.revision, attachments: attached },
      now,
    );
    return {
      entity: row,
      changed: removed || attached.length > 0,
      ...converted,
      ...paths(previousPath),
      ...attachments(previousPath),
    };
  }

  try {
    handle
      .update(nodes)
      .set({
        ...(prepared.title === undefined ? {} : { title: prepared.title }),
        ...(prepared.description === undefined ? {} : { description: prepared.description }),
        ...(prepared.slug === undefined ? {} : { slug: prepared.slug }),
        ...(prepared.tags === undefined ? {} : { tags: JSON.stringify(prepared.tags) }),
        ...(prepared.active === undefined ? {} : { active: prepared.active ? 1 : 0 }),
        ...(content === undefined ? {} : { body: content.stored, bodyText: content.text }),
        revision: row.revision + 1,
        updatedAt: now,
      })
      .where(eq(nodes.id, row.id))
      .run();
  } catch (cause) {
    // Only a supplied slug can make a unique violation an address clash.
    return raise(
      classifyFailure(
        {
          operation: OPERATION,
          stage: 'write',
          ...(prepared.slug === undefined ? {} : { slug: prepared.slug, parentId: row.parentId }),
        },
        cause,
      ),
    );
  }

  const written = loadEntity(handle, { id: row.id }, 'target', OPERATION);
  recordLandedRequest(
    handle,
    prepared.requestId,
    { id: written.id, slug: written.slug, revision: written.revision, attachments: attached },
    now,
  );
  const path = prepared.includePaths ? pathOf(handle, written, OPERATION) : undefined;
  return { entity: written, changed: true, ...converted, ...paths(path), ...attachments(path) };
};

/** Whether any submitted value differs from the stored one. Tags compare as their stored JSON. */
const differsFromStored = (
  prepared: PreparedUpdate,
  content: { readonly stored: string } | undefined,
  row: StoredEntity,
): boolean =>
  (prepared.title !== undefined && prepared.title !== row.title) ||
  (prepared.description !== undefined && prepared.description !== row.description) ||
  (prepared.slug !== undefined && prepared.slug !== row.slug) ||
  (prepared.tags !== undefined && JSON.stringify(prepared.tags) !== row.tags) ||
  (prepared.active !== undefined && (prepared.active ? 1 : 0) !== row.active) ||
  (content !== undefined && content.stored !== row.body);
