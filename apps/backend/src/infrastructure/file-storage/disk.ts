import { lstat, mkdir, open, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { isGroupOrWorldAccessible, supportsPosixModes } from '@raphael/fs-trust';
import { Effect, Layer } from 'effect';

import { ObjectMissing, StorageFailure } from './errors.ts';
import { FileStorage, joined, type FileStorageService } from './index.ts';
import { LengthMismatch, exactLength } from './streams.ts';

/**
 * The default store: one file per key in `root`, which is `files/` beside the database (mode `0700`).
 * A committed row never references unflushed bytes: `put` flushes the file and syncs the directory
 * before it returns.
 */

const codeOf = (cause: unknown): string | undefined => {
  const code = (cause as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
};

const describe = (cause: unknown): string =>
  cause instanceof Error ? (codeOf(cause) ?? cause.message) : 'an unknown failure';

const syncDirectory = async (directory: string): Promise<void> => {
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
};

const unlinkIgnoringMissing = async (path: string): Promise<void> => {
  try {
    await unlink(path);
  } catch (cause) {
    if (codeOf(cause) !== 'ENOENT') throw cause;
  }
};

const put = async (
  root: string,
  key: string,
  body: Readable,
  sizeBytes: number,
  signal: AbortSignal,
): Promise<void> => {
  const path = join(root, key);
  // The attempt owns the path only once this exclusive create succeeds, so an `EEXIST` unlinks nothing.
  let handle: FileHandle;
  try {
    handle = await open(path, 'wx', 0o600);
  } catch (cause) {
    throw new StorageFailure({
      operation: 'put',
      source: signal.aborted ? 'aborted' : 'store',
      detail: `the file could not be created (${describe(cause)})`,
      cause,
    });
  }

  // Remember the body's own error, so a store failure that destroys the body is not read as the body's.
  let bodyError: unknown;
  const onBodyError = (cause: unknown): void => {
    bodyError ??= cause;
  };
  body.on('error', onBodyError);
  try {
    // The write stream owns the handle: it flushes before closing, and closes on success and on
    // destruction. Nothing calls the handle after the pipeline.
    await pipeline(body, exactLength(sizeBytes), handle.createWriteStream({ flush: true }), {
      signal,
    });
    await syncDirectory(root);
    // The pipeline observes the signal only while it runs. An abort during the directory sync must
    // still fail the put, so a cancelled upload is never reported stored; the path below removes it.
    if (signal.aborted) throw signal.reason;
  } catch (cause) {
    // Resolves even when the stream already closed the handle.
    await handle.close().catch(() => undefined);
    let cleanup = '';
    try {
      await unlinkIgnoringMissing(path);
    } catch (unlinkCause) {
      cleanup = `; the partial file could not be removed (${describe(unlinkCause)})`;
    }
    const source = signal.aborted
      ? 'aborted'
      : cause instanceof LengthMismatch ||
          (bodyError !== undefined && cause === bodyError) ||
          codeOf(cause) === 'ERR_STREAM_PREMATURE_CLOSE'
        ? 'body'
        : 'store';
    throw new StorageFailure({
      operation: 'put',
      source,
      detail: `${source === 'body' ? 'the body failed' : source === 'aborted' ? 'the upload was cancelled' : 'the file could not be written'} (${describe(cause)})${cleanup}`,
      cause,
    });
  } finally {
    body.removeListener('error', onBodyError);
  }
};

const openObject = async (root: string, key: string, signal: AbortSignal): Promise<Readable> => {
  let handle: FileHandle;
  try {
    handle = await open(join(root, key), 'r');
  } catch (cause) {
    if (codeOf(cause) === 'ENOENT') throw new ObjectMissing();
    throw new StorageFailure({
      operation: 'open',
      source: 'store',
      detail: `the file could not be opened (${describe(cause)})`,
      cause,
    });
  }
  if (signal.aborted) {
    await handle.close().catch(() => undefined);
    throw new StorageFailure({
      operation: 'open',
      source: 'aborted',
      detail: 'the download was cancelled',
    });
  }
  // The read stream owns the handle and closes it when it ends or is destroyed.
  return handle.createReadStream();
};

/** The disk service over an existing `root`. Exported for the storage contract suite. */
export const diskStorage = (root: string): FileStorageService => ({
  put: (key, body, sizeBytes, signal) =>
    Effect.tryPromise({
      try: () => put(root, key, body, sizeBytes, signal),
      catch: (cause) =>
        cause instanceof StorageFailure
          ? cause
          : new StorageFailure({
              operation: 'put',
              source: 'store',
              detail: 'the upload failed unexpectedly',
              cause,
            }),
    }),
  open: (key, signal) =>
    Effect.tryPromise({
      try: () => openObject(root, key, signal),
      catch: (cause) =>
        cause instanceof StorageFailure || cause instanceof ObjectMissing
          ? cause
          : new StorageFailure({
              operation: 'open',
              source: 'store',
              detail: 'the open failed unexpectedly',
              cause,
            }),
    }),
  // `unlink` cannot be cancelled, so an interruption waits for it.
  remove: (key) =>
    joined(
      () => unlinkIgnoringMissing(join(root, key)),
      (cause) =>
        new StorageFailure({
          operation: 'remove',
          source: 'store',
          detail: `the file could not be removed (${describe(cause)})`,
          cause,
        }),
    ),
});

/**
 * The files directory exists but is not private to this user: a link, not a directory, owned by
 * someone else, or open to group or others. Another user with write access to it could remove or
 * replace stored objects whatever their own modes, so it is refused rather than adopted or repaired.
 */
export class FilesDirectoryUnsafe extends Error {
  readonly reason: 'symlink' | 'not_directory' | 'foreign_owner' | 'permissive_mode';
  /** One code per reason, because each has a different recovery. */
  readonly code: `files_directory_${FilesDirectoryUnsafe['reason']}`;
  constructor(reason: FilesDirectoryUnsafe['reason']) {
    super(`the files directory is not private to this user (${reason})`);
    this.name = 'FilesDirectoryUnsafe';
    this.reason = reason;
    this.code = `files_directory_${reason}`;
  }
}

const unsafeReason = async (root: string): Promise<FilesDirectoryUnsafe['reason'] | undefined> => {
  const info = await lstat(root);
  if (info.isSymbolicLink()) return 'symlink';
  if (!info.isDirectory()) return 'not_directory';
  if (!supportsPosixModes()) return undefined;
  if (info.uid !== process.getuid?.()) return 'foreign_owner';
  if (isGroupOrWorldAccessible(info.mode)) return 'permissive_mode';
  return undefined;
};

/**
 * Creates `root` (mode `0700`) at acquisition, and refuses an existing one that is not private to
 * this user. A system failure carries its code; an unsafe directory carries `files_directory_<reason>`.
 */
export const diskLayer = (root: string): Layer.Layer<FileStorage, Error> =>
  Layer.effect(
    FileStorage,
    Effect.tryPromise({
      try: async () => {
        await mkdir(root, { recursive: true, mode: 0o700 });
        const reason = await unsafeReason(root);
        if (reason !== undefined) throw new FilesDirectoryUnsafe(reason);
        return diskStorage(root);
      },
      catch: (cause) => cause as Error,
    }),
  );
