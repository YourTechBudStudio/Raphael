import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { UNLINKED_UPLOAD_RETENTION_MS } from '@raphael/contracts';
import { Cause, Effect, Either, Fiber, Option, TestClock, TestContext, type Clock } from 'effect';

import { Db, type DatabaseConnection } from '../src/infrastructure/database/index.ts';
import { diskStorage } from '../src/infrastructure/file-storage/disk.ts';
import {
  FileStorage,
  StorageFailure,
  joined,
  type FileStorageService,
} from '../src/infrastructure/file-storage/index.ts';
import {
  COLLECTION_BATCH,
  COLLECTION_INTERVAL,
  collectUnlinkedFiles,
  runCollection,
  type CollectionReport,
  type DeferredRow,
} from '../src/modules/nodes/collection.ts';
import type { NodeError } from '../src/modules/nodes/errors.ts';
import { previewStorageKey } from '../src/modules/nodes/file-store.ts';
import { archiveNode, createNode } from '../src/modules/nodes/index.ts';
import {
  clockAt,
  expectLeft,
  expectRight,
  makeFile,
  makeNote,
  many,
  runNodes,
  seedUpload,
  withMigratedAsync,
} from './support.ts';

/**
 * Collection (AC6): what one pass marks, removes and defers, and how the hourly sweep survives a
 * failed pass and an interruption. Storage is a recording double unless the test is about the disk.
 */

const T0 = 1_700_000_000_000;
const DAY = UNLINKED_UPLOAD_RETENTION_MS;

interface Recording {
  readonly service: FileStorageService;
  readonly removed: string[];
  readonly events: string[];
}

/** A store that removes nothing for real, fails the keys `fails` names, and records the order of calls. */
const recordingStorage = (
  fails: (key: string) => boolean = () => false,
  before: (key: string) => Promise<void> | void = () => {},
): Recording => {
  const removed: string[] = [];
  const events: string[] = [];
  const unused = (): never => {
    throw new Error('not used by collection');
  };
  return {
    removed,
    events,
    service: {
      put: unused,
      open: unused,
      remove: (key) =>
        joined(
          async () => {
            await before(key);
            if (fails(key)) {
              events.push(`remove-failed:${key}`);
              throw new Error('the store is down');
            }
            removed.push(key);
            events.push(`removed:${key}`);
          },
          (cause) =>
            new StorageFailure({ operation: 'remove', source: 'store', detail: 'down', cause }),
        ),
    },
  };
};

const provide = <A, E>(
  connection: DatabaseConnection,
  storage: FileStorageService,
  effect: Effect.Effect<A, E, Db | FileStorage>,
): Effect.Effect<A, E> =>
  effect.pipe(
    Effect.provideService(Db, { db: connection.db, databasePath: connection.databasePath }),
    Effect.provideService(FileStorage, storage),
  );

const pass = (
  connection: DatabaseConnection,
  storage: FileStorageService,
  clock: Clock.Clock,
  deferred: DeferredRow[] = [],
  events?: string[],
): Promise<Either.Either<CollectionReport, NodeError>> =>
  Effect.runPromise(
    Effect.either(
      Effect.withClock(
        provide(
          connection,
          storage,
          collectUnlinkedFiles((row) =>
            Effect.sync(() => {
              deferred.push(row);
              events?.push(`deferred:${row.id}:${row.stage}`);
            }),
          ),
        ),
        clock,
      ),
    ),
  );

type FileRow = { id: number; storageKey: string; nodeId: number | null; markedAt: number | null };
const fileRows = (connection: DatabaseConnection): FileRow[] =>
  many<FileRow>(
    connection.db,
    'SELECT id, storage_key AS storageKey, node_id AS nodeId, marked_at AS markedAt FROM files ORDER BY id',
  );
const keyOf = (connection: DatabaseConnection, id: number): string =>
  fileRows(connection).find((row) => row.id === id)?.storageKey ?? '';

