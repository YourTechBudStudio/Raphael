/**
 * The one place a Raphael request is actually sent.
 *
 * The credential is captured in a closure and never travels in a payload, redirects are refused
 * rather than followed, ambient cookies are off, and one timer bounds the whole exchange rather than
 * just the wait for headers. The fetch implementation is injected, so each client states what it uses.
 */

import {
  UPLOAD_FINALIZE_WINDOW_MS,
  decodeApiErrorEnvelope,
  type Decoder,
  type RouteDescriptor,
} from '@raphael/contracts';
import {
  AUTHORIZATION_HEADER,
  authorizationHeaderValue,
  hasApiKey,
} from '@raphael/contracts/connection';
import { Either } from 'effect';

import {
  isEndpointRejection,
  parseEndpoint,
  routeUrl,
  type Endpoint,
  type EndpointRejection,
} from './endpoint.ts';
import {
  BodyFailure,
  fail,
  succeed,
  type ClientFailure,
  type ClientResult,
  type NetworkCause,
  type OperationEffect,
} from './failure.ts';

/**
 * The configured deadline. For a JSON request it bounds the whole exchange, not just the wait for
 * headers; for a file transfer it bounds inactivity instead, so a file's size never depends on it.
 */
export const DEFAULT_TIMEOUT_MS = 15_000;
/**
 * How long an upload waits for its answer once every byte has gone: the server's own finalization
 * window, plus a margin for the answer's way back. A healthy but slow storage completion is not a
 * stall.
 */
export const UPLOAD_ANSWER_WAIT_MS = UPLOAD_FINALIZE_WINDOW_MS + 30_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 120_000;

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface FileDownloadRequest {
  readonly url: string;
  /** Includes Authorization. The key is never passed separately. */
  readonly headers: Readonly<Record<string, string>>;
  readonly destinationUri: string;
  readonly signal: AbortSignal;
}

/** Resolves once the body is on disk at `destinationUri`. Rejects on any failure. */
export type FileDownloadSender = (request: FileDownloadRequest) => Promise<void>;

/** A request for a sender that is not JavaScript. Never carries Authorization, so it is safe to store. */
export interface PreparedRequest {
  readonly url: string;
  readonly method: 'POST';
  readonly headers: Readonly<Record<string, string>>;
}

export interface TransportOptions {
  /** Absolute URL of the server, optionally carrying a base path. */
  readonly endpoint: string;
  /** The full-access API key. Captured in a closure and never exposed again. */
  readonly apiKey: string;
  readonly fetch: FetchLike;
  readonly fileDownload?: FileDownloadSender;
  readonly timeoutMs?: number;
}

export type TransportRejection =
  | EndpointRejection
  | { readonly reason: 'api_key_missing'; readonly message: string }
  | { readonly reason: 'timeout_out_of_range'; readonly message: string };

export interface Transport {
  readonly endpoint: Endpoint;
  readonly timeoutMs: number;
  /** Internal: capabilities call `invoke`, callers never do. */
  readonly invoke: <A>(call: OperationCall<A>) => Promise<ClientResult<A>>;
  /** Internal: stream a file's bytes as a request body. Effect `write`. */
  readonly upload: <A>(call: UploadCall<A>) => Promise<ClientResult<A>>;
  /** Internal: ask for a file and receive its bytes as a stream. Effect `read`. */
  readonly download: (call: DownloadCall) => Promise<ClientResult<DownloadAnswer>>;
  /** Internal: download a file straight to a disk path via the injected platform sender. */
  readonly downloadToFile: (call: FileDownloadCall) => Promise<ClientResult<void>>;
}

export interface OperationCall<A> {
  readonly route: { readonly method: 'POST'; readonly path: string };
  /**
   * Whether the operation changes stored state. Every route is a POST, so only the capability knows;
   * it decides what a failure after sending means for the caller.
   */
  readonly effect: OperationEffect;
  /** Already decoded and detached by the capability. Serialized here, once. */
  readonly body: unknown;
  readonly decode: Decoder<A>;
  /** The status a successful answer must carry. Anything else is not a success. */
  readonly successStatus: number;
  readonly signal?: AbortSignal;
}

/**
 * A request whose body is a file's bytes. The deadline restarts on every chunk pulled; once the body
 * has ended, the wait for the answer is `UPLOAD_ANSWER_WAIT_MS`.
 */
