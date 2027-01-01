import { deriveText, emptyDocument } from '@raphael/content/schema';
import type { JsonObject } from '@raphael/contracts';
import {
  decodeCreateRequest,
  formatUpdatedAt,
  type BodyFormat,
  type CreateRequest,
  type CreateResponse,
  type NodeEntity,
  type Placeable,
} from '@raphael/contracts/nodes';
import type Database from 'better-sqlite3';
import { Effect, Either, type Clock } from 'effect';

import { Db } from '../../infrastructure/database/index.ts';
import { embedded, loadAttachments } from './attachments.ts';
import { convertBody, type PreparedBody } from './content.ts';
import { invalidInputFrom } from './diagnostics.ts';
import { InternalFailure, type NodeError } from './errors.ts';
import { createFileNode, deleteFileNode, validateReplacedFile } from './file-nodes.ts';
import { requireActive } from './lifecycle.ts';
import { pathOf } from './paths.ts';
import { bodyProjection, entityProjection } from './projection.ts';
import { checkRequestId, recordLandedRequest } from './requests.ts';
import { loadEntity, resolveScope, validatePlacement, withSlugHolder } from './resolve.ts';
import { nodes } from './schema.ts';
import { classifyFailure, raise, unwrapFailure } from './storage-failures.ts';
import { orm, safeRowId, sampleNow, writeTransaction } from './store.ts';
import type { StoredNode } from './types.ts';

const OPERATION = 'nodes.create';

/**
 * Creating one node - a container, a note, or a file placed from an upload - under the address the
 * caller chose (ADR 0002). A sibling that already holds the slug is a `slug_conflict`, which is also
 * how a retry after a lost reply meets its own first attempt.
 *
 * Content conversion and the response body projection run before the write transaction. A note's
 * attachments are placed in the same transaction, after the note itself, so a resend after a
 * committed create meets the note's `slug_conflict` before any upload is claimed again, and any
 * refusal leaves every upload unlinked and reusable.
 */
export const createNode = (input: unknown): Effect.Effect<CreateResponse, NodeError, Db> =>
  Effect.clockWith((clock) =>
    Effect.gen(function* () {
      const { db } = yield* Db;

      const prepared = yield* Effect.try({
        try: () => {
          const request = decodeCreateRequest(input);
          if (Either.isLeft(request)) return raise(invalidInputFrom(request.left, input));
          return prepareCreate(request.right);
        },
        catch: (cause) =>
          unwrapFailure({ operation: OPERATION, stage: 'request preparation' }, cause),
      });

      if (prepared.member === 'file') {
        const body = yield* Effect.try({
          try: () => bodyProjection(emptyDocument(), prepared.format),
          catch: (cause) =>
            unwrapFailure({ operation: OPERATION, stage: 'body projection' }, cause),
        });
        return yield* Effect.try({
          try: () => writeTransaction(db, () => commitFile(db, prepared, body, clock)),
          catch: (cause) => unwrapFailure({ operation: OPERATION, stage: 'write' }, cause),
        }).pipe(Effect.mapError((error) => withSlugHolder(orm(db), error)));
      }

      const document = yield* convertBody(prepared.body, OPERATION);

      const { body, storedBody, derivedText } = yield* Effect.try({
        try: () => ({
          body: bodyProjection(document, prepared.format),
          storedBody: JSON.stringify(document),
          derivedText: deriveText(document),
        }),
        catch: (cause) => unwrapFailure({ operation: OPERATION, stage: 'body projection' }, cause),
      });

      return yield* Effect.try({
        try: () =>
          writeTransaction(db, () =>
            commit(db, { prepared, storedBody, body, derivedText, clock }),
          ),
        // The slug clash is classified inside `commit`, around the one statement that can raise it.
        catch: (cause) => unwrapFailure({ operation: OPERATION, stage: 'write' }, cause),
      }).pipe(Effect.mapError((error) => withSlugHolder(orm(db), error)));
    }),
  );

