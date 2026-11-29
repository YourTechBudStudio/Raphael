import type { Readable } from 'node:stream';

import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  type CompletedPart,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { Effect, Layer } from 'effect';

import type { S3Credentials } from '../config/credential.ts';
import type { S3Settings } from '../config/options.ts';
import { ObjectMissing, StorageFailure } from './errors.ts';
import { FileStorage, joined, type FileStorageService } from './index.ts';
import { partReader } from './streams.ts';

/**
 * An S3-compatible store, over `@aws-sdk/client-s3` alone.
 *
 * Every non-empty file is a sequential multipart upload whose parts are length-limited views of the
 * request stream, so working memory is one in-flight request's buffers whatever the file's size. A
 * zero-byte file is one `PutObject` (D5). There is never more than one request in flight, and `put`
 * ends only after that request and its cleanup have settled.
 *
 * Retries: the SDK's default strategy never retries a request whose body is a stream, so an
 * `UploadPart` is sent once; requests with no body or a replayable one keep standard retry.
 */

const MIB = 1024 * 1024;
export const MIN_PART_SIZE = 16 * MIB;
export const MAX_PARTS = 10_000;

/** No file needs more than S3's 10,000 parts. */
export const partSizeFor = (sizeBytes: number, minimum = MIN_PART_SIZE): number =>
  Math.max(minimum, Math.ceil(sizeBytes / MAX_PARTS));

/**
 * The SDK's own diagnostics stay out of the operator's stream: with its default logger it writes a
 * console warning for every failed streamed request, outside Raphael's log format. Each failure is
 * reported once, by the adapter, through `StorageFailure.detail`.
 */
const SILENT = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

/** The client's configuration, from validated settings. Explicit credentials; never the default chain. */
export const clientConfig = (settings: S3Settings, credentials: S3Credentials): S3ClientConfig => ({
  credentials: credentials.forClient(),
  endpoint: settings.endpoint,
  region: settings.region,
  forcePathStyle: settings.forcePathStyle,
  // `socketTimeout` is the idle timer. `requestTimeout` bounds elapsed time, and by default only
  // warns, so it is deliberately not set: a large part may take long while still making progress.
  requestHandler: { connectionTimeout: 10_000, socketTimeout: 300_000 },
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
  logger: SILENT,
});

/** Internal knobs for tests: a fake request handler, and a smaller part size. */
export interface S3Internals {
  readonly requestHandler?: S3ClientConfig['requestHandler'];
  readonly minimumPartSize?: number;
}

type Recorded = {
  readonly source: StorageFailure['source'];
  readonly detail: string;
  readonly cause?: unknown;
};