describe('one pass', () => {
  test('rows unlinked for 24 hours are removed, younger ones kept', () =>
    withMigratedAsync('collect-age', async (connection) => {
      const old = seedUpload(connection.db, { fileName: 'old.pdf', createdAt: T0 });
      const edge = seedUpload(connection.db, { fileName: 'edge.pdf', createdAt: T0 + 1_000 });
      const young = seedUpload(connection.db, { fileName: 'young.pdf', createdAt: T0 + 1_001 });
      const oldKey = keyOf(connection, old);
      const edgeKey = keyOf(connection, edge);
      const storage = recordingStorage();

      const report = expectRight(
        await pass(connection, storage.service, clockAt(T0 + 1_000 + DAY)),
      );
      assert.deepEqual(report, { marked: 2, removed: 2, deferred: 0 });
      assert.deepEqual(storage.removed, [
        oldKey,
        previewStorageKey(oldKey),
        edgeKey,
        previewStorageKey(edgeKey),
      ]);
      assert.deepEqual(
        fileRows(connection).map((row) => [row.id, row.markedAt]),
        [[young, null]],
      );
    }));

  test('linked and archived files are never marked or removed', () =>
    withMigratedAsync('collect-linked', async (connection) => {
      const note = makeNote(connection, { path: '/work' }, 'Spec', ['a.pdf']);
      const file = makeFile(connection, { path: '/work' }, 'loose.pdf');
      expectRight(
        runNodes(connection, archiveNode({ target: { id: file.id }, revision: file.revision })),
      );
      // `seedUploads` adds unlinked filler rows so upload IDs differ from node IDs; those are fair game.
      const linked = fileRows(connection).filter((row) => row.nodeId !== null);
      assert.equal(linked.length, 2);
      const fillers = fileRows(connection).length - linked.length;

      const storage = recordingStorage();
      const report = expectRight(await pass(connection, storage.service, clockAt(T0 + 30 * DAY)));
      assert.deepEqual(report, { marked: fillers, removed: fillers, deferred: 0 });
      for (const row of linked) assert.equal(storage.removed.includes(row.storageKey), false);
      assert.deepEqual(fileRows(connection), linked);
      assert.ok(note.id !== file.id);
    }));

  test('a failing object delete defers that row, reported where it fails, while later rows progress', () =>
    withMigratedAsync('collect-defer-object', async (connection) => {
      const [first, second, third] = ['a', 'b', 'c'].map((name) =>
        seedUpload(connection.db, { fileName: `${name}.pdf`, createdAt: T0 }),
      ) as [number, number, number];
      const [firstKey, failing, thirdKey] = [first, second, third].map((id) =>
        keyOf(connection, id),
      ) as [string, string, string];
      const storage = recordingStorage((key) => key === failing);
      const deferred: DeferredRow[] = [];

      const report = expectRight(
        await pass(connection, storage.service, clockAt(T0 + DAY), deferred, storage.events),
      );
      assert.deepEqual(report, { marked: 3, removed: 2, deferred: 1 });
      assert.deepEqual(deferred, [{ id: second, stage: 'object' }]);
      assert.deepEqual(storage.events, [
        `removed:${firstKey}`,
        `removed:${previewStorageKey(firstKey)}`,
        `remove-failed:${failing}`,
        `deferred:${second}:object`,
        `removed:${thirdKey}`,
        `removed:${previewStorageKey(thirdKey)}`,
      ]);
      // The deferred row stays marked; the next pass, with the store healthy, collects it.
      assert.deepEqual(
        fileRows(connection).map((row) => [row.id, row.markedAt !== null]),
        [[second, true]],
      );
      const next = expectRight(
        await pass(connection, recordingStorage().service, clockAt(T0 + DAY + 1)),
      );
      assert.deepEqual(next, { marked: 0, removed: 1, deferred: 0 });
      assert.deepEqual(fileRows(connection), []);
    }));

  test('a failing row delete defers that row at the row stage', () =>
    withMigratedAsync('collect-defer-row', async (connection) => {
      const kept = seedUpload(connection.db, { fileName: 'a.pdf', createdAt: T0 });
      const gone = seedUpload(connection.db, { fileName: 'b.pdf', createdAt: T0 });
      connection.db.exec(
        `CREATE TRIGGER refuse_delete BEFORE DELETE ON files WHEN old.id = ${kept}
         BEGIN SELECT RAISE(ABORT, 'refused'); END`,
      );
      const deferred: DeferredRow[] = [];
      const report = expectRight(
        await pass(connection, recordingStorage().service, clockAt(T0 + DAY), deferred),
      );
      assert.deepEqual(report, { marked: 2, removed: 1, deferred: 1 });
      assert.deepEqual(deferred, [{ id: kept, stage: 'row' }]);
      assert.deepEqual(
        fileRows(connection).map((row) => row.id),
        [kept],
      );
      assert.ok(gone > kept);
    }));

  test('a page that cannot be read ends the pass, after the earlier diagnostics were emitted', () =>
    withMigratedAsync('collect-page-failure', async (connection) => {
      const ids = Array.from({ length: COLLECTION_BATCH + 1 }, (_, index) =>
        seedUpload(connection.db, { fileName: `f${index}.bin`, createdAt: T0 }),
      );
      const failing = keyOf(connection, ids[0] ?? 0);
      const lastOfPage = keyOf(connection, ids[COLLECTION_BATCH - 1] ?? 0);
      const storage = recordingStorage(
        (key) => key === failing,
        (key) => {
          // Once the first page is done, the table disappears from under the next read.
          if (key === lastOfPage) connection.db.exec('ALTER TABLE files RENAME TO files_away');
        },
      );
      const deferred: DeferredRow[] = [];
      const outcome = await pass(connection, storage.service, clockAt(T0 + DAY), deferred);
      const error = expectLeft(outcome);
      assert.equal(error._tag, 'InternalFailure');
      assert.match((error as { detail: string }).detail, /page/u);
      // Row 1's object failed, and row 100's row delete met the vanished table: each is reported where
      // it failed, before the next page read ends the pass.
      assert.deepEqual(deferred, [
        { id: ids[0], stage: 'object' },
        { id: ids[COLLECTION_BATCH - 1], stage: 'row' },
      ]);
      connection.db.exec('ALTER TABLE files_away RENAME TO files');
    }));

  test('a mark that cannot run fails the pass at the mark stage', () =>
    withMigratedAsync('collect-mark-failure', async (connection) => {
      connection.db.exec('ALTER TABLE files RENAME TO files_away');
      const error = expectLeft(await pass(connection, recordingStorage().service, clockAt(T0)));
      assert.match((error as { detail: string }).detail, /mark/u);
      connection.db.exec('ALTER TABLE files_away RENAME TO files');
    }));

  test('an unlinked row whose object is already absent is collected', () =>
    withMigratedAsync('collect-absent', async (connection) => {
      const root = mkdtempSync(join(tmpdir(), 'raphael-collect-absent-'));
      try {
        seedUpload(connection.db, { fileName: 'never-stored.pdf', createdAt: T0 });
        const report = expectRight(await pass(connection, diskStorage(root), clockAt(T0 + DAY)));
        assert.deepEqual(report, { marked: 1, removed: 1, deferred: 0 });
        assert.deepEqual(fileRows(connection), []);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }));

  test('a marked row can no longer be claimed: attaching it is upload_unavailable', () =>
    withMigratedAsync('collect-claim-marked', async (connection) => {
      const upload = seedUpload(connection.db, { fileName: 'late.pdf', createdAt: T0 });
      // The object delete fails, so the row stays marked and unlinked.
      const storage = recordingStorage(() => true);
      expectRight(await pass(connection, storage.service, clockAt(T0 + DAY)));
      const error = expectLeft(
        runNodes(
          connection,
          createNode({
            type: 'resource',
            kind: 'note',
            parent: { path: '/work' },
            title: 'Too late',
            slug: 'too-late',
            attach: [upload],
          }),
        ),
      );
      assert.equal(error._tag, 'UploadUnavailable');
      assert.equal(fileRows(connection)[0]?.nodeId, null);
    }));

  test('an interruption during remove returns only after the remove settled, and the row stays marked', () =>
    withMigratedAsync('collect-interrupt', async (connection) => {
      seedUpload(connection.db, { fileName: 'slow.pdf', createdAt: T0 });
      let started!: () => void;
      const startedRemove = new Promise<void>((resolve) => {
        started = resolve;
      });
      let settled = false;
      const storage: FileStorageService = {
        ...recordingStorage().service,
        // An uncancellable call, like `unlink`: it settles a while after its signal aborts.
        remove: () =>
          joined(
            (signal) =>
              new Promise<void>((resolve) => {
                started();
                signal.addEventListener('abort', () =>
                  setTimeout(() => {
                    settled = true;
                    resolve();
                  }, 30),
                );
              }),
            (cause) =>
              new StorageFailure({ operation: 'remove', source: 'store', detail: 'x', cause }),
          ),
      };
      await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.fork(
            Effect.withClock(
              provide(
                connection,
                storage,
                collectUnlinkedFiles(() => Effect.void),
              ),
              clockAt(T0 + DAY),
            ),
          );
          yield* Effect.promise(() => startedRemove);
          yield* Fiber.interrupt(fiber);
          assert.equal(settled, true, 'interruption returned before the remove settled');
        }),
      );
      assert.equal(fileRows(connection)[0]?.markedAt, T0 + DAY);
    }));
});

