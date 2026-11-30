import { Readable } from 'node:stream';

import { Context, Effect, Exit, Layer, Scope } from 'effect';

import { S3Credentials } from '../src/infrastructure/config/credential.ts';
import type { S3Settings } from '../src/infrastructure/config/options.ts';
import { FileStorage, type FileStorageService } from '../src/infrastructure/file-storage/index.ts';
import { s3Layer } from '../src/infrastructure/file-storage/s3.ts';

/**
 * A fake S3 request handler: the SDK builds, signs, retries and parses as it would against a real
 * provider, and only the network exchange is replaced. It keeps objects and multipart uploads in
 * memory, reads every request body as a stream, honors the request's abort signal, and records each
 * request so a test can see what was sent, when, and how many were in flight.
 */

export type S3Request =
  | 'PutObject'
  | 'GetObject'
  | 'DeleteObject'
  | 'CreateMultipartUpload'
  | 'UploadPart'
  | 'CompleteMultipartUpload'
  | 'AbortMultipartUpload';

export interface Seen {
  readonly request: S3Request;
  readonly key: string;
  /** What the SDK handed the handler as the body, before it was read. */
  readonly bodyKind: 'none' | 'bytes' | 'stream';
  readonly bodyBytes?: number;
  readonly contentLength?: number;
  readonly partNumber?: number;
}

interface FakeRequest {
  readonly method: string;
  readonly path: string;
  readonly query: Record<string, string | string[] | null>;
  readonly headers: Record<string, string>;
  readonly body?: unknown;
}

interface FakeResponse {
  readonly statusCode: number;
  readonly headers: Record<string, string>;
  readonly body: Readable;
}

/**
 * A hook may answer instead of the store (an error status), hold the request open until its signal
 * aborts (`'hang'`), or let it through (`undefined`). `attempt` counts requests of this kind so far.
 */
export type Hook = (
  seen: Seen,
  attempt: number,
) => { readonly status: number; readonly code: string } | 'hang' | undefined;

const abortError = (): Error => Object.assign(new Error('Request aborted'), { name: 'AbortError' });

const xml = (
  statusCode: number,
  text: string,
  headers: Record<string, string> = {},
): FakeResponse => ({
  statusCode,
  headers: { 'content-type': 'application/xml', ...headers },
  body: Readable.from([Buffer.from(text)]),
});

const empty = (statusCode: number, headers: Record<string, string> = {}): FakeResponse => ({
  statusCode,
  headers,
  body: Readable.from([]),
});

const classify = (request: FakeRequest): S3Request => {
  const { method, query } = request;
  if (method === 'GET') return 'GetObject';
  if (method === 'DELETE') return 'uploadId' in query ? 'AbortMultipartUpload' : 'DeleteObject';
  if (method === 'POST')
    return 'uploads' in query ? 'CreateMultipartUpload' : 'CompleteMultipartUpload';
  return 'partNumber' in query ? 'UploadPart' : 'PutObject';
};

/** Reads a body the way a socket would: as a stream, failing when it closes early or the signal aborts. */
const readBody = (body: unknown, signal: AbortSignal | undefined): Promise<Buffer> => {
  if (body === undefined || body === null) return Promise.resolve(Buffer.alloc(0));
  if (typeof body === 'string' || body instanceof Uint8Array)
    return Promise.resolve(Buffer.from(body));
  const stream = body as Readable;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let ended = false;
    const finish = (error?: Error): void => {
      signal?.removeEventListener('abort', onAbort);
      stream.removeListener('data', onData);
      if (error === undefined) resolve(Buffer.concat(chunks));
      else reject(error);
    };
    const onAbort = (): void => finish(abortError());
    const onData = (chunk: Buffer): void => {
      chunks.push(chunk);
    };
    if (signal?.aborted === true) {
      finish(abortError());
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    stream.on('data', onData);
    stream.once('end', () => {
      ended = true;
      finish();
    });
    stream.once('close', () => {
      if (!ended) finish(new Error('the request body closed before it ended'));
    });
  });
};

export class FakeS3 {
  readonly objects = new Map<string, Buffer>();
  readonly uploads = new Map<string, Map<number, Buffer>>();
  readonly seen: Seen[] = [];
  /** Ordered events, for asserting what settled before what. */
  readonly events: string[] = [];
  inFlight = 0;
  maxInFlight = 0;
  hook: Hook | undefined;
  #nextUpload = 1;

  readonly handler = {
    metadata: { handlerProtocol: 'http/1.1' },
    handle: (request: FakeRequest, options?: { abortSignal?: AbortSignal }) =>
      this.#handle(request, options?.abortSignal).then((response) => ({ response })),
    updateHttpClientConfig: (): void => {},
    httpHandlerConfigs: (): Record<string, never> => ({}),
    destroy: (): void => {},
  };

