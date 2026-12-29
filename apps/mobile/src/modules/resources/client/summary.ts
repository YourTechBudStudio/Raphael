/**
 * What note and file cards need, and nothing a server summary does not already carry.
 *
 * A server summary carries a numeric id the server minted, a title, tags, a bounded plain-text
 * `excerpt` derived from the body, a revision, and a parent id - with no full body and no
 * timestamp, so no card downloads a document or invents a "2 h ago" line.
 */

import type { FileDescriptor, NodeSummary } from '@raphael/contracts/nodes';

export interface NoteSummaryItem {
  readonly id: number;
  readonly title: string;
  /** Kept in the contract, no longer displayed on cards. */
  readonly description: string;
  /** Short plain-text body preview from the server, empty when the note has no body text. */
  readonly excerpt: string;
  readonly tags: readonly string[];
  readonly slug: string;
  readonly revision: number;
  /** The container the note sits in. Presentation looks its title up; nothing stores it. */
  readonly parentId: number;
  /** Effectively archived, as the server computed it. Only Search draws it, with the pill. */
  readonly archived: boolean;
  /** Number of non-archived files currently attached to this note. */
  readonly attachmentCount: number;
}

export interface FileSummaryItem {
  readonly id: number;
  readonly title: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly slug: string;
  readonly revision: number;
  readonly parentId: number;
  readonly archived: boolean;
  readonly file: FileDescriptor;
}

/**
 * A note, or null for a summary that is not one.
 *
 * Three refusals, each for a thing that cannot be drawn honestly as a note card. A container is not a
 * note. A resource of some kind this build does not know is not a note, and drawing it as one would
 * be this client deciding that an unknown kind is close enough. And a resource with no parent cannot
 * exist - root holds only areas - so a response claiming one is a response to distrust rather than to
 * render with a missing location.
 *
 * Returning null rather than throwing is deliberate: one unrecognized row in a page of fifty is a row
 * to leave out, not a reason to tell someone their notes could not be loaded.
 */
export const toNoteSummaryItem = (summary: NodeSummary): NoteSummaryItem | null => {
  if (summary.type !== 'resource' || summary.kind !== 'note') return null;
  if (summary.parentId === null) return null;

  return {
    id: summary.id,
    title: summary.title,
    description: summary.description,
    excerpt: summary.excerpt ?? '',
    tags: summary.tags,
    slug: summary.slug,
    revision: summary.revision,
    parentId: summary.parentId,
    archived: summary.archived,
    attachmentCount: summary.attachmentCount ?? 0,
  };
};

/**
 * A file, or null for a summary that is not a valid file resource.
 *
 * Applies the same defensive boundary as `toNoteSummaryItem`: requires `type === 'resource'`,
 * `kind === 'file'`, a non-null `parentId`, and a `file` descriptor.
 */
export const toFileSummaryItem = (summary: NodeSummary): FileSummaryItem | null => {
  if (summary.type !== 'resource' || summary.kind !== 'file') return null;
  if (summary.parentId === null || summary.file === undefined) return null;

  return {
    id: summary.id,
    title: summary.title,
    description: summary.description,
    tags: summary.tags,
    slug: summary.slug,
    revision: summary.revision,
    parentId: summary.parentId,
    archived: summary.archived,
    file: summary.file,
  };
};
