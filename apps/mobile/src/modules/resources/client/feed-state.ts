/**
 * Six states a feed can be in, told apart once.
 *
 * They are genuinely different things and a screen that collapses any two of them lies. "Nothing has
 * arrived yet" is not "there are no notes". "There are no notes" is not "the notes could not be
 * read". And a page that failed to load is not a feed that failed: the cards already on screen are
 * still true, and clearing them would throw away a good reading because a later one went wrong.
 *
 * This is a pure function over what the query observed, so the distinctions can be tested without a
 * server, a renderer or a clock, and so the section components below cannot each invent their own
 * version of the same six questions.
 */

import type { ResourceItem, ResourcePage } from './requests.ts';

/** What the query observed. A narrow structural subset of the infinite-query result. */
export interface ResourceQueryObservation {
  readonly pages: readonly ResourcePage[] | undefined;
  /** Nothing has ever arrived for this key. */
  readonly isPending: boolean;
  /** The most recent read failed, whether or not earlier ones succeeded. */
  readonly isError: boolean;
  /** The failure was a next-page request specifically. */
  readonly isFetchNextPageError: boolean;
  readonly isFetchingNextPage: boolean;
  readonly hasNextPage: boolean;
}

/** An item, and when the read of the page it is on started. */
export type FeedItem = ResourceItem & { readonly readAt: number };

export interface ResourceFeedView {
  /**
   * Everything across the pages fetched so far, in the server's sequence. Once each: newest first, a
   * change made between two pages pushes a row onto the next one as well.
   */
  readonly items: readonly FeedItem[];
  /** When the read of the first page started, which is where anything new would be. */
  readonly firstReadAt: number | null;
  /** Nothing has arrived and nothing has failed: show the skeleton, say nothing. */
  readonly isLoading: boolean;
  /** Nothing arrived and the read failed. There are no cards, so the line stands alone. */
  readonly isUnavailable: boolean;
  /** Successfully read, and there is nothing filed here. */
  readonly isEmpty: boolean;
  /**
   * Cards are on screen from an earlier reading and a later read of the same list failed. The cards
   * stay; the line beside them says what is not known.
   */
  readonly isStale: boolean;
  /** The next page failed. Earlier cards are untouched and the end of the list says so. */
  readonly nextPageFailed: boolean;
  /** A next page is on its way. The loading row is the only statement of incompleteness. */
  readonly isLoadingMore: boolean;
  /** Reaching the end should ask for another page: there is one, and none is already in flight. */
  readonly canLoadMore: boolean;
}

export const deriveResourceFeed = (observation: ResourceQueryObservation): ResourceFeedView => {
  const seen = new Set<number>();
  const items = (observation.pages ?? []).flatMap((page) =>
    page.items.flatMap((item) => {
      if (seen.has(item.id)) return [];
      seen.add(item.id);

      return [{ ...item, readAt: page.readAt }];
    }),
  );
  const arrived = observation.pages !== undefined;

  // A failed *next page* is not a failed feed. It is the only failure that leaves `hasNextPage`
  // meaningful, and the only one whose report belongs at the bottom of the list rather than beside
  // the heading.
  const nextPageFailed = observation.isError && observation.isFetchNextPageError;
  const readFailed = observation.isError && !observation.isFetchNextPageError;

  return {
    items,
    firstReadAt: observation.pages?.[0]?.readAt ?? null,
    isLoading: observation.isPending && !observation.isError,
    isUnavailable: !arrived && observation.isError,
    isEmpty: arrived && !observation.isError && items.length === 0,
    isStale: arrived && readFailed,
    nextPageFailed: arrived && nextPageFailed,
    isLoadingMore: observation.isFetchingNextPage,
    // A failed next page stops the automatic walk. Scrolling into the same failure repeatedly would
    // spend requests on a server that has already said no, so the retry is the person's pull-down.
    canLoadMore: observation.hasNextPage && !observation.isFetchingNextPage && !nextPageFailed,
  };
};
