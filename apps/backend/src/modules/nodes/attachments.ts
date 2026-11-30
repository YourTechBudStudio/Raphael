import {
  embeddedChildrenOf,
  type NodeSummary,
  type NodeType,
  type ResourceKind,
} from '@raphael/contracts/nodes';
import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';

import { InternalFailure } from './errors.ts';
import { hasNoOwnCause } from './lifecycle.ts';
import { summaryProjection } from './projection.ts';
import { SUMMARY_COLUMNS_OF_NODES, placeableOf } from './resolve.ts';
import { nodes } from './schema.ts';
import { raise } from './storage-failures.ts';
import type { Orm } from './store.ts';
import type { StoredSummary } from './types.ts';

/**
 * The children `node` embeds in its entity (`EMBEDDED_CHILDREN`), or `undefined` when its class embeds
 * none, so the entity carries no `attachments` field. Today that is a note's files. The one place that
 * decides whether an answer carries `attachments`, so Get, Create and Update cannot drift from the
 * table the response decoder reads.
 *
 * Inside the caller's transaction: those children with no archive cause of their own, in id order.
 * `archived` is the node's effective status, which each entry inherits, because an entry has no cause
 * of its own. `nodePath` is given exactly when the answer carries paths.
 *
 * The one loader of embedded children (D7). Not capped: a note's answer grows with the files it holds.
 */
export const loadAttachments = (
  orm: Orm,
  node: { readonly id: number; readonly type: string; readonly kind: string | null },
  archived: boolean,
  nodePath: string | undefined,
  operation: string,
): readonly NodeSummary[] | undefined => {
  const embeds = embeddedChildrenOf(placeableOf(node));
  if (embeds === undefined) return undefined;
  // A class is `type` or `type.kind` (`PlacementClass`); the strings are the column values.
  const classes = embeds.map((placement) => {
    const [type, kind = null] = placement.split('.');
    return and(
      eq(nodes.type, type as NodeType),
      kind === null ? isNull(nodes.kind) : eq(nodes.kind, kind as ResourceKind),
    );
  });
  const rows = orm
    .select(SUMMARY_COLUMNS_OF_NODES)
    .from(nodes)
    .where(and(eq(nodes.parentId, node.id), or(...classes), hasNoOwnCause(sql`"nodes"."id"`)))
    .orderBy(asc(nodes.id))
    .all() as StoredSummary[];
  try {
    return rows.map((row) =>
      summaryProjection(row, archived, nodePath && `${nodePath}/${row.slug}`),
    );
  } catch (cause) {
    return raise(
      new InternalFailure({ operation, detail: 'a held file could not be projected', cause }),
    );
  }
};

/** The `attachments` field of an answer: present exactly when `loadAttachments` gave a list. */
export const embedded = (
  attachments: readonly NodeSummary[] | undefined,
): { readonly attachments?: readonly NodeSummary[] } =>
  attachments === undefined ? {} : { attachments };
