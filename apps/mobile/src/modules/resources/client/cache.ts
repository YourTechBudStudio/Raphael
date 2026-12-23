/**
 * What a write does to what is cached, and what can be read back out of it.
 *
 * Every operation here is activation-scoped and free of React and of the connection store so they can
 * be driven directly. The scoping is the point: the predicate these replaced matched a key segment
 * alone, so a write against one server marked a retired server's caches stale - through a transport
 * that is gone, into keys nothing reads.
 */

import type { InfiniteData, QueryClient } from '@tanstack/react-query';

import { activationOf } from '../../../infrastructure/query/keys.ts';
import { NOTES_SEGMENT, type NotePage } from './requests.ts';

/** The cache segment session-only media lives under. Server notes have their own. */
export const MEDIA_SEGMENT = 'session-media';

const inScope = (client: QueryClient, activation: number, segment: string): Promise<void> =>
  client.invalidateQueries({
    predicate: (query) =>
      activationOf(query.queryKey) === activation && query.queryKey[2] === segment,
  });

/**
 * Every view of the server's notes is out of date.
 *
 * Both traversals are covered, whether or not their screens are mounted: a note created into a
 * project nobody is looking at still belongs in that project's list the next time it is opened. One
 * note's cached entity is deliberately not touched - a new note says nothing about an existing one,
 * and a write that is an edit will carry its own answer.
 */
export function invalidateResources(client: QueryClient, activation: number): Promise<void> {
  return inScope(client, activation, NOTES_SEGMENT);
}

/** A recording makes this session's media stale, for the connection it was captured under. */
export function invalidateSessionMedia(client: QueryClient, activation: number): Promise<void> {
  return inScope(client, activation, MEDIA_SEGMENT);
}

/**
 * The tags on every note this activation has read so far, most used first.
 *
 * Read from the cache on purpose: the server has no operation that lists tags, and these are only
 * offered, so missing one costs a few keystrokes. A note in several feeds counts once.
 */
export const knownTags = (client: QueryClient, activation: number): readonly string[] => {
  const seen = new Set<number>();
  const uses = new Map<string, number>();

  for (const [, data] of client.getQueriesData<InfiniteData<NotePage>>({
    predicate: (query) =>
      activationOf(query.queryKey) === activation && query.queryKey[2] === NOTES_SEGMENT,
  })) {
    for (const note of data?.pages.flatMap((page) => page.items) ?? []) {
      if (seen.has(note.id)) continue;
      seen.add(note.id);
      for (const tag of note.tags ?? []) uses.set(tag, (uses.get(tag) ?? 0) + 1);
    }
  }

  return [...uses].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag]) => tag);
};
