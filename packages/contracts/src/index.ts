/**
 * Shared contract primitives: the error envelope, the decoding policies every capability uses, the
 * bounded JSON-safety machinery, and the transport-level budgets. Capability-specific vocabulary
 * lives behind `@raphael/contracts/nodes` and `@raphael/contracts/connection`; nothing node-specific
 * belongs here.
 */
export {
  type DecodeFailure,
  type DecodeIssue,
  type DecodeResult,
  type Decoder,
  requestDecoder,
  responseDecoder,
} from './shared/decode.ts';
export {
  API_ERROR_CODES,
  API_ERROR_STATUS,
  ApiErrorCodeSchema,
  ApiErrorDetails,
  ApiErrorEnvelope,
  ApiErrorResponse,
  INVALID_INPUT_REASONS,
  INVALID_PARENT_REASONS,
  MutationReceipt,
  MutationReceiptAttachment,
  NODE_ARCHIVED_REASONS,
  SLUG_CONFLICT_REASONS,
  SettledRequestState,
  UNSUPPORTED_MEDIA_REASONS,
  type ApiErrorCode,
  type InvalidInputReason,
  type InvalidParentReason,
  type NodeArchivedReason,
  type SlugConflictReason,
  type UnsupportedMediaReason,
  decodeApiErrorEnvelope,
} from './shared/errors.ts';
export {
  JSON_SAFETY_LIMITS,
  JsonObjectSafe,
  JsonValueSafe,
  type JsonObject,
  type JsonRejection,
  type JsonRejectionReason,
  type JsonTraversalLimits,
  type JsonValue,
  codePointLength,
  describeJsonRejection,
  inspectJsonValue,
  isJsonObject,
  isJsonValue,
  makeJsonObjectSchema,
  makeJsonValueSchema,
  utf8ByteLength,
} from './shared/json.ts';
export {
  JSON_SAFETY_MAX_DEPTH,
  JSON_SAFETY_MAX_VALUES,
  REQUEST_MAX_BYTES,
  UNLINKED_UPLOAD_RETENTION_MS,
  UPLOAD_FINALIZE_WINDOW_MS,
} from './shared/limits.ts';
export { NonNegativeSafeInt, PositiveSafeInt, SafeInt } from './shared/numbers.ts';
export { type RouteDescriptor } from './shared/route.ts';