export interface UploadCall<A> {
  readonly route: RouteDescriptor;
  /** The file's own headers: `content-type` and `content-disposition`. */
  readonly headers: Readonly<Record<string, string>>;
  /** Read once, by the transport. Cancelled if the exchange ends before it does. */
  readonly body: ReadableStream<Uint8Array>;
  /** Sent as `content-length`. A body of any other length fails the request. */
  readonly sizeBytes: number;
  readonly decode: Decoder<A>;
  readonly successStatus: number;
  readonly signal?: AbortSignal;
}

/** A request for a file's bytes over GET. Its deadline covers the wait for headers, then each read. */
export interface DownloadCall {
  readonly route: RouteDescriptor;
  /** Encoded query string without leading `?` (e.g. `id=42` or `path=%2Fwork%2Fa.pdf`). */
  readonly query: string;
  readonly signal?: AbortSignal;
}

/** A request to download a file directly to a disk URI through `TransportOptions.fileDownload`. */
export interface FileDownloadCall {
  readonly route: RouteDescriptor;
  readonly query: string;
  readonly destinationUri: string;
  readonly signal?: AbortSignal;
}

/**
 * A `200` whose body has not been read. The caller calls exactly one of `body` or `discard`; either
 * way the exchange is released once, whatever ends it.
 */
export interface DownloadAnswer {
  readonly headers: Headers;
  /**
   * The body as exactly `sizeBytes` bytes. It errors only with a `BodyFailure`. Called at most once,
   * and only instead of `discard`.
   */
  readonly body: (sizeBytes: number) => ReadableStream<Uint8Array>;
  /** Releases the response without reading it: cancels the body and clears the timer. Never rejects. */
  readonly discard: () => Promise<void>;
}

/**
 * Build a transport, or explain why the configuration cannot be used.
 *
 * Configuration is validated and snapshotted here rather than read per request, so a caller mutating
 * its options object afterwards cannot change where a credential is sent.
 */
export const createTransport = (options: TransportOptions): Transport | TransportRejection => {
  const endpointInput = options.endpoint;
  const apiKey = options.apiKey;
  const fetchImpl = options.fetch;
  const fileDownloadImpl = options.fileDownload;
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const endpoint = parseEndpoint(endpointInput);
  if (isEndpointRejection(endpoint)) return endpoint;

  // A key is whatever the owner configured; the only thing that stops a request here is not having
  // one at all. A key that cannot travel in a header - anything outside Latin-1 - is deliberately
  // not refused here and will surface as a network failure at the first request instead.
  if (!hasApiKey(apiKey)) {
    return { reason: 'api_key_missing', message: 'An API key is required to talk to a server.' };
  }
  if (!Number.isSafeInteger(timeout) || timeout < MIN_TIMEOUT_MS || timeout > MAX_TIMEOUT_MS) {
    return {
      reason: 'timeout_out_of_range',
      message: `The timeout must be a whole number of milliseconds between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS}.`,
    };
  }

  const authorization = authorizationHeaderValue(apiKey);

  return {
    endpoint,
    timeoutMs: timeout,
    invoke: <A>(call: OperationCall<A>): Promise<ClientResult<A>> =>
      dispatch(fetchImpl, endpoint, authorization, timeout, call),
    upload: <A>(call: UploadCall<A>): Promise<ClientResult<A>> =>
      upload(fetchImpl, endpoint, authorization, timeout, call),
    download: (call: DownloadCall): Promise<ClientResult<DownloadAnswer>> =>
      download(fetchImpl, endpoint, authorization, timeout, call),
    downloadToFile: (call: FileDownloadCall): Promise<ClientResult<void>> =>
      downloadToFileThrough(fileDownloadImpl, endpoint, authorization, call),
  };
};

export const isTransportRejection = (
  value: Transport | TransportRejection,
): value is TransportRejection => 'reason' in value;

const badResponse = (effect: OperationEffect, message: string, status: number): ClientFailure => ({
  kind: 'bad_response',
  effect,
  delivery: 'answered',
  message,
  status,
});

/**
 * Failure codes that mean the connection was never established, so not a byte of the request reached
 * the server: the name did not resolve, nothing listened, the network had no route, the TLS handshake
 * failed, or the server's certificate was refused before anything was sent over it. Everything else that can fail during an
 * exchange might have happened after the request went out.
 */