/** A container or a note: an authored node with a title, a slug and a body. */
interface PreparedAuthored {
  readonly member: 'container' | 'note';
  readonly node: Placeable;
  readonly parent: CreateRequest['parent'];
  readonly title: string;
  readonly slug: string;
  readonly description: string;
  readonly body: PreparedBody;
  readonly tags: readonly string[];
  readonly metadata: JsonObject;
  readonly format: BodyFormat;
  readonly includePaths: boolean;
  readonly requestId?: string;
  /** Present exactly when the request carried it, so an explicit empty list is kept. */
  readonly attach?: readonly number[];
}

/** A file: everything else comes from its upload. */
interface PreparedFile {
  readonly member: 'file';
  readonly parent: CreateRequest['parent'];
  readonly upload: number;
  readonly replaces?: number;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly metadata?: JsonObject;
  readonly format: BodyFormat;
  readonly includePaths: boolean;
  readonly requestId?: string;
}

type PreparedCreate = PreparedAuthored | PreparedFile;

/**
 * Trims the title and detaches `metadata`, which the decoder hands through by reference and which is
 * serialized only inside the write transaction. The body is converted before anything can yield, and
 * the tag and attachment schemas already return fresh arrays.
 */
const prepareCreate = (request: CreateRequest): PreparedCreate => {
  const metadata =
    request.metadata === undefined ? undefined : (structuredClone(request.metadata) as JsonObject);
  if (request.type === 'resource' && request.kind === 'file') {
    return {
      member: 'file',
      parent: request.parent,
      upload: request.upload,
      ...(request.replaces === undefined ? {} : { replaces: request.replaces }),
      ...(request.description === undefined ? {} : { description: request.description }),
      ...(request.tags === undefined ? {} : { tags: request.tags }),
      ...(metadata === undefined ? {} : { metadata }),
      format: request.format,
      includePaths: request.includePaths,
      ...(request.requestId === undefined ? {} : { requestId: request.requestId }),
    };
  }
  const body: PreparedBody =
    request.body === undefined
      ? { format: 'markdown', value: '' }
      : request.body.format === 'tiptap'
        ? { format: 'tiptap', value: request.body.value as JsonObject }
        : { format: 'markdown', value: request.body.value };
  return {
    member: request.type === 'resource' ? 'note' : 'container',
    node:
      request.type === 'resource'
        ? { type: 'resource', kind: 'note' }
        : { type: request.type, kind: null },
    parent: request.parent,
    title: request.title.trim(),
    slug: request.slug,
    description: request.description ?? '',
    body,
    tags: request.tags ?? [],
    metadata: metadata ?? {},
    format: request.format,
    includePaths: request.includePaths,
    ...(request.requestId === undefined ? {} : { requestId: request.requestId }),
    ...(request.type === 'resource' && request.attach !== undefined
      ? { attach: request.attach }
      : {}),
  };
};

/** Resolves the parent, judges placement, and requires it active, in that refusal order. */
const activeParent = (
  db: Database.Database,
  parentSelector: CreateRequest['parent'],
  child: Placeable,
): StoredNode | undefined => {
  const handle = orm(db);
  const scope = resolveScope(handle, parentSelector, 'parent', OPERATION);
  validatePlacement(scope, child, 'parent');
  const parent = scope.kind === 'root' ? undefined : scope.node;
  requireActive(handle, parent ?? null, 'parent', OPERATION);
  return parent;
};

