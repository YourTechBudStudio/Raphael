/**
 * Moving several things to one place: one request each, and what to do about a name already taken
 * there.
 *
 * Pure but for what it is handed, because what it must never do is delete a file nobody chose to.
 */

import type { ClientFailure } from '@raphael/client';

import { fileSlug, nextFreeName, type KnownName, type NameHolder } from '../../files';
import type { MovingItem } from '../../navigation';

export interface MoveChange {
  /** A new slug, when its own is taken there. */
  readonly slug?: string | undefined;
  /** The file it takes the place of, which is deleted. */
  readonly replaces?: number | undefined;
}

export type SendMove = (item: MovingItem, change: MoveChange) => Promise<ClientFailure | null>;

/** A file whose slug something outside the selection has, for a person to decide about. */
export interface MoveClash {
  readonly item: MovingItem;
  readonly holder: NameHolder;
}

export interface MoveOutcome {
  readonly moved: readonly number[];
  readonly failed: readonly { readonly id: number; readonly failure: ClientFailure }[];
  readonly clashes: readonly MoveClash[];
  /** Every slug in use there now, those of the clashing files included. */
  readonly taken: ReadonlySet<string>;
}

export interface MoveManyInput {
  readonly items: readonly MovingItem[];
  readonly parentId: number;
  readonly send: SendMove;
  /** What is called what there. `fresh` when the server just said so, rather than from memory. */
  readonly readNames: () => Promise<{
    readonly fresh: boolean;
    readonly names: readonly KnownName[];
  }>;
}

const holderNamed = (failure: ClientFailure): NameHolder => {
  const blocking = failure.details?.blocking;

  if (blocking === undefined) return { kind: 'unknown' };
  if (blocking.type === 'area' || blocking.type === 'project') return { kind: blocking.type };

  return blocking.kind === 'file'
    ? { kind: 'file', id: blocking.id, archived: undefined }
    : { kind: 'note' };
};

const blockingId = (failure: ClientFailure): number | null => failure.details?.blocking?.id ?? null;

/**
 * Sends them all, one at a time, stopping for nothing.
 *
 * A file refused for its slug waits until the rest are through and the place has been read. When what
 * holds the slug is itself in the selection, the file takes the next free one unasked: whoever chose
 * both did not mean one to delete the other, and this phone may not know that the other has already
 * moved, since its answer can be lost.
 */
export const moveMany = async ({
  items,
  parentId,
  send,
  readNames,
}: MoveManyInput): Promise<MoveOutcome> => {
  const moved: number[] = [];
  const failed: { id: number; failure: ClientFailure }[] = [];
  const refused: { item: MovingItem; failure: ClientFailure }[] = [];

  for (const item of items) {
    if (item.parentId === parentId) {
      moved.push(item.id);
      continue;
    }

    const failure = await send(item, {});

    if (failure === null) moved.push(item.id);
    else if (failure.code === 'slug_conflict' && item.kind === 'file')
      refused.push({ item, failure });
    else failed.push({ id: item.id, failure });
  }

  if (refused.length === 0) return { moved, failed, clashes: [], taken: new Set() };

  const { fresh, names } = await readNames();
  const chosen = new Set(items.map((item) => item.id));
  const holders = new Map(names.map((it) => [it.slug, it.holder]));
  const taken = new Set(holders.keys());
  const clashes: MoveClash[] = [];
  const unasked: MovingItem[] = [];

  for (const { item, failure } of refused) {
    const known = holders.get(item.slug);
    const free = fresh && known === undefined;
    const refusedBy = blockingId(failure);
    // From memory, only what the refusal itself named may be offered up to be deleted.
    const trusted = fresh || (known?.kind === 'file' && known.id === refusedBy);
    const holder = known !== undefined && trusted ? known : holderNamed(failure);
    const holderId = holder.kind === 'file' ? holder.id : null;
    // A file still on this phone has no say on the server, and keeps its name to itself.
    const ours = (holderId !== null && chosen.has(holderId)) || holder.kind === 'pending';

    if (!free) taken.add(item.slug);
    if (free || ours) unasked.push(item);
    else clashes.push({ item, holder });
  }

  for (const item of unasked) {
    const slug = fileSlug(nextFreeName(item.slug, taken)) ?? item.slug;
    const failure = await send(item, slug === item.slug ? {} : { slug });

    taken.add(slug);
    if (failure === null) moved.push(item.id);
    else failed.push({ id: item.id, failure });
  }

  return { moved, failed, clashes, taken };
};

export interface MoveAnswer {
  readonly item: MovingItem;
  readonly change: MoveChange | null;
}

/** Carries out what was chosen for the clashing files. `change` is null for one left where it is. */
export const moveAnswered = async (
  answers: readonly MoveAnswer[],
  send: SendMove,
): Promise<Pick<MoveOutcome, 'moved' | 'failed'>> => {
  const moved: number[] = [];
  const failed: { id: number; failure: ClientFailure }[] = [];

  for (const { item, change } of answers) {
    if (change === null) continue;

    const failure = await send(item, change);

    if (failure === null) moved.push(item.id);
    else failed.push({ id: item.id, failure });
  }

  return { moved, failed };
};