const NOT_CONNECTED_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_FAIL',
  'EAI_NONAME',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EHOSTDOWN',
  'ENETDOWN',
  'EADDRNOTAVAIL',
  'UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  // The handshake failed before it completed: https spoken to an http server, or no shared protocol.
  // Nothing of the request can be written before a handshake completes.
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'ERR_SSL_PACKET_LENGTH_TOO_LONG',
  'ERR_SSL_UNSUPPORTED_PROTOCOL',
  'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION',
  'ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE',
]);

/**
 * Refusals a fetch implementation makes before it connects, recognizable only by their message.
 * `bad port` is the Fetch standard's port blocklist (undici words it exactly so): nothing is opened.
 */
const NOT_CONNECTED_MESSAGES: ReadonlySet<string> = new Set(['bad port']);

const codeOf = (value: unknown): string | undefined => {
  const code = (value as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
};

/**
 * The host name lookup itself failed, whatever code it gave: nothing can be sent before a name
 * resolves. A name longer than DNS allows fails here with `EINVAL`, a code that alone proves nothing.
 */
const lookupFailed = (value: unknown): boolean =>
  (value as { syscall?: unknown } | null)?.syscall === 'getaddrinfo';

/**
 * Whether a failed `fetch` provably never sent the request.
 *
 * Only a socket error carried as the cause can prove it, and only one of the codes above. A connection
 * attempt to several addresses carries every attempt's error, and was not sent only if none connected.
 * A failure with no cause proves nothing: some runtimes (React Native among them) throw one bare
 * `TypeError` for every network failure, before or after the request left.
 */
const neverSent = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false;
  const cause: unknown = error.cause;
  if (cause === undefined) return false;
  const code = codeOf(cause);
  if (code !== undefined) return NOT_CONNECTED_CODES.has(code) || lookupFailed(cause);
  if (cause instanceof Error && NOT_CONNECTED_MESSAGES.has(cause.message)) return true;
  const attempts = (cause as { errors?: unknown } | null)?.errors;
  return (
    Array.isArray(attempts) &&
    attempts.length > 0 &&
    attempts.every(
      (attempt) => NOT_CONNECTED_CODES.has(codeOf(attempt) ?? '') || lookupFailed(attempt),
    )
  );
};

const CAUSES: ReadonlyMap<string, NetworkCause> = new Map([
  ['ECONNREFUSED', 'refused'],
  ['ENOTFOUND', 'dns'],
  ['EAI_AGAIN', 'dns'],
  ['EAI_FAIL', 'dns'],
  ['EAI_NONAME', 'dns'],
  ['EHOSTUNREACH', 'unreachable'],
  ['ENETUNREACH', 'unreachable'],
  ['EHOSTDOWN', 'unreachable'],
  ['ENETDOWN', 'unreachable'],
  ['EADDRNOTAVAIL', 'unreachable'],
  ['ECONNRESET', 'reset'],
  ['EPIPE', 'reset'],
  ['UND_ERR_SOCKET', 'reset'],
  ['UND_ERR_CLOSED', 'reset'],
  ['EPROTO', 'tls'],
]);

/**
 * Codes that say the handshake worked and the server's certificate is what was refused: expired,
 * self-signed, from an unknown issuer, or for another name.
 */
const CERTIFICATE_CODE =
  /^(CERT_|UNABLE_TO_GET_ISSUER|UNABLE_TO_VERIFY_LEAF|DEPTH_ZERO_SELF_SIGNED|SELF_SIGNED_CERT|ERR_TLS_CERT_ALTNAME)/u;

/**
 * Whether an answer arrived that is not HTTP: undici's parser refusing the first bytes it read
 * ("Response does not match the HTTP/1.1 protocol"), as an SSH banner, a TLS server addressed with
 * `http://`, or any other protocol produces.
 */
const isParserFailure = (cause: unknown): boolean =>
  cause instanceof Error &&
  (cause.name === 'HTTPParserError' || (codeOf(cause)?.startsWith('HPE_') ?? false));

/**
 * What a failed `fetch` says about why, read from its cause's code. Certificate and TLS codes are
 * recognized by their families; a multi-address attempt counts only when every attempt agrees.
 */
