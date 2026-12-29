import {
  request as httpRequest,
  type Agent,
  type ClientRequest,
  type IncomingHttpHeaders,
} from 'node:http';
import { connect } from 'node:net';

import { FILE_ROUTES, encodeContentDisposition } from '@raphael/contracts/nodes';
import { Effect, Exit, Scope } from 'effect';

import { ApiCredential } from '../src/infrastructure/config/credential.ts';
import type { BackendOptions } from '../src/infrastructure/config/options.ts';
import { recordingLogger } from '../src/infrastructure/http/log.ts';
import { serve, type RunningServer, type ServeConfiguration } from '../src/server.ts';
import { tempDatabase, type TempDatabase } from './support.ts';

/**
 * Running a real server for a test.
 *
 * Every one of these listens on port 0, over a real on-disk database in a throwaway directory, and is
 * torn down before the test returns - the scope is closed in a `finally`, so a failing assertion
 * still releases the listener and the database. Nothing here starts a process that outlives the test.
 *
 * The key is a throwaway generated per server. It satisfies the length policy and appears in no
 * fixture, no log, and no committed file.
 */

export const testKey = (): string => `test-${'k'.repeat(40)}`;

export interface TestServer extends RunningServer {
  readonly key: string;
  readonly temp: TempDatabase;
  readonly logger: ReturnType<typeof recordingLogger>;
  readonly options: BackendOptions;
}

export const testOptions = (
  databasePath: string,
  overrides?: {
    readonly port?: number;
  },
): BackendOptions => ({
  server: { host: '127.0.0.1', port: overrides?.port ?? 0 },
  database: { databasePath },
  storage: { backend: 'disk' },
});

export interface WithServerOptions {
  /** Use this key instead of the generated one. Only for tests about the key policy itself. */
  readonly key?: string;
  /** Seed the database before the server opens it. Ownership is exclusive, so it cannot be done after. */
  readonly seed?: (databasePath: string) => void;
  /** Test knobs passed straight to `serve`: timers, and a storage double. */
  readonly serve?: Pick<
    ServeConfiguration,
    | 'drainMs'
    | 'finalizeWindowMs'
    | 'heartbeatIntervalMs'
    | 'socketTimeoutMs'
    | 'keepAliveTimeoutMs'
    | 'storageLayer'
    | 'previewDecodeTimeoutMs'
    | 'previewIdleTimeoutMs'
    | 'previewMaxInputBytes'
    | 'previewMaxPixels'
    | 'previewWorkerUrl'
  >;
}

export const withServer = async <T>(
  tag: string,
  body: (server: TestServer) => Promise<T>,
  options: WithServerOptions = {},
): Promise<T> => {
  const temp = tempDatabase(tag);
  options.seed?.(temp.file);

  const key = options.key ?? testKey();
  const logger = recordingLogger();
  const scope = Effect.runSync(Scope.make());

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
        }),
        scope,
      ),
    );
    return await body({ ...running, key, temp, logger, options: backendOptions });
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    temp.cleanup();
  }
};

/** A request against a running test server. Defaults to an authenticated JSON POST. */
export const call = async (
  server: Pick<TestServer, 'host' | 'port' | 'key'>,
  path: string,
  init: {
    readonly method?: string;
    readonly body?: string | Uint8Array;
    readonly headers?: Record<string, string>;
    readonly authorize?: boolean;
  } = {},
): Promise<{ status: number; headers: Headers; json: unknown; text: string }> => {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...init.headers,
  };
  if (init.authorize !== false) headers.authorization = `Bearer ${server.key}`;

  const response = await fetch(`http://${server.host}:${server.port}${path}`, {
    method: init.method ?? 'POST',
    headers,
    ...(init.body === undefined ? {} : { body: init.body }),
  });

  const text = await response.text();
  let json: unknown;
  try {
    json = text.length === 0 ? undefined : JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, headers: response.headers, json, text };
};

/**
 * Send a request over a raw socket, byte for byte.
 *
 * Needed wherever `fetch` cannot express the request: duplicated header fields, which undici refuses
 * to send, and header bytes outside Latin-1, which it refuses outright. Returns the raw response.
 */
