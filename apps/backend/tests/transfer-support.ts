import { mkdir } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import { Readable } from 'node:stream';

import { FILE_ROUTES, encodeContentDisposition } from '@raphael/contracts/nodes';
import { Effect, Exit, Layer, Scope } from 'effect';

import { ApiCredential } from '../src/infrastructure/config/credential.ts';
import { diskStorage } from '../src/infrastructure/file-storage/disk.ts';
import {
  FileStorage,
  StorageFailure,
  filesDirectoryFor,
  type FileStorageService,
} from '../src/infrastructure/file-storage/index.ts';
import { recordingLogger } from '../src/infrastructure/http/log.ts';
import { serve, type ServeConfiguration } from '../src/server.ts';
import { testKey, testOptions, type TestServer } from './server-support.ts';
import { tempDatabase } from './support.ts';

/**
 * Support for the transfer tests: a server whose scope the test closes itself (for forced shutdown),
 * storage doubles that wrap a real store, and a raw-socket client that decides exactly which bytes go
 * out and observes when the connection closes.
 */

export interface StartedServer extends TestServer {
  /** Closes the server's scope: drain, force-close connections, await transfers, release storage. */
  readonly close: () => Promise<void>;
}

export interface StartOptions {
  readonly serve?: Pick<
    ServeConfiguration,
    'drainMs' | 'finalizeWindowMs' | 'socketTimeoutMs' | 'keepAliveTimeoutMs'
  >;
  /** Prepares the database file before the server opens it, which holds it exclusively. */
  readonly seed?: (databasePath: string) => void;
  /** The file store, built from the database path; the real disk store when absent. */
  readonly storage?: (databasePath: string) => Layer.Layer<FileStorage, Error>;
}

/** Runs `body` against a started server, and always releases it and its directory afterwards. */
export const withStarted = async <T>(
  tag: string,
  body: (server: StartedServer) => Promise<T>,
  options: StartOptions = {},
): Promise<T> => {
  const temp = tempDatabase(tag);
  options.seed?.(temp.file);
  const key = testKey();
  const logger = recordingLogger();
  const scope = Effect.runSync(Scope.make());
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= Effect.runPromise(Scope.close(scope, Exit.void));
    return closing;
  };
  try {
    const backendOptions = testOptions(temp.file);
    const running = await Effect.runPromise(
      Scope.extend(
        serve({
          options: backendOptions,
          credential: ApiCredential.fromKey(key),
          release: '0.0.0-test',
          logger,
          ...options.serve,
          ...(options.storage === undefined ? {} : { storageLayer: options.storage(temp.file) }),
        }),
        scope,
      ),
    );
    return await body({ ...running, key, temp, logger, options: backendOptions, close });
  } finally {
    await close();
    temp.cleanup();
  }
};

/** Resolves after `ms`, or rejects as soon as `signal` aborts. */
export const waitOrAbort = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

export interface Recorded {
  readonly events: string[];
}

/**
 * The disk store, with storage completion delayed: after the bytes are on disk, `finish(signal)`
 * runs as a provider's slow finalization would. If it rejects, the put cleans up after itself as a
 * real store does (the object is removed) and fails, `aborted` when the signal aborted.
 */
export const delayedDisk =
  (
    finish: (signal: AbortSignal) => Promise<void>,
    recorded: Recorded = { events: [] },
  ): ((databasePath: string) => Layer.Layer<FileStorage, Error>) =>
  (databasePath) => {
    const root = filesDirectoryFor(databasePath);
    const disk = diskStorage(root);
    const service: FileStorageService = {
      ...disk,
      put: (key, body, sizeBytes, signal) =>
        disk.put(key, body, sizeBytes, signal).pipe(
          Effect.tap(() => Effect.sync(() => recorded.events.push('stored'))),
          Effect.zipRight(
            Effect.tryPromise({
              try: () => finish(signal),
              catch: () =>
                new StorageFailure({
                  operation: 'put',
                  source: signal.aborted ? 'aborted' : 'store',
                  detail: 'finalization did not complete',
                }),
            }).pipe(
              Effect.tapError(() =>
                Effect.ignore(disk.remove(key)).pipe(
                  Effect.zipRight(Effect.sync(() => recorded.events.push('cleaned'))),
                ),
              ),
            ),
          ),
          Effect.tap(() => Effect.sync(() => recorded.events.push('finished'))),
        ),
    };
    return Layer.scoped(
      FileStorage,
      Effect.acquireRelease(
        Effect.promise(() => mkdir(root, { recursive: true, mode: 0o700 })).pipe(
          Effect.as(service),
        ),
        () => Effect.sync(() => recorded.events.push('released')),
      ),
    );
  };

/**
 * An in-memory store. `put` reads its body with its own listeners and never destroys it; it fails as
 * the store after `failAfter` bytes when set. `open` serves `source(bytes)` when set, so a test
 * decides how the stored bytes come back.
 */
