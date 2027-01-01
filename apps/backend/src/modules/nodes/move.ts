import {
  SLUG_MAX_CODE_POINTS,
  decodeMoveRequest,
  describePathRejection,
  formatPath,
  isCanonicalSlug,
  parsePath,
  type MoveRequest,
  type MoveResponse,
} from '@raphael/contracts/nodes';
import type Database from 'better-sqlite3';
import { and, eq } from 'drizzle-orm';
import { Effect, Either, type Clock } from 'effect';

import { Db } from '../../infrastructure/database/index.ts';
import { invalidInputFrom } from './diagnostics.ts';
import {
  InvalidInput,
  InvalidParent,
  RevisionConflict,
  SlugConflict,
  type NodeError,
} from './errors.ts';
import { deleteFileNode, validateReplacedFile } from './file-nodes.ts';
import { requireActive, requireMovable } from './lifecycle.ts';
import { pathOf } from './paths.ts';
import { summaryProjection } from './projection.ts';
import {
  ancestorChain,
  loadSummary,
  lookupScope,
  resolveScope,
  placeableOf,
  requireNotSystemNode,
  validatePlacement,
  withSlugHolder,
  type Selector,
} from './resolve.ts';
import { nodes } from './schema.ts';
import { classifyFailure, raise, unwrapFailure } from './storage-failures.ts';
import { orm, sampleNow, writeTransaction, type Orm } from './store.ts';
import type { ResolvedScope, StoredSummary } from './types.ts';

const OPERATION = 'nodes.move';

/**
 * Moves one entity, optionally renaming its slug, in one write transaction checked against the
 * caller's revision. Only the target row is written; paths are computed on request.
 *
 * Order is the contract: system-node protection first, then a stale revision, then a cycle before
 * a taken address or a type mismatch, then lifecycle.
 * A target archived by its own cause must be restored first; one archived only through an ancestor may
 * move out. An unchanged location answers `changed: false` without writing.
 */
export const moveNode = (input: unknown): Effect.Effect<MoveResponse, NodeError, Db> =>
  Effect.clockWith((clock) =>
    Effect.gen(function* () {
      const { db } = yield* Db;

      const prepared = yield* Effect.try({
        try: () => {
          const request = decodeMoveRequest(input);
          if (Either.isLeft(request)) {
            return raise(invalidInputFrom(request.left, input));
          }
          return prepareMove(request.right);
        },
        catch: (cause) =>
          unwrapFailure({ operation: OPERATION, stage: 'request preparation' }, cause),
      });

      return yield* Effect.try({
        try: () => writeTransaction(db, () => commit(db, prepared, clock)),
        // The slug clash is classified inside `commit`, around the one statement that can raise it.
        catch: (cause) => unwrapFailure({ operation: OPERATION, stage: 'write' }, cause),
      }).pipe(Effect.mapError((error) => withSlugHolder(orm(db), error)));
    }),
  );

type PreparedDestination =
  | { readonly kind: 'path'; readonly path: string }
  | { readonly kind: 'parent'; readonly parent: Selector; readonly slug: string | undefined };

interface PreparedMove {
  readonly target: Selector;
  readonly revision: number;
  readonly destination: PreparedDestination;
  readonly replaces?: number;
  readonly includePaths: boolean;
}

/** Detaches every pass-through value, so what is validated is what is used. */
const prepareMove = (request: MoveRequest): PreparedMove => {
  const selector = (value: { id: number } | { path: string }): Selector =>
    'id' in value ? { id: value.id } : { path: value.path };
  const { destination } = request;
  return {
    target: selector(request.target),
    revision: request.revision,
    destination:
      'path' in destination
        ? { kind: 'path', path: destination.path }
        : { kind: 'parent', parent: selector(destination.parent), slug: destination.slug },
    ...(request.replaces === undefined ? {} : { replaces: request.replaces }),
    includePaths: request.includePaths,
  };
};

/**
 * A parent selector names the parent and optionally a new slug. A path that names the target itself
 * keeps it where it is; one that names a container (or the root) is the parent, and the target keeps
 * its slug; one that names a note is the parent of a file being moved, and a taken address for
 * anything else; any other path is an address whose last segment is the new slug. Placement then
 * judges every parent, so an area moved to a project's path is still `invalid_parent`.
 */