export const rawRequest = (
  server: Pick<TestServer, 'host' | 'port'>,
  request: string | Buffer,
): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = connect(server.port, server.host, () => socket.write(request));
    let received = '';
    socket.on('data', (chunk) => {
      received += chunk.toString('utf8');
    });
    socket.once('close', () => resolve(received));
    socket.once('error', reject);
    setTimeout(() => socket.end(), 500).unref();
  });

/** The `error` object of an envelope, or a failed assertion naming what arrived instead. */
export const envelope = (payload: unknown): { code: string; message: string } => {
  const error = (payload as { error?: unknown } | undefined)?.error;
  if (error === undefined)
    throw new Error(`expected an error envelope, got ${JSON.stringify(payload)}`);
  return error as { code: string; message: string };
};

/** The upload request headers a first-party client sends for `fileName`. */
export const uploadHeaders = (
  server: Pick<TestServer, 'key'>,
  fileName: string,
  sizeBytes: number,
  extra: Record<string, string> = {},
): Record<string, string> => ({
  authorization: `Bearer ${server.key}`,
  'content-type': 'application/octet-stream',
  'content-disposition': encodeContentDisposition(fileName),
  'content-length': String(sizeBytes),
  ...extra,
});

/** An answered exchange, read in full. */
export interface Answer {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
  readonly json: unknown;
}

/**
 * An upload whose body the test sends by hand, over `node:http`, so it decides when bytes go out,
 * whether the body ends, and when the connection goes away. `answer` settles with the response, or
 * rejects when the connection failed first; it never waits for the body to be sent.
 */
export interface OpenUpload {
  readonly request: ClientRequest;
  readonly answer: Promise<Answer>;
  /** Settles when the request's socket closed. */
  readonly closed: Promise<void>;
}

export const openRequest = (
  server: Pick<TestServer, 'host' | 'port'>,
  path: string,
  headers: Record<string, string>,
  agent?: Agent,
  method: 'POST' | 'GET' = 'POST',
): OpenUpload => {
  const request = httpRequest({
    host: server.host,
    port: server.port,
    path,
    method,
    headers,
    ...(agent === undefined ? { agent: false } : { agent }),
  });
  let markClosed: () => void = () => {};
  const closed = new Promise<void>((resolve) => {
    markClosed = resolve;
  });
  request.once('socket', (socket) => socket.once('close', () => markClosed()));
  const answer = new Promise<Answer>((resolve, reject) => {
    request.once('error', reject);
    request.once('response', (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.once('error', reject);
      response.once('aborted', () => reject(new Error('the response was truncated')));
      response.once('end', () => {
        if (!response.complete) {
          reject(new Error('the response was truncated'));
          return;
        }
        const body = Buffer.concat(chunks);
        let json: unknown;
        try {
          json = body.length === 0 ? undefined : JSON.parse(body.toString('utf8'));
        } catch {
          json = undefined;
        }
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body, json });
      });
    });
  });
  // A test that only watches the connection must not leave a rejection unhandled.
  answer.catch(() => undefined);
  return { request, answer, closed };
};

/** Uploads `bytes` whole, over `node:http`. */
export const upload = (
  server: Pick<TestServer, 'host' | 'port' | 'key'>,
  fileName: string,
  bytes: Buffer,
  extra: Record<string, string> = {},
): Promise<Answer> => {
  const open = openRequest(
    server,
    FILE_ROUTES.upload.path,
    uploadHeaders(server, fileName, bytes.length, extra),
  );
  open.request.end(bytes);
  return open.answer;
};

/** Downloads a file over GET, over `node:http`. A truncated body rejects. */
export const download = (
  server: Pick<TestServer, 'host' | 'port' | 'key'>,
  target: { readonly id: number } | { readonly path: string },
): Promise<Answer> => {
  const query = 'id' in target ? `id=${target.id}` : `path=${encodeURIComponent(target.path)}`;
  const open = openRequest(
    server,
    `${FILE_ROUTES.download.path}?${query}`,
    { authorization: `Bearer ${server.key}` },
    undefined,
    'GET',
  );
  open.request.end();
  return open.answer;
};

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
