import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { connect, createServer as createNetServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { Effect, Exit, Layer, Scope } from 'effect';

import { ApiCredential } from '../src/infrastructure/config/credential.ts';
import { openDatabase } from '../src/infrastructure/database/connection.ts';
import {
  FileStorage,
  StorageFailure,
  filesDirectoryFor,
  joined,
  type FileStorageService,
} from '../src/infrastructure/file-storage/index.ts';
import { recordingLogger, silentLogger } from '../src/infrastructure/http/log.ts';
import { StartupFailure, serve } from '../src/server.ts';
import { call, testKey, testOptions, withServer } from './server-support.ts';
import { one, openMigrated, seedUpload, tempDatabase } from './support.ts';

/**
 * Acquisition and release. Ownership is observable from outside: the database is held exclusively, so
 * "was it released" is answered by trying to open it again.
 */

const isReleased = (file: string): boolean => {
  try {
    openDatabase({ databasePath: file, acquisitionTimeoutMs: 200 }).close();
    return true;
  } catch {
    return false;
  }
};

describe('acquisition', () => {
  test('port 0 binds and reports the port actually chosen', async () => {
    await withServer('lifecycle-port', async (server) => {
      assert.ok(server.port > 0, 'an ephemeral port must be reported back');
      const response = await call(server, '/api/connection/verify', { body: '{}' });
      assert.equal(response.status, 200);
      // The release comes from the caller, which knows what it is running.
      assert.equal((response.json as { raphaelVersion?: string }).raphaelVersion, '0.0.0-test');
    });
  });

  test('migrations complete before the listener accepts anything', async () => {
    await withServer('lifecycle-migrated', async (server) => {
      // The very first request a server can possibly receive already sees the migrated schema,
      // including the seeded root areas. There is no window in which the listener is open and the
      // schema is not current.
      const list = await call(server, '/api/nodes/list', { body: '{"scopes":[{"path":"/"}]}' });
      assert.equal(list.status, 200);
      assert.equal((list.json as { items: unknown[] }).items.length, 2);
    });
  });

  test('a failure during acquisition releases everything it already took', async () => {
    const temp = tempDatabase('lifecycle-acquire-fail');
    const holder = openDatabase({ databasePath: temp.file });
    try {
      // The port binds, then storage cannot be acquired because `holder` owns the database, so startup
      // fails at the second resource and the first is released with the scope.
      const scope = Effect.runSync(Scope.make());
      const outcome = await Effect.runPromiseExit(
        Scope.extend(
          serve({
            options: testOptions(temp.file),
            credential: ApiCredential.fromKey(testKey()),
            release: '0.0.0-test',
            logger: silentLogger,
          }),
          scope,
        ),
      );
      assert.equal(outcome._tag, 'Failure');
      await Effect.runPromise(Scope.close(scope, Exit.void));
    } finally {
      holder.close();
      temp.cleanup();
    }
  });

  test('an unbindable port fails startup and leaves the database released', async () => {
    const temp = tempDatabase('lifecycle-port-fail');
    const blocker = await withServer('lifecycle-blocker', async (server) => server.port, {});
    try {
      const scope = Effect.runSync(Scope.make());
      const outcome = await Effect.runPromiseExit(
        Scope.extend(
          serve({
            // Port 1 is privileged and cannot be bound by an ordinary user.
            options: testOptions(temp.file, { port: 1 }),
            credential: ApiCredential.fromKey(testKey()),
            release: '0.0.0-test',
            logger: silentLogger,
          }),
          scope,
        ),
      );
      assert.equal(outcome._tag, 'Failure');
      await Effect.runPromise(Scope.close(scope, Exit.void));
      assert.ok(
        isReleased(temp.file),
        'a listener that could not bind must not leave the database owned',
      );
      assert.ok(blocker > 0);
    } finally {
      temp.cleanup();
    }
  });
});

/** The failure a startup exit carries, when it is a `StartupFailure`. */
const startupFailureOf = (outcome: Exit.Exit<unknown, unknown>): StartupFailure | undefined => {
  if (outcome._tag !== 'Failure') return undefined;
  const failure = outcome.cause._tag === 'Fail' ? outcome.cause.error : undefined;
  return failure instanceof StartupFailure ? failure : undefined;
};

/** Whether anything accepts a connection on the port. */
const listening = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

describe('startup order', () => {
  test('a port in use fails before any database file is created', async () => {
    const temp = tempDatabase('lifecycle-port-in-use');
    const blocker = createNetServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const { port } = blocker.address() as AddressInfo;
    // A directory that does not exist yet: creating the database would create it.
    const databasePath = join(temp.dir, 'not-yet', 'raphael.sqlite');
    const scope = Effect.runSync(Scope.make());
    try {
      const outcome = await Effect.runPromiseExit(
        Scope.extend(
          serve({
            options: {
              server: { host: '127.0.0.1', port },
              database: { databasePath },
              storage: { backend: 'disk' },
            },
            credential: ApiCredential.fromKey(testKey()),
            release: '0.0.0-test',
            logger: silentLogger,
          }),
          scope,
        ),
      );
      const failure = startupFailureOf(outcome);
      assert.equal(failure?.stage, 'listen');
      assert.equal(failure?.code, 'EADDRINUSE');
      await Effect.runPromise(Scope.close(scope, Exit.void));
      assert.equal(
        existsSync(join(temp.dir, 'not-yet')),
        false,
        'no database directory may be left',
      );
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
      temp.cleanup();
    }
  });

  test('a database that cannot be opened closes the listener that was already bound', async () => {
    const temp = tempDatabase('lifecycle-db-fail');
    const holder = openDatabase({ databasePath: temp.file });
    const scope = Effect.runSync(Scope.make());
    try {
      const outcome = await Effect.runPromiseExit(
        Scope.extend(
          serve({
            options: testOptions(temp.file),
            credential: ApiCredential.fromKey(testKey()),
            release: '0.0.0-test',
            logger: silentLogger,
          }),
          scope,
        ),
      );
      const failure = startupFailureOf(outcome);
      assert.equal(failure?.stage, 'database');
      assert.equal(failure?.code, 'database_in_use');
      assert.ok((failure?.port ?? 0) > 0, 'the bound port is reported');
      // Bound until the scope closes, and nothing listening after.
      assert.equal(await listening(failure?.port ?? 0), true);
      await Effect.runPromise(Scope.close(scope, Exit.void));
      assert.equal(await listening(failure?.port ?? 0), false, 'nothing may be left listening');
    } finally {
      holder.close();
      temp.cleanup();
    }
  });
});

describe('release', () => {
  test('closing the scope stops the listener and releases the database', async () => {
    const temp = tempDatabase('lifecycle-release');
    const key = testKey();
    const scope = Effect.runSync(Scope.make());
    try {
      const running = await Effect.runPromise(
        Scope.extend(
          serve({
            options: testOptions(temp.file),
            credential: ApiCredential.fromKey(key),
            release: '0.0.0-test',
            logger: silentLogger,
          }),
          scope,
        ),
      );
      assert.equal(
        (await call({ ...running, key }, '/api/connection/verify', { body: '{}' })).status,
        200,
      );

      await Effect.runPromise(Scope.close(scope, Exit.void));

      assert.ok(isReleased(temp.file), 'the database must be released with the scope');
      await assert.rejects(
        () => call({ ...running, key }, '/api/connection/verify', { body: '{}' }),
        'the listener must be closed',
      );
    } finally {
      temp.cleanup();
    }
  });

  test('a request that arrives during shutdown is answered 503, and shutdown finishes', async () => {
    const temp = tempDatabase('lifecycle-drain');
    const key = testKey();
    const logger = recordingLogger();
    const scope = Effect.runSync(Scope.make());
    try {
      const running = await Effect.runPromise(
        Scope.extend(
          serve({
            options: testOptions(temp.file),
            credential: ApiCredential.fromKey(key),
            release: '0.0.0-test',
            logger,
            drainMs: 2_000,
          }),
          scope,
        ),
      );

      // A raw socket, so the request can be mid-body when shutdown begins.
      const body = JSON.stringify({
        type: 'area',
        parent: { path: '/' },
        title: 'Halfway',
        slug: 'halfway',
      });
      const socket = connect(running.port, running.host);
      await new Promise((ready) => socket.once('connect', ready));

      let received = '';
      socket.on('data', (chunk) => {
        received += chunk.toString('utf8');
      });
      socket.on('error', () => {});
      const finished = new Promise<void>((resolve) => socket.once('close', () => resolve()));

      // Headers and part of the body. The server is now mid-request.
      socket.write(
        `POST /api/nodes/create HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${key}\r\n` +
          `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n` +
          body.slice(0, 10),
      );
      await new Promise((settled) => setTimeout(settled, 100));

      const closing = Effect.runPromise(Scope.close(scope, Exit.void));
      await new Promise((settled) => setTimeout(settled, 100));
      socket.write(body.slice(10));

      await finished;
      await closing;

      assert.match(
        received,
        /^HTTP\/1\.1 503 /u,
        `expected an honest refusal, got: ${JSON.stringify(received.slice(0, 120))}`,
      );
      assert.match(received, /"code":"storage_busy"/u);
      assert.match(received, /"message":"The server is shutting down\. Try again\."/u);

      // Refused means refused: nothing was written.
      assert.ok(isReleased(temp.file));
      const reopened = openDatabase({ databasePath: temp.file });
      try {
        assert.equal(
          reopened.db.prepare("SELECT slug FROM nodes WHERE slug = 'halfway'").all().length,
          0,
        );
      } finally {
        reopened.close();
      }

      assert.deepEqual(
        logger.lines.filter((line) => line.event.startsWith('server.')).map((line) => line.event),
        ['server.listening', 'server.stopping', 'server.stopped'],
      );
    } finally {
      temp.cleanup();
    }
  });

  test('a request answered before shutdown is committed, and storage closes after', async () => {
    const temp = tempDatabase('lifecycle-committed');
    const key = testKey();
    const scope = Effect.runSync(Scope.make());
    try {
      const running = await Effect.runPromise(
        Scope.extend(
          serve({
            options: testOptions(temp.file),
            credential: ApiCredential.fromKey(key),
            release: '0.0.0-test',
            logger: silentLogger,
          }),
          scope,
        ),
      );
      const created = await call({ ...running, key }, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'area',
          parent: { path: '/' },
          title: 'Committed',
          slug: 'committed',
        }),
      });
      assert.equal(created.status, 201);

      await Effect.runPromise(Scope.close(scope, Exit.void));

      const reopened = openDatabase({ databasePath: temp.file });
      try {
        assert.equal(
          reopened.db.prepare("SELECT slug FROM nodes WHERE slug = 'committed'").all().length,
          1,
        );
      } finally {
        reopened.close();
      }
    } finally {
      temp.cleanup();
    }
  });
});

