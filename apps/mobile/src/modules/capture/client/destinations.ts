/**
 * Naming where a note is going, or declining to.
 *
 * A destination is stored as `{type, id}` and nothing else - never a copied title - so every screen
 * that wants to say where a note goes has to look it up. The rule is the one `collections` already
 * applies to cards: a title is offered only from a hierarchy that has loaded **and is current**. A
 * hierarchy retained after a failed refresh was true when it was read and may not be now, and a chip
 * has nowhere to say which of those it is showing.
 *
 * Declining is not deletion. A destination nobody can name right now is still chosen, and the eyebrow
 * says so rather than reverting to the question, which would invite someone to pick again.
 */

import { useCallback, useMemo } from 'react';

import type { ContainerRef } from '../../../infrastructure/api/contracts';
import { ancestorsOf, inboxOf, useHierarchy } from '../../collections/hierarchy';
import type { ComposerPlace } from '../components/ComposerShell';
import type { DestinationName } from '../copy.ts';

// Chosen, and not nameable here and now. `spoken` is null because there is no path to speak; the
// sentence for that is composed where the words are, and a caller that interpolates this into one of
// its own gets nothing rather than a sentence inside a sentence.
const NOT_NAMEABLE: DestinationName = { chip: 'Chosen place', spoken: null, leaf: null };

const NOTHING_CHOSEN: DestinationName = { chip: null, spoken: null, leaf: null };

/** The server-owned Inbox as a `ContainerRef`, or null until the hierarchy has loaded. */
export const useInboxRef = (): ContainerRef | null => {
  const inbox = inboxOf(useHierarchy().hierarchy);

  return useMemo(() => (inbox === undefined ? null : { type: 'area', id: inbox.id }), [inbox]);
};

/** The mark kind for a destination, resolving Inbox by `systemRole` rather than id. */
export const usePlaceMark = (): ((
  destination: ContainerRef | null,
) => ComposerPlace | undefined) => {
  const hierarchy = useHierarchy().hierarchy;

  return useCallback(
    (destination) => {
      if (destination === null) return undefined;

      const node = hierarchy?.byId.get(destination.id);

      return { kind: node?.systemRole ?? destination.type, id: destination.id };
    },
    [hierarchy],
  );
};

export const useDestinationName = (): ((destination: ContainerRef | null) => DestinationName) => {
  const tree = useHierarchy();
  const hierarchy = tree.hierarchy;
  const stale = tree.isStale;

  return useCallback(
    (destination) => {
      if (destination === null) return NOTHING_CHOSEN;
      if (hierarchy === undefined || stale) return NOT_NAMEABLE;

      const path = ancestorsOf(hierarchy, destination.id).map((node) => node.title);

      if (path.length === 0) return NOT_NAMEABLE;

      const tail = path.slice(-2).join(' / ');

      return {
        chip: path.length > 2 ? `… / ${tail}` : tail,
        spoken: path.join(' / '),
        leaf: path[path.length - 1] ?? null,
      };
    },
    [hierarchy, stale],
  );
};
