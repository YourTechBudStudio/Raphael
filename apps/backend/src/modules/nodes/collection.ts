import { UNLINKED_UPLOAD_RETENTION_MS } from '@raphael/contracts';
import { Duration, Effect, Either, Exit, Schedule, type Cause } from 'effect';

import { Db } from '../../infrastructure/database/index.ts';
import { FileStorage } from '../../infrastructure/file-storage/index.ts';
import type { NodeError } from './errors.ts';
import { deleteCollected, markExpired, markedPage, previewStorageKey } from './file-store.ts';
import { unwrapFailure } from './storage-failures.ts';
import { orm, readTransaction, sampleNow, writeTransaction } from './store.ts';

/**
 * Collection (AC6, ADR 0008): the only deleter of stored bytes. An upload no note linked within the
 * retention period is marked, its object removed, and then its row deleted. Marking and claiming share
 * one eligibility predicate, so a marked row can never be linked, and linked rows are never touched.
 */

export const COLLECTION_INTERVAL = Duration.hours(1);
export const COLLECTION_BATCH = 100;

const OPERATION = 'collection';

export interface DeferredRow {
  readonly id: number;
  readonly stage: 'object' | 'row';
}

export interface CollectionReport {
  readonly marked: number;
  readonly removed: number;
  readonly deferred: number;
}

/** A synchronous database step, its failure classified with the stage the operator's log names. */
const step = <A>(stage: string, run: () => A): Effect.Effect<A, NodeError> =>
  Effect.try({
    try: run,
    catch: (cause) => unwrapFailure({ operation: OPERATION, stage }, cause),
  });

/**
 * One pass over every unlinked row; rows carry no store (D6). Each deferred row is reported through
 * `onDeferred` where it fails, never with a key or a file name. Fails only when the pass itself cannot
 * proceed: marking, or reading a page.
 *
 * Pages are read by id cursor, so each row is attempted at most once per pass and a failing row cannot
 * starve the rest; a deferred row stays marked for the next pass.
 */
export const collectUnlinkedFiles = (
  onDeferred: (row: DeferredRow) => Effect.Effect<void>,
): Effect.Effect<CollectionReport, NodeError, Db | FileStorage> =>
  Effect.gen(function* () {
    const { db } = yield* Db;
    const storage = yield* FileStorage;
    const clock = yield* Effect.clock;
    const handle = orm(db);

    const marked = yield* step('mark', () => {
      const now = sampleNow(clock, OPERATION);
      return writeTransaction(db, () =>
        markExpired(handle, now - UNLINKED_UPLOAD_RETENTION_MS, now),
      );
    });

    let removed = 0;
    let deferred = 0;
    let afterId = 0;
    for (;;) {
      const page = yield* step('page', () =>
        readTransaction(db, () => markedPage(handle, afterId, COLLECTION_BATCH)),
      );
      if (page.length === 0) break;
      for (const row of page) {
        afterId = row.id;
        // Outside any transaction. Remove both the original and its derived preview key regardless
        // of preview state; an object already absent is success because `remove` is idempotent.
        // Delete the row only once both objects are gone.
        const object = yield* Effect.either(storage.remove(row.storageKey));
        if (Either.isLeft(object)) {
          deferred += 1;
          yield* onDeferred({ id: row.id, stage: 'object' });
          continue;
        }
        const preview = yield* Effect.either(storage.remove(previewStorageKey(row.storageKey)));
        if (Either.isLeft(preview)) {
          deferred += 1;
          yield* onDeferred({ id: row.id, stage: 'object' });
          continue;
        }
        const deletedRow = yield* Effect.either(
          step('row', () => writeTransaction(db, () => deleteCollected(handle, row.id))),
        );
        if (Either.isLeft(deletedRow)) {
          deferred += 1;
          yield* onDeferred({ id: row.id, stage: 'row' });
        } else if (deletedRow.right) {
          removed += 1;
        }
      }
    }
    return { marked, removed, deferred };
  });

const toEither = <A, E>(exit: Exit.Exit<A, E>): Either.Either<A, Cause.Cause<E>> =>
  Exit.isSuccess(exit) ? Either.right(exit.value) : Either.left(exit.cause);

/**
 * First pass now, then one every `COLLECTION_INTERVAL`. A failed pass, or a defect, is reported and
 * the schedule continues. Interruption is not caught, so shutdown stops the fiber; an interruption
 * during `remove` waits for that call to settle, and its row stays marked for the next pass.
 */
export const runCollection = (
  onDeferred: (row: DeferredRow) => Effect.Effect<void>,
  report: (outcome: Either.Either<CollectionReport, Cause.Cause<NodeError>>) => Effect.Effect<void>,
): Effect.Effect<unknown, never, Db | FileStorage> =>
  collectUnlinkedFiles(onDeferred).pipe(
    Effect.exit,
    Effect.flatMap((exit) =>
      Exit.isInterrupted(exit) ? Effect.interrupt : report(toEither(exit)),
    ),
    Effect.repeat(Schedule.spaced(COLLECTION_INTERVAL)),
  );
