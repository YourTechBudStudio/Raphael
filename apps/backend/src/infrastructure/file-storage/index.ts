import { dirname, join } from 'node:path';
import type { Readable } from 'node:stream';

import { Context, Effect, Layer } from 'effect';

import type { S3Credentials } from '../config/credential.ts';
import type { StorageSettings } from '../config/options.ts';
import { diskLayer } from './disk.ts';
import type { ObjectMissing, StorageFailure } from './errors.ts';
import { s3Layer } from './s3.ts';

/**
 * The byte port (ADR 0008). It stores, opens and removes objects by key and knows nothing of rows,
 * nodes or file names; the configured store is assumed to hold every file's bytes (D6).
 *
 * `put` and `open` run with the caller's explicit signal and are never interrupted by their caller,
 * so their promises always run to settlement. `remove` is the one interruptible call, because
 * collection is interrupted at shutdown; it is built with `joined`, so storage is never released
 * under it.
 */
export interface FileStorageService {
  /**
   * Streams exactly `sizeBytes` bytes to `key`; settles only after its own requests and cleanup have.
   * It reads `body` but never destroys it, on success or failure: the caller owns the body, and on a
   * failure finds it paused with any unread bytes, so the HTTP host can still answer and then close.
   */
  readonly put: (
    key: string,
    body: Readable,
    sizeBytes: number,
    signal: AbortSignal,
  ) => Effect.Effect<void, StorageFailure>;
  /** Aborting `signal` before the body is returned cancels the open; destroying the body cancels the read. */
  readonly open: (
    key: string,
    signal: AbortSignal,
  ) => Effect.Effect<Readable, StorageFailure | ObjectMissing>;
  /** Idempotent. Interruptible, and an interruption returns only after the call has settled. */
  readonly remove: (key: string) => Effect.Effect<void, StorageFailure>;
}

export class FileStorage extends Context.Tag('@raphael/backend/FileStorage')<
  FileStorage,
  FileStorageService
>() {}

/** Where the disk store keeps its objects: `files/` beside the database file. */
export const filesDirectoryFor = (databasePath: string): string =>
  join(dirname(databasePath), 'files');

/** Like tryPromise, except that interruption aborts `run`'s signal and then waits for it to settle. */
export const joined = <A>(
  run: (signal: AbortSignal) => Promise<A>,
  onError: (cause: unknown) => StorageFailure,
): Effect.Effect<A, StorageFailure> =>
  Effect.async((resume) => {
    const controller = new AbortController();
    const running = run(controller.signal);
    running.then(
      (value) => resume(Effect.succeed(value)),
      (cause: unknown) => resume(Effect.fail(onError(cause))),
    );
    return Effect.promise(() => {
      controller.abort();
      return running.then(
        () => undefined,
        () => undefined,
      );
    });
  });

/** The configured store. Disk needs only the database path; S3 needs its credentials. */
export const layer = (
  settings: StorageSettings,
  databasePath: string,
  credentials: S3Credentials | undefined,
): Layer.Layer<FileStorage, Error> => {
  if (settings.backend === 'disk') return diskLayer(filesDirectoryFor(databasePath));
  if (credentials === undefined) {
    // Unreachable through `serve`, which refuses s3 without credentials before anything opens.
    return Layer.fail(new Error('S3 storage needs credentials'));
  }
  return s3Layer(settings.s3, credentials);
};

export { ObjectMissing, StorageFailure } from './errors.ts';
export { LengthMismatch, exactLength } from './streams.ts';