describe('file storage and collection', () => {
  /** Seeds one upload old enough to collect, so the startup pass has work to do. */
  const seedStale = (file: string): string => {
    const connection = openMigrated(file);
    try {
      const id = seedUpload(connection.db, { fileName: 'stale.pdf', createdAt: 0 });
      return one<{ key: string }>(
        connection.db,
        `SELECT storage_key AS key FROM files WHERE id = ${id}`,
      ).key;
    } finally {
      connection.close();
    }
  };

  const until = async (check: () => boolean): Promise<void> => {
    for (let attempt = 0; attempt < 200 && !check(); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(check(), 'the condition never held');
  };

  /**
   * A storage double that records when it is acquired and released, whether the database was held at
   * each point, and the life of each `remove` - which hangs until interrupted and then settles late,
   * like an `unlink` that cannot be cancelled.
   */
  const recordingStorage = (
    databaseFile: string,
    events: string[],
  ): Layer.Layer<FileStorage, Error> => {
    const service: FileStorageService = {
      put: () => Effect.die('unused'),
      open: () => Effect.die('unused'),
      remove: () =>
        joined(
          (signal) =>
            new Promise<void>((resolve) => {
              events.push('remove-started');
              signal.addEventListener('abort', () =>
                setTimeout(() => {
                  events.push('remove-settled');
                  resolve();
                }, 30),
              );
            }),
          (cause) =>
            new StorageFailure({ operation: 'remove', source: 'store', detail: 'x', cause }),
        ),
    };
    return Layer.scoped(
      FileStorage,
      Effect.acquireRelease(
        Effect.sync(() => {
          events.push(`storage-acquired (database held: ${!isReleased(databaseFile)})`);
          return service;
        }),
        () =>
          Effect.sync(() =>
            events.push(`storage-released (database held: ${!isReleased(databaseFile)})`),
          ),
      ),
    );
  };

  test('storage opens after the database, and release interrupts collection, then storage, then the database', async () => {
    const temp = tempDatabase('lifecycle-storage-order');
    const events: string[] = [];
    const scope = Effect.runSync(Scope.make());
    try {
      seedStale(temp.file);
      await Effect.runPromise(
        Scope.extend(
          serve({
            options: testOptions(temp.file),
            credential: ApiCredential.fromKey(testKey()),
            release: '0.0.0-test',
            logger: silentLogger,
            storageLayer: recordingStorage(temp.file, events),
          }),
          scope,
        ),
      );
      // The startup pass is under way and its remove is hanging.
      await until(() => events.includes('remove-started'));

      await Effect.runPromise(Scope.close(scope, Exit.void));
      assert.deepEqual(events, [
        'storage-acquired (database held: true)',
        'remove-started',
        'remove-settled',
        'storage-released (database held: true)',
      ]);
      assert.ok(isReleased(temp.file), 'the database is released last');
    } finally {
      temp.cleanup();
    }
  });

  test('the startup pass collects a stale upload from the disk store and logs the pass', async () => {
    let staleKey = '';
    await withServer(
      'lifecycle-collect',
      async (server) => {
        await until(() => server.logger.lines.some((line) => line.event === 'collection.pass'));
        const line = server.logger.lines.find((entry) => entry.event === 'collection.pass');
        assert.deepEqual(line, {
          level: 'info',
          event: 'collection.pass',
          fields: { marked: 1, removed: 1, deferred: 0 },
        });
        assert.ok(existsSync(filesDirectoryFor(server.databasePath)));
        assert.equal(JSON.stringify(server.logger.lines).includes(staleKey), false);
      },
      {
        seed: (file) => {
          staleKey = seedStale(file);
        },
      },
    );
  });

  test('a deferred row is logged with its id and stage, never its key or file name', async () => {
    const temp = tempDatabase('lifecycle-deferred');
    const logger = recordingLogger();
    const scope = Effect.runSync(Scope.make());
    try {
      const key = seedStale(temp.file);
      await Effect.runPromise(
        Scope.extend(
          serve({
            options: testOptions(temp.file),
            credential: ApiCredential.fromKey(testKey()),
            release: '0.0.0-test',
            logger,
            storageLayer: Layer.succeed(FileStorage, {
              put: () => Effect.die('unused'),
              open: () => Effect.die('unused'),
              remove: () =>
                Effect.fail(
                  new StorageFailure({ operation: 'remove', source: 'store', detail: 'down' }),
                ),
            }),
          }),
          scope,
        ),
      );
      await until(() => logger.lines.some((line) => line.event === 'collection.pass'));
      const deferred = logger.lines.filter((line) => line.event === 'collection.deferred');
      assert.deepEqual(deferred, [
        { level: 'warn', event: 'collection.deferred', fields: { id: 1, stage: 'object' } },
      ]);
      const text = JSON.stringify(logger.lines);
      assert.equal(text.includes(key), false);
      assert.equal(text.includes('stale.pdf'), false);
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      temp.cleanup();
    }
  });

  test('a files directory that cannot be created fails startup at the storage stage', async () => {
    const temp = tempDatabase('lifecycle-storage-fail');
    try {
      writeFileSync(filesDirectoryFor(temp.file), 'not a directory');
      const outcome = await Effect.runPromiseExit(
        Effect.scoped(
          serve({
            options: testOptions(temp.file),
            credential: ApiCredential.fromKey(testKey()),
            release: '0.0.0-test',
            logger: silentLogger,
          }),
        ),
      );
      assert.ok(Exit.isFailure(outcome));
      const failure = Exit.isFailure(outcome)
        ? (outcome.cause as { error?: unknown }).error
        : undefined;
      assert.ok(failure instanceof StartupFailure);
      assert.equal(failure.stage, 'storage');
      assert.equal(failure.code, 'EEXIST');
      assert.ok(isReleased(temp.file), 'the database opened first is released');
    } finally {
      temp.cleanup();
    }
  });
});