const causeOf = (error: unknown): NetworkCause | undefined => {
  if (!(error instanceof Error)) return undefined;
  const classify = (code: string | undefined): NetworkCause | undefined => {
    if (code === undefined) return undefined;
    const known = CAUSES.get(code);
    if (known !== undefined) return known;
    if (CERTIFICATE_CODE.test(code)) return 'certificate';
    return /^(ERR_TLS_|ERR_SSL_)/u.test(code) ? 'tls' : undefined;
  };
  const cause: unknown = error.cause;
  if (isParserFailure(cause)) return 'not_http';
  if (cause instanceof Error && NOT_CONNECTED_MESSAGES.has(cause.message)) return 'blocked_port';
  if (lookupFailed(cause)) return 'dns';
  const direct = classify(codeOf(cause));
  if (direct !== undefined) return direct;
  const attempts = (cause as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(attempts) || attempts.length === 0) return undefined;
  const causes = new Set(attempts.map((attempt) => classify(codeOf(attempt))));
  return causes.size === 1 ? [...causes][0] : undefined;
};

/**
 * What the system said about a failed `fetch`: each underlying error's name, code and first line.
 * Messages from the socket and parser layers name codes and addresses, never what was exchanged.
 */
const systemErrorOf = (error: unknown): string | undefined => {
  if (!(error instanceof Error)) return undefined;
  const describe = (value: unknown): string | undefined => {
    if (!(value instanceof Error) && typeof value !== 'object') return undefined;
    const name = value instanceof Error ? value.name : 'Error';
    const code = codeOf(value);
    const message = value instanceof Error ? (value.message.split('\n')[0] ?? '') : '';
    return [
      name,
      code === undefined ? undefined : `(${code})`,
      message === '' ? undefined : `: ${message}`,
    ]
      .filter((part) => part !== undefined)
      .join(' ')
      .replace(' : ', ': ');
  };
  const cause: unknown = error.cause;
  const attempts = (cause as { errors?: unknown } | null)?.errors;
  const parts = Array.isArray(attempts) && attempts.length > 0 ? attempts : [cause ?? error];
  const described = parts.map(describe).filter((part): part is string => part !== undefined);
  return described.length === 0 ? undefined : described.join('; ');
};

/** The shape of an answer that could not be read, for diagnosis: never its content. */
const answerShape = (
  status: number,
  contentType: string | null | undefined,
  text: string,
  parsed: boolean,
): string => {
  const type = contentType ?? 'no content type';
  return `status ${status}, ${type.split(';')[0]}, ${new TextEncoder().encode(text).length} bytes, ${parsed ? 'JSON this request does not expect' : 'not JSON'}`;
};

/** The origin of a redirect's target, when it names an HTTP or HTTPS one. */
const redirectOriginOf = (response: Response, requestUrl: string): string | undefined => {
  const location = response.headers.get('location');
  if (location === null) return undefined;
  try {
    const target = new URL(location, requestUrl);
    return target.protocol === 'http:' || target.protocol === 'https:' ? target.origin : undefined;
  } catch {
    return undefined;
  }
};

/**
 * What every exchange shares, whatever its body: the caller's abort, one restartable deadline, and
 * the reading of a failed `fetch`. One per request; `release` ends it and runs once.
 */
interface Exchange {
  /** Aborts the `fetch` on the deadline or the caller's abort. */
  readonly signal: AbortSignal;
  readonly callerAborted: () => boolean;
  readonly timedOut: () => boolean;
  /** Start the deadline over, `ms` from now. */
  readonly arm: (ms: number) => void;
  /** Stop the deadline without ending the exchange. */
  readonly disarm: () => void;
  /** Clear the deadline and stop listening to the caller. Idempotent. */
  readonly release: () => void;
  /**
   * A failed `fetch`, or a failed read after it. A timeout or a cancellation cannot say how far the
   * request got, so neither claims it was not sent. `answerStarted` is set once a status has arrived,
   * after which nothing can have been unsent.
   */
  readonly failed: <A>(error: unknown, answerStarted: boolean) => ClientResult<A>;
}

