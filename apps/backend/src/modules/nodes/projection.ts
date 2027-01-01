import { type CanonicalDocument } from '@raphael/content';
import { toMarkdown } from '@raphael/content/conversion';
import {
  formatUpdatedAt,
  type ArchiveCause,
  type BodyFormat,
  type FileDescriptor,
  type NodeEntity,
  type NodeSummary,
  type ResourceKind,
} from '@raphael/contracts/nodes';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

import { fileDescriptorColumns } from './file-store.ts';
import type { EffectiveCause, StoredEntity, StoredSummary } from './types.ts';

/**
 * Building responses. Public fields are listed one by one, never spread from a row, so internal
 * columns such as `created_at` and full `body_text` never reach the wire (only a bounded prefix of
 * `body_text` is projected into `excerpt`). `updated_at` is published as `updatedAt` in its one
 * wire spelling.
 */

export const bodyProjection = (
  document: CanonicalDocument,
  format: BodyFormat,
): NodeEntity['body'] =>
  format === 'markdown'
    ? { format: 'markdown', value: toMarkdown(document) }
    : // A canonical document is JSON; its type only says `unknown` for node content.
      ({ format: 'tiptap', value: document } as unknown as NodeEntity['body']);

/** A stored body. Every write stores the canonical form, so it is only parsed here. */
export const storedBody = (json: string): CanonicalDocument =>
  JSON.parse(json) as CanonicalDocument;

/** Whether a favorite row exists for a node, as `0` or `1`. The one spelling of that rule. */
export const favoriteExpression = (nodeId: SQLWrapper): SQL<number> =>
  sql<number>`EXISTS (SELECT 1 FROM favorites favorite WHERE favorite.node_id = ${nodeId})`;

/**
 * Correlated scalar subquery counting the attachments a note currently holds, using the exact same
 * rule as `loadAttachments` (file children with no archive cause of their own).
 */
export const attachmentCountExpression = (outerNodeId: SQL): SQL<number> =>
  sql<number>`(SELECT count(*) FROM nodes child WHERE child.parent_id = ${outerNodeId} AND child.type = 'resource' AND child.kind = 'file' AND NOT EXISTS (SELECT 1 FROM archive_causes own WHERE own.node_id = child.id))`;

const PAGE_FILE = fileDescriptorColumns(sql`n.id`);

const EXCERPT_MAX_CHARS = 140;
/** Prefix length read from `body_text`; one extra character reveals whether more text follows. */
export const EXCERPT_PREVIEW_CHARS = 240;

/** Bounded plain-text prefix of `body_text`, shared between raw SQL and Drizzle summary selects. */
export const bodyPreviewExpression = (bodyTextColumn: SQLWrapper): SQL<string> =>
  sql<string>`substr(${bodyTextColumn}, 1, ${sql.raw(String(EXCERPT_PREVIEW_CHARS + 1))})`;

/**
 * Turns a bounded `body_text` prefix into a single-line plain-text card excerpt.
 *
 * Counts Unicode code points so surrogate pairs (emoji) are never split, and preserves the trailing
 * ellipsis when the raw prefix reached `EXCERPT_PREVIEW_CHARS + 1` even if whitespace collapse
 * brought the result under `EXCERPT_MAX_CHARS`.
 */
