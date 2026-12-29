/**
 * How this app asks the server for notes and files, and how the answers are keyed.
 *
 * Everything here is pure and private to the capability. One builder makes the List request, one
 * makes the cache key, and they take the same descriptor - so a query that asks a different question
 * cannot share a cache entry with one that asks this question, which is the failure a hand-written
 * key invites. The key carries the scope selector, the recursion, the filter this capability always
 * applies, the ordering *in the caller's priority order*, the starting offset and the page size,
 * because every one of those changes what came back.
 *
 * What is deliberately absent: any reordering, any tie-breaker, any client-side notion of recency.
 * Core appends the id clause that makes an ordering total (`effectiveOrderBy` in the backend's list
 * module), and a page arrives in the sequence the database produced. Re-deriving that here would be
 * a second authority on ordering that could disagree with the first, and `updatedAt` is not even a
 * field a response carries, so there would be nothing honest to sort by.
 */

import { list } from '@raphael/client/nodes';
import type { NodeOrderBy, NodeSummary, ScopeSelector } from '@raphael/contracts/nodes';
import { LIST_LIMIT_DEFAULT, ROOT_PATH } from '@raphael/contracts/nodes';
import type { ListRequestInput } from '@raphael/contracts/nodes';

import type { Transport } from '../../../infrastructure/api';
import { unwrap } from '../../../infrastructure/query/failure.ts';
import { scopeKey } from '../../../infrastructure/query/keys.ts';
import {
  toFileSummaryItem,
  toNoteSummaryItem,
  type FileSummaryItem,
  type NoteSummaryItem,
} from './summary.ts';

/** The cache segment every list of notes and files lives under. Media has its own. */
export const RESOURCES_SEGMENT = 'resources';
/**
 * One page, everywhere. The server's own default, which is what a client with no better information
 * should ask for: it is the size core is tuned against, and a smaller page would multiply round
 * trips for a feed people scroll.
 */
export const RESOURCE_PAGE_SIZE = LIST_LIMIT_DEFAULT;

/** Every feed's ordering. Core appends the id tie-breaker; this must not name one itself. */
export const NEWEST_FIRST: NodeOrderBy = [{ field: 'updatedAt', direction: 'desc' }];

/** Everything on the server, wherever it sits. */
export const ROOT_SCOPE: ScopeSelector = { path: ROOT_PATH };

/** Notes and files alike: every resource, and no container. */
const RESOURCE_FILTER = { type: 'resource' } as const;

/**
 * Everything that makes one page of notes and files the page it is.
 *
 * There is no type field. Every page this capability reads is a page of resources, so a descriptor
 * field would be one more spelling of a decision `resourceListRequest` already makes - and a caller
 * holding a descriptor could then ask this feed for a container.
 */
export interface ResourceListDescriptor {
  readonly parent: ScopeSelector;
  readonly recursive: boolean;
  readonly orderBy: NodeOrderBy;
  readonly skip: number;
  readonly limit: number;
  /**
   * Archived notes are part of the answer. Only an archived container's own section asks for it:
   * everything filed in one is archived with it, so the default would read it as empty.
   */
  readonly includeArchived: boolean;
  /**
   * Files attached to a note are part of the answer. Home leaves them out on the server, so a page
   * stays full: dropping them here would leave gaps.
   */
  readonly includeAttachments: boolean;
}

/** The descriptor for Home's feed at a given offset. */
export const feedDescriptor = (skip: number): ResourceListDescriptor => ({
  parent: ROOT_SCOPE,
  recursive: true,
  orderBy: NEWEST_FIRST,
  skip,
  limit: RESOURCE_PAGE_SIZE,
  includeArchived: false,
  includeAttachments: false,
});

/**
 * The descriptor for one container's notes and files at a given offset.
 *
 * Not recursive, so what is attached to a note in it cannot appear: a project holds what is filed in
 * it, not everything underneath it.
 */
export const containerDescriptor = (
  parentId: number,
  skip: number,
  includeArchived: boolean,
): ResourceListDescriptor => ({
  parent: { id: parentId },
  recursive: false,
  orderBy: NEWEST_FIRST,
  skip,
  limit: RESOURCE_PAGE_SIZE,
  includeArchived,
  includeAttachments: true,
});

/** The wire request. One scope, because a feed looks in one place. */
export const resourceListRequest = (descriptor: ResourceListDescriptor): ListRequestInput => ({
  scopes: [descriptor.parent],
  recursive: descriptor.recursive,
  filter: { ...RESOURCE_FILTER },
  orderBy: descriptor.orderBy.map((clause) => ({ ...clause })),
  skip: descriptor.skip,
  limit: descriptor.limit,
  ...(descriptor.includeArchived ? { includeArchived: true } : {}),
  ...(descriptor.includeAttachments ? {} : { includeAttachments: false }),
});

/**
 * The cache key for a traversal.
 *
 * `skip` here is where the traversal *starts*, not where it currently is: later pages are page
 * parameters within this one cached traversal, so two screens paging the same list share its pages
 * rather than racing each other for them.
 */
export const resourceListKey = (
  activation: number,
  descriptor: ResourceListDescriptor,
): readonly unknown[] =>
  scopeKey(
    activation,
    RESOURCES_SEGMENT,
    descriptor.parent,
    descriptor.recursive,
    // A constant, and named anyway: the key says what was asked for, so a later feed that asks a
    // different question cannot land on an answer read under this one.
    { ...RESOURCE_FILTER },
    descriptor.orderBy.map((clause) => ({ ...clause })),
    descriptor.skip,
    descriptor.limit,
    // The archived and active readings of one container never share a cache entry.
    descriptor.includeArchived,
    descriptor.includeAttachments,
  );

export type ResourceItem =
  | { readonly kind: 'note'; readonly id: number; readonly note: NoteSummaryItem }
  | { readonly kind: 'file'; readonly id: number; readonly file: FileSummaryItem };

const toResourceItem = (summary: NodeSummary): ResourceItem | null => {
  const note = toNoteSummaryItem(summary);

  if (note !== null) return { kind: 'note', id: note.id, note };

  const file = toFileSummaryItem(summary);

  return file === null ? null : { kind: 'file', id: file.id, file };
};

/** One page as this app holds it: mapped, guarded, and carrying the server's own offsets. */
export interface ResourcePage {
  readonly items: readonly ResourceItem[];
  readonly skip: number;
  readonly limit: number;
  readonly hasMore: boolean;
  /**
   * The caller's clock as this read started. What changed on this phone after it is not in the
   * answer.
   */
  readonly readAt: number;
}

/**
 * Where the next page starts, or null when there is none.
 *
 * Read from what the server said about the page it just sent, never from how many cards survived the
 * kind guard or reached the screen. A dropped summary still occupied an offset, so counting visible
 * cards would walk the traversal backwards over rows it had already been given.
 */
export const nextPageSkip = (page: ResourcePage): number | null =>
  page.hasMore ? page.skip + page.limit : null;

/**
 * Asks for one page.
 *
 * Anything that is neither a note nor a file is dropped rather than drawn as one of them.
 */
export const fetchResourcePage = async (
  transport: Transport,
  descriptor: ResourceListDescriptor,
  signal: AbortSignal,
  clock: () => number = () => 0,
): Promise<ResourcePage> => {
  const readAt = clock();
  const response = unwrap(await list(transport, resourceListRequest(descriptor), signal));

  return {
    items: response.items
      .map((summary: NodeSummary) => toResourceItem(summary))
      .filter((item): item is ResourceItem => item !== null),
    skip: response.skip,
    limit: response.limit,
    hasMore: response.hasMore,
    readAt,
  };
};