const openExchange = (effect: OperationEffect, signal: AbortSignal | undefined): Exchange => {
  // A function rather than a property test: `aborted` flips while this code is suspended.
  const callerAborted = (): boolean => signal?.aborted ?? false;
  // `AbortSignal.timeout` and `AbortSignal.any` are not dependable on every runtime this targets.
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let released = false;
  const disarm = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const onCallerAbort = (): void => controller.abort();
  signal?.addEventListener('abort', onCallerAbort, { once: true });

  return {
    signal: controller.signal,
    callerAborted,
    timedOut: () => timedOut,
    arm: (ms) => {
      disarm();
      if (released) return;
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, ms);
    },
    disarm,
    release: () => {
      if (released) return;
      released = true;
      disarm();
      signal?.removeEventListener('abort', onCallerAbort);
    },
    failed: <A>(error: unknown, answerStarted: boolean): ClientResult<A> => {
      if (timedOut) {
        return fail({
          kind: 'timeout',
          effect,
          delivery: 'unknown',
          message: 'The server did not answer in time.',
        });
      }
      if (callerAborted()) {
        return fail({
          kind: 'cancelled',
          effect,
          delivery: 'unknown',
          message: 'The request was cancelled.',
        });
      }
      const cause = causeOf(error);
      const diagnostic = systemErrorOf(error);
      return fail({
        kind: 'network',
        effect,
        delivery: !answerStarted && neverSent(error) ? 'not_sent' : 'unknown',
        message: 'The server could not be reached.',
        ...(cause === undefined ? {} : { cause }),
        ...(diagnostic === undefined ? {} : { diagnostic }),
      });
    },
  };
};

const cancelledBeforeSending = <A>(effect: OperationEffect): ClientResult<A> =>
  fail({
    kind: 'cancelled',
    effect,
    delivery: 'not_sent',
    message: 'The request was cancelled before it was sent.',
  });

/** The redirect refusal: following one would replay the credential at an address the server chose. */
const redirected = <A>(
  effect: OperationEffect,
  response: Response,
  url: string,
): ClientResult<A> => {
  const redirectOrigin = redirectOriginOf(response, url);
  return fail({
    ...badResponse(
      effect,
      'The server redirected the request. Point the endpoint at the final address.',
      response.status,
    ),
    ...(redirectOrigin === undefined ? {} : { redirectOrigin }),
  });
};

/** Read a whole JSON answer under the exchange's deadline and judge it as `call` expects. */
const readAnswer = async <A>(
  exchange: Exchange,
  response: Response,
  call: Pick<OperationCall<A>, 'effect' | 'decode' | 'successStatus'>,
): Promise<ClientResult<A>> => {
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    // The status arrived and the body did not: the server had the request, and its answer was lost.
    return exchange.failed(error, true);
  }
  return readResponse(response, text, call);
};

const dispatch = async <A>(
  fetchImpl: FetchLike,
  endpoint: Endpoint,
  authorization: string,
  timeoutMs: number,
  call: OperationCall<A>,
): Promise<ClientResult<A>> => {
  const { effect } = call;
  let payload: string;
  try {
    payload = JSON.stringify(call.body);
  } catch {
    return fail({
      kind: 'invalid_request',
      effect,
      delivery: 'not_sent',
      message: 'The request could not be serialized.',
    });
  }
  if (call.signal?.aborted === true) return cancelledBeforeSending(effect);

  const exchange = openExchange(effect, call.signal);
  exchange.arm(timeoutMs);
  try {
    let response: Response;
    const url = routeUrl(endpoint, call.route.path);
    try {
      response = await fetchImpl(url, {
        method: call.route.method,
        headers: {
          [AUTHORIZATION_HEADER]: authorization,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: payload,
        redirect: 'manual',
        credentials: 'omit',
        signal: exchange.signal,
      });
    } catch (error) {
      return exchange.failed(error, false);
    }
    if (isRedirect(response)) return redirected(effect, response, url);
    return await readAnswer(exchange, response, call);
  } finally {
    exchange.release();
  }
};

/**
 * A file transfer's body could not be what the request declared. It errors the request body, so it
 * reaches the caller as `fetch`'s rejection and is classified like any other failed exchange.
 */
class UploadLengthMismatch extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UploadLengthMismatch';
  }
}

/**
 * Stream a file's bytes as the request body.
 *
 * One reader owns the caller's body, so the transport, not `fetch`, decides when it is cancelled.
 * Every chunk pulled restarts the deadline; the end of the body switches it to the wait for the
 * server's finalization. An answer that arrives before the body has ended wins: the server decided
 * without the rest, so the rest is cancelled and its length is no longer checked.
 */