export const memoryStorage = (
  options: {
    readonly failAfter?: number;
    readonly source?: (bytes: Buffer) => Readable;
    readonly events?: string[];
    /** When set, `put` reads nothing and fails as the store after this long. */
    readonly refuseAfterMs?: number;
    /** How long each `remove` takes. */
    readonly removeDelayMs?: number;
    /** How long a `put` takes to finish after its body arrived; an abort cuts it short. */
    readonly finishDelayMs?: number;
    /** How long an `open` takes; it ignores the signal, like a store answering as the abort arrives. */
    readonly openDelayMs?: number;
  } = {},
): {
  readonly layer: Layer.Layer<FileStorage, Error>;
  readonly service: FileStorageService;
  readonly objects: Map<string, Buffer>;
} => {
  const objects = new Map<string, Buffer>();
  const read = (body: Readable, sizeBytes: number, signal: AbortSignal): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let received = 0;
      const done = (outcome: Buffer | StorageFailure): void => {
        body.removeListener('data', onData);
        body.removeListener('end', onEnd);
        body.removeListener('error', onError);
        signal.removeEventListener('abort', onAbort);
        body.pause();
        body.on('error', () => {});
        if (outcome instanceof StorageFailure) reject(outcome);
        else resolve(outcome);
      };
      const fail = (source: 'body' | 'store' | 'aborted'): StorageFailure =>
        new StorageFailure({ operation: 'put', source, detail: `the memory store saw ${source}` });
      const onData = (chunk: Buffer): void => {
        chunks.push(chunk);
        received += chunk.length;
        if (options.failAfter !== undefined && received >= options.failAfter) done(fail('store'));
        else if (received > sizeBytes) done(fail('body'));
      };
      const onEnd = (): void => done(received === sizeBytes ? Buffer.concat(chunks) : fail('body'));
      const onError = (): void => done(fail('body'));
      const onAbort = (): void => done(fail('aborted'));
      body.on('data', onData);
      body.once('end', onEnd);
      body.once('error', onError);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  const service: FileStorageService = {
    put: (key, body, sizeBytes, signal) =>
      options.refuseAfterMs !== undefined
        ? Effect.sleep(options.refuseAfterMs).pipe(
            Effect.zipRight(
              Effect.fail(
                new StorageFailure({
                  operation: 'put',
                  source: 'store',
                  detail: 'the memory store refused',
                }),
              ),
            ),
          )
        : Effect.tryPromise({
            try: async () => {
              const bytes = await read(body, sizeBytes, signal);
              if (options.finishDelayMs !== undefined) {
                await waitOrAbort(options.finishDelayMs, signal).catch(() => {
                  throw new StorageFailure({
                    operation: 'put',
                    source: 'aborted',
                    detail: 'the memory store was aborted while finishing',
                  });
                });
              }
              return bytes;
            },
            catch: (cause) => cause as StorageFailure,
          }).pipe(Effect.map((bytes) => void objects.set(key, bytes))),
    open: (key) =>
      Effect.promise(
        () => new Promise<void>((resolve) => setTimeout(resolve, options.openDelayMs ?? 0)),
      ).pipe(
        Effect.map(() => {
          const bytes = objects.get(key) ?? Buffer.alloc(0);
          return options.source === undefined ? Readable.from([bytes]) : options.source(bytes);
        }),
      ),
    remove: (key) =>
      Effect.promise(
        () => new Promise<void>((resolve) => setTimeout(resolve, options.removeDelayMs ?? 0)),
      ).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            objects.delete(key);
            options.events?.push('removed');
          }),
        ),
      ),
  };
  const layer = Layer.scoped(
    FileStorage,
    Effect.acquireRelease(Effect.succeed(service), () =>
      Effect.sync(() => options.events?.push('released')),
    ),
  );
  return { layer, service, objects };
};

/** A raw connection: the test writes bytes by hand and reads everything the server sent. */
export interface RawConnection {
  readonly socket: Socket;
  readonly received: () => string;
  /** Resolves with the time the connection closed. */
  readonly closed: Promise<number>;
  /** Resolves once `pattern` appears in what was received. */
  readonly sees: (pattern: RegExp) => Promise<void>;
}

export const rawConnection = async (
  server: Pick<TestServer, 'host' | 'port'>,
): Promise<RawConnection> => {
  const socket = connect(server.port, server.host);
  await new Promise((ready) => socket.once('connect', ready));
  let text = '';
  const waiters: { pattern: RegExp; resolve: () => void }[] = [];
  socket.on('data', (chunk) => {
    text += chunk.toString('latin1');
    for (const waiter of [...waiters]) {
      if (waiter.pattern.test(text)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    }
  });
  socket.on('error', () => {});
  const closed = new Promise<number>((resolve) => socket.once('close', () => resolve(Date.now())));
  return {
    socket,
    received: () => text,
    closed,
    sees: (pattern) =>
      pattern.test(text)
        ? Promise.resolve()
        : new Promise((resolve) => waiters.push({ pattern, resolve })),
  };
};

/** The request head of an upload, as raw text. `extra` lines are added verbatim. */
export const uploadHead = (
  key: string,
  options: {
    readonly fileName?: string;
    readonly contentLength?: number | string;
    readonly extra?: readonly string[];
  } = {},
): string =>
  [
    `POST ${FILE_ROUTES.upload.path} HTTP/1.1`,
    'Host: x',
    `Authorization: Bearer ${key}`,
    'Content-Type: application/octet-stream',
    `Content-Disposition: ${encodeContentDisposition(options.fileName ?? 'upload.bin')}`,
    ...(options.contentLength === undefined ? [] : [`Content-Length: ${options.contentLength}`]),
    ...(options.extra ?? []),
    '',
    '',
  ].join('\r\n');

/** The status line's code of the first response in `text`, or undefined. */
export const statusIn = (text: string): number | undefined => {
  const match = /^HTTP\/1\.1 (\d{3}) /u.exec(text);
  return match === null ? undefined : Number(match[1]);
};

export const eventually = async (holds: () => boolean, withinMs = 2_000): Promise<void> => {
  const deadline = Date.now() + withinMs;
  while (!holds()) {
    if (Date.now() > deadline) throw new Error('the condition did not hold in time');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
