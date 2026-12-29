/**
 * The Raphael HTTP client: one transport, shared by the CLI and the mobile app.
 *
 * Capability operations live behind `@raphael/client/nodes`, `@raphael/client/files` and
 * `@raphael/client/connection`. What is published here is the transport itself and the vocabulary
 * for talking about what went wrong, since both of those are the same whichever capability a caller
 * uses.
 *
 * Nothing in this package imports a Node builtin or touches a Node global, and its build configuration
 * declares no Node types, so an accidental `node:` import fails to compile rather than failing to
 * bundle later. That is what lets the same code run under the CLI and under a mobile bundler.
 */
export {
  isEndpointRejection,
  parseEndpoint,
  routeUrl,
  type Endpoint,
  type EndpointRejection,
  type EndpointRejectionReason,
} from './shared/endpoint.ts';
export {
  BodyFailure,
  retryable,
  type ClientFailure,
  type ClientResult,
  type FailureDelivery,
  type NetworkCause,
  type OperationEffect,
} from './shared/failure.ts';
export {
  DEFAULT_TIMEOUT_MS,
  UPLOAD_ANSWER_WAIT_MS,
  createTransport,
  isTransportRejection,
  type DownloadAnswer,
  type DownloadCall,
  type FetchLike,
  type FileDownloadCall,
  type FileDownloadRequest,
  type FileDownloadSender,
  type OperationCall,
  type PreparedRequest,
  type UploadCall,
  type Transport,
  type TransportOptions,
  type TransportRejection,
} from './shared/transport.ts';
