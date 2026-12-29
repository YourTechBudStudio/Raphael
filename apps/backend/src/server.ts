import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  Cause,
  Context,
  Either,
  ExecutionStrategy,
  Effect,
  Layer,
  Option,
  Runtime,
  Scope,
} from 'effect';

import {
  ConfigurationError,
  validateOptions,
  type ApiCredential,
  type BackendOptions,
  type S3Credentials,
} from './infrastructure/config/index.ts';
import {
  DatabaseUnavailableError,
  Db,
  ForeignDatabaseError,
  MigrationFailedError,
  MigrationHistoryError,
  layer as databaseLayer,
} from './infrastructure/database/index.ts';
import { FileStorage, layer as fileStorageLayer } from './infrastructure/file-storage/index.ts';
import { buildApp, socketTimedOut } from './infrastructure/http/app.ts';
import { consoleLogger, type Logger } from './infrastructure/http/log.ts';
import type { OperationRoute } from './infrastructure/http/operation.ts';
import { connectionRoutes } from './modules/connection/index.ts';
import {
  runCollection,
  type CollectionReport,
  type DeferredRow,
} from './modules/nodes/collection.ts';
import type { NodeError } from './modules/nodes/errors.ts';
import { PhotoPreview, photoPreviewLayer } from './modules/nodes/preview-service.ts';
import { nodeRoutes } from './modules/nodes/routes.ts';

/**
 * One scoped resource. The port is bound first, so a port that cannot be used leaves nothing behind -
 * no database file created in a directory the operator did not mean. Storage is opened next - the
 * database, then the file store - and until both are ready every request is refused as
 * `storage_busy`, which tells a client to try again. Collection is forked last. On release the
 * listener drains first, then collection is interrupted, then the file store and the database close,
 * after every in-flight operation has finished. No signal handler is registered here; the process
 * entry point owns that.
 */

export interface RunningServer {
  readonly host: string;
  /** The port actually bound. With `port: 0` this is the one the operating system chose. */
  readonly port: number;
  readonly databasePath: string;
}

/**
 * Why a server did not start, by stage, with the system's error code where there is one. Wording is
 * the caller's: the CLI knows which flag or file key the operator would change.
 */
export class StartupFailure extends Error {
  /** `storage` is the file store: for disk, creating its directory beside the database. */
  readonly stage: 'listen' | 'database' | 'storage';
  /**
   * The system error code (`EADDRINUSE`, `EACCES`, ...), or `database_in_use`, `migration_history`
   * `foreign_database` (another application's database, left unchanged) or `migration_failed` (a
   * migration's SQL failed against the database's schema, and was rolled back);
   * undefined when nothing more specific is known.
   */
  readonly code: string | undefined;
  readonly host: string;
  readonly port: number;
  readonly databasePath: string;
  constructor(
    stage: 'listen' | 'database' | 'storage',
    fields: {
      readonly code: string | undefined;
      readonly host: string;
      readonly port: number;
      readonly databasePath: string;
      readonly cause: unknown;
    },
  ) {
    super(`The server could not start (${stage}).`, { cause: fields.cause });
    this.name = 'StartupFailure';
    this.stage = stage;
    this.code = fields.code;
    this.host = fields.host;
    this.port = fields.port;
    this.databasePath = fields.databasePath;
  }
}

export interface ServeConfiguration {
  readonly options: BackendOptions;
  readonly credential: ApiCredential;
  /** Required exactly when `options.storage.backend` is `s3`. */
  readonly storageCredentials?: S3Credentials;
  /** The release this server reports to clients that verify. The caller knows it; a library does not. */
  readonly release: string;
  readonly logger?: Logger;
  /** How long shutdown waits for open connections before closing them. Tests shorten it. */
  readonly drainMs?: number;
  /** How long an upload may finalize after its body arrived. Tests shorten it. */
  readonly finalizeWindowMs?: number;
  /** @internal Tests only: interim `102 Processing` heartbeat interval during upload finalization. */
  readonly heartbeatIntervalMs?: number;
  /** @internal Tests only: the socket inactivity timeout, 60 s by default. */
  readonly socketTimeoutMs?: number;
  /** @internal Tests only: the idle keep-alive timeout, 5 s by default. */
  readonly keepAliveTimeoutMs?: number;
  /** Override the migration assets beside this module. Tests and the packaged CLI use this. */
  readonly migrationsFolder?: string;
  /**
   * @internal Tests only: replaces how the file store is built. It is still merged after the
   * database, in the same position, so a test double observes the real acquisition and release order.
   */
  readonly storageLayer?: Layer.Layer<FileStorage, Error>;
  /** @internal Tests only: override the per-image preview decode timeout. */
  readonly previewDecodeTimeoutMs?: number;
  /** @internal Tests only: override the preview worker idle termination timeout. */
  readonly previewIdleTimeoutMs?: number;
  /** @internal Tests only: override the maximum input byte size for preview generation. */
  readonly previewMaxInputBytes?: number;
  /** @internal Tests only: override the maximum pixel count for preview generation. */
  readonly previewMaxPixels?: number;
  /** @internal Tests only: override the preview worker module URL. */
  readonly previewWorkerUrl?: URL;
}

