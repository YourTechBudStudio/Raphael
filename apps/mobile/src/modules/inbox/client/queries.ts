/**
 * Direct children of the server-owned Inbox, newest first, paged.
 *
 * Shared between `InboxScreen` and Home's `InboxChip` through one query key so creating, moving,
 * archiving, or restoring items updates both immediately via `invalidateActivation`.
 */

import { list } from '@raphael/client/nodes';
import {
  LIST_LIMIT_DEFAULT,
  type ListRequestInput,
  type NodeOrderBy,
  type NodeSummary,
} from '@raphael/contracts/nodes';
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import type { Transport } from '../../../infrastructure/api';
import { unwrap } from '../../../infrastructure/query/failure';
import { scopeKey } from '../../../infrastructure/query/keys';
import { inboxOf, useHierarchy, type HierarchyQuery } from '../../collections/hierarchy';
import { useConnectionSession } from '../../connection';
import type { InboxKind } from '../copy.ts';

export const INBOX_SEGMENT = 'inbox';
export const INBOX_PAGE_SIZE = LIST_LIMIT_DEFAULT;

const NEWEST_FIRST: NodeOrderBy = [{ field: 'updatedAt', direction: 'desc' }];

export interface InboxEntry {
  readonly id: number;
  readonly kind: InboxKind;
  readonly title: string;
  readonly slug: string;
  readonly revision: number;
  readonly parentId: number;
  readonly file: {
    readonly fileName: string;
    readonly mediaType: string;
    readonly sizeBytes: number;
  } | null;
}

export interface InboxPage {
  readonly items: readonly InboxEntry[];
  readonly skip: number;
  readonly limit: number;
  readonly hasMore: boolean;
}

export const inboxListKey = (activation: number, inboxId: number): readonly unknown[] =>
  scopeKey(activation, INBOX_SEGMENT, inboxId);

export const inboxListRequest = (inboxId: number, skip: number): ListRequestInput => ({
  scopes: [{ id: inboxId }],
  recursive: false,
  orderBy: NEWEST_FIRST.map((clause) => ({ ...clause })),
  skip,
  limit: INBOX_PAGE_SIZE,
});

export const toInboxEntry = (summary: NodeSummary): InboxEntry | null => {
  if (summary.parentId === null) return null;
  if (summary.type === 'project') {
    return {
      id: summary.id,
      kind: 'project',
      title: summary.title,
      slug: summary.slug,
      revision: summary.revision,
      parentId: summary.parentId,
      file: null,
    };
  }
  if (summary.type === 'resource' && summary.kind === 'note') {
    return {
      id: summary.id,
      kind: 'note',
      title: summary.title,
      slug: summary.slug,
      revision: summary.revision,
      parentId: summary.parentId,
      file: null,
    };
  }
  if (summary.type === 'resource' && summary.kind === 'file' && summary.file !== undefined) {
    return {
      id: summary.id,
      kind: 'file',
      title: summary.title,
      slug: summary.slug,
      revision: summary.revision,
      parentId: summary.parentId,
      file: {
        fileName: summary.file.fileName,
        mediaType: summary.file.mediaType,
        sizeBytes: summary.file.sizeBytes,
      },
    };
  }

  return null;
};

export const fetchInboxPage = async (
  transport: Transport,
  inboxId: number,
  skip: number,
  signal: AbortSignal,
): Promise<InboxPage> => {
  const response = unwrap(await list(transport, inboxListRequest(inboxId, skip), signal));

  return {
    items: response.items
      .map((summary) => toInboxEntry(summary))
      .filter((entry): entry is InboxEntry => entry !== null),
    skip: response.skip,
    limit: response.limit,
    hasMore: response.hasMore,
  };
};

export interface InboxQuery {
  readonly items: readonly InboxEntry[];
  readonly count: number;
  readonly hasMore: boolean;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly isStale: boolean;
  readonly isFetching: boolean;
  readonly isFetchingNextPage: boolean;
  readonly isMoreError: boolean;
  readonly loadMore: () => void;
  readonly retryMore: () => void;
  readonly refresh: () => void;
  readonly tree: HierarchyQuery;
}

export function useInboxItems(): InboxQuery {
  const session = useConnectionSession();
  const client = useQueryClient();
  const tree = useHierarchy();
  const inbox = inboxOf(tree.hierarchy);
  const activation = session?.activation ?? -1;
  const inboxId = inbox?.id ?? 0;
  const enabled = session !== null && inbox !== undefined;

  const query = useInfiniteQuery({
    queryKey: inboxListKey(activation, inboxId),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => {
      if (session === null || inbox === undefined) throw new Error('No connection');

      return fetchInboxPage(session.transport, inbox.id, pageParam, signal);
    },
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.skip + lastPage.limit : null),
    enabled,
  });

  const { fetchNextPage, refetch, hasNextPage, isFetchingNextPage, isFetchNextPageError } = query;

  const loadMore = useCallback(() => {
    if (!hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchNextPageError, isFetchingNextPage]);

  const retryMore = useCallback(() => {
    if (isFetchingNextPage) return;
    void fetchNextPage();
  }, [fetchNextPage, isFetchingNextPage]);

  const refresh = useCallback(() => {
    if (inbox === undefined) {
      tree.refetch();

      return;
    }

    const key = inboxListKey(activation, inbox.id);

    client.setQueryData<InfiniteData<InboxPage, number>>(key, (existing) => {
      const first = existing?.pages[0];
      const firstParam = existing?.pageParams[0];

      return first === undefined || firstParam === undefined
        ? existing
        : { pages: [first], pageParams: [firstParam] };
    });
    void refetch();
  }, [activation, client, inbox, refetch, tree]);

  const pages = query.data?.pages;
  const items = useMemo(() => {
    if (pages === undefined) return [];

    const seen = new Set<number>();
    const combined: InboxEntry[] = [];

    for (const page of pages) {
      for (const entry of page.items) {
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        combined.push(entry);
      }
    }

    return combined;
  }, [pages]);

  const hasData = pages !== undefined;
  const isError = (tree.isError && tree.hierarchy === undefined) || (query.isError && !hasData);
  const isPending = !isError && (tree.hierarchy === undefined || (enabled && !hasData));
  const isStale = hasData && query.isError && !isFetchNextPageError;

  return {
    items,
    count: items.length,
    hasMore: hasNextPage,
    isPending,
    isError,
    isStale,
    isFetching: query.isRefetching || tree.isFetching,
    isFetchingNextPage,
    isMoreError: isFetchNextPageError,
    loadMore,
    retryMore,
    refresh,
    tree,
  };
}

/** Direct Inbox count for Home's chip, sharing the Inbox query cache. */
export function useInboxCount(): {
  readonly count: number;
  readonly hasMore: boolean;
  readonly refresh: () => void;
  readonly isFetching: boolean;
} {
  const inbox = useInboxItems();

  return {
    count: inbox.isPending || inbox.isError ? 0 : inbox.count,
    hasMore: inbox.hasMore,
    refresh: inbox.refresh,
    isFetching: inbox.isFetching,
  };
}
