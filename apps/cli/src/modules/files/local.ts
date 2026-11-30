/**
 * Local files a command sends: opened, checked and described before any request.
 *
 * Each file is held by one `FileHandle` from the check until the command ends, so what is uploaded is
 * the file that was checked, not whatever the path names by then. No raw descriptor number is kept
 * anywhere: cancelling a stream, a failed upload and the final close all go through the handle, so
 * none of them can close a descriptor a later open reused.
 */

import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { basename, resolve } from 'node:path';

import {
  DEFAULT_MEDIA_TYPE,
  asSentence,
  describeFileNameRejection,
  inspectFileName,
  normalizeFileName,
} from '@raphael/contracts/nodes';
import { lookup } from 'mime-types';

import { UsageError } from '../../shared/args.ts';

export interface LocalFile {
  /** As typed. */
  readonly path: string;
  /** The NFC basename, which the server stores as the file's name. */
  readonly fileName: string;
  /** The opened file's size, from its handle. */
  readonly sizeBytes: number;
  /** From the extension, or `DEFAULT_MEDIA_TYPE`. A name lookup, not content sniffing. */
  readonly mediaType: string;
  /** The file's bytes from the start. Called at most once. Cancelling it leaves the handle open. */
  readonly stream: () => ReadableStream<Uint8Array>;
  /** Close the handle. Safe after cancellation and safe twice. */
  readonly close: () => Promise<void>;
}

/** The media type a name implies, or the default for one with no known extension. */
export const mediaTypeOf = (fileName: string): string => {
  const found = lookup(fileName);
  return found === false ? DEFAULT_MEDIA_TYPE : found;
};

const openFailure = (flag: string, path: string, code: string | undefined): string =>
  code === 'ENOENT'
    ? `${flag} ${path}: the file does not exist.`
    : code === 'EACCES' || code === 'EPERM'
      ? `${flag} ${path}: the file cannot be read: permission denied.`
      : code === 'EISDIR'
        ? `${flag} ${path}: this is a directory, not a file.`
        : `${flag} ${path}: the file cannot be opened${code === undefined ? '' : ` (${code})`}.`;

const openOne = async (path: string, flag: string, command: string): Promise<LocalFile> => {
  let handle: FileHandle;
  try {
    // `O_NONBLOCK` keeps a FIFO from blocking the open, so the type check below is reached. It has no
    // effect on a regular file. Symbolic links are followed: the file they name is what is sent.
    handle = await open(resolve(path), constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    throw new UsageError(openFailure(flag, path, (error as NodeJS.ErrnoException).code), command);
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new UsageError(`${flag} ${path}: this is not a regular file.`, command);
    }
    const fileName = normalizeFileName(basename(path));
    const rejection = inspectFileName(fileName);
    if (rejection !== undefined) {
      throw new UsageError(
        `${flag} ${path}: ${asSentence(describeFileNameRejection(rejection))}`,
        command,
      );
    }
    let streamed = false;
    return {
      path,
      fileName,
      sizeBytes: info.size,
      mediaType: mediaTypeOf(fileName),
      stream: () => {
        if (streamed) throw new Error('A local file is streamed at most once.');
        streamed = true;
        // `autoClose: false`: the handle outlives the stream, and only `close` releases it.
        return handle.readableWebStream({ autoClose: false }) as ReadableStream<Uint8Array>;
      },
      // A second close of a FileHandle resolves (program-design §1); it never touches another open.
      close: () => handle.close(),
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
};

/**
 * Opens every entry in order, read-only, requiring a regular file whose basename the server accepts.
 * If any entry fails, every handle already opened is closed before the usage error is thrown.
 */
export const openLocalFiles = async (
  entries: readonly { readonly path: string; readonly flag: string }[],
  command: string,
): Promise<readonly LocalFile[]> => {
  const opened: LocalFile[] = [];
  try {
    for (const { path, flag } of entries) opened.push(await openOne(path, flag, command));
    return opened;
  } catch (error) {
    await closeAll(opened);
    throw error;
  }
};

/** Close every file, whatever happened to any of them. */
export const closeAll = async (files: readonly LocalFile[]): Promise<void> => {
  await Promise.allSettled(files.map((file) => file.close()));
};
