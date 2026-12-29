/**
 * The connection store's contact with the outside world: the transport factory, the cache and the
 * session-only content store. `state/` takes these as ports, so its transitions run under a test.
 */

import type { Transport } from '@raphael/client';
import { FILE_ROUTES } from '@raphael/contracts/nodes';

import { buildTransport, isTransportRejection, localContent } from '../../../infrastructure/api';
import { backgroundTransfer } from '../../../infrastructure/background-transfer';
import { describeError } from '../../../infrastructure/errors.ts';
import { invalidateActivation } from '../../../infrastructure/query/invalidate';
import { queryClient } from '../../../infrastructure/query/query-client';
import { noteResult, onBackOnline } from '../state/reachability';
import type { ConnectionPorts } from '../state/transition';

/**
 * The reachability chokepoint: every request the connected session makes reports its result here.
 * Setup's verification builds its own transport and does not, since a server being set up is not
 * the one the app depends on.
 *
 * Disk downloads report only successful, non-preview downloads here: a failing full-file download
 * triggers a follow-up `get` through `invoke` (which reports the authoritative reachability), and
 * preview results never affect online/offline state.
 */
const observed = (transport: Transport): Transport => ({
  ...transport,
  invoke: async (call) => {
    const result = await transport.invoke(call);

    noteResult(result);

    return result;
  },
  downloadToFile: async (call) => {
    const result = await transport.downloadToFile(call);

    if (call.route.path !== FILE_ROUTES.preview.path && result.ok) {
      noteResult(result);
    }

    return result;
  },
});

export const createTransportPort: ConnectionPorts['createTransport'] = (base, apiKey) => {
  const transport = buildTransport(base, apiKey);

  return isTransportRejection(transport)
    ? { ok: false, message: transport.message }
    : { ok: true, transport: observed(transport) };
};

export const retireCaches: ConnectionPorts['retireCaches'] = () => {
  void queryClient.cancelQueries();
  queryClient.clear();
};

export const forgetLocalContent: ConnectionPorts['forgetLocalContent'] = (connectionId) => {
  localContent.forget(connectionId);
};

/**
 * Serializes uploader credential updates so a quick connect after a disconnect never finishes in
 * the wrong order. Never logs the key.
 */
let credentialQueue: Promise<void> = Promise.resolve();

const enqueueCredentialOp = (label: string, op: () => Promise<void>): void => {
  credentialQueue = credentialQueue.then(async () => {
    try {
      await op();
    } catch (cause) {
      console.warn(`connection: could not ${label} uploader credential`, {
        reason: describeError(cause),
      });
    }
  });
};

export const setUploaderCredential: NonNullable<ConnectionPorts['setUploaderCredential']> = (
  endpoint,
  apiKey,
) => {
  enqueueCredentialOp('set', () => backgroundTransfer.setCredential(endpoint, apiKey));
};

export const clearUploaderCredential: NonNullable<
  ConnectionPorts['clearUploaderCredential']
> = () => {
  enqueueCredentialOp('clear', () => backgroundTransfer.clearCredential());
};

/** What was on screen may be out of date once the server answers again. */
export const refreshWhenBackOnline = (activation: () => number | null): (() => void) =>
  onBackOnline(() => {
    const current = activation();

    if (current !== null) void invalidateActivation(queryClient, current);
  });
