/**
 * The file capability, over HTTP: send a file's bytes, and receive them back.
 *
 * Like `@raphael/client/nodes`, each function checks what it can before sending, hands the request
 * to the transport, and decodes the answer. Bytes travel as web streams in both directions, so a
 * file's size is bounded by nothing here. Nothing in this module knows what produces or consumes
 * them: a CLI reads a local file into `upload`, and writes `download`'s body wherever it chooses.
 */

import {
  FILE_ROUTES,
  NODE_ROUTES,
  describeFileNameRejection,
  decodeCreateRequest,
  decodeDownloadRequest,
  decodeFileDeleteRequest,
  decodeFileDeleteResponse,
  decodePreviewRequest,
  decodeUploadResponse,
  encodeContentDisposition,
  fileNameFromContentDisposition,
  inspectFileName,
  inspectMediaType,
  invalidRequestIssueFrom,
  normalizeFileName,
  type DownloadRequestInput,
  type FileCreateRequestInput,
  type FileDeleteResponse,
  type FileDescriptor,
  type InvalidRequestIssue,
  type UploadResponse,
} from '@raphael/contracts/nodes';
import { Either } from 'effect';

import { get } from '../nodes/index.ts';
import { routeUrl } from '../shared/endpoint.ts';
import { BodyFailure, fail, succeed, type ClientResult } from '../shared/failure.ts';
import {
  parsePreparedEndpoint,
  preparedJsonPost,
  type PreparedRequest,
  type Transport,
} from '../shared/transport.ts';

export { BodyFailure };

/** A file to send. `body` is read once, to its end or until the exchange ends. */
export interface UploadFile {
  readonly body: ReadableStream<Uint8Array>;
  /** The exact number of bytes `body` yields. Any other count fails the upload. */
  readonly sizeBytes: number;
  readonly fileName: string;
  readonly mediaType: string;
}

/** Input to `prepareUpload`: metadata only, because bytes are read later by native code. */
export interface PrepareUploadInput {
  readonly fileName: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
}

/** Input to `prepareFileCreate`: `upload` is filled in by the native uploader; `requestId` is required. */
export type PreparedFileCreateInput = Omit<FileCreateRequestInput, 'upload' | 'requestId'> & {
  readonly requestId: string;
};

/** A downloaded file's description, with its bytes still to read. */
export interface DownloadedFile extends FileDescriptor {
  /** Errors only with a `BodyFailure`. The caller reads it to its end, or cancels it. */
  readonly body: ReadableStream<Uint8Array>;
}

const refused = <A>(issue: InvalidRequestIssue): ClientResult<A> =>
  fail({
    kind: 'invalid_request',
    effect: 'write',
    delivery: 'not_sent',
    message: 'The request is not valid.',
    issues: [issue],
  });

const validateUploadMetadata = (
  file: PrepareUploadInput,
): ClientResult<{ readonly fileName: string; readonly mediaType: string }> => {
  const fileName = normalizeFileName(file.fileName);
  const nameRejection = inspectFileName(fileName);
  if (nameRejection !== undefined) {
    return refused({ ...nameRejection, rule: describeFileNameRejection(nameRejection) });
  }
  const mediaType = inspectMediaType(file.mediaType);
  if (mediaType === undefined) return refused({ reason: 'media_type_invalid' });
  if (!Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0) {
    return refused({ reason: 'invalid', rule: 'a file size must be a whole number of bytes' });
  }
  return succeed({ fileName, mediaType });
};

/**
 * Prepares an upload request for a sender outside JavaScript (the native background uploader).
 * Applies the exact same metadata checks as `upload()` and never includes `Authorization`.
 */
export const prepareUpload = (
  endpoint: string,
  file: PrepareUploadInput,
): ClientResult<PreparedRequest> => {
  const parsed = parsePreparedEndpoint(endpoint);
  if (!parsed.ok) return parsed;
  const checked = validateUploadMetadata(file);
  if (!checked.ok) return checked;
  return succeed({
    url: routeUrl(parsed.value, FILE_ROUTES.upload.path),
    method: 'POST',
    headers: {
      'content-type': checked.value.mediaType,
      'content-disposition': encodeContentDisposition(checked.value.fileName),
      'content-length': String(file.sizeBytes),
      accept: 'application/json',
    },
  });
};

/**
 * Prepares a file-create request for the native background uploader. Validates every field against
 * the shared contract, requires `requestId`, omits `upload` from `body` (the native uploader fills
 * it in), and never includes `Authorization`.
 */
