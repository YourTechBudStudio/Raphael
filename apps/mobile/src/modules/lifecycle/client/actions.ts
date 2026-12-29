import type { ClientFailure } from '@raphael/client';
import { archive, restore } from '@raphael/client/nodes';
import type { NodeEntity } from '@raphael/contracts/nodes';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { asClientFailure, unwrap } from '../../../infrastructure/query/failure';
import { invalidateActivation } from '../../../infrastructure/query/invalidate';
import { nodeKey, scopeKey } from '../../../infrastructure/query/keys';
import { useConnectionSession, type ConnectionSession } from '../../connection';
import { failedActionSentence, type LifecycleVerb } from '../copy.ts';

/**
 * Archive and restore: one request against the revision the screen read, then a re-read.
 *
 * The re-read is broad, because archiving changes what every list, feed, search and hierarchy read
 * holds. An editor's open node is patched with the new revision and causes instead, so its next edit
 * starts from the right revision.
 */

const LIFECYCLE_WRITE = 'container-lifecycle';

export interface LifecycleActionInput {
  readonly id: number;
  /** The revision the screen read. */
  readonly revision: number;
  readonly verb: LifecycleVerb;
}

export interface LifecycleAction {
  /** Resolves with the failure, or null once it worked. Does nothing while one is running. */
  run(input: LifecycleActionInput): Promise<ClientFailure | null>;
  readonly pending: boolean;
  /** This instance's last failure, as one sentence, until the next request. */
  readonly failureMessage: string | null;
}

const ACTION: Record<LifecycleVerb, string> = {
  archive: 'Couldn’t archive',
  restore: 'Couldn’t restore',
};

/** Sends one, and gives an editor's open node its new revision and causes. Reads nothing again. */
const sendLifecycle = async (
  client: QueryClient,
  session: ConnectionSession,
  { id, revision, verb }: LifecycleActionInput,
): Promise<void> => {
  const send = verb === 'archive' ? archive : restore;
  const { node, archiveCauses } = unwrap(
    await send(session.transport, { target: { id }, revision }),
  );

  client.setQueryData<NodeEntity>(nodeKey(session.activation, node.id), (entity) =>
    entity === undefined
      ? undefined
      : { ...entity, revision: node.revision, archived: node.archived, archiveCauses },
  );
};

export interface ArchiveManyResult {
  readonly archived: number;
  readonly failed: ReadonlyMap<number, ClientFailure>;
}

/**
 * Archives several, one request each: a failure is counted and the rest still go. Everything is read
 * again once, at the end.
 */
export const useArchiveMany = (): ((
  items: readonly { readonly id: number; readonly revision: number }[],
) => Promise<ArchiveManyResult>) => {
  const session = useConnectionSession();
  const client = useQueryClient();

  return async (items) => {
    const failed = new Map<number, ClientFailure>();

    if (session === null) return { archived: 0, failed };
    for (const { id, revision } of items) {
      try {
        await sendLifecycle(client, session, { id, revision, verb: 'archive' });
      } catch (error) {
        failed.set(id, failureOf(error));
      }
    }
    await invalidateActivation(client, session.activation);

    return { archived: items.length - failed.size, failed };
  };
};

const failureOf = (error: unknown): ClientFailure =>
  asClientFailure(error) ?? {
    kind: 'network',
    effect: 'write',
    delivery: 'unknown',
    message: String(error),
  };

export function useLifecycleAction(): LifecycleAction {
  const session = useConnectionSession();
  const client = useQueryClient();
  const activation = session?.activation ?? -1;
  const mutation = useMutation({
    mutationKey: scopeKey(activation, LIFECYCLE_WRITE),
    mutationFn: (input: LifecycleActionInput) => {
      if (session === null) throw new Error('No connection');

      return sendLifecycle(client, session, input);
    },
    // Awaited, so the toggle stays busy until the state that replaces it has arrived.
    onSuccess: () => invalidateActivation(client, activation),
    onError: () => {
      void invalidateActivation(client, activation);
    },
  });

  return {
    run: async (input) => {
      if (mutation.isPending) return null;

      try {
        await mutation.mutateAsync(input);

        return null;
      } catch (error) {
        return failureOf(error);
      }
    },
    pending: mutation.isPending,
    failureMessage:
      mutation.error === null
        ? null
        : failedActionSentence(
            ACTION[mutation.variables?.verb ?? 'archive'],
            asClientFailure(mutation.error),
          ),
  };
}
