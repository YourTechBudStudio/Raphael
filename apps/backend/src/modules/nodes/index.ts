/**
 * The hierarchy capability. Each operation takes an undecoded request, because it is the only
 * validation boundary, and fails only with tagged errors.
 */

export { archiveNode, restoreNode } from './archive.ts';
export {
  COLLECTION_BATCH,
  COLLECTION_INTERVAL,
  collectUnlinkedFiles,
  runCollection,
  type CollectionReport,
  type DeferredRow,
} from './collection.ts';
export { createNode } from './create.ts';
export { deleteFile } from './delete-file.ts';
export { addFavorite, listFavorites, removeFavorite } from './favorites.ts';
export { getNode } from './get.ts';
export { getNodePath } from './get-path.ts';
export { listNodes } from './list.ts';
export { moveNode } from './move.ts';
export { settleRequest } from './requests.ts';
export { searchNodes } from './search.ts';
export { updateNode } from './update.ts';
export { uploadFile } from './upload.ts';
export { openFile } from './download.ts';

export {
  FileMissing,
  FileStorageUnavailable,
  InternalFailure,
  InvalidInput,
  InvalidParent,
  NodeArchived,
  NodeNotFound,
  RequestSettled,
  RevisionConflict,
  SlugConflict,
  UnsupportedContent,
  UploadUnavailable,
  toPublicError,
  type InvalidInputReason,
  type NodeError,
  type PublicApiError,
  type RequestField,
  type SelectorField,
} from './errors.ts';

/** Public because `InvalidParent` names a type; the table declarations stay private. */
export { type NodeType, type ResourceKind } from './types.ts';
