import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { connect, createServer as createNetServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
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
import { call, sleep, testKey, testOptions, upload, withServer } from './server-support.ts';
import { one, openMigrated, seedUpload, tempDatabase } from './support.ts';
import {
  delayedDisk,
  eventually,
  memoryStorage,
  rawConnection,
  statusIn,
  uploadHead,
  waitOrAbort,
  withStarted,
  type StartedServer,
} from './transfer-support.ts';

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

/** Unlinked upload rows, read once the server has released the database. */
const uploadRows = (file: string): number => {
  const connection = openDatabase({ databasePath: file });
  try {
    return one<{ c: number }>(connection.db, 'SELECT count(*) AS c FROM files').c;
  } finally {
    connection.close();
  }
};

const filesOnDisk = (file: string): readonly string[] => readdirSync(filesDirectoryFor(file));

/** Sends an upload's head and `bytes` over a raw connection, and leaves it open. */
const startUpload = async (server: StartedServer, bytes: Buffer, declared = bytes.length) => {
  const connection = await rawConnection(server);
  connection.socket.write(uploadHead(server.key, { contentLength: declared }));
  if (bytes.length > 0) connection.socket.write(bytes);
  return connection;
};

describe('upload timers', () => {
  test('the server sets no bound on receiving a whole request', async () => {
    const original = http.createServer;
    let captured: http.Server | undefined;
    http.createServer = ((...args: Parameters<typeof http.createServer>) => {
      captured = original(...args);
      return captured;
    }) as typeof http.createServer;
    syncBuiltinESMExports();
    try {
      await withStarted('lifecycle-request-timeout', async () => {
        assert.ok(captured !== undefined, 'serve did not create its server through node:http');
        assert.equal(captured.requestTimeout, 0);
        assert.equal(captured.headersTimeout, 10_000);
        assert.equal(captured.timeout, 60_000);
        assert.equal(captured.keepAliveTimeout, 5_000);
      });
    } finally {
      http.createServer = original;
      syncBuiltinESMExports();
    }
  });

  test('a slow upload outlives many socket-timer periods while bytes keep arriving', () =>
    withStarted(
      'lifecycle-slow-upload',
      async (server) => {
        const chunks = 15;
        const connection = await startUpload(server, Buffer.alloc(0), chunks);
        for (let sent = 0; sent < chunks; sent += 1) {
          await sleep(100);
          connection.socket.write(Buffer.from([sent]));
        }
        await connection.sees(/"upload"/u);
        assert.equal(statusIn(connection.received()), 201);
        connection.socket.destroy();
      },
      { serve: { socketTimeoutMs: 300 } },
    ));

  test('a fully received upload whose storage completion is delayed is not cancelled and answers 201', () => {
    const recorded = { events: [] as string[] };
    return withStarted(
      'lifecycle-delayed-finish',
      async (server) => {
        const connection = await startUpload(server, Buffer.from('payload'));
        await connection.sees(/"upload"/u);
        assert.equal(statusIn(connection.received()), 201);
        assert.deepEqual(recorded.events, ['stored', 'finished']);
        connection.socket.destroy();
        await server.close();
        assert.equal(uploadRows(server.temp.file), 1);
        assert.equal(filesOnDisk(server.temp.file).length, 1);
      },
      { storage: delayedDisk((signal) => waitOrAbort(400, signal), recorded) },
    );
  });

  test('finalization beyond the socket timer but within the window answers 201', () =>
    withStarted(
      'lifecycle-finalize-within',
      async (server) => {
        const connection = await startUpload(server, Buffer.from('payload'));
        await connection.sees(/"upload"/u);
        assert.equal(statusIn(connection.received()), 201);
        connection.socket.destroy();
      },
      {
        serve: { socketTimeoutMs: 200, finalizeWindowMs: 5_000 },
        storage: delayedDisk((signal) => waitOrAbort(800, signal)),
      },
    ));

  test('finalization beyond the window aborts, cleans up and answers file_storage_unavailable', () => {
    const recorded = { events: [] as string[] };
    return withStarted(
      'lifecycle-finalize-expired',
      async (server) => {
        const connection = await startUpload(server, Buffer.from('payload'));
        await connection.sees(/\}$/u);
        assert.equal(statusIn(connection.received()), 503);
        assert.match(connection.received(), /"code":"file_storage_unavailable"/u);
        assert.match(connection.received(), /Nothing was saved; try again\./u);
        assert.deepEqual(recorded.events, ['stored', 'cleaned']);
        connection.socket.destroy();
        await server.close();
        assert.equal(uploadRows(server.temp.file), 0);
        assert.deepEqual(filesOnDisk(server.temp.file), []);
      },
      {
        serve: { finalizeWindowMs: 300 },
        storage: delayedDisk((signal) => waitOrAbort(60_000, signal), recorded),
      },
    );
  });
});