const resolveDestination = (
  handle: Orm,
  destination: PreparedDestination,
  target: StoredSummary,
  replaces: number | undefined,
): { readonly parentScope: ResolvedScope; readonly slug: string } => {
  if (destination.kind === 'parent') {
    return {
      parentScope: resolveScope(handle, destination.parent, 'destination', OPERATION),
      slug: destination.slug ?? target.slug,
    };
  }

  const found = lookupScope(handle, { path: destination.path }, 'destination', OPERATION);
  if (found !== undefined) {
    // The target's own path is where it already is: neither a taken address nor a container to move
    // into, so it answers like its current parent does, as a move that changes nothing.
    if (found.kind === 'node' && found.node.id === target.id) {
      return {
        parentScope:
          target.parentId === null
            ? { kind: 'root' }
            : resolveScope(handle, { id: target.parentId }, 'destination', OPERATION),
        slug: target.slug,
      };
    }
    if (
      found.kind === 'root' ||
      found.node.type !== 'resource' ||
      (found.node.kind === 'note' && target.kind === 'file')
    ) {
      return { parentScope: found, slug: target.slug };
    }
    // A note inside the target is a move into itself before it is a taken address: the cycle is the
    // problem to report, and naming the note's slug would send the caller after the wrong one.
    if (ancestorChain(handle, found.node, OPERATION).some((step) => step.id === target.id)) {
      return raise(
        new InvalidParent({
          field: 'destination',
          reason: 'cycle',
          parentType: found.node.type,
          parentKind: found.node.kind,
          childType: target.type,
          childKind: placeableOf(target).kind,
        }),
      );
    }
    if (replaces !== undefined && found.node.id === replaces && found.node.kind === 'file') {
      return {
        parentScope:
          found.node.parentId === null
            ? { kind: 'root' }
            : resolveScope(handle, { id: found.node.parentId }, 'destination', OPERATION),
        slug: found.node.slug,
      };
    }
    return raise(
      new SlugConflict({
        field: 'destination',
        slug: found.node.slug,
        scope: found.node.parentId === null ? 'root' : 'sibling',
        holder: { id: found.node.id, type: found.node.type, kind: found.node.kind },
      }),
    );
  }

  const segments = parsePath(destination.path);
  const slug = Either.isRight(segments) ? segments.right.at(-1) : undefined;
  if (Either.isLeft(segments) || slug === undefined) {
    return raise(
      new InvalidInput({
        field: 'destination',
        reason: 'invalid',
        ...(Either.isLeft(segments) ? { rule: describePathRejection(segments.left) } : {}),
      }),
    );
  }
  if (!isCanonicalSlug(slug)) {
    return raise(
      new InvalidInput({
        field: 'destination',
        reason: 'slug_too_long',
        limit: SLUG_MAX_CODE_POINTS,
      }),
    );
  }
  return {
    parentScope: resolveScope(
      handle,
      { path: formatPath(segments.right.slice(0, -1)) },
      'destination',
      OPERATION,
    ),
    slug,
  };
};

const commit = (
  db: Database.Database,
  prepared: PreparedMove,
  clock: Clock.Clock,
): MoveResponse => {
  const handle = orm(db);

  const target = loadSummary(handle, prepared.target, 'target', OPERATION);
  requireNotSystemNode(target);
  if (target.revision !== prepared.revision) {
    return raise(new RevisionConflict({ current: target.revision }));
  }

  const { parentScope, slug } = resolveDestination(
    handle,
    prepared.destination,
    target,
    prepared.replaces,
  );

  const nextParent = parentScope.kind === 'root' ? null : parentScope.node;
  const placed = placeableOf(target);
  if (
    nextParent !== null &&
    ancestorChain(handle, nextParent, OPERATION).some((step) => step.id === target.id)
  ) {
    return raise(
      new InvalidParent({
        field: 'destination',
        reason: 'cycle',
        parentType: nextParent.type,
        parentKind: nextParent.kind,
        childType: target.type,
        childKind: placed.kind,
      }),
    );
  }
  validatePlacement(parentScope, placed, 'destination');
  requireMovable(handle, { ...target, kind: placed.kind }, OPERATION);
  requireActive(handle, nextParent, 'destination', OPERATION);

  const nextParentId = nextParent?.id ?? null;
  // Validate `replaces` before the no-op check so an invalid `replaces` is always refused, while
  // a move to the item's current location answers `changed: false` and deletes nothing.
  let shouldDeleteReplaced = false;
  if (prepared.replaces !== undefined) {
    if (target.type !== 'resource' || target.kind !== 'file') {
      return raise(new InvalidInput({ field: 'replaces', reason: 'invalid' }));
    }
    shouldDeleteReplaced = validateReplacedFile(
      handle,
      prepared.replaces,
      nextParentId,
      OPERATION,
      target.id,
    );
  }

  const changed = nextParentId !== target.parentId || slug !== target.slug;
  const revision = changed ? target.revision + 1 : target.revision;
  const updatedAt = changed ? sampleNow(clock, OPERATION) : target.updatedAt;
  const previousPath = prepared.includePaths ? pathOf(handle, target, OPERATION) : undefined;
  const moved = { ...target, parentId: nextParentId, slug, revision, updatedAt };

  // Not archived: the target has no cause of its own and its new parent is active.
  const response = (): MoveResponse => ({
    node: summaryProjection(
      moved,
      false,
      prepared.includePaths ? pathOf(handle, moved, OPERATION) : undefined,
    ),
    changed,
    ...(previousPath === undefined ? {} : { previousPath }),
  });
  if (!changed) return response();

  if (shouldDeleteReplaced && prepared.replaces !== undefined) {
    deleteFileNode(handle, prepared.replaces, updatedAt);
  }

  try {
    handle
      .update(nodes)
      .set({
        parentId: nextParentId,
        parentType: nextParent?.type ?? null,
        slug,
        revision,
        updatedAt,
      })
      .where(and(eq(nodes.id, target.id), eq(nodes.revision, prepared.revision)))
      .run();
  } catch (cause) {
    // The retained or the new slug can clash in the destination.
    return raise(
      classifyFailure(
        { operation: OPERATION, stage: 'write', slug, parentId: nextParentId },
        cause,
      ),
    );
  }
  return response();
};
