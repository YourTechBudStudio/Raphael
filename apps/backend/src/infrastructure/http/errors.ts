import {
  API_ERROR_STATUS,
  type ApiErrorCode,
  type ApiErrorDetails,
  type UnsupportedMediaReason,
} from '@raphael/contracts';

/**
 * Failures the transport produces on its own, before any operation runs.
 *
 * These are built from this module's own controlled fields. They are deliberately *not* routed
 * through a capability's error projection: a capability projects its own tagged failures, and casting
 * a transport condition into that family to reuse the function would put transport vocabulary inside
 * a capability's error contract and make each one able to produce the other's codes.
 *
 * Every message here is a fixed string chosen in this file. Nothing submitted is ever reflected: not
 * a path, not a header, not a byte of a body, not a parser's complaint about one. A caller learns
 * what was wrong with the shape of their request, never what the server read out of it.
 */

export interface TransportError {
  readonly code: ApiErrorCode;
  readonly message: string;
  /** Structured facts for a client to word the failure itself. Our own vocabulary only. */
  readonly details?: ApiErrorDetails;
  /** Response headers this failure requires. `405` has to name what the route does accept. */
  readonly headers?: Readonly<Record<string, string>>;
}

export const unauthorized = (): TransportError => ({
  code: 'unauthorized',
  message: 'A valid API key is required.',
});

export const routeNotFound = (): TransportError => ({
  code: 'route_not_found',
  message: 'This server publishes no operation at that address.',
});

export const methodNotAllowed = (allowed: 'POST' | 'GET' = 'POST'): TransportError => ({
  code: 'method_not_allowed',
  message: `This operation is invoked with ${allowed}.`,
  headers: { Allow: allowed },
});

export const invalidQuery = (): TransportError => ({
  code: 'invalid_input',
  message: 'The query must specify exactly one of id or path.',
  details: { field: 'target', reason: 'invalid' },
});

export type MediaRejection = UnsupportedMediaReason;

const MEDIA_MESSAGES: Readonly<Record<MediaRejection, string>> = {
  unsupported_media_type: 'Request bodies must be application/json.',
  unsupported_content_encoding:
    'Compressed request bodies are not accepted. Send the JSON uncompressed.',
  unsupported_charset: 'Request bodies must be encoded as UTF-8.',
};

export const unsupportedMedia = (reason: MediaRejection): TransportError => ({
  code: 'unsupported_media_type',
  message: MEDIA_MESSAGES[reason],
  details: { reason },
});

export const payloadTooLarge = (limit: number): TransportError => ({
  code: 'payload_too_large',
  message: `The request body is larger than the ${limit} bytes this server accepts.`,
  details: { limit },
});

/**
 * The body was received but is not a JSON document we can read.
 *
 * `malformed_json` carries no position, no fragment, and no parser message. A parse error's text
 * routinely quotes the input around the failure, which for this server means note content, so the
 * error object behind this is discarded rather than kept as a diagnostic cause.
 *
 * `invalid_utf8` is separate on purpose: bytes that are not the encoding the request declared is
 * different advice from a document that is valid UTF-8 and invalid JSON.
 */
export type BodyRejection = 'malformed_json' | 'invalid_utf8';

const BODY_MESSAGES: Readonly<Record<BodyRejection, string>> = {
  malformed_json: 'The request body is not a JSON document.',
  invalid_utf8: 'The request body is not valid UTF-8.',
};

export const invalidBody = (reason: BodyRejection): TransportError => ({
  code: 'invalid_input',
  message: BODY_MESSAGES[reason],
  details: { reason },
});

/**
 * An upload that stopped before the declared body arrived.
 *
 * Distinct from malformed JSON, and deliberately so: nothing was decided about the content, because
 * the content never finished arriving. The response is usually unobservable - the peer has already
 * gone - but the distinction is what keeps the diagnostic honest.
 */
export const incompleteRequest = (): TransportError => ({
  code: 'invalid_input',
  message: 'The request body did not finish arriving.',
  details: { reason: 'incomplete_body' },
});

/**
 * An upload without a usable `Content-Length`: absent, chunked, or not a plain decimal size. The size
 * is what the store checks the body against, so it is required before a byte is read.
 */
export const contentLengthRequired = (): TransportError => ({
  code: 'invalid_input',
  message:
    'An upload needs a Content-Length header with the exact size of the file, and cannot be sent in chunks.',
  details: { reason: 'content_length_required' },
});

/** A compressed upload. The stored bytes are exactly the bytes sent, so nothing is decoded. */
export const unsupportedUploadEncoding = (): TransportError => ({
  code: 'unsupported_media_type',
  message: "Compressed uploads are not accepted. Send the file's bytes uncompressed.",
  details: { reason: 'unsupported_content_encoding' },
});

/**
 * `file_storage_unavailable` has two owners, the file operations and this host, so its two fixed
 * messages are stated once here and the operations use them too.
 */
export const FILE_STORAGE_MESSAGES = {
  upload: 'The file could not be stored. Nothing was saved; try again.',
  download: "The file's stored bytes could not be read. Nothing was changed; try again.",
} as const;

/** An upload whose storage did not finish within the finalize window. Nothing was recorded. */
export const finalizeExpired = (): TransportError => ({
  code: 'file_storage_unavailable',
  message: FILE_STORAGE_MESSAGES.upload,
});

/** An empty file whose source failed, or yielded a byte, before any header was sent. */
export const fileUnreadable = (): TransportError => ({
  code: 'file_storage_unavailable',
  message: FILE_STORAGE_MESSAGES.download,
});

/** Storage is still opening, or shutdown has begun. Nothing was applied, and a retry is the right recovery. */
export const notAdmitting = (admission: 'starting' | 'stopping'): TransportError => ({
  code: 'storage_busy',
  message:
    admission === 'starting'
      ? 'The server is starting. Try again.'
      : 'The server is shutting down. Try again.',
});

export const internalError = (): TransportError => ({
  code: 'internal_error',
  message: 'The server could not complete the request.',
});

export const statusOf = (error: TransportError): number => API_ERROR_STATUS[error.code];

/** The wire envelope. Built field by field; no error instance is ever serialized. */
export const envelopeOf = (
  error: TransportError,
): {
  error: {
    readonly code: ApiErrorCode;
    readonly message: string;
    readonly details?: ApiErrorDetails;
  };
} => ({
  error: {
    code: error.code,
    message: error.message,
    ...(error.details === undefined ? {} : { details: error.details }),
  },
});