describe('upload cancellation', () => {
  test('a disconnect after the whole body, before the answer, aborts with no row and no file', () => {
    const recorded = { events: [] as string[] };
    return withStarted(
      'lifecycle-disconnect-finalizing',
      async (server) => {
        const connection = await startUpload(server, Buffer.from('payload'));
        await eventually(() => recorded.events.includes('stored'));
        connection.socket.destroy();
        await eventually(() => recorded.events.includes('cleaned'));
        await server.close();
        assert.equal(uploadRows(server.temp.file), 0);
        assert.deepEqual(filesOnDisk(server.temp.file), []);
      },
      { storage: delayedDisk((signal) => waitOrAbort(60_000, signal), recorded) },
    );
  });

  test('a disconnect mid-body leaves no row and no file', () =>
    withStarted('lifecycle-disconnect-midbody', async (server) => {
      const connection = await startUpload(server, Buffer.alloc(100, 1), 10_000);
      await eventually(() => filesOnDisk(server.temp.file).length === 1);
      connection.socket.destroy();
      await eventually(() => filesOnDisk(server.temp.file).length === 0);
      await server.close();
      assert.equal(uploadRows(server.temp.file), 0);
    }));

  test('a forced shutdown during an upload aborts it, awaits its cleanup, then releases storage', () => {
    const recorded = { events: [] as string[] };
    return withStarted(
      'lifecycle-shutdown-upload',
      async (server) => {
        const connection = await startUpload(server, Buffer.from('payload'));
        await eventually(() => recorded.events.includes('stored'));
        await server.close();
        assert.deepEqual(recorded.events, ['stored', 'cleaned', 'released']);
        await connection.closed;
        assert.equal(uploadRows(server.temp.file), 0);
        assert.deepEqual(filesOnDisk(server.temp.file), []);
      },
      {
        serve: { drainMs: 100 },
        storage: delayedDisk((signal) => waitOrAbort(60_000, signal), recorded),
      },
    );
  });
});

