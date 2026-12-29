import type { Readable } from 'node:stream';

import type { RouteDescriptor } from '@raphael/contracts';
import type { Effect } from 'effect';

import type { PhotoPreview } from '../../modules/nodes/preview-service.ts';
import type { Db } from '../database/index.ts';
import type { FileStorage } from '../file-storage/index.ts';
import type { TransportError } from './errors.ts';

/**
 * What a capability publishes to the transport, and the only thing the transport knows about it.
 *
 * A capability owns its own registration: the address, the label it is known by in a log, the status
 * a success carries, and - crucially - the translation of its own tagged failures into a public
 * error. The host never inspects a capability error, never maps a tag to a status, and never decides
 * what a failure means. It runs the effect, writes the result, and reports the outcome.
 *
 * `label` exists because a log must never contain a request path. A path is caller-controlled text
 * that can carry anything a body can; the label is our own word for a route we published.
 */

/**
 * Operator-facing context for a failure the caller is not told about. Sanitized, in our own words,
 * and never containing submitted content, a driver message, or a cause chain.
 */
export interface OperationDiagnostic {
  readonly stage: string;
  readonly detail: string;
}

/** A capability failure, already projected. The transport writes `error` and logs `diagnostic`. */
export interface OperationFailure {
  readonly error: TransportError;
  /** Present only for failures an operator needs to see. Expected outcomes carry none. */
  readonly diagnostic?: OperationDiagnostic;
}

/** Everything an operation may require from the server's runtime. */
export type OperationEnv = Db | FileStorage | PhotoPreview;

/**
 * What an upload operation receives from the host. The host validated the headers' shape; the
 * operation owns what they mean. `body` is the request itself, unbuffered: the operation reads it but
 * never destroys it, because the host owns the connection.
 */
export interface UploadInput {
  readonly body: Readable;
  /** The validated `Content-Length`. */
  readonly sizeBytes: number;
  readonly contentType: string | undefined;
  readonly contentDisposition: string | undefined;
}

/** What a download operation hands the host: the headers' facts, and a body the host streams. */
export interface OpenedFile {
  /** Present for file downloads (sets `Content-Disposition`); omitted for inline previews. */
  readonly fileName?: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly body: Readable;
}

interface RouteCommon {
  readonly descriptor: RouteDescriptor;
  /** A fixed, caller-independent name for this route. The only route identity a log ever carries. */
  readonly label: string;
  /** 201 for a single-entity creation or an upload; 200 for reads and verification. */
  readonly successStatus: 200 | 201;
}

/** A JSON request answered with a JSON envelope. The operation does no network I/O. */
export interface JsonRoute extends RouteCommon {
  readonly kind: 'json';
  /**
   * Runs the operation against an undecoded body. The body is JSON that parsed; nothing has inspected
   * its shape, because the capability below owns the only decode.
   */
  readonly run: (body: unknown) => Effect.Effect<unknown, OperationFailure, OperationEnv>;
}

/**
 * A raw byte body answered with a JSON envelope. `signal` aborts when the connection goes away or the
 * finalize window expires; the host never interrupts the operation and answers from its exit.
 */
export interface UploadRoute extends RouteCommon {
  readonly kind: 'upload';
  readonly run: (
    input: UploadInput,
    signal: AbortSignal,
  ) => Effect.Effect<unknown, OperationFailure, OperationEnv>;
}

/** A JSON request answered with bytes. `signal` aborts when the connection goes away. */
export interface DownloadRoute extends RouteCommon {
  readonly kind: 'download';
  readonly run: (
    body: unknown,
    signal: AbortSignal,
  ) => Effect.Effect<OpenedFile, OperationFailure, OperationEnv>;
}

export type OperationRoute = JsonRoute | UploadRoute | DownloadRoute;
