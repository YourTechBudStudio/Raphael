import { Data } from 'effect';

/**
 * Why a storage call failed. `source` decides who is answerable:
 * - `body`: the incoming bytes failed, or ended at the wrong length - the client's;
 * - `aborted`: the caller's signal aborted the call;
 * - `store`: the store or its client reported a failure - the operator's.
 *
 * `detail` is for the operator's log. It never names a storage key, a file name or a credential.
 */
export class StorageFailure extends Data.TaggedError('StorageFailure')<{
  readonly operation: 'put' | 'open' | 'remove';
  readonly source: 'body' | 'store' | 'aborted';
  readonly detail: string;
  readonly cause?: unknown;
}> {}

/** The store holds no object under the key. */
export class ObjectMissing extends Data.TaggedError('ObjectMissing')<{}> {}
