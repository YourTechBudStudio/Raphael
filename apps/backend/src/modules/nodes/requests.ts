import type { MutationReceipt } from '@raphael/contracts';
import { decodeSettleRequest, type SettleResponse } from '@raphael/contracts/nodes';
import { eq } from 'drizzle-orm';
import { Effect, Either } from 'effect';

import { Db } from '../../infrastructure/database/index.ts';
import { invalidInputFrom } from './diagnostics.ts';
import { InternalFailure, RequestSettled, type NodeError } from './errors.ts';
import { mutationRequests } from './schema.ts';
import { raise, unwrapFailure } from './storage-failures.ts';
import { orm, readTransaction, sampleNow, writeTransaction, type Orm } from './store.ts';

const OPERATION = 'requests.settle';

/**
 * The one owner of `mutation_requests`.
 *
 * A write with a `requestId` calls `checkRequestId` before any other guard inside its transaction,
 * and `recordLandedRequest` in the same transaction once the write succeeds. A refusal rolls back
 * and records nothing. `settleRequest` reports whether an ID landed and can permanently close an
 * absent one so a late arrival can never take effect.
 */

const parseReceipt = (raw: string | null, operation: string): MutationReceipt => {
  if (raw === null) {
    return raise(
      new InternalFailure({
        operation,
        detail: 'a landed request record has no receipt',
      }),
    );
  }
  try {
    return JSON.parse(raw) as MutationReceipt;
  } catch (cause) {
    return raise(
      new InternalFailure({
        operation,
        detail: 'a landed request record has an unreadable receipt',
        cause,
      }),
    );
  }
};

/**
 * Checks whether `requestId` has already been settled. Raises `RequestSettled` with the stored
 * compact receipt (if landed) or `{ state: 'closed' }` (if closed). Call first inside the write
 * transaction so repeats never inspect or mutate current state.
 */
export const checkRequestId = (
  handle: Orm,
  requestId: string | undefined,
  operation: string,
): void => {
  if (requestId === undefined) return;
  const prior = handle
    .select({ state: mutationRequests.state, receipt: mutationRequests.receipt })
    .from(mutationRequests)
    .where(eq(mutationRequests.id, requestId))
    .get();
  if (prior === undefined) return;
  if (prior.state === 'closed') {
    raise(new RequestSettled({ state: 'closed' }));
  }
  raise(new RequestSettled({ state: 'landed', receipt: parseReceipt(prior.receipt, operation) }));
};

/** Records a landed mutation's compact receipt in the same transaction as the change. */
export const recordLandedRequest = (
  handle: Orm,
  requestId: string | undefined,
  receipt: MutationReceipt,
  now: number,
): void => {
  if (requestId === undefined) return;
  handle
    .insert(mutationRequests)
    .values({
      id: requestId,
      state: 'landed',
      receipt: JSON.stringify(receipt),
      createdAt: now,
    })
    .run();
};

/**
 * Reports whether `requestId` landed, was closed, or is absent. With `close: true`, an absent ID is
 * atomically recorded as `closed` so any later arrival with that ID is refused permanently.
 */
export const settleRequest = (input: unknown): Effect.Effect<SettleResponse, NodeError, Db> =>
  Effect.clockWith((clock) =>
    Effect.gen(function* () {
      const { db } = yield* Db;

      const request = yield* Effect.try({
        try: () => {
          const decoded = decodeSettleRequest(input);
          if (Either.isLeft(decoded)) return raise(invalidInputFrom(decoded.left, input));
          return decoded.right;
        },
        catch: (cause) =>
          unwrapFailure({ operation: OPERATION, stage: 'request preparation' }, cause),
      });

      const run = (): SettleResponse => {
        const handle = orm(db);
        const prior = handle
          .select({ state: mutationRequests.state, receipt: mutationRequests.receipt })
          .from(mutationRequests)
          .where(eq(mutationRequests.id, request.requestId))
          .get();
        if (prior !== undefined) {
          if (prior.state === 'closed') return { state: 'closed' };
          return { state: 'landed', receipt: parseReceipt(prior.receipt, OPERATION) };
        }
        if (!request.close) return { state: 'absent' };
        const now = sampleNow(clock, OPERATION);
        handle
          .insert(mutationRequests)
          .values({
            id: request.requestId,
            state: 'closed',
            receipt: null,
            createdAt: now,
          })
          .run();
        return { state: 'closed' };
      };

      return yield* Effect.try({
        try: () => (request.close ? writeTransaction(db, run) : readTransaction(db, run)),
        catch: (cause) =>
          unwrapFailure({ operation: OPERATION, stage: request.close ? 'write' : 'read' }, cause),
      });
    }),
  );
