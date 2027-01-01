import {
  RESOURCE_KINDS,
  SYSTEM_ROLES,
  SYSTEM_ROLE_EXCLUDED_PLACEMENT,
  canPlace,
  describePathRejection,
  parsePath,
  placementClassOf,
  type ResourceKind,
  type SystemRole,
} from '@raphael/contracts/nodes';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { Either } from 'effect';

import {
  InternalFailure,
  InvalidInput,
  InvalidParent,
  NodeNotFound,
  SlugConflict,
  type NodeError,
  type SelectorField,
} from './errors.ts';
import { fileDescriptorColumns } from './file-store.ts';
import {
  attachmentCountExpression,
  bodyPreviewExpression,
  favoriteExpression,
} from './projection.ts';
import { nodes } from './schema.ts';
import { raise } from './storage-failures.ts';
import type { Orm } from './store.ts';
import {
  isNodeType,
  type NodeIdentity,
  type Placeable,
  type ResolvedScope,
  type ResolvedScopes,
  type StoredEntity,
  type StoredNode,
  type StoredSummary,
} from './types.ts';

/**
 * One resolution path for both selector forms, called from inside a transaction. The root is its own
 * scope, never a fabricated row.
 */

const NODE_COLUMNS = {
  id: nodes.id,
  type: nodes.type,
  kind: nodes.kind,
  parentId: nodes.parentId,
  slug: nodes.slug,
  systemRole: nodes.systemRole,
} as const;

type NodeRow = {
  id: number;
  type: string;
  kind: string | null;
  parentId: number | null;
  slug: string;
  systemRole: string | null;
};

const isResourceKind = (value: string): value is ResourceKind =>
  (RESOURCE_KINDS as readonly string[]).includes(value);

const isSystemRole = (value: string): value is SystemRole =>
  (SYSTEM_ROLES as readonly string[]).includes(value);

/** A stored type or kind outside the schema's set, or a pairing it forbids, is an integrity failure. */
const storedNode = (row: NodeRow, operation: string): StoredNode => {
  if (!isNodeType(row.type)) {
    return raise(
      new InternalFailure({ operation, detail: 'a stored node carries an unrecognized type' }),
    );
  }
  if (!Number.isSafeInteger(row.id) || row.id <= 0) {
    return raise(
      new InternalFailure({ operation, detail: 'a stored node carries an unusable identity' }),
    );
  }
  if (row.systemRole !== null && !isSystemRole(row.systemRole)) {
    return raise(
      new InternalFailure({
        operation,
        detail: 'a stored node carries an unrecognized system role',
      }),
    );
  }
  const identity = {
    id: row.id,
    parentId: row.parentId,
    slug: row.slug,
    systemRole: row.systemRole,
  };
  if (row.type === 'resource') {
    if (row.kind === null || !isResourceKind(row.kind)) {
      return raise(
        new InternalFailure({ operation, detail: 'a stored resource carries an unusable kind' }),
      );
    }
    return { ...identity, type: 'resource', kind: row.kind };
  }
  if (row.kind !== null) {
    return raise(new InternalFailure({ operation, detail: 'a stored container carries a kind' }));
  }
  return { ...identity, type: row.type, kind: null };
};

const byId = (orm: Orm, id: number, operation: string): StoredNode | undefined => {
  const row = orm.select(NODE_COLUMNS).from(nodes).where(eq(nodes.id, id)).get();
  return row === undefined ? undefined : storedNode(row, operation);
};

/** One indexed sibling lookup per segment; root siblings have their own partial unique index. */
const byPath = (
  orm: Orm,
  segments: readonly string[],
  operation: string,
): StoredNode | undefined => {
  let parentId: number | null = null;
  let found: StoredNode | undefined;
  for (const segment of segments) {
    const row: NodeRow | undefined =
      parentId === null
        ? orm
            .select(NODE_COLUMNS)
            .from(nodes)
            .where(and(isNull(nodes.parentId), eq(nodes.slug, segment)))
            .get()
        : orm
            .select(NODE_COLUMNS)
            .from(nodes)
            .where(and(eq(nodes.parentId, parentId), eq(nodes.slug, segment)))
            .get();
    if (row === undefined) return undefined;
    found = storedNode(row, operation);
    parentId = found.id;
  }
  return found;
};