/** Both timestamps take one instant sampled inside the transaction, because they describe one event. */
const commit = (
  db: Database.Database,
  context: {
    readonly prepared: PreparedAuthored;
    readonly storedBody: string;
    readonly body: NodeEntity['body'];
    readonly derivedText: string;
    readonly clock: Clock.Clock;
  },
): CreateResponse => {
  const { prepared, storedBody, body, derivedText } = context;
  const handle = orm(db);
  checkRequestId(handle, prepared.requestId, OPERATION);
  const now = sampleNow(context.clock, OPERATION);

  const parent = activeParent(db, prepared.parent, prepared.node);
  const parentId = parent === undefined ? null : parent.id;
  let inserted;
  try {
    inserted = handle
      .insert(nodes)
      .values({
        type: prepared.node.type,
        kind: prepared.node.kind,
        parentId,
        parentType: parent === undefined ? null : parent.type,
        slug: prepared.slug,
        revision: 1,
        title: prepared.title,
        description: prepared.description,
        body: storedBody,
        bodyText: derivedText,
        tags: JSON.stringify(prepared.tags),
        active: 0,
        metadata: JSON.stringify(prepared.metadata),
        createdAt: now,
        updatedAt: now,
      })
      .run();
  } catch (cause) {
    // A sibling (or a top-level item) already holds the slug. Where it clashed travels with the
    // failure so the holder can be named once this transaction has rolled back.
    return raise(
      classifyFailure(
        { operation: OPERATION, stage: 'write', slug: prepared.slug, parentId },
        cause,
      ),
    );
  }

  const id = safeRowId(inserted.lastInsertRowid, OPERATION);
  const created = {
    id,
    parentId,
    slug: prepared.slug,
    systemRole: null,
    ...prepared.node,
  } as StoredNode;

  const attached = (prepared.attach ?? []).map((uploadId, index) =>
    createFileNode(handle, { parent: created, uploadId, now, field: 'attach', index }, OPERATION),
  );

  recordLandedRequest(
    handle,
    prepared.requestId,
    { id, slug: prepared.slug, revision: 1, attachments: attached },
    now,
  );

  const path = prepared.includePaths ? pathOf(handle, created, OPERATION) : undefined;
  return {
    entity: {
      id,
      type: prepared.node.type,
      kind: prepared.node.kind,
      parentId,
      slug: prepared.slug,
      revision: 1,
      title: prepared.title,
      description: prepared.description,
      tags: [...prepared.tags],
      // A new project is inactive, active by construction (its parent is active and it has no
      // cause), and not a favorite (a favorite references an existing id).
      active: false,
      archived: false,
      isFavorite: false,
      updatedAt: formatUpdatedAt(now),
      ...(path === undefined ? {} : { path }),
      body,
      metadata: prepared.metadata,
      archiveCauses: [],
      ...embedded(loadAttachments(handle, created, false, path, OPERATION)),
    },
  };
};

/** A file, from its upload, under an active parent that may hold one. */
const commitFile = (
  db: Database.Database,
  prepared: PreparedFile,
  body: NodeEntity['body'],
  clock: Clock.Clock,
): CreateResponse => {
  const handle = orm(db);
  checkRequestId(handle, prepared.requestId, OPERATION);
  const now = sampleNow(clock, OPERATION);

  const parent = activeParent(db, prepared.parent, { type: 'resource', kind: 'file' });
  if (parent === undefined) {
    // The root holds only areas, so placement has already refused it.
    return raise(
      new InternalFailure({
        operation: OPERATION,
        detail: 'placement admitted a file at the root',
      }),
    );
  }
  if (
    prepared.replaces !== undefined &&
    validateReplacedFile(handle, prepared.replaces, parent.id, OPERATION)
  ) {
    deleteFileNode(handle, prepared.replaces, now);
  }
  const { id, slug } = createFileNode(
    handle,
    {
      parent,
      uploadId: prepared.upload,
      now,
      field: 'upload',
      ...(prepared.description === undefined ? {} : { description: prepared.description }),
      ...(prepared.tags === undefined ? {} : { tags: prepared.tags }),
      ...(prepared.metadata === undefined ? {} : { metadata: prepared.metadata }),
    },
    OPERATION,
  );
  recordLandedRequest(handle, prepared.requestId, { id, slug, revision: 1, attachments: [] }, now);
  const row = loadEntity(handle, { id }, 'target', OPERATION);
  const path = prepared.includePaths ? pathOf(handle, row, OPERATION) : undefined;
  return { entity: entityProjection(row, body, [], path) };
};