export const prepareFileCreate = (
  endpoint: string,
  request: PreparedFileCreateInput,
): ClientResult<PreparedRequest & { readonly body: string }> => {
  const parsed = parsePreparedEndpoint(endpoint);
  if (!parsed.ok) return parsed;
  if (typeof request !== 'object' || request === null || 'upload' in request) {
    return refused({ field: 'upload', reason: 'invalid' });
  }
  if (!('requestId' in request) || request.requestId === undefined) {
    return refused({ field: 'requestId', reason: 'invalid' });
  }
  const decoded = decodeCreateRequest({ ...request, upload: 1 });
  if (Either.isLeft(decoded)) {
    return refused(invalidRequestIssueFrom(decoded.left, request));
  }
  if (decoded.right.type !== 'resource' || decoded.right.kind !== 'file') {
    return refused({ field: 'kind', reason: 'invalid' });
  }
  const { upload: _upload, ...withoutUpload } = decoded.right;
  return preparedJsonPost(parsed.value, NODE_ROUTES.create.path, withoutUpload);
};

/**
 * Upload one file's bytes. Answers 201 with an upload ID that a later create or update attaches.
 *
 * The name and media type are refused before sending by the same inspections the server applies, so
 * nothing is streamed only to be refused for its headers. The body is never cancelled by a local
 * refusal; it is the caller's until it is handed to the transport.
 */
export const upload = async (
  transport: Transport,
  file: UploadFile,
  signal?: AbortSignal,
): Promise<ClientResult<UploadResponse>> => {
  const checked = validateUploadMetadata(file);
  if (!checked.ok) return checked;
  return transport.upload({
    route: FILE_ROUTES.upload,
    headers: {
      'content-type': checked.value.mediaType,
      'content-disposition': encodeContentDisposition(checked.value.fileName),
    },
    body: file.body,
    sizeBytes: file.sizeBytes,
    decode: decodeUploadResponse,
    successStatus: 201,
    ...(signal === undefined ? {} : { signal }),
  });
};

/** `content-length` as the transport received it: a plain decimal, safe integer. */
const sizeFrom = (header: string | null): number | undefined => {
  if (header === null || !/^\d+$/u.test(header)) return undefined;
  const size = Number(header);
  return Number.isSafeInteger(size) ? size : undefined;
};

const downloadQueryFor = (target: { readonly id: number } | { readonly path: string }): string =>
  'id' in target ? `id=${target.id}` : `path=${encodeURIComponent(target.path)}`;

/**
 * Download one file over GET. The descriptor comes from the answer's headers; the bytes are a
 * stream that errors unless it ends at exactly the declared size.
 *
 * An answer whose headers do not describe a file is released unread and reported as `bad_response`
 * with its `200`, so a caller reads it as an unreadable success rather than a missing server.
 */
export const download = async (
  transport: Transport,
  request: DownloadRequestInput,
  signal?: AbortSignal,
): Promise<ClientResult<DownloadedFile>> => {
  const decoded = decodeDownloadRequest(request);
  if (Either.isLeft(decoded)) {
    return fail({
      kind: 'invalid_request',
      effect: 'read',
      delivery: 'not_sent',
      message: 'The request is not valid.',
      issues: [invalidRequestIssueFrom(decoded.left, request)],
    });
  }
  const answered = await transport.download({
    route: FILE_ROUTES.download,
    query: downloadQueryFor(decoded.right.target),
    ...(signal === undefined ? {} : { signal }),
  });
  if (!answered.ok) return answered;
  const answer = answered.value;
  const { headers } = answer;
  const fileName = fileNameFromContentDisposition(headers.get('content-disposition') ?? undefined);
  const mediaType = headers.get('content-type') ?? undefined;
  const sizeBytes = sizeFrom(headers.get('content-length'));
  if (fileName === undefined || mediaType === undefined || sizeBytes === undefined) {
    await answer.discard();
    const missing = [
      fileName === undefined ? 'name' : undefined,
      mediaType === undefined ? 'media type' : undefined,
      sizeBytes === undefined ? 'size' : undefined,
    ].filter((part) => part !== undefined);
    return fail({
      kind: 'bad_response',
      effect: 'read',
      delivery: 'answered',
      status: 200,
      message: 'The server answered with a file this client could not read.',
      diagnostic: `status 200, no readable file ${missing.join(', ')}`,
    });
  }
  return succeed({ fileName, mediaType, sizeBytes, body: answer.body(sizeBytes) });
};

