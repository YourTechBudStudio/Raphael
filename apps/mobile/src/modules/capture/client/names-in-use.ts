/**
 * What is called what in one place, asked of the server just before it matters.
 *
 * Used to add files, to settle a name the server refused, and to move files. This phone holds only
 * the pages someone scrolled through, and archived things keep their names without being listed.
 */

import type { Transport } from '@raphael/client';
import { list } from '@raphael/client/nodes';
import { LIST_LIMIT_MAX, type NodeSummary } from '@raphael/contracts/nodes';

import { queryClient } from '../../../infrastructure/query/query-client';
import { isOnline, useConnectionStore } from '../../connection';
import { fileSlug, type KnownName, type NameHolder } from '../../files';
import { knownItemsIn } from '../../resources';
import { localFilesIn, settledClock, type LocalFiles } from '../../unsent';
import { pendingHolder } from '../attachments.ts';

/** Long enough for a slow connection, short enough that a press still feels answered. */
export const NAME_READ_TIMEOUT_MS = 6000;

export interface NamesInUse {
  /** The server just answered. Only then does a missing name mean that it is free. */
  readonly fresh: boolean;
  readonly names: readonly KnownName[];
}

interface ListedName {
  readonly id: number;
  readonly slug: string;
  readonly holder: NameHolder;
}

const listedName = (summary: NodeSummary): ListedName => ({
  id: summary.id,
  slug: summary.slug,
  holder:
    summary.type !== 'resource'
      ? { kind: summary.type }
      : summary.kind === 'file'
        ? {
            kind: 'file',
            id: summary.id,
            archived: summary.archived,
            mediaType: summary.file?.mediaType,
          }
        : { kind: 'note' },
});

/** Everything directly in a place, or null when it could not all be read. */
export const readListedNames = async (
  transport: Transport,
  parentId: number,
  signal: AbortSignal,
): Promise<readonly ListedName[] | null> => {
  const names: ListedName[] = [];

  for (let skip = 0; ;) {
    const page = await list(
      transport,
      {
        scopes: [{ id: parentId }],
        recursive: false,
        includeArchived: true,
        skip,
        limit: LIST_LIMIT_MAX,
      },
      signal,
    );

    if (!page.ok) return null;
    names.push(...page.value.items.map(listedName));
    if (!page.value.hasMore) return names;
    skip = page.value.skip + page.value.limit;
  }
};

/** What was read, less what this phone has since taken away, and with what it has since added. */
export const combineNames = (
  listed: readonly ListedName[],
  local: LocalFiles,
  except: string | null,
): readonly KnownName[] => {
  const ids = new Set(listed.map((it) => it.id));

  return [
    ...local.pending
      .filter((file) => file.id !== except)
      .flatMap((file): KnownName[] => {
        const slug = fileSlug(file.fileName);

        return slug === null ? [] : [{ slug, holder: pendingHolder(file) }];
      }),
    // Last, so that what is stored is the holder named when a pending file has the same name.
    ...listed.filter((it) => !local.hidden.has(it.id)),
    ...local.landed
      .filter((it) => !ids.has(it.nodeId) && !local.hidden.has(it.nodeId))
      .map(({ nodeId, slug, mediaType }) => ({
        slug,
        holder: { kind: 'file' as const, id: nodeId, archived: false, mediaType },
      })),
  ].map(({ slug, holder }) => ({ slug, holder }));
};

/**
 * The names in use in a place. Falls back to what this phone knows when it is offline, when the read
 * fails, or when it takes too long. `except` is a pending file asking about its own name.
 */
export const namesInUse = async (
  parentId: number,
  options: { readonly signal?: AbortSignal; readonly except?: string } = {},
): Promise<NamesInUse> => {
  const { phase } = useConnectionStore.getState();
  const session = phase.kind === 'active' ? phase.session : null;
  const except = options.except ?? null;
  const started = settledClock();

  if (session !== null && isOnline()) {
    const controller = new AbortController();
    const abort = () => {
      controller.abort();
    };
    const timer = setTimeout(abort, NAME_READ_TIMEOUT_MS);

    options.signal?.addEventListener('abort', abort);
    try {
      const listed = await readListedNames(session.transport, parentId, controller.signal);

      if (listed !== null) {
        return {
          fresh: true,
          names: combineNames(listed, localFilesIn(parentId, started), except),
        };
      }
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
    }
  }

  const known = knownItemsIn(queryClient, session?.activation ?? -1, parentId).map(
    (item): ListedName =>
      item.kind === 'note'
        ? { id: item.id, slug: item.note.slug, holder: { kind: 'note' } }
        : {
            id: item.id,
            slug: item.file.slug,
            holder: {
              kind: 'file',
              id: item.id,
              archived: item.file.archived,
              mediaType: item.file.file.mediaType,
            },
          },
  );

  return { fresh: false, names: combineNames(known, localFilesIn(parentId, 0), except) };
};
