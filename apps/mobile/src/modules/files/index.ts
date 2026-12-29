/**
 * Single public entry point for the `files` capability.
 *
 * Reaches only `modules/connection/`, `infrastructure/`, `ui/`, and `@raphael/*` — never `unsent`
 * or any screen capability.
 */

export { startFiles } from './client/cache';
export {
  detectNameClashes,
  fileSlug,
  nextFreeName,
  type ClashCheckResult,
  type DetectedClash,
  type KnownName,
  type NameClash,
  type NameHolder,
  type NameTakenChoice,
} from './client/names';
export {
  OPEN_CACHE_MAX_BYTES,
  serverFileKey,
  stagedFileKey,
  useFileOpener,
  type FileOpenError,
  type FileOpener,
  type ServerFileTarget,
  type StagedFileTarget,
} from './client/open';
export { useFilePicture, type FilePicture, type PictureSource } from './client/picture';
export { pickFiles, type PickedFilesResult } from './client/pick';
export {
  MAX_CONCURRENT_PREVIEWS,
  PREVIEW_CACHE_MAX_BYTES,
  resetFailedPreviews,
  useFilePreview,
} from './client/previews';
export {
  CAMERA_PERMISSION_DENIED_MESSAGE,
  DOWNLOAD_FAILED_MESSAGE,
  GENERIC_OPEN_FAILED_MESSAGE,
  MISSING_STAGED_FILE_MESSAGE,
  NAME_TAKEN_TEXT,
  NOT_CONNECTED_OPEN_MESSAGE,
  OPEN_FILE_HINT,
  CANCEL_DOWNLOAD_HINT,
  RESOLVE_NAME_HINT,
  OPEN_IN_LABEL,
  PHOTOS_PERMISSION_DENIED_MESSAGE,
  UNOPENABLE_ANDROID_MESSAGE,
  UNOPENABLE_IOS_MESSAGE,
  UPLOAD_FAILED_TEXT,
  skippedFilesMessage,
  uploadingText,
  type NameTakenAction,
} from './copy';
export {
  formatFileSize,
  normalizePickedAsset,
  synthesizeFileName,
  type FileSource,
  type NormalizeAssetResult,
  type NormalizedPickedFile,
} from './normalize';
export { FILE_TYPE_WORD, fileTypeOf, type FileType } from './file-type';
export type { AttachmentItem } from './attachment';
export { FileFace, type FileFaceProps } from './components/FileFace';
export { FileRows, type FileRowsProps } from './components/FileRows';
export { FileSourceSheet, type FileSourceSheetProps } from './components/FileSourceSheet';
export {
  NameTakenSheet,
  type NameTakenAnswer,
  type NameTakenItem,
  type NameTakenSheetProps,
} from './components/NameTakenSheet';
