import { Readable } from 'node:stream';
import { Worker } from 'node:worker_threads';

import { Context, Effect, Either, Layer } from 'effect';

import { Db } from '../../infrastructure/database/index.ts';
import { FileStorage, ObjectMissing } from '../../infrastructure/file-storage/index.ts';
import type { Logger } from '../../infrastructure/http/log.ts';
import {
  FileMissing,
  FileStorageUnavailable,
  InternalFailure,
  NodeNotFound,
  PreviewUnavailable,
  type NodeError,
} from './errors.ts';
import {
  fileById,
  markPreviewReady,
  markPreviewUnavailable,
  previewStorageKey,
  type StoredContent,
} from './file-store.ts';
import { detectPreviewImageFormat } from './preview-signature.ts';
import type { PreviewWorkerRequest, PreviewWorkerResponse } from './preview-worker.ts';
import { orm, readTransaction, writeTransaction } from './store.ts';

/**
 * Scoped photo preview generator.
 *
 * Owns one lazily-spawned worker thread, a one-at-a-time slot (so waiting photos do not pile up
 * in memory), per-file singleflight deduplication, idle worker termination, and per-decode
 * timeouts. Generation runs under the service's own lifetime rather than any HTTP request's
 * `AbortSignal`, so a disconnecting client never cancels shared work.
 *
 * Calling `stop()` (invoked as soon as server admission becomes `stopping`) immediately aborts
 * waiting requests, terminates the worker, and prevents queued decodes from starting during drain.
 * The scope finalizer awaits every active generation to completion before `FileStorage` and `Db`
 * close, guaranteeing no storage call outlives the file store.
 */

export const PREVIEW_MAX_INPUT_BYTES = 64 * 1024 * 1024;
export const PREVIEW_MAX_PIXELS = 64_000_000;
export const PREVIEW_MAX_DIMENSION = 480;
export const PREVIEW_JPEG_QUALITY = 75;
export const DEFAULT_PREVIEW_DECODE_TIMEOUT_MS = 30_000;
export const DEFAULT_PREVIEW_IDLE_TIMEOUT_MS = 30_000;

export interface PreviewServiceOptions {
  readonly logger?: Logger;
  readonly decodeTimeoutMs?: number;
  readonly idleTimeoutMs?: number;
  readonly maxInputBytes?: number;
  readonly maxPixels?: number;
  /** @internal Tests only: override the worker script URL (e.g. to simulate a hang or crash). */
  readonly workerUrl?: URL;
}

export interface GeneratedPreview {
  readonly previewKey: string;
  readonly sizeBytes: number;
}

export interface PhotoPreviewService {
  readonly maxInputBytes: number;
  /**
   * Ensures a preview exists for `row`, deduplicating concurrent callers for the same file ID.
   * Stops waiting if `callerSignal` aborts, without cancelling the underlying generation.
   */
  readonly ensure: (
    row: StoredContent,
    callerSignal: AbortSignal,
  ) => Effect.Effect<GeneratedPreview, NodeError>;
  /**
   * Begins immediate shutdown: ends the worker, aborts service storage calls, and wakes any
   * waiting callers without waiting for an in-flight decode. Idempotent.
   */
  readonly stop: () => void;
}

export class PhotoPreview extends Context.Tag('PhotoPreview')<
  PhotoPreview,
  PhotoPreviewService
>() {}

const defaultWorkerUrl = (): URL =>
  new URL(
    import.meta.url.endsWith('.ts') ? './preview-worker.ts' : './preview-worker.js',
    import.meta.url,
  );

const noop = (): void => {};

/**
 * Reads up to `maxBytes` into a single owned `Uint8Array<ArrayBuffer>` so the buffer can be
 * transferred to the worker thread without making a second full-size copy.
 */
const readBoundedStream = async (
  stream: Readable,
  maxBytes: number,
  signal: AbortSignal,
): Promise<
  | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly ok: false; readonly reason: 'too_large' }
> => {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const onAbort = (): void => {
    stream.destroy(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
  };
  if (signal.aborted) {
    onAbort();
    throw new Error('aborted');
  }
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    for await (const chunk of stream) {
      const view = chunk instanceof Uint8Array ? chunk : Buffer.from(chunk as string);
      total += view.byteLength;
      if (total > maxBytes) {
        stream.destroy();
        return { ok: false, reason: 'too_large' };
      }
      chunks.push(view);
    }
    const output = new Uint8Array(new ArrayBuffer(total));
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, bytes: output };
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
};

type DecodeOutcome =
  | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
  | {
      readonly ok: false;
      readonly reason: 'too_large' | 'undecodable' | 'timeout' | 'crashed' | 'shutdown';
    };