const upload = async <A>(
  fetchImpl: FetchLike,
  endpoint: Endpoint,
  authorization: string,
  timeoutMs: number,
  call: UploadCall<A>,
): Promise<ClientResult<A>> => {
  const effect: OperationEffect = 'write';
  if (call.signal?.aborted === true) {
    call.body.cancel().catch(() => undefined);
    return cancelledBeforeSending(effect);
  }

  const exchange = openExchange(effect, call.signal);
  const source = call.body.getReader();
  // Ended, failed or cancelled: there is nothing left to release.
  let sourceSettled = false;
  let answered = false;
  let sent = 0;
  const releaseSource = (): void => {
    if (sourceSettled) return;
    sourceSettled = true;
    source.cancel().catch(() => undefined);
  };

  const counted = new ReadableStream<Uint8Array>(
    {
      pull: async (controller) => {
        if (answered) return controller.close();
        exchange.arm(timeoutMs);
        let next: ReadableStreamReadResult<Uint8Array>;
        try {
          next = await source.read();
        } catch (error) {
          sourceSettled = true;
          return controller.error(error);
        }
        if (answered) return controller.close();
        if (next.done) {
          sourceSettled = true;
          if (sent !== call.sizeBytes) {
            return controller.error(
              new UploadLengthMismatch(
                `The file ended after ${sent} of its ${call.sizeBytes} bytes.`,
              ),
            );
          }
          exchange.arm(UPLOAD_ANSWER_WAIT_MS);
          return controller.close();
        }
        sent += next.value.byteLength;
        if (sent > call.sizeBytes) {
          releaseSource();
          return controller.error(
            new UploadLengthMismatch(`The file is longer than its ${call.sizeBytes} bytes.`),
          );
        }
        controller.enqueue(next.value);
      },
      cancel: () => releaseSource(),
    },
    { highWaterMark: 0 },
  );

  exchange.arm(timeoutMs);
  try {
    let response: Response;
    const url = routeUrl(endpoint, call.route.path);
    try {
      response = await fetchImpl(url, {
        method: call.route.method,
        headers: {
          ...call.headers,
          [AUTHORIZATION_HEADER]: authorization,
          'content-length': String(call.sizeBytes),
          accept: 'application/json',
        },
        body: counted,
        // A streamed request body: sent as it is pulled, and the answer may come before it ends.
        duplex: 'half',
        redirect: 'manual',
        credentials: 'omit',
        signal: exchange.signal,
      } as RequestInit);
    } catch (error) {
      return exchange.failed(error, false);
    }
    answered = true;
    releaseSource();
    // The answer itself is small JSON; reading it is bounded by the ordinary deadline again.
    exchange.arm(timeoutMs);
    if (isRedirect(response)) return redirected(effect, response, url);
    return await readAnswer(exchange, response, { ...call, effect });
  } finally {
    exchange.release();
    releaseSource();
  }
};

/** Never consulted: only a non-`200` download answer is read as JSON. */
const noJsonSuccess: Decoder<never> = () => {
  throw new Error('A download success is not read as JSON.');
};

/**
 * Ask for a file over GET. A `200` comes back unread, as a `DownloadAnswer`; anything else is read
 * as the JSON error it should be, exactly as `dispatch` reads it.
 */
const download = async (
  fetchImpl: FetchLike,
  endpoint: Endpoint,
  authorization: string,
  timeoutMs: number,
  call: DownloadCall,
): Promise<ClientResult<DownloadAnswer>> => {
  const effect: OperationEffect = 'read';
  if (call.signal?.aborted === true) return cancelledBeforeSending(effect);

  const exchange = openExchange(effect, call.signal);
  exchange.arm(timeoutMs);
  const url = `${routeUrl(endpoint, call.route.path)}?${call.query}`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: call.route.method,
      headers: {
        [AUTHORIZATION_HEADER]: authorization,
      },
      redirect: 'manual',
      credentials: 'omit',
      signal: exchange.signal,
    });
  } catch (error) {
    const failed = exchange.failed<DownloadAnswer>(error, false);
    exchange.release();
    return failed;
  }
  if (isRedirect(response) || response.status !== 200) {
    try {
      if (isRedirect(response)) {
        response.body?.cancel().catch(() => undefined);
        return redirected(effect, response, url);
      }
      return await readAnswer(exchange, response, {
        effect,
        decode: noJsonSuccess,
        successStatus: 200,
      });
    } finally {
      exchange.release();
    }
  }
  // From here the deadline runs only while a read is pending.
  exchange.disarm();
  return succeed(answerOf(exchange, response, timeoutMs));
};