/**
 * Downloads one file straight to disk through `TransportOptions.fileDownload`.
 *
 * Because native downloaders hide the server's error body, a non-cancelled failure makes one `get`
 * for the node to learn the real reason. If that `get` fails, its failure is returned unchanged. If
 * that `get` succeeds, the server is reachable, so this returns a `bad_response` with
 * `delivery: 'unknown'` and no status or code (which keeps reachability online without inventing an
 * HTTP status).
 */
export const downloadToFile = async (
  transport: Transport,
  target: { readonly id: number },
  destinationUri: string,
  signal?: AbortSignal,
): Promise<ClientResult<void>> => {
  const decoded = decodeDownloadRequest({ target });
  if (Either.isLeft(decoded) || !('id' in decoded.right.target)) {
    return fail({
      kind: 'invalid_request',
      effect: 'read',
      delivery: 'not_sent',
      message: 'The request is not valid.',
      issues: Either.isLeft(decoded)
        ? [invalidRequestIssueFrom(decoded.left, { target })]
        : [{ field: 'target', reason: 'invalid' }],
    });
  }
  if (typeof destinationUri !== 'string' || destinationUri.trim().length === 0) {
    return fail({
      kind: 'invalid_request',
      effect: 'read',
      delivery: 'not_sent',
      message: 'The destination path is not valid.',
    });
  }

  const result = await transport.downloadToFile({
    route: FILE_ROUTES.download,
    query: downloadQueryFor(decoded.right.target),
    destinationUri,
    ...(signal === undefined ? {} : { signal }),
  });
  if (result.ok) return result;
  if (result.failure.kind === 'cancelled' || result.failure.kind === 'invalid_request') {
    return result;
  }

  const probe = await get(transport, { target: { id: decoded.right.target.id } }, signal);
  if (signal?.aborted === true) {
    return fail({
      kind: 'cancelled',
      effect: 'read',
      delivery: 'unknown',
      message: 'The download was cancelled.',
    });
  }
  if (!probe.ok) return probe;

  return fail({
    kind: 'bad_response',
    effect: 'read',
    delivery: 'unknown',
    message: 'The file could not be downloaded. Try again.',
    diagnostic: 'file download failed after node read succeeded',
  });
};

/**
 * Downloads one photo's JPEG preview straight to disk through `TransportOptions.fileDownload`.
 *
 * Unlike `downloadToFile`, this does not issue a follow-up `get` probe when the native downloader
 * fails: `transport.downloadToFile` returns `bad_response` for every non-cancelled native failure
 * (including `404 preview_unavailable` and offline network errors), so a failure from this
 * operation says nothing about whether the server can be reached. Callers must not feed preview
 * failures into reachability tracking and should simply draw the fallback card.
 */
export const downloadPreviewToFile = async (
  transport: Transport,
  target: { readonly id: number },
  destinationUri: string,
  signal?: AbortSignal,
): Promise<ClientResult<void>> => {
  const decoded = decodePreviewRequest({ target });
  if (Either.isLeft(decoded)) {
    return fail({
      kind: 'invalid_request',
      effect: 'read',
      delivery: 'not_sent',
      message: 'The request is not valid.',
      issues: [invalidRequestIssueFrom(decoded.left, { target })],
    });
  }
  if (typeof destinationUri !== 'string' || destinationUri.trim().length === 0) {
    return fail({
      kind: 'invalid_request',
      effect: 'read',
      delivery: 'not_sent',
      message: 'The destination path is not valid.',
    });
  }

  return transport.downloadToFile({
    route: FILE_ROUTES.preview,
    query: downloadQueryFor(decoded.right.target),
    destinationUri,
    ...(signal === undefined ? {} : { signal }),
  });
};

/** Permanently delete one attachment by node ID. Answers `{ deleted: boolean }`. */
export const deleteFile = async (
  transport: Transport,
  target: { readonly id: number },
  signal?: AbortSignal,
): Promise<ClientResult<FileDeleteResponse>> => {
  const input = { target };
  const decoded = decodeFileDeleteRequest(input);
  if (Either.isLeft(decoded)) {
    return fail({
      kind: 'invalid_request',
      effect: 'write',
      delivery: 'not_sent',
      message: 'The request is not valid.',
      issues: [invalidRequestIssueFrom(decoded.left, input)],
    });
  }
  return transport.invoke({
    route: FILE_ROUTES.delete,
    effect: 'write',
    body: decoded.right,
    decode: decodeFileDeleteResponse,
    successStatus: 200,
    ...(signal === undefined ? {} : { signal }),
  });
};
