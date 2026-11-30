/**
 * Writing a downloaded file: to a path, or to standard output.
 *
 * **A path is never written in place.** The bytes go to a short, independently named staging file
 * beside the destination, created exclusively, and only a complete transfer is published onto the
 * destination: by a hard link without `--force`, which refuses a destination that appeared meanwhile,
 * or by a rename with it. So the destination only ever holds what was there before or the whole
 * download, and cleanup only ever removes the staging file, never another save's file.
 *
 * There is no fallback for a file system without hard links. Any check-then-rename sequence could
 * replace a file a concurrent save published in between, which is exactly what `file get` without
 * `--force` promises not to do.
 */

import { randomBytes } from 'node:crypto';
import { link, open, rename, unlink, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { ClientFailure } from '@raphael/client';
import { BodyFailure } from '@raphael/client/files';

import type { Streams } from '../../shared/output.ts';

export type SaveOutcome =
  | { readonly ok: true; readonly durabilityUnconfirmed: boolean }
  /** Standard output only: the reader went away after `bytes`. Exits 0 under ADR 0009. */
  | { readonly ok: true; readonly readerGone: true; readonly bytes: number }
  /** Reading the body failed: the download itself did not complete. */
  | { readonly ok: false; readonly kind: 'read'; readonly failure: ClientFailure }
  /**
   * Writing failed. `path` is the destination, or null for standard output. `noHardLinks` says the
   * destination's file system could not publish without risking replacing a file.
   */
  | {
      readonly ok: false;
      readonly kind: 'write';
      readonly path: string | null;
      readonly code: string | undefined;
      readonly noHardLinks?: true;
    }
  /** The destination appeared during the transfer and `--force` was not given. */
  | { readonly ok: false; readonly kind: 'exists'; readonly path: string }
  /** The command's signal fired before publication: nothing was published. */
  | { readonly ok: false; readonly kind: 'interrupted' };

/** `link` codes that mean the file system has no hard links, rather than that this link failed. */
const NO_HARD_LINKS: ReadonlySet<string> = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);

const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;

const writeFailure = (
  path: string,
  error: unknown,
): Extract<SaveOutcome, { readonly kind: 'write' }> => ({
  ok: false,
  kind: 'write',
  path,
  code: codeOf(error),
});

/** Flush a directory so a rename or link in it is durable. False when that could not be confirmed. */
const syncDirectory = async (directory: string): Promise<boolean> => {
  let handle: FileHandle | undefined;
  try {
    handle = await open(directory, 'r');
    await handle.sync();
    return true;
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => {});
  }
};

/** Remove the staging file, and only it. Already gone is fine. */
const removeStaging = async (staging: string): Promise<void> => {
  await unlink(staging).catch(() => {});
};

export const saveToFile = async (
  body: ReadableStream<Uint8Array>,
  destination: string,
  force: boolean,
  signal: AbortSignal,
): Promise<SaveOutcome> => {
  const directory = dirname(destination);
  // Short and independent of the destination's name, so a valid long name cannot push it past the
  // file system's name limit.
  const staging = join(directory, `.raphael-${randomBytes(8).toString('hex')}.part`);

  let handle: FileHandle;
  try {
    handle = await open(staging, 'wx', 0o666);
  } catch (error) {
    // Nothing holds a reader yet, so the body can be released here.
    await body.cancel().catch(() => {});
    return writeFailure(destination, error);
  }

  const fail = async (outcome: SaveOutcome): Promise<SaveOutcome> => {
    // The write stream owns and closes the handle; a second close resolves.
    await handle.close().catch(() => {});
    await removeStaging(staging);
    return outcome;
  };

  try {
    await pipeline(Readable.fromWeb(body as never), handle.createWriteStream({ flush: true }));
  } catch (error) {
    return fail(
      error instanceof BodyFailure
        ? { ok: false, kind: 'read', failure: error.failure }
        : writeFailure(destination, error),
    );
  }

  // The client releases its abort listener once the body ends cleanly, so a signal during the staging
  // flush would otherwise go unnoticed. Publication is decided against the command's own signal.
  if (signal.aborted) return fail({ ok: false, kind: 'interrupted' });

  // The commit point. Once it starts it is not abandoned: what is reported is what happened.
  if (force) {
    try {
      await rename(staging, destination);
    } catch (error) {
      return fail(writeFailure(destination, error));
    }
  } else {
    try {
      await link(staging, destination);
    } catch (error) {
      const code = codeOf(error);
      if (code === 'EEXIST') return fail({ ok: false, kind: 'exists', path: destination });
      return fail(
        code !== undefined && NO_HARD_LINKS.has(code)
          ? { ok: false, kind: 'write', path: destination, code, noHardLinks: true }
          : writeFailure(destination, error),
      );
    }
    // The destination is published; a staging name left behind is only a stray hidden file.
    await removeStaging(staging);
  }

  return { ok: true, durabilityUnconfirmed: !(await syncDirectory(directory)) };
};

export const saveToStdout = async (
  body: ReadableStream<Uint8Array>,
  streams: Streams,
  signal: AbortSignal,
): Promise<SaveOutcome> => {
  let bytes = 0;
  try {
    // The loop's iterator holds the reader, so leaving it with `break` is what cancels the body.
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
      const result = await streams.bytes(chunk, signal);
      if (result === 'written') {
        bytes += chunk.length;
        continue;
      }
      if (result === 'closed') return { ok: true, readerGone: true, bytes };
      if (result === 'failed') return { ok: false, kind: 'write', path: null, code: undefined };
      return { ok: false, kind: 'interrupted' };
    }
  } catch (error) {
    if (error instanceof BodyFailure) return { ok: false, kind: 'read', failure: error.failure };
    throw error;
  }
  return { ok: true, durabilityUnconfirmed: false };
};