const downloadToFileThrough = async (
  sender: FileDownloadSender | undefined,
  endpoint: Endpoint,
  authorization: string,
  call: FileDownloadCall,
): Promise<ClientResult<void>> => {
  const effect: OperationEffect = 'read';
  if (sender === undefined) {
    return fail({
      kind: 'invalid_request',
      effect,
      delivery: 'not_sent',
      message: 'This client is not configured to download files directly to disk.',
    });
  }
  if (call.signal?.aborted === true) return cancelledBeforeSending(effect);
  const callerAborted = (): boolean => call.signal?.aborted ?? false;
  const signal = call.signal ?? new AbortController().signal;
  const url = `${routeUrl(endpoint, call.route.path)}?${call.query}`;
  try {
    await sender({
      url,
      headers: { [AUTHORIZATION_HEADER]: authorization },
      destinationUri: call.destinationUri,
      signal,
    });
  } catch {
    if (callerAborted()) {
      return fail({
        kind: 'cancelled',
        effect,
        delivery: 'unknown',
        message: 'The download was cancelled.',
      });
    }
    return fail({
      kind: 'bad_response',
      effect,
      delivery: 'unknown',
      message: 'The file could not be downloaded. Try again.',
      diagnostic: 'native file download failed',
    });
  }
  if (callerAborted()) {
    return fail({
      kind: 'cancelled',
      effect,
      delivery: 'unknown',
      message: 'The download was cancelled.',
    });
  }
  return succeed(undefined);
};

const bodyFailure = (
  kind: ClientFailure['kind'],
  message: string,
  extra: Pick<ClientFailure, 'cause' | 'diagnostic'> = {},
): BodyFailure =>
  new BodyFailure({ kind, effect: 'read', delivery: 'answered', status: 200, message, ...extra });

/** Why a read of a body that had begun failed: the deadline, the caller, or the connection. */
const readFailure = (exchange: Exchange, error: unknown): BodyFailure => {
  if (exchange.timedOut()) {
    return bodyFailure('timeout', 'The server stopped sending the file.');
  }
  if (exchange.callerAborted()) return bodyFailure('cancelled', 'The download was cancelled.');
  const cause = causeOf(error);
  const diagnostic = systemErrorOf(error);
  return bodyFailure('network', 'The connection was lost while the file was downloading.', {
    ...(cause === undefined ? {} : { cause }),
    ...(diagnostic === undefined ? {} : { diagnostic }),
  });
};

/**
 * A `200` whose body is owned by one reader, with no transform in between: a transform would pass
 * the raw upstream error through rather than a `BodyFailure`.
 *
 * Release runs once, on whichever terminal path comes first: a clean end, a failure, the consumer's
 * cancel, or `discard`. It clears the deadline, stops listening to the caller, and cancels the
 * upstream unless it ended cleanly. A cancel that rejects is swallowed, so release never replaces the
 * outcome it follows.
 */
const answerOf = (exchange: Exchange, response: Response, timeoutMs: number): DownloadAnswer => {
  const upstream = response.body;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let upstreamEnded = false;
  let released: Promise<void> | undefined;
  const release = (): Promise<void> => {
    if (released !== undefined) return released;
    exchange.release();
    const target = reader ?? upstream;
    released =
      upstreamEnded || target === null
        ? Promise.resolve()
        : target.cancel().then(
            () => undefined,
            () => undefined,
          );
    return released;
  };

  const body = (sizeBytes: number): ReadableStream<Uint8Array> => {
    reader = upstream?.getReader();
    let received = 0;
    const failWith = (
      controller: ReadableStreamDefaultController<Uint8Array>,
      failure: BodyFailure,
    ): void => {
      void release();
      controller.error(failure);
    };
    return new ReadableStream<Uint8Array>(
      {
        pull: async (controller) => {
          if (reader === undefined) {
            upstreamEnded = true;
            if (sizeBytes === 0) {
              void release();
              return controller.close();
            }
            return failWith(controller, lengthFailure(0, sizeBytes));
          }
          exchange.arm(timeoutMs);
          let next: ReadableStreamReadResult<Uint8Array>;
          try {
            next = await reader.read();
          } catch (error) {
            exchange.disarm();
            if (released !== undefined) return;
            return failWith(controller, readFailure(exchange, error));
          }
          exchange.disarm();
          // The consumer cancelled while this read was pending; the stream is already closed.
          if (released !== undefined) return;
          if (next.done) {
            upstreamEnded = true;
            if (received !== sizeBytes) {
              return failWith(controller, lengthFailure(received, sizeBytes));
            }
            void release();
            return controller.close();
          }
          received += next.value.byteLength;
          if (received > sizeBytes) return failWith(controller, lengthFailure(received, sizeBytes));
          controller.enqueue(next.value);
        },
        cancel: () => release(),
      },
      { highWaterMark: 0 },
    );
  };

  return { headers: response.headers, body, discard: release };
};