  count(request: S3Request): number {
    return this.seen.filter((seen) => seen.request === request).length;
  }

  async #handle(request: FakeRequest, signal: AbortSignal | undefined): Promise<FakeResponse> {
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    const kind = classify(request);
    const key = decodeURIComponent(request.path.split('/').slice(2).join('/'));
    const body = request.body;
    const lengthHeader = request.headers['content-length'];
    const seen: Seen = {
      request: kind,
      key,
      bodyKind:
        body === undefined || body === null
          ? 'none'
          : typeof body === 'string' || body instanceof Uint8Array
            ? 'bytes'
            : 'stream',
      ...(lengthHeader === undefined ? {} : { contentLength: Number(lengthHeader) }),
      ...(kind === 'UploadPart' ? { partNumber: Number(request.query.partNumber) } : {}),
    };
    const attempt = this.count(kind);
    this.seen.push(seen);
    this.events.push(`${kind}:start`);
    try {
      const hooked = this.hook?.(seen, attempt);
      if (hooked === 'hang') {
        await new Promise<never>((_, reject) => {
          if (signal?.aborted === true) reject(abortError());
          signal?.addEventListener('abort', () => reject(abortError()), { once: true });
        });
      }
      if (hooked !== undefined && hooked !== 'hang') {
        return xml(
          hooked.status,
          `<Error><Code>${hooked.code}</Code><Message>fake</Message></Error>`,
        );
      }
      const bytes = await readBody(body, signal);
      (seen as { bodyBytes?: number }).bodyBytes = bytes.length;
      return this.#answer(kind, key, request, bytes);
    } catch (error) {
      this.events.push(`${kind}:aborted`);
      throw error;
    } finally {
      this.inFlight -= 1;
      this.events.push(`${kind}:settled`);
    }
  }

  #answer(kind: S3Request, key: string, request: FakeRequest, bytes: Buffer): FakeResponse {
    const uploadId = String(request.query.uploadId ?? '');
    switch (kind) {
      case 'PutObject':
        this.objects.set(key, bytes);
        return empty(200, { etag: '"put"' });
      case 'GetObject': {
        const object = this.objects.get(key);
        if (object === undefined) {
          return xml(404, '<Error><Code>NoSuchKey</Code><Message>missing</Message></Error>');
        }
        return {
          statusCode: 200,
          headers: { 'content-length': String(object.length) },
          body: Readable.from([object]),
        };
      }
      case 'DeleteObject':
        this.objects.delete(key);
        return empty(204);
      case 'CreateMultipartUpload': {
        const id = `upload-${this.#nextUpload++}`;
        this.uploads.set(id, new Map());
        return xml(
          200,
          `<InitiateMultipartUploadResult><Bucket>b</Bucket><Key>${key}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`,
        );
      }
      case 'UploadPart': {
        const parts = this.uploads.get(uploadId);
        if (parts === undefined) return xml(404, '<Error><Code>NoSuchUpload</Code></Error>');
        parts.set(Number(request.query.partNumber), bytes);
        return empty(200, { etag: `"part-${String(request.query.partNumber)}"` });
      }
      case 'CompleteMultipartUpload': {
        const parts = this.uploads.get(uploadId);
        if (parts === undefined) return xml(404, '<Error><Code>NoSuchUpload</Code></Error>');
        const ordered = [...parts.entries()].sort(([a], [b]) => a - b).map(([, part]) => part);
        this.objects.set(key, Buffer.concat(ordered));
        this.uploads.delete(uploadId);
        return xml(
          200,
          `<CompleteMultipartUploadResult><Key>${key}</Key><ETag>"done"</ETag></CompleteMultipartUploadResult>`,
        );
      }
      case 'AbortMultipartUpload':
        this.uploads.delete(uploadId);
        return empty(204);
    }
  }
}

export const FAKE_SETTINGS: S3Settings = {
  endpoint: 'http://s3.fake.test',
  region: 'fake-1',
  bucket: 'raphael',
  prefix: 'p/',
  forcePathStyle: true,
};

/** A scoped S3 store over the fake. `minimumPartSize` keeps multipart tests small. */
export const fakeS3Store = async (
  fake: FakeS3,
  minimumPartSize = 4_096,
): Promise<{ readonly service: FileStorageService; readonly close: () => Promise<void> }> => {
  const scope = Effect.runSync(Scope.make());
  const context = await Effect.runPromise(
    Layer.buildWithScope(
      s3Layer(FAKE_SETTINGS, S3Credentials.of('fake-access', 'fake-secret'), {
        requestHandler: fake.handler as never,
        minimumPartSize,
      }),
      scope,
    ),
  );
  return {
    service: Context.get(context, FileStorage),
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
};