export type Selector = { readonly id: number } | { readonly path: string };

export type { SelectorField };

/**
 * Resolves a selector without deciding what its absence means: `undefined` is "nothing is there",
 * which a move reads as "an address rather than a container".
 */
export const lookupScope = (
  orm: Orm,
  selector: Selector,
  field: SelectorField,
  operation: string,
): ResolvedScope | undefined => {
  if ('id' in selector) {
    const node = byId(orm, selector.id, operation);
    return node === undefined ? undefined : { kind: 'node', node };
  }

  const segments = parsePath(selector.path);
  if (Either.isLeft(segments)) {
    return raise(
      new InvalidInput({ field, reason: 'invalid', rule: describePathRejection(segments.left) }),
    );
  }
  if (segments.right.length === 0) return { kind: 'root' };

  const node = byPath(orm, segments.right, operation);
  return node === undefined ? undefined : { kind: 'node', node };
};

/** Resolves a scope that must exist. `index` names the offending entry of a list field. */
export const resolveScope = (
  orm: Orm,
  selector: Selector,
  field: SelectorField,
  operation: string,
  index?: number,
): ResolvedScope =>
  lookupScope(orm, selector, field, operation) ??
  raise(new NodeNotFound({ field, ...(index === undefined ? {} : { index }) }));

/**
 * Resolves the scope union both page operations take. One missing scope refuses the whole request,
 * because the response has no way to say a scope was ignored.
 */
export const resolveScopes = (
  orm: Orm,
  selectors: readonly Selector[],
  operation: string,
): ResolvedScopes => {
  let root = false;
  const nodeIds = new Set<number>();

  for (const [index, selector] of selectors.entries()) {
    const scope = resolveScope(orm, selector, 'scopes', operation, index);
    if (scope.kind === 'root') root = true;
    else nodeIds.add(scope.node.id);
  }

  return { root, nodeIds: [...nodeIds] };
};

/** Resolves a selector that must name an entity rather than the root. */
export const resolveEntity = (
  orm: Orm,
  selector: Selector,
  field: SelectorField,
  operation: string,
): StoredNode => {
  const scope = resolveScope(orm, selector, field, operation);
  if (scope.kind === 'root') {
    return raise(new InvalidInput({ field, reason: 'invalid' }));
  }
  return scope.node;
};

/** The Drizzle form of `projection.ts::SUMMARY_COLUMNS`; both are held to `StoredSummary`. */
export const SUMMARY_COLUMNS_OF_NODES = {
  id: nodes.id,
  type: nodes.type,
  kind: nodes.kind,
  parentId: nodes.parentId,
  slug: nodes.slug,
  systemRole: nodes.systemRole,
  revision: nodes.revision,
  title: nodes.title,
  description: nodes.description,
  bodyPreview: bodyPreviewExpression(nodes.bodyText),
  tags: nodes.tags,
  active: nodes.active,
  updatedAt: nodes.updatedAt,
  isFavorite: favoriteExpression(nodes.id),
  ...fileDescriptorColumns(sql`"nodes"."id"`),
  attachmentCount: attachmentCountExpression(sql`"nodes"."id"`),
} as const;

const ENTITY_COLUMNS = {
  ...SUMMARY_COLUMNS_OF_NODES,
  body: nodes.body,
  metadata: nodes.metadata,
} as const;

/** Resolves a selector and loads the whole entity, inside the caller's transaction. */
export const loadEntity = (
  orm: Orm,
  selector: Selector,
  field: SelectorField,
  operation: string,
): StoredEntity => {
  const node = resolveEntity(orm, selector, field, operation);
  const entity = orm.select(ENTITY_COLUMNS).from(nodes).where(eq(nodes.id, node.id)).get();
  if (entity === undefined) {
    return raise(new InternalFailure({ operation, detail: 'a resolved node did not load' }));
  }
  return entity as StoredEntity;
};