describe('the hourly sweep', () => {
  test('runs at once and every hour, and a failed pass is reported without stopping it', () =>
    withMigratedAsync('collect-schedule', async (connection) => {
      seedUpload(connection.db, { fileName: 'a.pdf', createdAt: 0 });
      const outcomes: Either.Either<CollectionReport, Cause.Cause<NodeError>>[] = [];
      const storage = recordingStorage();
      connection.db.exec('ALTER TABLE files RENAME TO files_away');

      await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.fork(
            provide(
              connection,
              storage.service,
              runCollection(
                () => Effect.void,
                (outcome) => Effect.sync(() => outcomes.push(outcome)),
              ),
            ),
          );
          yield* TestClock.adjust('1 millis');
          assert.equal(outcomes.length, 1, 'the first pass runs at startup');
          const first = outcomes[0];
          assert.ok(first !== undefined && Either.isLeft(first));
          assert.ok(Option.isSome(Cause.failureOption(first.left)));

          connection.db.exec('ALTER TABLE files_away RENAME TO files');
          yield* TestClock.adjust(COLLECTION_INTERVAL);
          assert.equal(outcomes.length, 2, 'the sweep continues after a failed pass');
          assert.deepEqual(outcomes[1], Either.right({ marked: 0, removed: 0, deferred: 0 }));

          // The row was created at 0, so the pass at 24 hours is the first that may collect it.
          yield* TestClock.adjust('24 hours');
          const collected = outcomes.filter(
            (outcome) => Either.isRight(outcome) && outcome.right.removed === 1,
          );
          assert.equal(collected.length, 1);
          assert.equal(outcomes.length, 26);
          yield* Fiber.interrupt(fiber);
        }).pipe(Effect.provide(TestContext.TestContext)),
      );
    }));

  test('a defect is reported as a failed pass, and interruption still stops the sweep', () =>
    withMigratedAsync('collect-defect', async (connection) => {
      const outcomes: Either.Either<CollectionReport, Cause.Cause<NodeError>>[] = [];
      let passes = 0;
      const storage = recordingStorage();
      await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.fork(
            provide(
              connection,
              storage.service,
              runCollection(
                () => Effect.void,
                (outcome) =>
                  Effect.sync(() => {
                    passes += 1;
                    outcomes.push(outcome);
                  }),
              ).pipe(
                // A defect in the first pass only.
                Effect.provideService(Db, {
                  get db() {
                    if (passes === 0) throw new Error('boom');
                    return connection.db;
                  },
                  databasePath: connection.databasePath,
                }),
              ),
            ),
          );
          yield* TestClock.adjust('1 millis');
          const first = outcomes[0];
          assert.ok(first !== undefined && Either.isLeft(first));
          assert.ok(Option.isNone(Cause.failureOption(first.left)), 'a defect, not a failure');
          yield* TestClock.adjust(COLLECTION_INTERVAL);
          assert.equal(outcomes.length, 2);
          yield* Fiber.interrupt(fiber);
          yield* TestClock.adjust(COLLECTION_INTERVAL);
          assert.equal(outcomes.length, 2, 'an interrupted sweep runs no further pass');
        }).pipe(Effect.provide(TestContext.TestContext)),
      );
    }));
});