describe('download cancellation', () => {
  /** A source that sends `sent` bytes, then stalls until destroyed, recording that it was. */
  const stalling = (events: string[], sent: number) => (): Readable => {
    let pushed = false;
    return new Readable({
      read() {
        if (!pushed && sent > 0) {
          pushed = true;
          this.push(Buffer.alloc(sent, 1));
        }
      },
      destroy(error, callback) {
        events.push('source-destroyed');
        callback(error);
      },
    });
  };

  /** Stores `size` bytes as a file in `/work` and returns its node id. */
  const storeFile = async (server: StartedServer, size: number): Promise<number> => {
    const uploaded = await upload(server, 'data.bin', Buffer.alloc(size, 2));
    assert.equal(uploaded.status, 201);
    const created = await call(server, '/api/nodes/create', {
      body: JSON.stringify({
        type: 'resource',
        kind: 'file',
        parent: { path: '/work' },
        upload: (uploaded.json as { upload: { id: number } }).upload.id,
      }),
    });
    assert.equal(created.status, 201, created.text);
    return (created.json as { entity: { id: number } }).entity.id;
  };

  const startDownload = async (server: StartedServer, id: number) => {
    const connection = await rawConnection(server);
    const body = JSON.stringify({ target: { id } });
    connection.socket.write(
      `POST /api/files/get HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${server.key}\r\n` +
        `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
    );
    return connection;
  };

  test('a disconnect mid-download cancels the source', () => {
    const events: string[] = [];
    return withStarted(
      'lifecycle-download-disconnect',
      async (server) => {
        const id = await storeFile(server, 1_000);
        const connection = await startDownload(server, id);
        await connection.sees(/\r\n\r\n.{10}/su);
        assert.equal(statusIn(connection.received()), 200);
        connection.socket.destroy();
        await eventually(() => events.includes('source-destroyed'));
        assert.equal(
          server.logger.lines.filter((line) => line.event === 'request.stream_failed').length,
          0,
        );
      },
      { storage: () => memoryStorage({ source: stalling(events, 10), events }).layer },
    );
  });

  test('a stalled empty download is settled by a client disconnect, with no header sent', () => {
    const events: string[] = [];
    return withStarted(
      'lifecycle-empty-disconnect',
      async (server) => {
        const id = await storeFile(server, 0);
        const connection = await startDownload(server, id);
        await sleep(100);
        assert.equal(connection.received(), '');
        connection.socket.destroy();
        await eventually(() => events.includes('source-destroyed'));
      },
      { storage: () => memoryStorage({ source: stalling(events, 0), events }).layer },
    );
  });

  test('a stalled empty download is settled by a forced shutdown before storage is released', () => {
    const events: string[] = [];
    return withStarted(
      'lifecycle-empty-shutdown',
      async (server) => {
        const id = await storeFile(server, 0);
        const connection = await startDownload(server, id);
        await sleep(100);
        await server.close();
        assert.deepEqual(events, ['source-destroyed', 'released']);
        await connection.closed;
        assert.equal(connection.received(), '');
      },
      {
        serve: { drainMs: 100 },
        storage: () => memoryStorage({ source: stalling(events, 0), events }).layer,
      },
    );
  });
});

describe('pipelined transfers', () => {
  test('pipelined uploads keep the socket timer off until the last one finalizes', () => {
    const delays = [160, 900];
    let attempt = 0;
    return withStarted(
      'lifecycle-pipelined-uploads',
      async (server) => {
        const connection = await rawConnection(server);
        connection.socket.write(
          uploadHead(server.key, { contentLength: 3, fileName: 'a.bin' }) +
            'abc' +
            uploadHead(server.key, { contentLength: 3, fileName: 'b.bin' }) +
            'def',
        );
        await connection.sees(/"sizeBytes":3\}\}.*"sizeBytes":3\}\}/su);
        assert.equal(connection.received().match(/HTTP\/1\.1 201 /gu)?.length, 2);
        connection.socket.destroy();
        await server.close();
        assert.equal(uploadRows(server.temp.file), 2);
      },
      {
        serve: { socketTimeoutMs: 250, finalizeWindowMs: 1_500 },
        storage: delayedDisk((signal) => waitOrAbort(delays[attempt++] ?? 0, signal)),
      },
    );
  });

  test('a refusal whose body Node drains afterwards leaves the keep-alive timer alone', () =>
    withStarted(
      'lifecycle-refusal-keepalive',
      async (server) => {
        const connection = await rawConnection(server);
        // The whole body arrives, unread, before storage refuses: the refusal keeps the connection,
        // and Node drains the body after the answer.
        connection.socket.write(uploadHead(server.key, { contentLength: 3 }) + 'abc');
        await connection.sees(/\}$/u);
        const answeredAt = Date.now();
        assert.equal(statusIn(connection.received()), 503);
        assert.doesNotMatch(connection.received(), /Connection: close/iu);
        // Node's keep-alive timer (300 ms plus its 1 s buffer), not the 3 s inactivity timer.
        const idleFor = (await connection.closed) - answeredAt;
        assert.ok(idleFor < 2_200, `the idle connection stayed open ${idleFor} ms`);
      },
      {
        serve: { keepAliveTimeoutMs: 300, socketTimeoutMs: 3_000 },
        storage: () => memoryStorage({ refuseAfterMs: 100 }).layer,
      },
    ));

  test('a failed row insert is internal_error even when its cleanup outlasts the finalize window', () => {
    const events: string[] = [];
    return withStarted(
      'lifecycle-insert-slow-cleanup',
      async (server) => {
        const connection = await startUpload(server, Buffer.from('abc'));
        await connection.sees(/\}$/u);
        assert.equal(statusIn(connection.received()), 500);
        assert.match(connection.received(), /"code":"internal_error"/u);
        assert.deepEqual(events, ['removed']);
        const failed = server.logger.lines.filter((line) => line.event === 'request.failed');
        assert.equal(failed.length, 1);
        assert.equal(failed[0]?.fields.code, 'internal_error');
        assert.equal(failed[0]?.fields.stage, 'files.upload');
        connection.socket.destroy();
      },
      {
        seed: (file) => {
          const connection = openMigrated(file);
          try {
            connection.db.exec(
              `CREATE TRIGGER refuse_files BEFORE INSERT ON files BEGIN SELECT RAISE(ABORT, 'refused'); END`,
            );
          } finally {
            connection.close();
          }
        },
        serve: { finalizeWindowMs: 200 },
        storage: () => memoryStorage({ removeDelayMs: 600, events }).layer,
      },
    );
  });

  /** Stores `size` bytes as a file in `/work` and returns its node id. */
  const fileOf = async (server: StartedServer, size: number): Promise<number> => {
    const uploaded = await upload(server, `data-${size}.bin`, Buffer.alloc(size, 2));
    assert.equal(uploaded.status, 201);
    const created = await call(server, '/api/nodes/create', {
      body: JSON.stringify({
        type: 'resource',
        kind: 'file',
        parent: { path: '/work' },
        upload: (uploaded.json as { upload: { id: number } }).upload.id,
      }),
    });
    assert.equal(created.status, 201, created.text);
    return (created.json as { entity: { id: number } }).entity.id;
  };

  const downloadRequest = (key: string, id: number): string => {
    const body = JSON.stringify({ target: { id } });
    return (
      `POST /api/files/get HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${key}\r\n` +
      `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
    );
  };

  test('a queued download whose source fails closes the connection once it is sent', () =>
    withStarted(
      'lifecycle-queued-download-failure',
      async (server) => {
        const slow = await fileOf(server, 1_000);
        const failing = await fileOf(server, 10);
        const connection = await rawConnection(server);
        const sentAt = Date.now();
        connection.socket.write(
          downloadRequest(server.key, slow) + downloadRequest(server.key, failing),
        );
        const closedFor = (await connection.closed) - sentAt;
        assert.ok(closedFor < 2_000, `the connection stayed open ${closedFor} ms`);
        // The first exchange is complete; the second is never a complete response.
        const text = connection.received();
        const first = text.indexOf('\r\n\r\n') + 4;
        assert.equal(statusIn(text), 200);
        const rest = text.slice(first + 1_000);
        assert.ok(
          !/Content-Length: 10\r\n[\s\S]*\r\n\r\n[\s\S]{10}/u.test(rest),
          'the second response was complete',
        );
        await eventually(() =>
          server.logger.lines.some((line) => line.event === 'request.stream_failed'),
        );
      },
      {
        serve: { socketTimeoutMs: 3_000 },
        storage: () =>
          memoryStorage({
            source: (bytes) => {
              let sent = false;
              return new Readable({
                read() {
                  if (bytes.length === 10) {
                    this.destroy(new Error('the disk went away'));
                    return;
                  }
                  if (sent) return;
                  sent = true;
                  setTimeout(() => {
                    this.push(bytes);
                    this.push(null);
                  }, 300);
                },
              });
            },
          }).layer,
      },
    ));

  test('a disconnect cancels a queued download too', () => {
    const events: string[] = [];
    return withStarted(
      'lifecycle-queued-download-disconnect',
      async (server) => {
        const first = await fileOf(server, 100);
        const second = await fileOf(server, 50);
        const connection = await rawConnection(server);
        connection.socket.write(
          downloadRequest(server.key, first) + downloadRequest(server.key, second),
        );
        await sleep(150);
        connection.socket.destroy();
        // The queued download runs only once it owns the socket, so it never opens a source; the
        // one that was streaming is cancelled.
        await eventually(() => events.includes('source-destroyed'));
        await server.close();
        assert.deepEqual(events, ['source-opened', 'source-destroyed', 'released']);
      },
      {
        storage: () =>
          memoryStorage({
            events,
            source: () => {
              events.push('source-opened');
              return new Readable({
                read() {},
                destroy(error, callback) {
                  events.push('source-destroyed');
                  callback(error);
                },
              });
            },
          }).layer,
      },
    );
  });
});