const routesFor = (release: string): readonly OperationRoute[] => [
  ...nodeRoutes,
  ...connectionRoutes(release),
];

const errorCode = (cause: unknown): string | undefined => {
  const code = (cause as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
};

const listen = (server: Server, host: string, port: number): Promise<AddressInfo> =>
  new Promise((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.removeListener('error', onError);
      resolve(server.address() as AddressInfo);
    });
  });

/** The operator's log line for a failed pass. Never a cause: it can carry SQL and bound values. */
const failedPassFields = (cause: Cause.Cause<NodeError>): Record<string, string> => {
  const failure = Cause.failureOption(cause);
  if (Option.isNone(failure)) return { detail: 'the collection pass failed unexpectedly' };
  const error = failure.value as {
    readonly _tag: string;
    readonly operation?: unknown;
    readonly detail?: unknown;
  };
  return {
    error: error._tag,
    ...(typeof error.operation === 'string' ? { operation: error.operation } : {}),
    ...(typeof error.detail === 'string' ? { detail: error.detail } : {}),
  };
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });

/** The caller keeps the enclosing scope open for as long as the server should run. */
export const serve = (
  configuration: ServeConfiguration,
): Effect.Effect<RunningServer, Error, Scope.Scope> =>
  Effect.gen(function* () {
    const options = yield* Effect.try({
      try: () => validateOptions(configuration.options),
      catch: (cause) => cause as Error,
    });
    const { credential, storageCredentials } = configuration;
    if (options.storage.backend === 's3' && storageCredentials === undefined) {
      return yield* Effect.fail(
        new ConfigurationError(
          'config_invalid',
          'The supplied server options are not valid: storage.backend is s3, and no storage credentials were given.',
        ),
      );
    }
    const logger = configuration.logger ?? consoleLogger;
    const drainMs = configuration.drainMs ?? 10_000;
    const socketTimeoutMs = configuration.socketTimeoutMs ?? 60_000;
    const { host, port } = options.server;
    const { databasePath } = options.database;

    // Storage gets its own scope, forked before the listener's release is registered. Finalizers run
    // in reverse, so the listener drains first and storage closes after it, even though storage is
    // opened after the port is bound.
    const storageScope = yield* Scope.fork(yield* Effect.scope, ExecutionStrategy.sequential);

    let admission: 'starting' | 'open' | 'stopping' = 'starting';
    let runtime: Runtime.Runtime<Db | FileStorage | PhotoPreview> | undefined;
    const inFlight = new Set<Promise<unknown>>();

    const app = buildApp({
      routes: routesFor(configuration.release),
      credential,
      logger,
      admission: () => admission,
      ...(configuration.finalizeWindowMs === undefined
        ? {}
        : { finalizeWindowMs: configuration.finalizeWindowMs }),
      ...(configuration.heartbeatIntervalMs === undefined
        ? {}
        : { heartbeatIntervalMs: configuration.heartbeatIntervalMs }),
      runOperation: (effect) => {
        // Admission is checked first, so an operation never runs before storage exists.
        if (runtime === undefined) throw new Error('storage is not open');
        return Runtime.runPromiseExit(runtime)(effect);
      },
      track: (work) => {
        inFlight.add(work);
        return work.finally(() => inFlight.delete(work));
      },
    });

    const server = createServer(app);
    // No bound on receiving a whole request: an upload has no size limit (R6). A silent connection is
    // still bounded by the header and inactivity timers, and only a key holder gets past headers.
    server.headersTimeout = 10_000;
    server.requestTimeout = 0;
    server.keepAliveTimeout = configuration.keepAliveTimeoutMs ?? 5_000;
    server.timeout = socketTimeoutMs;
    // With a listener, Node leaves an inactive connection to it: the host keeps one only while an
    // upload on it is finalizing and nothing on it is still receiving.
    server.on('timeout', socketTimedOut);

    let started = false;
    const address = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () => listen(server, host, port),
        catch: (cause) =>
          new StartupFailure('listen', { code: errorCode(cause), host, port, databasePath, cause }),
      }),
      () =>
        Effect.promise(async () => {
          admission = 'stopping';
          // End the preview worker and wake waiting preview requests immediately so shutdown never
          // waits for an in-flight or queued decode during connection drain.
          if (runtime !== undefined) {
            Context.get(runtime.context, PhotoPreview).stop();
          }
          if (started) logger.log('info', 'server.stopping', { requests: inFlight.size });

          // `close` also closes idle keep-alive connections; busy ones get `drainMs` to finish.
          const closed = new Promise<void>((resolve) => server.close(() => resolve()));
          await Promise.race([closed, sleep(drainMs)]);
          server.closeAllConnections();
          await closed;

          // Storage is released only once every running operation has finished.
          await Promise.allSettled([...inFlight]);
          if (started) logger.log('info', 'server.stopped', {});
        }),
    );

    const startupFailure =
      (stage: 'database' | 'storage') =>
      (cause: Error): StartupFailure =>
        new StartupFailure(stage, {
          code:
            cause instanceof DatabaseUnavailableError
              ? 'database_in_use'
              : cause instanceof MigrationHistoryError
                ? 'migration_history'
                : cause instanceof ForeignDatabaseError
                  ? 'foreign_database'
                  : cause instanceof MigrationFailedError
                    ? 'migration_failed'
                    : errorCode(cause),
          host: address.address,
          port: address.port,
          databasePath,
          cause,
        });
    const database = databaseLayer({
      databasePath,
      ...(configuration.migrationsFolder === undefined
        ? {}
        : { migrationsFolder: configuration.migrationsFolder }),
    }).pipe(Layer.mapError(startupFailure('database')));
    const storage = (
      configuration.storageLayer ??
      fileStorageLayer(options.storage, databasePath, storageCredentials)
    ).pipe(Layer.mapError(startupFailure('storage')));

    const preview = photoPreviewLayer({
      logger,
      ...(configuration.previewDecodeTimeoutMs === undefined
        ? {}
        : { decodeTimeoutMs: configuration.previewDecodeTimeoutMs }),
      ...(configuration.previewIdleTimeoutMs === undefined
        ? {}
        : { idleTimeoutMs: configuration.previewIdleTimeoutMs }),
      ...(configuration.previewMaxInputBytes === undefined
        ? {}
        : { maxInputBytes: configuration.previewMaxInputBytes }),
      ...(configuration.previewMaxPixels === undefined
        ? {}
        : { maxPixels: configuration.previewMaxPixels }),
      ...(configuration.previewWorkerUrl === undefined
        ? {}
        : { workerUrl: configuration.previewWorkerUrl }),
    });

    // Acquired in order: database, then file store, then preview service. Release runs in reverse:
    // collection is interrupted first, then the preview service terminates its worker and joins
    // any active storage calls, then the file store closes, then the database closes.
    const opened = yield* Layer.toRuntime(
      Layer.provideMerge(preview, Layer.provideMerge(storage, database)),
    ).pipe(Scope.extend(storageScope));
    runtime = opened;

    // Forked last into the storage scope, so release interrupts it first. That interruption waits for
    // any running `remove`, so the file store and the database are never released under it.
    const onDeferred = (row: DeferredRow): Effect.Effect<void> =>
      Effect.sync(() =>
        logger.log('warn', 'collection.deferred', { id: row.id, stage: row.stage }),
      );
    const report = (
      outcome: Either.Either<CollectionReport, Cause.Cause<NodeError>>,
    ): Effect.Effect<void> =>
      Effect.sync(() =>
        Either.isRight(outcome)
          ? logger.log('info', 'collection.pass', { ...outcome.right })
          : logger.log('error', 'collection.failed', failedPassFields(outcome.left)),
      );
    yield* Effect.forkIn(
      runCollection(onDeferred, report).pipe(Effect.provide(opened)),
      storageScope,
    );

    admission = 'open';
    started = true;
    logger.log('info', 'server.listening', {
      host: address.address,
      port: address.port,
      databasePath,
      release: configuration.release,
    });

    return { host: address.address, port: address.port, databasePath };
  });