/** `loadEntity` without the body and metadata. */
export const loadSummary = (
  orm: Orm,
  selector: Selector,
  field: SelectorField,
  operation: string,
): StoredSummary => {
  const node = resolveEntity(orm, selector, field, operation);
  const summary = orm
    .select(SUMMARY_COLUMNS_OF_NODES)
    .from(nodes)
    .where(eq(nodes.id, node.id))
    .get();
  if (summary === undefined) {
    return raise(new InternalFailure({ operation, detail: 'a resolved node did not load' }));
  }
  return summary as StoredSummary;
};

/**
 * `start` and every ancestor above it, nearest first. A cycle or a missing ancestor cannot come from
 * our writes, so both are integrity failures.
 */
export const ancestorChain = (
  orm: Orm,
  start: NodeIdentity,
  operation: string,
): readonly NodeIdentity[] => {
  const chain: NodeIdentity[] = [start];
  const seen = new Set<number>([start.id]);
  let parentId = start.parentId;
  while (parentId !== null) {
    if (seen.has(parentId)) {
      return raise(new InternalFailure({ operation, detail: 'stored ancestry contains a cycle' }));
    }
    seen.add(parentId);
    const ancestor = byId(orm, parentId, operation);
    if (ancestor === undefined) {
      return raise(
        new InternalFailure({
          operation,
          detail: 'stored ancestry names a node that does not exist',
        }),
      );
    }
    chain.push(ancestor);
    parentId = ancestor.parentId;
  }
  return chain;
};

/** A node as placement judges it, from a stored row whose kind the table's checks already tie to its type. */
export const placeableOf = (row: {
  readonly type: string;
  readonly kind: string | null;
}): Placeable =>
  row.type === 'resource'
    ? { type: 'resource', kind: row.kind as ResourceKind }
    : ({ type: row.type as Placeable['type'], kind: null } as Placeable);

/** Refuses mutating a built-in system container (such as `/inbox`). */
export const requireNotSystemNode = (node: { readonly systemRole: SystemRole | null }): void => {
  if (node.systemRole !== null) {
    raise(new InvalidInput({ field: 'target', reason: 'system_node_protected' }));
  }
};

/**
 * Checked before the write, because SQLite's foreign-key errors cannot say which parent was wrong.
 * The rule is the contract's `PLACEMENT` and `SYSTEM_ROLE_EXCLUDED_PLACEMENT` tables, the same ones
 * clients describe it from.
 */
export const validatePlacement = (
  scope: ResolvedScope,
  child: Placeable,
  field: 'parent' | 'destination',
): void => {
  const parent = scope.kind === 'root' ? 'root' : scope.node;
  if (canPlace(parent, child)) return;
  const reason =
    parent !== 'root' &&
    parent.systemRole === 'inbox' &&
    SYSTEM_ROLE_EXCLUDED_PLACEMENT.inbox.includes(placementClassOf(child))
      ? 'inbox_rejects_area'
      : 'parentage';
  raise(
    new InvalidParent({
      field,
      reason,
      parentType: parent === 'root' ? 'root' : parent.type,
      parentKind: parent === 'root' ? null : parent.kind,
      childType: child.type,
      childKind: child.kind,
    }),
  );
};

/**
 * Name the holder of a clashing slug, after the write that clashed has rolled back.
 *
 * One indexed read outside the write transaction, made only for a `SlugConflict` that knows where it
 * happened and does not already name its holder. It never changes the failure: if the read finds
 * nothing (the holder moved away in between) or fails for any reason, the conflict is returned as it
 * was, without a holder. A lookup that could turn a clash into an internal error would be worse than
 * no lookup.
 */
export const withSlugHolder = (orm: Orm, error: NodeError): NodeError => {
  if (error._tag !== 'SlugConflict' || error.holder !== undefined) return error;
  const { parentId } = error;
  if (parentId === undefined) return error;
  try {
    const row = orm
      .select({ id: nodes.id, type: nodes.type, kind: nodes.kind })
      .from(nodes)
      .where(
        and(
          parentId === null ? isNull(nodes.parentId) : eq(nodes.parentId, parentId),
          eq(nodes.slug, error.slug),
        ),
      )
      .get();
    if (row === undefined || !isNodeType(row.type)) return error;
    return new SlugConflict({ ...error, holder: { id: row.id, ...placeableOf(row) } });
  } catch {
    return error;
  }
};