describe('shared connections', () => {
  test('an upload still receiving behind a finalizing one keeps its inactivity timeout', () => {
    const recorded = { events: [] as string[] };
    return withStarted(
      'lifecycle-receiving-behind-finalizing',
      async (server) => {
        const connection = await rawConnection(server);
        connection.socket.write(
          uploadHead(server.key, { contentLength: 3, fileName: 'a.bin' }) +
            'abc' +
            uploadHead(server.key, { contentLength: 100, fileName: 'b.bin' }) +
            'def',
        );
        const stalledAt = Date.now();
        const closedFor = (await connection.closed) - stalledAt;
        // Cut by the 250 ms inactivity timer, long before the first upload's 2 s finalization.
        assert.ok(closedFor < 1_000, `the stalled upload held the connection ${closedFor} ms`);
        assert.ok(!recorded.events.includes('finished'));
      },
      {
        serve: { socketTimeoutMs: 250, finalizeWindowMs: 5_000 },
        storage: delayedDisk((signal) => waitOrAbort(2_000, signal), recorded),
      },
    );
  });

  test('a forced shutdown waits for every download source to finish closing before releasing storage', () => {
    const events: string[] = [];
    return withStarted(
      'lifecycle-async-source-cleanup',
      async (server) => {
        const ids: number[] = [];
        for (const size of [100, 50]) {
          const uploaded = await upload(server, `f-${size}.bin`, Buffer.alloc(size, 3));
          const created = await call(server, '/api/nodes/create', {
            body: JSON.stringify({
              type: 'resource',
              kind: 'file',
              parent: { path: '/work' },
              upload: (uploaded.json as { upload: { id: number } }).upload.id,
            }),
          });
          ids.push((created.json as { entity: { id: number } }).entity.id);
        }
        const connection = await rawConnection(server);
        connection.socket.write(
          ids
            .map((id) => {
              const body = JSON.stringify({ target: { id } });
              return (
                `POST /api/files/get HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${server.key}\r\n` +
                `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
              );
            })
            .join(''),
        );
        await eventually(() => events.includes('opened'));
        await sleep(100);
        await server.close();
        const opened = events.filter((event) => event === 'opened').length;
        const closed = events.filter((event) => event === 'closed').length;
        assert.ok(opened >= 1);
        assert.equal(closed, opened, JSON.stringify(events));
        assert.equal(events.at(-1), 'released', JSON.stringify(events));
      },
      {
        serve: { drainMs: 100 },
        storage: () =>
          memoryStorage({
            events,
            source: () => {
              events.push('opened');
              return new Readable({
                read() {},
                destroy(error, callback) {
                  // Closing takes a while, as a disk handle or an S3 request does.
                  setTimeout(() => {
                    events.push('closed');
                    callback(error);
                  }, 150);
                },
              });
            },
          }).layer,
      },
    );
  });
});

describe('shared connections, owner first', () => {
  const downloadOf = (key: string, id: number): string => {
    const body = JSON.stringify({ target: { id } });
    return (
      `POST /api/files/get HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${key}\r\n` +
      `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
    );
  };

  const fileIn = async (server: StartedServer, size: number): Promise<number> => {
    const uploaded = await upload(server, `owner-${size}.bin`, Buffer.alloc(size, 4));
    assert.equal(uploaded.status, 201);
    const created = await call(server, '/api/nodes/create', {
      body: JSON.stringify({
        type: 'resource',
        kind: 'file',
        parent: { path: '/work' },
        upload: (uploaded.json as { upload: { id: number } }).upload.id,
      }),
    });
    assert.equal(created.status, 201, created.text);
    return (created.json as { entity: { id: number } }).entity.id;
  };

  test('an upload finalizing behind a stalled download does not keep the connection open', () =>
    withStarted(
      'lifecycle-finalizing-behind-download',
      async (server) => {
        const id = await fileIn(server, 100);
        const connection = await rawConnection(server);
        const sentAt = Date.now();
        connection.socket.write(
          downloadOf(server.key, id) + uploadHead(server.key, { contentLength: 3 }) + 'abc',
        );
        // The stalled download owns the socket; the upload behind it finalizes for 600 ms. The
        // 200 ms inactivity timer is the download's, and the queued upload does not suspend it.
        const closedFor = (await connection.closed) - sentAt;
        assert.ok(closedFor < 1_500, `the stalled download held the connection ${closedFor} ms`);
      },
      {
        serve: { socketTimeoutMs: 200 },
        storage: () =>
          memoryStorage({
            finishDelayMs: 600,
            source: (bytes) => {
              let pushed = false;
              return new Readable({
                read() {
                  if (pushed) return;
                  pushed = true;
                  this.push(bytes.subarray(0, 10));
                },
              });
            },
          }).layer,
      },
    ));

  test('a source that fails while closing before streaming settles the transfer without an uncaught error', () => {
    const events: string[] = [];
    return withStarted(
      'lifecycle-close-failure',
      async (server) => {
        const id = await fileIn(server, 20);
        const connection = await rawConnection(server);
        connection.socket.write(downloadOf(server.key, id));
        await sleep(50);
        // Gone before the store answers: the host closes the source it is handed.
        connection.socket.destroy();
        await eventually(() => events.includes('close-failed'));
        await server.close();
        assert.deepEqual(events, ['opened', 'close-failed', 'released']);
      },
      {
        storage: () =>
          memoryStorage({
            events,
            openDelayMs: 200,
            source: () => {
              events.push('opened');
              return new Readable({
                read() {},
                destroy(cause, callback) {
                  setTimeout(() => {
                    events.push('close-failed');
                    callback(cause ?? new Error('the handle could not be closed'));
                  }, 50);
                },
              });
            },
          }).layer,
      },
    );
  });
});