const describe = (cause: unknown): string => {
  if (cause instanceof Error) {
    const status = (cause as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    return status === undefined ? cause.name : `${cause.name}, status ${status}`;
  }
  return 'an unknown failure';
};

const isMissing = (cause: unknown): boolean =>
  (cause as { name?: unknown } | null)?.name === 'NoSuchKey' ||
  (cause as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode === 404;

/** The S3 service over one client. Exported for unit tests with a fake request handler. */
export const s3Storage = (
  client: S3Client,
  settings: S3Settings,
  internals: S3Internals = {},
): FileStorageService => {
  const Bucket = settings.bucket;
  const nameOf = (key: string): string => `${settings.prefix}${key}`;
  const minimumPartSize = internals.minimumPartSize ?? MIN_PART_SIZE;

  const put = async (
    key: string,
    body: Readable,
    sizeBytes: number,
    signal: AbortSignal,
  ): Promise<void> => {
    const Key = nameOf(key);
    // Every request uses `inner`; the first failure is recorded once and aborts the in-flight request.
    const inner = new AbortController();
    let failure: Recorded | undefined;
    const fail = (recorded: Recorded): void => {
      failure ??= recorded;
      inner.abort();
    };
    const onAbort = (): void => fail({ source: 'aborted', detail: 'the upload was cancelled' });
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });

    const reader = partReader(
      body,
      (cause) => fail({ source: 'body', detail: `the body failed (${cause.message})`, cause }),
      inner.signal,
    );
    /** A rejected request is a store failure unless something else already failed the upload. */
    const storeFailed = (request: string) => (cause: unknown) => {
      fail({ source: 'store', detail: `${request} failed (${describe(cause)})`, cause });
      return undefined;
    };

    let uploadId: string | undefined;
    try {
      if (sizeBytes === 0) {
        if (await reader.finish()) {
          await client
            .send(
              new PutObjectCommand({ Bucket, Key, Body: new Uint8Array(0), ContentLength: 0 }),
              {
                abortSignal: inner.signal,
              },
            )
            .catch(storeFailed('PutObject'));
        }
      } else if (failure === undefined) {
        const created = await client
          .send(new CreateMultipartUploadCommand({ Bucket, Key }), { abortSignal: inner.signal })
          .catch(storeFailed('CreateMultipartUpload'));
        uploadId = created?.UploadId;
        if (failure === undefined && uploadId === undefined) {
          fail({ source: 'store', detail: 'CreateMultipartUpload returned no upload id' });
        }
        const partSize = partSizeFor(sizeBytes, minimumPartSize);
        const parts: CompletedPart[] = [];
        for (let offset = 0; offset < sizeBytes; offset += partSize) {
          // `fail` records a failure from listeners and request rejections alike.
          if (failure !== undefined) break;
          const length = Math.min(partSize, sizeBytes - offset);
          const PartNumber = parts.length + 1;
          const answered = await client
            .send(
              new UploadPartCommand({
                Bucket,
                Key,
                UploadId: uploadId,
                PartNumber,
                Body: reader.next(length),
                ContentLength: length,
              }),
              { abortSignal: inner.signal },
            )
            .catch(storeFailed('UploadPart'));
          if (failure === undefined) parts.push({ ETag: answered?.ETag, PartNumber });
        }
        if (failure === undefined && (await reader.finish())) {
          await client
            .send(
              new CompleteMultipartUploadCommand({
                Bucket,
                Key,
                UploadId: uploadId,
                MultipartUpload: { Parts: parts },
              }),
              { abortSignal: inner.signal },
            )
            .catch(storeFailed('CompleteMultipartUpload'));
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      reader.release();
    }

    if (failure === undefined) return;
    const recorded: Recorded = failure;

    // Cleanup observes no caller signal, so the caller's abort cannot cancel it. Both requests are
    // attempted and awaited; client timeouts bound each one. Deleting is safe: no row names the key yet.
    const cleanupFailures: string[] = [];
    if (uploadId !== undefined) {
      try {
        await client.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId: uploadId }));
      } catch (cause) {
        cleanupFailures.push(`AbortMultipartUpload (${describe(cause)})`);
      }
    }
    try {
      await client.send(new DeleteObjectCommand({ Bucket, Key }));
    } catch (cause) {
      cleanupFailures.push(`DeleteObject (${describe(cause)})`);
    }
    throw new StorageFailure({
      operation: 'put',
      source: recorded.source,
      detail:
        cleanupFailures.length === 0
          ? recorded.detail
          : `${recorded.detail}; cleanup failed: ${cleanupFailures.join(', ')}`,
      cause: recorded.cause,
    });
  };

  const openObject = async (key: string, signal: AbortSignal): Promise<Readable> => {
    try {
      const answer = await client.send(new GetObjectCommand({ Bucket, Key: nameOf(key) }), {
        abortSignal: signal,
      });
      return answer.Body as Readable;
    } catch (cause) {
      if (isMissing(cause)) throw new ObjectMissing();
      throw new StorageFailure({
        operation: 'open',
        source: signal.aborted ? 'aborted' : 'store',
        detail: `GetObject failed (${describe(cause)})`,
        cause,
      });
    }
  };

  return {
    put: (key, body, sizeBytes, signal) =>
      Effect.tryPromise({
        try: () => put(key, body, sizeBytes, signal),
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
        try: () => openObject(key, signal),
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
    remove: (key) =>
      joined(
        async (abortSignal) => {
          await client.send(new DeleteObjectCommand({ Bucket, Key: nameOf(key) }), {
            abortSignal,
          });
        },
        (cause) =>
          new StorageFailure({
            operation: 'remove',
            source: 'store',
            detail: `DeleteObject failed (${describe(cause)})`,
            cause,
          }),
      ),
  };
};

/** One client for the layer's lifetime, destroyed on release. */
export const s3Layer = (
  settings: S3Settings,
  credentials: S3Credentials,
  internals: S3Internals = {},
): Layer.Layer<FileStorage, Error> =>
  Layer.scoped(
    FileStorage,
    Effect.acquireRelease(
      Effect.try({
        try: () =>
          new S3Client({
            ...clientConfig(settings, credentials),
            ...(internals.requestHandler === undefined
              ? {}
              : { requestHandler: internals.requestHandler }),
          }),
        catch: (cause) => cause as Error,
      }),
      (client) => Effect.sync(() => client.destroy()),
    ).pipe(Effect.map((client) => s3Storage(client, settings, internals))),
  );