const lengthFailure = (received: number, declared: number): BodyFailure =>
  bodyFailure(
    'bad_response',
    received > declared
      ? `The server sent more than the ${declared} bytes it declared for the file.`
      : `The server's answer ended after ${received} of the ${declared} bytes it declared for the file.`,
  );

/** `redirect: 'manual'` can surface a redirect as an opaque response with status 0. */
const isRedirect = (response: Response): boolean =>
  response.type === 'opaqueredirect' ||
  (response.status !== 304 && response.status >= 300 && response.status < 400);

const parseJson = (text: string): { readonly value: unknown } | undefined => {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
};

/** Validates an endpoint string for a prepared request, or returns a local `invalid_request`. */
export const parsePreparedEndpoint = (endpoint: string): ClientResult<Endpoint> => {
  const parsed = parseEndpoint(endpoint);
  if (isEndpointRejection(parsed)) {
    return fail({
      kind: 'invalid_request',
      effect: 'write',
      delivery: 'not_sent',
      message: parsed.message,
    });
  }
  return succeed(parsed);
};

/** Builds a credential-free JSON POST request for the native background uploader. */
export const preparedJsonPost = (
  endpoint: Endpoint,
  path: string,
  payload: unknown,
): ClientResult<PreparedRequest & { readonly body: string }> =>
  succeed({
    url: routeUrl(endpoint, path),
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

/**
 * Shared response decoding and classification path used by `invoke` (via `readResponse`) and by
 * `readCreateAnswer` for raw answers journaled by the native background uploader.
 */
export const classifyResponse = <A>(
  raw: { readonly status: number; readonly body: string; readonly contentType?: string | null },
  call: Pick<OperationCall<A>, 'effect' | 'decode' | 'successStatus'>,
): ClientResult<A> => {
  const { status, body: text, contentType } = raw;
  const parsed = parseJson(text);
  const unreadable = (message: string): ClientResult<A> =>
    fail({
      ...badResponse(call.effect, message, status),
      diagnostic: answerShape(status, contentType, text, parsed !== undefined),
    });

  if (status === call.successStatus) {
    const decoded = parsed === undefined ? undefined : call.decode(parsed.value);
    if (decoded === undefined || Either.isLeft(decoded)) {
      return unreadable('The server answered with a result this client could not read.');
    }
    return succeed(decoded.right);
  }

  const envelope = parsed === undefined ? undefined : decodeApiErrorEnvelope(parsed.value);
  if (envelope === undefined || Either.isLeft(envelope)) {
    if (status < 400) {
      return unreadable(`The server answered ${status}, which this request does not expect.`);
    }
    // A proxy's page or a bare status: the status is all there is to go on.
    return fail({
      kind: 'http',
      effect: call.effect,
      delivery: 'answered',
      status,
      message: `The server answered ${status}.`,
      diagnostic: answerShape(status, contentType, text, parsed !== undefined),
    });
  }
  const { code, message, details } = envelope.right.error;
  return fail({
    kind: 'http',
    effect: call.effect,
    delivery: 'answered',
    status,
    code,
    message,
    ...(details === undefined ? {} : { details }),
  });
};

const readResponse = <A>(
  response: Response,
  text: string,
  call: Pick<OperationCall<A>, 'effect' | 'decode' | 'successStatus'>,
): ClientResult<A> =>
  classifyResponse(
    { status: response.status, body: text, contentType: response.headers.get('content-type') },
    call,
  );
