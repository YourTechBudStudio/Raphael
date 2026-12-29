import { randomUUID } from 'node:crypto';
import type { Socket } from 'node:net';
import { Writable, type Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';

import { REQUEST_MAX_BYTES, UPLOAD_FINALIZE_WINDOW_MS } from '@raphael/contracts';
import { encodeContentDisposition } from '@raphael/contracts/nodes';
import { Effect, type Either, type Exit } from 'effect';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';

import type { ApiCredential } from '../config/index.ts';
import { exactLength } from '../file-storage/index.ts';
import { authenticate, authorizationFields } from './auth.ts';
import { readJsonBody } from './body.ts';
import {
  contentLengthRequired,
  envelopeOf,
  fileUnreadable,
  finalizeExpired,
  incompleteRequest,
  internalError,
  invalidQuery,
  methodNotAllowed,
  notAdmitting,
  payloadTooLarge,
  routeNotFound,
  statusOf,
  unauthorized,
  unsupportedMedia,
  unsupportedUploadEncoding,
  type TransportError,
} from './errors.ts';
import { UNMATCHED_ROUTE, methodLabel, type Logger } from './log.ts';
import { inspectMedia } from './media.ts';
import type {
  DownloadRoute,
  JsonRoute,
  OpenedFile,
  OperationEnv,
  OperationFailure,
  OperationRoute,
  UploadRoute,
} from './operation.ts';

/**
 * The HTTP host: one pipeline, shared by every capability.
 *
 * The order below is the whole design, and each step is where it is for a reason:
 *
 *   authenticate -> match route and method -> check the representation -> read a bounded body
 *   -> decode UTF-8 and JSON -> run the operation -> write one envelope
 *
 * Uploads and downloads share the first two steps and the envelope, and differ after: see the route
 * kinds below.
 *
 * Authentication is first so an unauthenticated caller cannot make the server buy a megabyte of
 * buffering, and cannot learn which addresses this server publishes. Route matching precedes the
 * representation check so a wrong method is answered as a wrong method rather than as bad JSON. The
 * body is read only once everything about the request's shape has been accepted.
 *
 * Express contributes the pipeline, the error channel, and `express.raw` - which owns stream
 * abortion, premature close, content-length mismatch, listener cleanup, and connection reuse. Those
 * are the parts worth not reimplementing. What Express does *not* get to own is anything meaningful:
 * no route is declared here, no failure is translated by its defaults, and its JSON parser is unused
 * because its parse errors quote the body.
 */

/** Per-request state. Kept in a WeakMap rather than on `res.locals`, which is untyped and shared. */
interface RequestState {
  readonly id: string;
  readonly startedAt: number;
  route?: OperationRoute;
}

export interface AppDependencies {
  readonly routes: readonly OperationRoute[];
  readonly credential: ApiCredential;
  /**
   * Runs one operation on the server's managed runtime. Exposed as a function rather than a runtime
   * object so this module cannot reach for anything else the runtime can do - it runs effects and
   * reads their exits, and has no way to build a layer, open a scope, or touch the database.
   */
  readonly runOperation: <A>(
    effect: Effect.Effect<A, never, OperationEnv>,
  ) => Promise<Exit.Exit<A, never>>;
  readonly logger: Logger;
  /** Called when an operation starts and finishes, so shutdown can wait for real work. */
  readonly track: <T>(work: Promise<T>) => Promise<T>;
  /**
   * Whether new work is admitted: not yet while storage is opening, and not once shutdown has begun.
   * Either refusal is `storage_busy`, which tells a client nothing was applied and to try again.
   */
  readonly admission: () => 'starting' | 'open' | 'stopping';
  /**
   * How long an upload may finalize once its whole body has arrived. Defaults to
   * UPLOAD_FINALIZE_WINDOW_MS; tests shorten it.
   */
  readonly finalizeWindowMs?: number;
  /**
   * How often an upload sends an interim `102 Processing` while storage finishes after the last
   * byte arrived. Defaults to 20 s; tests shorten it.
   */
  readonly heartbeatIntervalMs?: number;
}

const DEFAULT_HEARTBEAT_INTERVAL_MS = 20_000;

/**
 * Strictly decodes a `GET` download query string (`?id=<positive-int>` or `?path=<entity-path>`).
 * Rejects missing queries, unknown keys, duplicate keys, both `id` and `path`, malformed percent
 * encoding, and non-positive-safe-integer `id` values.
 */
const decodeDownloadQuery = (
  rawUrl: string,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: TransportError } => {
  const question = rawUrl.indexOf('?');
  if (question < 0) return { ok: false, error: invalidQuery() };
  const query = rawUrl.slice(question + 1);
  if (query.length === 0) return { ok: false, error: invalidQuery() };

  let idRaw: string | undefined;
  let pathRaw: string | undefined;
  for (const part of query.split('&')) {
    const equals = part.indexOf('=');
    if (equals <= 0) return { ok: false, error: invalidQuery() };
    let key: string;
    let value: string;
    try {
      key = decodeURIComponent(part.slice(0, equals));
      value = decodeURIComponent(part.slice(equals + 1));
    } catch {
      return { ok: false, error: invalidQuery() };
    }
    if (key === 'id') {
      if (idRaw !== undefined) return { ok: false, error: invalidQuery() };
      idRaw = value;
    } else if (key === 'path') {
      if (pathRaw !== undefined) return { ok: false, error: invalidQuery() };
      pathRaw = value;
    } else {
      return { ok: false, error: invalidQuery() };
    }
  }

  if ((idRaw === undefined) === (pathRaw === undefined)) {
    return { ok: false, error: invalidQuery() };
  }
  if (idRaw !== undefined) {
    if (!/^[1-9][0-9]*$/u.test(idRaw)) return { ok: false, error: invalidQuery() };
    const id = Number(idRaw);
    if (!Number.isSafeInteger(id)) return { ok: false, error: invalidQuery() };
    return { ok: true, value: { target: { id } } };
  }
  return { ok: true, value: { target: { path: pathRaw } } };
};

const STATE = new WeakMap<Request, RequestState>();

const stateOf = (req: Request): RequestState => {
  const existing = STATE.get(req);
  if (existing !== undefined) return existing;
  const created: RequestState = { id: randomUUID(), startedAt: Date.now() };
  STATE.set(req, created);
  return created;
};

const respond = (
  res: Response,
  status: number,
  payload: unknown,
  headers?: Readonly<Record<string, string>>,
): void => {
  if (res.writableEnded) return;
  if (headers !== undefined) res.set(headers);
  res.status(status).json(payload);
};

const rejectWith = (
  res: Response,
  error: TransportError,
  options?: { readonly closeConnection?: boolean },
): void => {
  // A refused caller must not keep uploading into this connection.
  if (options?.closeConnection === true) res.set('Connection', 'close');
  respond(res, statusOf(error), envelopeOf(error), error.headers);
};

/** Resolves once the response owns its connection's socket, or once `signal` aborts. */
const ownsSocket = (res: Response, signal: AbortSignal): Promise<void> =>
  res.socket !== null || signal.aborted
    ? Promise.resolve()
    : new Promise((resolve) => {
        const done = (): void => {
          res.removeListener('socket', done);
          signal.removeEventListener('abort', done);
          resolve();
        };
        res.once('socket', done);
        signal.addEventListener('abort', done, { once: true });
      });

/**
 * What the host knows about each connection: the requests it has seen on it, and the responses of
 * its uploads that are finalizing. Pipelined requests share one socket, and so one inactivity timer.
 */
interface Connection {
  readonly requests: Set<Request>;
  readonly finalizing: Set<Response>;
}
const CONNECTIONS = new WeakMap<Socket, Connection>();

const connectionOf = (socket: Socket): Connection => {
  const existing = CONNECTIONS.get(socket);
  if (existing !== undefined) return existing;
  const created: Connection = { requests: new Set(), finalizing: new Set() };
  CONNECTIONS.set(socket, created);
  return created;
};

/**
 * The server's `timeout` handler: what an inactive connection means. The inactivity timer is never
 * turned off. When it fires, the connection is closed, as Node does by default, unless the response
 * that currently owns the socket is a finalizing upload's and no request on it is still receiving.
 * That upload sends and receives nothing while storage finishes, and the finalize window bounds the
 * wait instead; its answer is the connection's next activity, which re-arms the timer.
 *
 * An upload finalizing behind another response is not the reason the connection is quiet: the
 * response that owns the socket is, and it keeps its own inactivity protection. So does a request
 * still receiving, whatever else shares the socket.
 */
export const socketTimedOut = (socket: Socket): void => {
  const connection = CONNECTIONS.get(socket);
  if (connection !== undefined) {
    const receiving = [...connection.requests].some((req) => !req.complete);
    const ownerFinalizing = [...connection.finalizing].some((res) => res.socket === socket);
    if (ownerFinalizing && !receiving) return;
  }
  socket.destroy();
};

/**
 * Destroys a source and waits until it has closed, so its cleanup is part of the transfer. `finished`
 * handles the source's `error`, so a source that fails while closing settles this instead of
 * becoming an uncaught exception; the failure needs no answer, because nothing was sent.
 */
const closeSource = async (source: Readable): Promise<void> => {
  const closed = finished(source);
  source.destroy();
  await closed.catch(() => undefined);
};

/** `0`, or a decimal with no leading zero, within the safe integer range. */
const CONTENT_LENGTH = /^(?:0|[1-9][0-9]*)$/u;

/**
 * An upload's headers, checked before a byte is read: no compression, and an exact length. Node's
 * parser has already refused a malformed length and a length beside `Transfer-Encoding` with its own
 * 400; what reaches here is a well-formed request this server still does not accept.
 */
const uploadHeaderRefusal = (req: Request): TransportError | undefined => {
  const encoding = req.headers['content-encoding']?.trim().toLowerCase();
  if (encoding !== undefined && encoding !== '' && encoding !== 'identity') {
    return unsupportedUploadEncoding();
  }
  if (req.headers['transfer-encoding'] !== undefined) return contentLengthRequired();
  const length = req.headers['content-length'];
  if (length === undefined || !CONTENT_LENGTH.test(length)) return contentLengthRequired();
  if (!Number.isSafeInteger(Number(length))) return contentLengthRequired();
  return undefined;
};

/**
 * Build the Express application.
 *
 * Everything about it that could vary is turned off: no `x-powered-by`, no ETag, no proxy trust, no
 * case-insensitive or trailing-slash address variants. A published descriptor names exactly one
 * address, and a request that does not match it is not quietly redirected to one that does. Nothing
 * here trusts a forwarded header to decide a connection was secure; TLS is terminated by the
 * operator's own infrastructure and this server never infers it.
 */
export const buildApp = (dependencies: AppDependencies): Express => {
  const { routes, credential, logger } = dependencies;
  const finalizeWindowMs = dependencies.finalizeWindowMs ?? UPLOAD_FINALIZE_WINDOW_MS;
  const heartbeatIntervalMs = dependencies.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;

  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('case sensitive routing', true);
  app.set('strict routing', true);
  app.set('trust proxy', false);
  app.set('query parser', false);

  const byPath = new Map(routes.map((route) => [route.descriptor.path, route]));

  // 1. Authenticate. Before the body, before the route, before the method.
  app.use((req: Request, res: Response, next: NextFunction) => {
    stateOf(req);
    const { requests } = connectionOf(req.socket);
    requests.add(req);
    req.once('close', () => requests.delete(req));
    // Read from the raw header list, not `req.headers.authorization`: Node keeps one repeated
    // `Authorization` field and discards the rest, so the collapsed value cannot tell a single
    // credential from two disagreeing ones.
    const outcome = authenticate(authorizationFields(req.rawHeaders), credential);
    if (outcome.ok) {
      next();
      return;
    }
    rejectWith(res, unauthorized(), { closeConnection: true });
  });

  // 2. Match the address and the method. An authenticated caller learns which is wrong.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const route = byPath.get(req.path);
    if (route === undefined) {
      rejectWith(res, routeNotFound(), { closeConnection: true });
      return;
    }
    if (req.method !== route.descriptor.method) {
      // HEAD reaches here like any other method and is answered like any other: 405 with `Allow`.
      // The response carries no body, which Node enforces for HEAD; there is no HEAD-shaped
      // exception in this server, only HEAD's own wire semantics.
      rejectWith(res, methodNotAllowed(route.descriptor.method), { closeConnection: true });
      return;
    }
    stateOf(req).route = route;
    next();
  });

  // 3. Check the representation before a byte of body is read. `GET` routes carry no request body;
  //    JSON routes carry application/json; an upload carries any media type, uncompressed, with an
  //    exact length.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const route = stateOf(req).route;
    if (route?.descriptor.method === 'GET') {
      next();
      return;
    }
    if (route?.kind === 'upload') {
      const refusal = uploadHeaderRefusal(req);
      if (refusal === undefined) {
        next();
        return;
      }
      rejectWith(res, refusal, { closeConnection: true });
      return;
    }
    const outcome = inspectMedia({
      contentType: req.headers['content-type'],
      contentEncoding: req.headers['content-encoding'],
    });
    if (outcome.ok) {
      next();
      return;
    }
    rejectWith(res, unsupportedMedia(outcome.reason), { closeConnection: true });
  });

  // 4. Read a bounded body. `type` accepts everything step 3 accepted, except uploads (streamed)
  //    and GET routes (no body). `inflate` is off so a compressed body is refused rather than
  //    expanded past the budget.
  app.use(
    express.raw({
      type: (req) => {
        const route = STATE.get(req as Request)?.route;
        return route?.kind !== 'upload' && route?.descriptor.method !== 'GET';
      },
      limit: REQUEST_MAX_BYTES,
      inflate: false,
    }),
  );

  /** Logs and refuses an operation that ended in a defect rather than a failure value. */
  const defect = (state: RequestState, label: string, res: Response, close: boolean): void => {
    logger.log('error', 'request.defect', {
      requestId: state.id,
      route: label,
      elapsedMs: Date.now() - state.startedAt,
    });
    rejectWith(res, internalError(), { closeConnection: close });
  };

  /** Logs a failure's diagnostic, when it carries one, and refuses with its public error. */
  const refuse = (
    state: RequestState,
    label: string,
    res: Response,
    failure: OperationFailure,
    close: boolean,
  ): void => {
    if (failure.diagnostic !== undefined) {
      logger.log('error', 'request.failed', {
        requestId: state.id,
        route: label,
        code: failure.error.code,
        stage: failure.diagnostic.stage,
        detail: failure.diagnostic.detail,
        elapsedMs: Date.now() - state.startedAt,
      });
    }
    rejectWith(res, failure.error, { closeConnection: close });
  };

  /**
   * The transfer's cancellation, owned here. It aborts only when the response closes before it was
   * fully written: the connection went away, including a forced shutdown's `closeAllConnections`.
   * Node emits that `close` for a pipelined response still queued behind another too. The request's
   * own `close` is never used, because Node fires it after a complete body too.
   */
  const transferSignal = (res: Response): { controller: AbortController; gone: () => boolean } => {
    const controller = new AbortController();
    let gone = false;
    res.once('close', () => {
      if (res.writableFinished) return;
      gone = true;
      controller.abort();
    });
    return { controller, gone: () => gone };
  };

  const runJson = (req: Request, res: Response, state: RequestState, route: JsonRoute): void => {
    const parsed = readJsonBody(req.body);
    if (!parsed.ok) {
      rejectWith(res, parsed.error);
      return;
    }

    void dependencies
      .track(dependencies.runOperation(Effect.either(route.run(parsed.value))))
      .then((exit) => {
        // The operation's own failures are values, not exits. An exit failure is a defect or an
        // interruption: the runtime was torn down under it, or something threw where nothing
        // should. Neither is a caller's fault and neither is described to them.
        if (exit._tag === 'Failure') {
          defect(state, route.label, res, false);
          return;
        }
        const result = exit.value;
        if (result._tag === 'Left') {
          refuse(state, route.label, res, result.left, false);
          return;
        }
        respond(res, route.successStatus, result.right);
      })
      .catch(() => defect(state, route.label, res, false));
  };

  /**
   * An upload: the request itself is the operation's body. Program design §4.9 gives each step's
   * reason; the order matters.
   */
  const runUpload = (
    req: Request,
    res: Response,
    state: RequestState,
    route: UploadRoute,
  ): void => {
    // Captured now, while it is set: a failed body can later clear `req.socket`.
    const socket: Socket = req.socket;
    const { controller, gone } = transferSignal(res);

    // Once the whole body has arrived, no byte moves while storage finishes. The connection counts
    // this upload's response as finalizing, so an inactivity timeout keeps it while that response
    // owns the socket (see `socketTimedOut`); the finalize window bounds the wait instead. An
    // interim `102 Processing` heartbeat keeps iOS background sessions from re-sending after ~65 s
    // of silence.
    const connection = connectionOf(socket);
    let expired = false;
    let finalizeTimer: NodeJS.Timeout | undefined;
    let heartbeatTimer: NodeJS.Timeout | undefined;
    const stopHeartbeat = (): void => {
      if (heartbeatTimer !== undefined) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = undefined;
      }
    };
    res.once('close', stopHeartbeat);
    const onEnd = (): void => {
      connection.finalizing.add(res);
      finalizeTimer = setTimeout(() => {
        expired = true;
        stopHeartbeat();
        controller.abort();
      }, finalizeWindowMs);
      finalizeTimer.unref();
      heartbeatTimer = setInterval(() => {
        if (res.headersSent || res.writableEnded || gone()) {
          stopHeartbeat();
          return;
        }
        // A pipelined response queued behind an earlier one does not own the socket yet; skip this
        // tick instead of stopping so heartbeats begin once it owns the socket.
        if (res.socket === null) return;
        res.writeProcessing();
      }, heartbeatIntervalMs);
      heartbeatTimer.unref();
    };
    req.once('end', onEnd);

    /**
     * Ends this upload's finalization once its operation settled, then answers. A body Node drains
     * after a refusal must not reach `onEnd` and count as finalizing again.
     */
    const answer = (write: (close: boolean) => void): void => {
      req.removeListener('end', onEnd);
      res.removeListener('close', stopHeartbeat);
      clearTimeout(finalizeTimer);
      stopHeartbeat();
      connection.finalizing.delete(res);
      if (gone()) return;
      // A refusal before the whole body arrived closes the connection, so the caller stops sending.
      write(!req.complete);
    };

    const input = {
      body: req,
      sizeBytes: Number(req.headers['content-length']),
      contentType: req.headers['content-type'],
      contentDisposition: req.headers['content-disposition'],
    };

    void dependencies
      .track(dependencies.runOperation(Effect.either(route.run(input, controller.signal))))
      .then((exit) => {
        // Answered from the operation's exit, never from the timer: a row recorded as the window
        // expired is still a 201.
        if (exit._tag === 'Failure') {
          answer((close) => defect(state, route.label, res, close));
          return;
        }
        const result = exit.value;
        if (result._tag === 'Left') {
          // The window's own refusal replaces only a storage failure it caused. Any other failure,
          // such as a failed insert after a stored object, is answered and logged as itself.
          const failure = result.left;
          answer((close) =>
            refuse(
              state,
              route.label,
              res,
              expired && failure.error.code === 'file_storage_unavailable'
                ? {
                    error: finalizeExpired(),
                    diagnostic: {
                      stage: 'files',
                      detail: `upload: the finalize window expired${failure.diagnostic === undefined ? '' : `; ${failure.diagnostic.detail}`}`,
                    },
                  }
                : failure,
              close,
            ),
          );
          return;
        }
        answer(() => respond(res, route.successStatus, result.right));
      })
      .catch(() => answer((close) => defect(state, route.label, res, close)));
  };

  const streamFailed = (state: RequestState, label: string): void => {
    logger.log('error', 'request.stream_failed', {
      requestId: state.id,
      route: label,
      elapsedMs: Date.now() - state.startedAt,
    });
  };

  /**
   * A download: a `GET` query request answered with bytes. The flushed `writeHead` is the
   * commitment point. Before it, every failure is a JSON error; after it, a failure destroys the
   * response with at least one byte missing, because `exactLength` holds the final byte until the
   * source ended cleanly. Tracked until the stream ends, so shutdown never releases storage under a
   * transfer.
   */
  const runDownload = (
    req: Request,
    res: Response,
    state: RequestState,
    route: DownloadRoute,
  ): void => {
    const parsed = decodeDownloadQuery(req.url);
    if (!parsed.ok) {
      rejectWith(res, parsed.error);
      return;
    }
    const { controller, gone } = transferSignal(res);

    const transfer = async (): Promise<void> => {
      // A pipelined response queued behind an earlier one does not own the socket yet. The operation
      // runs only once it does: committing earlier would buffer its head and bytes in the response,
      // where a failure destroys only the response and Node later sends the incomplete exchange on a
      // connection left open, and opening earlier would hold a source no one reads.
      await ownsSocket(res, controller.signal);
      if (gone()) return;
      const exit = await dependencies.runOperation(
        Effect.either(route.run(parsed.value, controller.signal)),
      );
      if (exit._tag === 'Failure') {
        defect(state, route.label, res, false);
        return;
      }
      const result: Either.Either<OpenedFile, OperationFailure> = exit.value;
      if (result._tag === 'Left') {
        refuse(state, route.label, res, result.left, dependencies.admission() === 'stopping');
        return;
      }
      const opened = result.right;
      if (gone()) {
        await closeSource(opened.body);
        return;
      }
      const headers: Record<string, string> = {
        'Content-Type': opened.mediaType,
        'Content-Length': String(opened.sizeBytes),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        ...(opened.fileName === undefined
          ? {}
          : { 'Content-Disposition': encodeContentDisposition(opened.fileName) }),
      };

      if (opened.sizeBytes === 0) {
        // Read to its end before any header: a `200` with `Content-Length: 0` is complete the
        // moment it is sent, so it must never be sent for a source that fails.
        try {
          await pipeline(
            opened.body,
            exactLength(0),
            new Writable({ write: (_chunk, _encoding, done) => done() }),
            { signal: controller.signal },
          );
        } catch {
          if (gone()) return;
          streamFailed(state, route.label);
          rejectWith(res, fileUnreadable());
          return;
        }
        if (gone()) return;
        res.writeHead(route.successStatus, headers);
        res.end();
        return;
      }

      res.writeHead(route.successStatus, headers);
      res.flushHeaders();
      // A client that goes away is a cancellation, not a failed source. The response's `close` hook
      // runs before `pipeline` learns of it, so a source or length failure is the one that errors
      // while the client is still there; `pipeline` then destroys the response itself.
      const length = exactLength(opened.sizeBytes);
      let broke = false;
      const onBreak = (): void => {
        if (!gone()) broke = true;
      };
      opened.body.once('error', onBreak);
      length.once('error', onBreak);
      try {
        await pipeline(opened.body, length, res);
      } catch {
        if (broke) streamFailed(state, route.label);
      }
    };

    void dependencies.track(transfer()).catch(() => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      defect(state, route.label, res, false);
    });
  };

  // 5. Decode and run.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const state = stateOf(req);
    const route = state.route;
    if (route === undefined) {
      next();
      return;
    }

    // Before any body byte of an upload is read: the body is still unread here.
    const admission = dependencies.admission();
    if (admission !== 'open') {
      // Storage is still opening, or shutdown began between matching and here. Refusing is more honest
      // than starting work that cannot run yet or that the drain is about to wait for. An upload's
      // unread body closes the connection too.
      rejectWith(res, notAdmitting(admission), {
        closeConnection: admission === 'stopping' || route.kind === 'upload',
      });
      return;
    }

    switch (route.kind) {
      case 'json':
        runJson(req, res, state, route);
        return;
      case 'upload':
        runUpload(req, res, state, route);
        return;
      case 'download':
        runDownload(req, res, state, route);
        return;
    }
  });

  // 6. Translate what the pipeline itself threw. `express.raw` is the only thing that reaches here
  //    under normal operation, and its error object can carry the body, so nothing from it is
  //    retained or printed - only its own `type`, which is the library's stable vocabulary.
  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    const state = stateOf(req);
    const type = (error as { type?: unknown }).type;
    const label = state.route?.label ?? UNMATCHED_ROUTE;

    if (type === 'entity.too.large') {
      rejectWith(res, payloadTooLarge(REQUEST_MAX_BYTES), { closeConnection: true });
      return;
    }
    if (type === 'request.aborted') {
      // The peer stopped sending. Nothing was decided about the content, because the content never
      // finished arriving - this is deliberately not reported as malformed JSON.
      rejectWith(res, incompleteRequest(), { closeConnection: true });
      return;
    }

    logger.log('error', 'request.unexpected', {
      requestId: state.id,
      route: label,
      method: methodLabel(req.method),
      elapsedMs: Date.now() - state.startedAt,
    });
    rejectWith(res, internalError(), { closeConnection: true });
  });

  return app;
};