interface PendingDecode {
  readonly id: number;
  readonly timer: NodeJS.Timeout;
  readonly resolve: (outcome: DecodeOutcome) => void;
}

const raceAbort = <A>(
  promise: Promise<A>,
  callerSignal: AbortSignal,
  shutdownSignal: AbortSignal,
): Promise<
  | { readonly stopped: false; readonly value: A }
  | { readonly stopped: true; readonly reason: 'caller' | 'shutdown' }
> => {
  if (shutdownSignal.aborted) return Promise.resolve({ stopped: true, reason: 'shutdown' });
  if (callerSignal.aborted) return Promise.resolve({ stopped: true, reason: 'caller' });
  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      callerSignal.removeEventListener('abort', onCaller);
      shutdownSignal.removeEventListener('abort', onShutdown);
    };
    const onCaller = (): void => {
      cleanup();
      resolve({ stopped: true, reason: 'caller' });
    };
    const onShutdown = (): void => {
      cleanup();
      resolve({ stopped: true, reason: 'shutdown' });
    };
    callerSignal.addEventListener('abort', onCaller, { once: true });
    shutdownSignal.addEventListener('abort', onShutdown, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve({ stopped: false, value });
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
};

export const photoPreviewLayer = (
  options: PreviewServiceOptions = {},
): Layer.Layer<PhotoPreview, never, Db | FileStorage> =>
  Layer.scoped(
    PhotoPreview,
    Effect.gen(function* () {
      const { db } = yield* Db;
      const storage = yield* FileStorage;
      const handle = orm(db);

      const decodeTimeoutMs = options.decodeTimeoutMs ?? DEFAULT_PREVIEW_DECODE_TIMEOUT_MS;
      const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_PREVIEW_IDLE_TIMEOUT_MS;
      const maxInputBytes = options.maxInputBytes ?? PREVIEW_MAX_INPUT_BYTES;
      const maxPixels = options.maxPixels ?? PREVIEW_MAX_PIXELS;
      const workerUrl = options.workerUrl ?? defaultWorkerUrl();
      const logger = options.logger;

      const serviceAbort = new AbortController();
      const inFlightByFileId = new Map<
        number,
        Promise<Either.Either<GeneratedPreview, NodeError>>
      >();
      const activeGenerations = new Set<Promise<unknown>>();

      let closing = false;
      let nextMessageId = 1;
      let worker: Worker | undefined;
      let pendingDecode: PendingDecode | undefined;
      let idleTimer: NodeJS.Timeout | undefined;

      // Simple FIFO serialization chain so only one photo is read & decoded at a time.
      let slotTail: Promise<void> = Promise.resolve();

      const clearIdleTimer = (): void => {
        if (idleTimer !== undefined) {
          clearTimeout(idleTimer);
          idleTimer = undefined;
        }
      };

      const terminateWorker = (): Promise<number> => {
        clearIdleTimer();
        const current = worker;
        worker = undefined;
        if (current === undefined) return Promise.resolve(0);
        current.removeAllListeners();
        // Keep a no-op error listener so an error already queued on the worker cannot become an
        // uncaught exception in the main process while `terminate()` settles.
        current.on('error', noop);
        return current.terminate();
      };

      const scheduleIdleTermination = (): void => {
        clearIdleTimer();
        if (closing || worker === undefined) return;
        idleTimer = setTimeout(() => {
          if (pendingDecode === undefined) {
            void terminateWorker();
          }
        }, idleTimeoutMs);
        idleTimer.unref();
      };

      const settlePending = (outcome: DecodeOutcome): void => {
        const current = pendingDecode;
        if (current === undefined) return;
        pendingDecode = undefined;
        clearTimeout(current.timer);
        current.resolve(outcome);
      };

      const stop = (): void => {
        if (closing) return;
        closing = true;
        clearIdleTimer();
        serviceAbort.abort();
        settlePending({ ok: false, reason: 'shutdown' });
        void terminateWorker();
      };

      const ensureWorker = (): Worker => {
        clearIdleTimer();
        if (worker !== undefined) return worker;
        const created = new Worker(workerUrl);
        created.on('message', (response: PreviewWorkerResponse) => {
          if (pendingDecode === undefined || response.id !== pendingDecode.id) return;
          if (response.ok) {
            settlePending({ ok: true, bytes: response.bytes });
          } else {
            settlePending({ ok: false, reason: response.reason });
          }
        });
        created.on('error', () => {
          if (worker === created) worker = undefined;
          settlePending({ ok: false, reason: closing ? 'shutdown' : 'crashed' });
        });
        created.on('exit', () => {
          if (worker === created) worker = undefined;
          settlePending({ ok: false, reason: closing ? 'shutdown' : 'crashed' });
        });
        worker = created;
        return created;
      };

      const decodeInWorker = (
        bytes: Uint8Array<ArrayBuffer>,
        format: PreviewWorkerRequest['format'],
      ): Promise<DecodeOutcome> => {
        if (closing) return Promise.resolve({ ok: false, reason: 'shutdown' });
        const id = nextMessageId++;
        const currentWorker = ensureWorker();
        return new Promise<DecodeOutcome>((resolve) => {
          // Timeout starts now, when this image's decode actually begins.
          const timer = setTimeout(() => {
            if (pendingDecode?.id !== id) return;
            void terminateWorker();
            settlePending({ ok: false, reason: 'timeout' });
          }, decodeTimeoutMs);
          timer.unref();
          pendingDecode = { id, timer, resolve };
          currentWorker.postMessage(
            {
              id,
              bytes,
              format,
              maxPixels,
              maxDimension: PREVIEW_MAX_DIMENSION,
              quality: PREVIEW_JPEG_QUALITY,
            } satisfies PreviewWorkerRequest,
            [bytes.buffer],
          );
        });
      };

      const runStorage = <A, E>(effect: Effect.Effect<A, E>): Promise<Either.Either<A, E>> =>
        Effect.runPromise(Effect.either(effect));

      const recordUnavailable = (fileId: number): void => {
        if (closing) return;
        try {
          writeTransaction(db, () => {
            markPreviewUnavailable(handle, fileId);
          });
        } catch {
          logger?.log('warn', 'preview.record_unavailable_failed', { fileId });
        }
      };

      const generateInSlot = async (
        row: StoredContent,
      ): Promise<Either.Either<GeneratedPreview, NodeError>> => {
        if (closing) {
          return Either.left(
            new InternalFailure({ operation: 'files.preview', detail: 'server is shutting down' }),
          );
        }

        // Re-read the row inside the slot so a caller holding a stale row reuses a preview that
        // another request just finished, or notices a deletion/unavailable transition.
        let current: StoredContent | undefined;
        try {
          current = readTransaction(db, () => fileById(handle, row.id));
        } catch (cause) {
          return Either.left(
            new InternalFailure({
              operation: 'files.preview',
              detail: 'reading file row for preview failed',
              cause,
            }),
          );
        }
        if (current === undefined || current.nodeId === null) {
          return Either.left(new NodeNotFound({ field: 'target' }));
        }
        if (current.previewState === 'unavailable') {
          return Either.left(new PreviewUnavailable());
        }
        if (current.previewState === 'ready' && current.previewSizeBytes !== null) {
          return Either.right({
            previewKey: previewStorageKey(current.storageKey),
            sizeBytes: current.previewSizeBytes,
          });
        }

        // Open and read the original only inside the one-at-a-time slot.
        const opened = await runStorage(storage.open(current.storageKey, serviceAbort.signal));
        if (Either.isLeft(opened)) {
          if (opened.left instanceof ObjectMissing) {
            return Either.left(new FileMissing());
          }
          return Either.left(
            new FileStorageUnavailable({
              operation: 'download',
              detail: `opening the original for preview failed: ${opened.left.detail}`,
              cause: opened.left,
            }),
          );
        }

        let inputBytes: Uint8Array<ArrayBuffer>;
        try {
          const read = await readBoundedStream(opened.right, maxInputBytes, serviceAbort.signal);
          if (!read.ok) {
            recordUnavailable(current.id);
            return Either.left(new PreviewUnavailable());
          }
          inputBytes = read.bytes;
        } catch (cause) {
          return Either.left(
            new FileStorageUnavailable({
              operation: 'download',
              detail: 'reading the original for preview failed',
              cause,
            }),
          );
        }

        const format = detectPreviewImageFormat(inputBytes);
        if (format === undefined) {
          recordUnavailable(current.id);
          return Either.left(new PreviewUnavailable());
        }

        const decoded = await decodeInWorker(inputBytes, format);
        scheduleIdleTermination();

        if (!decoded.ok) {
          if (decoded.reason === 'too_large' || decoded.reason === 'undecodable') {
            recordUnavailable(current.id);
            return Either.left(new PreviewUnavailable());
          }
          if (decoded.reason === 'timeout') {
            logger?.log('error', 'preview.timeout', { fileId: current.id });
            return Either.left(
              new InternalFailure({
                operation: 'files.preview',
                detail: 'preview decoding timed out',
              }),
            );
          }
          if (decoded.reason === 'crashed') {
            logger?.log('error', 'preview.worker_crashed', { fileId: current.id });
            return Either.left(
              new InternalFailure({
                operation: 'files.preview',
                detail: 'preview worker exited unexpectedly',
              }),
            );
          }
          return Either.left(
            new InternalFailure({
              operation: 'files.preview',
              detail: 'server is shutting down',
            }),
          );
        }

        if (closing) {
          return Either.left(
            new InternalFailure({ operation: 'files.preview', detail: 'server is shutting down' }),
          );
        }

        const previewKey = previewStorageKey(current.storageKey);
        const jpegBytes = decoded.bytes;

        // Remove any prior/partial object at the derived key, then put the new preview.
        const removedOld = await runStorage(storage.remove(previewKey));
        if (Either.isLeft(removedOld)) {
          return Either.left(
            new FileStorageUnavailable({
              operation: 'download',
              detail: `clearing a prior preview object failed: ${removedOld.left.detail}`,
              cause: removedOld.left,
            }),
          );
        }

        const stored = await runStorage(
          storage.put(
            previewKey,
            Readable.from([jpegBytes]),
            jpegBytes.byteLength,
            serviceAbort.signal,
          ),
        );
        if (Either.isLeft(stored)) {
          return Either.left(
            new FileStorageUnavailable({
              operation: 'download',
              detail: `storing the preview failed: ${stored.left.detail}`,
              cause: stored.left,
            }),
          );
        }

        if (closing) {
          await runStorage(storage.remove(previewKey));
          return Either.left(
            new InternalFailure({ operation: 'files.preview', detail: 'server is shutting down' }),
          );
        }

        let marked: boolean;
        try {
          marked = writeTransaction(db, () =>
            markPreviewReady(handle, current.id, jpegBytes.byteLength),
          );
        } catch (cause) {
          await runStorage(storage.remove(previewKey));
          return Either.left(
            new InternalFailure({
              operation: 'files.preview',
              detail: 'recording preview readiness failed',
              cause,
            }),
          );
        }

        if (!marked) {
          // The file was deleted, unlinked, or marked for collection while we were decoding.
          await runStorage(storage.remove(previewKey));
          return Either.left(new NodeNotFound({ field: 'target' }));
        }

        return Either.right({ previewKey, sizeBytes: jpegBytes.byteLength });
      };

      const enqueueGeneration = (
        row: StoredContent,
      ): Promise<Either.Either<GeneratedPreview, NodeError>> => {
        if (closing) {
          return Promise.resolve(
            Either.left(
              new InternalFailure({
                operation: 'files.preview',
                detail: 'server is shutting down',
              }),
            ),
          );
        }
        const existing = inFlightByFileId.get(row.id);
        if (existing !== undefined) return existing;

        const run = (async (): Promise<Either.Either<GeneratedPreview, NodeError>> => {
          const previous = slotTail;
          let releaseSlot!: () => void;
          slotTail = new Promise<void>((resolve) => {
            releaseSlot = resolve;
          });
          await previous;
          try {
            return await generateInSlot(row);
          } finally {
            releaseSlot();
          }
        })().finally(() => {
          inFlightByFileId.delete(row.id);
          activeGenerations.delete(run);
        });

        inFlightByFileId.set(row.id, run);
        activeGenerations.add(run);
        return run;
      };

      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          stop();
          await terminateWorker();
          // Join every active generation through its full lifecycle (including any cleanup
          // `storage.remove`) so no storage call can outlive `FileStorage` or `Db`.
          while (activeGenerations.size > 0) {
            await Promise.allSettled([...activeGenerations]);
          }
        }),
      );

      const service: PhotoPreviewService = {
        maxInputBytes,
        stop,
        ensure: (row, callerSignal) =>
          Effect.tryPromise({
            try: () => raceAbort(enqueueGeneration(row), callerSignal, serviceAbort.signal),
            catch: (cause) =>
              new InternalFailure({
                operation: 'files.preview',
                detail: 'preview generation failed unexpectedly',
                cause,
              }),
          }).pipe(
            Effect.flatMap((raced) => {
              if (raced.stopped) {
                return Effect.fail(
                  raced.reason === 'shutdown'
                    ? new InternalFailure({
                        operation: 'files.preview',
                        detail: 'server is shutting down',
                      })
                    : new FileStorageUnavailable({
                        operation: 'download',
                        detail: 'the preview request was cancelled',
                      }),
                );
              }
              return Either.isRight(raced.value)
                ? Effect.succeed(raced.value.right)
                : Effect.fail(raced.value.left);
            }),
          ),
      };

      return service;
    }),
  );
