/**
 * Notes and files, read from the connected Raphael.
 *
 * Two reads, and they are two paged traversals - Home's newest-first list of everything, and one
 * container's own. They are the *same* traversal machinery with different descriptors, so
 * paging, transport capture, mapping, failure and refresh behave identically wherever they appear.
 *
 * **There is no read of one note here.** Opening a note is editing it, and the editor reads it
 * through its own node query (`capture`), which is deliberately never refreshed behind it.
 *
 * Two rules this file exists to keep:
 *
 * Every key is stamped with the connection activation and every query function captures the
 * session's transport at render rather than reading the current one when it runs. A read issued
 * against one server stays a read against that server, and lands in a key nothing is looking at if
 * the connection changed underneath it.
 *
 * No screen downloads a body to draw a card. The list response carries the title and description a
 * card shows; the body arrives once, with the read the editor makes when someone opens the note.
 *
 * Every request and key lives in `options.ts` rather than inline here, so what this capability
 * promises about offsets, guards, restarts and formats can be driven against the real query library,
 * and against a real server, without a renderer standing in the way.
 */

import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import type { ContainerRef } from '../../../infrastructure/api/contracts';
import { useConnectionSession } from '../../connection';
import { deriveResourceFeed, type ResourceFeedView } from './feed-state.ts';
import { resourcePagesOptions, requestNextPage, truncateToFirstPage } from './options.ts';
import {
  containerDescriptor,
  feedDescriptor,
  resourceListKey,
  type ResourceListDescriptor,
} from './requests.ts';

/** What a screen holds: the six-way state, and the two things a person can ask for. */
export interface ResourceFeed {
  readonly view: ResourceFeedView;
  /** Called when the scroll nears the end. Safe to call repeatedly; it guards itself. */
  readonly loadMore: () => void;
  /** Pull-to-refresh: drop every page after the first and read page one again. */
  readonly refresh: () => void;
  readonly isFetching: boolean;
}

const usePagedResources = (
  descriptorAt: (skip: number) => ResourceListDescriptor,
  enabled: boolean,
  clock: (() => number) | undefined,
): ResourceFeed => {
  const session = useConnectionSession();
  const client = useQueryClient();
  const activation = session?.activation ?? -1;

  const query = useInfiniteQuery(
    resourcePagesOptions(activation, session?.transport ?? null, descriptorAt, enabled, clock),
  );

  const { fetchNextPage, refetch, hasNextPage, isFetchingNextPage, isFetchNextPageError } = query;

  const loadMore = useCallback(() => {
    requestNextPage({ hasNextPage, isFetchingNextPage, fetchNextPage }, isFetchNextPageError);
  }, [fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError]);

  const refresh = useCallback(() => {
    truncateToFirstPage(client, resourceListKey(activation, descriptorAt(0)));
    void refetch();
  }, [client, activation, descriptorAt, refetch]);

  const pages = query.data?.pages;
  const { isPending, isError } = query;
  const view = useMemo(
    () =>
      deriveResourceFeed({
        pages,
        isPending,
        isError,
        isFetchNextPageError,
        isFetchingNextPage,
        hasNextPage,
      }),
    [hasNextPage, isError, isFetchNextPageError, isFetchingNextPage, isPending, pages],
  );

  return { view, loadMore, refresh, isFetching: query.isRefetching };
};

export interface ResourceFeedOptions {
  /** Orders changes made on this phone against the start of each read: `ResourcePage.readAt`. */
  readonly clock?: (() => number) | undefined;
}

/** Home's feed: every note and file on the server but what is attached to a note, newest first. */
export function useResourceFeed(options?: ResourceFeedOptions): ResourceFeed {
  return usePagedResources(feedDescriptor, true, options?.clock);
}

/**
 * One container's own notes and files, newest first.
 *
 * `includeArchived` is for a container that is itself archived, whose contents are all archived with it.
 * An active container keeps the default, so one archived inside it stays out of sight.
 */
export function useResourcePages(
  parent: ContainerRef | null,
  options?: ResourceFeedOptions & { readonly includeArchived?: boolean },
): ResourceFeed {
  const parentId = parent?.id ?? 0;
  const includeArchived = options?.includeArchived ?? false;

  return usePagedResources(
    useCallback(
      (skip: number) => containerDescriptor(parentId, skip, includeArchived),
      [parentId, includeArchived],
    ),
    parent !== null,
    options?.clock,
  );
}