export const excerptProjection = (preview: string): string | undefined => {
  const truncatedAtSource = [...preview].length > EXCERPT_PREVIEW_CHARS;
  const bounded = truncatedAtSource
    ? [...preview].slice(0, EXCERPT_PREVIEW_CHARS).join('')
    : preview;
  const clean = bounded.replace(/\s+/g, ' ').trim();
  if (clean === '') return undefined;

  const points = [...clean];
  if (points.length <= EXCERPT_MAX_CHARS) {
    return truncatedAtSource ? `${clean}…` : clean;
  }

  const cut = points.slice(0, EXCERPT_MAX_CHARS).join('');
  const lastSpace = cut.lastIndexOf(' ');
  const trimmed = lastSpace > EXCERPT_MAX_CHARS * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${trimmed.trimEnd()}…`;
};

/** The columns a summary is read from, aliased as `StoredSummary` names them. */
export const SUMMARY_COLUMNS: SQL = sql`n.id AS id, n.type AS type, n.kind AS kind,
  n.parent_id AS parentId, n.slug AS slug, n.system_role AS systemRole, n.revision AS revision,
  n.title AS title, n.description AS description, ${bodyPreviewExpression(sql`n.body_text`)} AS bodyPreview,
  n.tags AS tags, n.active AS active, n.updated_at AS updatedAt,
  ${favoriteExpression(sql`n.id`)} AS isFavorite, ${PAGE_FILE.fileName} AS fileName,
  ${PAGE_FILE.mediaType} AS mediaType, ${PAGE_FILE.sizeBytes} AS sizeBytes,
  ${attachmentCountExpression(sql`n.id`)} AS attachmentCount`;

/** A file's descriptor, or a thrown error for a file with no stored content, which our writes cannot make. */
const fileProjection = (row: StoredSummary): FileDescriptor => {
  if (row.fileName === null || row.mediaType === null || row.sizeBytes === null) {
    throw new Error('a file node has no stored content');
  }
  return { fileName: row.fileName, mediaType: row.mediaType, sizeBytes: row.sizeBytes };
};

const baseSummaryProjection = (
  row: StoredSummary,
  archived: boolean,
  path?: string,
): Omit<NodeSummary, 'attachmentCount'> => {
  const excerpt = excerptProjection(row.bodyPreview);

  return {
    id: row.id,
    type: row.type,
    // The table's CHECK constraints tie a kind to resources and `active` to projects.
    kind: row.kind as ResourceKind | null,
    parentId: row.parentId,
    slug: row.slug,
    revision: row.revision,
    title: row.title,
    description: row.description,
    tags: JSON.parse(row.tags) as string[],
    active: row.active === 1,
    archived,
    isFavorite: row.isFavorite === 1,
    updatedAt: formatUpdatedAt(row.updatedAt),
    ...(path === undefined ? {} : { path }),
    ...(excerpt === undefined ? {} : { excerpt }),
    ...(row.kind === 'file' ? { file: fileProjection(row) } : {}),
    ...(row.systemRole === null ? {} : { systemRole: row.systemRole }),
  };
};

/**
 * `archived` has no default, so every caller states it. `path` is passed only when the request asked
 * for paths; it is computed on request and never stored (ADR 0004).
 *
 * A file carries its descriptor; a note carries its `attachmentCount`. One without stored content
 * throws; every caller runs inside an `Effect.try` or a transaction that classifies the throw as an
 * internal failure.
 */
export const summaryProjection = (
  row: StoredSummary,
  archived: boolean,
  path?: string,
): NodeSummary => ({
  ...baseSummaryProjection(row, archived, path),
  ...(row.kind === 'note' ? { attachmentCount: row.attachmentCount } : {}),
});

/** Archive causes as the wire names them, nearest origin first. */
export const causeProjection = (causes: readonly EffectiveCause[]): ArchiveCause[] =>
  causes.map((cause) => ({
    origin: { id: cause.originId, type: cause.originType, title: cause.originTitle },
    owner: cause.owner,
    reason: cause.reason,
  }));

/**
 * `attachments` is given exactly when the entity's kind embeds children (`attachments.ts`).
 * `attachmentCount` is deliberately omitted from entities because `attachments` is already present.
 */
export const entityProjection = (
  row: StoredEntity,
  body: NodeEntity['body'],
  causes: readonly EffectiveCause[],
  path?: string,
  attachments?: readonly NodeSummary[],
): NodeEntity => ({
  ...baseSummaryProjection(row, causes.length > 0, path),
  body,
  metadata: JSON.parse(row.metadata) as NodeEntity['metadata'],
  archiveCauses: causeProjection(causes),
  ...(attachments === undefined ? {} : { attachments }),
});
