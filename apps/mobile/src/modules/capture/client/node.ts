/**
 * The editor's server reads and plain actions for one node.
 *
 * The node is read fresh each time the editor opens and never refreshed behind it: its revision is
 * the one new writing is based on (see `nodeKey`). A move patches that revision in, so the next edit
 * starts from it.
 */

import { get as getNode, move } from '@raphael/client/nodes';
import { ROOT_PATH, type NodeEntity } from '@raphael/contracts/nodes';
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useEffect } from 'react';

import { unwrap } from '../../../infrastructure/query/failure';
import { invalidateActivation } from '../../../infrastructure/query/invalidate';
import { nodeKey, scopeKey } from '../../../infrastructure/query/keys';
import { useConnectionSession } from '../../connection';
import { beginParentRead } from '../../unsent';

/** What to call once a read's answer is the one on screen (`beginParentRead`). */
const shown = new WeakMap<NodeEntity, () => void>();

export const useNode = (id: number): UseQueryResult<NodeEntity> => {
  const session = useConnectionSession();

  const query = useQuery({
    queryKey: nodeKey(session?.activation ?? -1, id),
    queryFn: async ({ signal }) => {
      if (session === null) throw new Error('No connection');

      const read = beginParentRead(id);
      const { entity } = unwrap(
        await getNode(session.transport, { target: { id }, format: 'tiptap' }, signal),
      );

      shown.set(entity, read);

      return entity;
    },
    enabled: session !== null,
    // The answer itself has to reach the cache, for `shown` to find it.
    structuralSharing: false,
    staleTime: Infinity,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const { data } = query;

  useEffect(() => {
    if (data !== undefined) shown.get(data)?.();
  }, [data]);

  return query;
};

export interface NodeFacts {
  readonly title: string;
  readonly archived: boolean;
  /** For a file. */
  readonly mediaType: string | undefined;
  /** For a note: what its files are called. */
  readonly fileSlugs: readonly string[];
}

/**
 * A little about some nodes, to say where a file is or what has its name. Read apart from `nodeKey`:
 * that revision is the editor's, and new writing is based on it. A node that cannot be read is simply
 * missing from the answer.
 */
export const useNodeFacts = (ids: readonly number[]): ReadonlyMap<number, NodeFacts> => {
  const session = useConnectionSession();
  const unique = [...new Set(ids)];

  return useQueries({
    queries: unique.map((id) => ({
      queryKey: scopeKey(session?.activation ?? -1, 'node-facts', id),
      queryFn: async ({ signal }: { readonly signal: AbortSignal }): Promise<NodeFacts> => {
        if (session === null) throw new Error('No connection');

        const { entity } = unwrap(await getNode(session.transport, { target: { id } }, signal));

        return {
          title: entity.title,
          archived: entity.archived,
          mediaType: entity.file?.mediaType,
          fileSlugs: (entity.attachments ?? []).map((it) => it.slug),
        };
      },
      enabled: session !== null,
    })),
    combine: (results) =>
      new Map(
        results.flatMap(({ data }, index) => {
          const id = unique[index];

          return data === undefined || id === undefined ? [] : [[id, data] as const];
        }),
      ),
  });
};

export interface MoveInput {
  readonly id: number;
  readonly revision: number;
  /** Null is the top level. The node keeps its slug. */
  readonly parentId: number | null;
}

export const useMoveNode = () => {
  const session = useConnectionSession();
  const client = useQueryClient();
  const activation = session?.activation ?? -1;

  return useMutation({
    mutationFn: async ({ id, revision, parentId }: MoveInput) => {
      if (session === null) throw new Error('No connection');

      return unwrap(
        await move(session.transport, {
          target: { id },
          revision,
          destination: { parent: parentId === null ? { path: ROOT_PATH } : { id: parentId } },
        }),
      ).node;
    },
    onSuccess: (node) => {
      client.setQueryData<NodeEntity>(nodeKey(activation, node.id), (entity) =>
        entity === undefined
          ? undefined
          : {
              ...entity,
              parentId: node.parentId,
              slug: node.slug,
              revision: node.revision,
              archived: node.archived,
              // Moving somewhere active is the way out of an inherited archive; a move into an
              // archived place is refused, so a node still archived kept its causes.
              archiveCauses: node.archived ? entity.archiveCauses : [],
            },
      );
    },
    onSettled: () => invalidateActivation(client, activation),
  });
};
