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
  describeFileNameRejection,
  decodeDownloadRequest,
  decodeUploadResponse,
  encodeContentDisposition,
  fileNameFromContentDisposition,
  inspectFileName,
  inspectMediaType,
  invalidRequestIssueFrom,
  normalizeFileName,
  type DownloadRequestInput,
  type FileDescriptor,
  type InvalidRequestIssue,
  type UploadResponse,
} from '@raphael/contracts/nodes';
import { Either } from 'effect';

import { BodyFailure, fail, succeed, type ClientResult } from '../shared/failure.ts';
import type { Transport } from '../shared/transport.ts';

export { BodyFailure };

/** A file to send. `body` is read once, to its end or until the exchange ends. */
export interface UploadFile {
  readonly body: ReadableStream<Uint8Array>;
  /** The exact number of bytes `body` yields. Any other count fails the upload. */
  readonly sizeBytes: number;
  readonly fileName: string;
  readonly mediaType: string;
}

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
  return transport.upload({
    route: FILE_ROUTES.upload,
    headers: {
      'content-type': mediaType,
      'content-disposition': encodeContentDisposition(fileName),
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

/**
 * Download one file. The descriptor comes from the answer's headers; the bytes are a stream that
 * errors unless it ends at exactly the declared size.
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
    body: decoded.right,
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
