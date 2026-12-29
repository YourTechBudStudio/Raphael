/**
 * Single public entry point for the `files` capability.
 *
 * Reaches only `modules/connection/`, `infrastructure/`, `ui/`, and `@raphael/*` — never `unsent`
 * or any screen capability.
 */

export { startFiles } from './client/cache';
export {
  detectNameClashes,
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
  NOT_CONNECTED_OPEN_MESSAGE,
  OPEN_IN_LABEL,
  PHOTOS_PERMISSION_DENIED_MESSAGE,
  UNOPENABLE_ANDROID_MESSAGE,
  UNOPENABLE_IOS_MESSAGE,
  skippedFilesMessage,
} from './copy';
export {
  formatFileSize,
  normalizePickedAsset,
  synthesizeFileName,
  type FileSource,
  type NormalizeAssetResult,
  type NormalizedPickedFile,
} from './normalize';

export type AttachmentItem =
  | {
      readonly kind: 'server';
      readonly key: string;
      readonly fileNodeId: number;
      readonly fileName: string;
      readonly mediaType: string;
      readonly sizeBytes: number;
      readonly opening: boolean;
    }
  | {
      readonly kind: 'pending';
      readonly key: string;
      readonly fileId: string;
      readonly stagingKey: string;
      readonly fileName: string;
      readonly mediaType: string;
      readonly sizeBytes: number;
      readonly state: 'staged' | 'uploading' | 'saving' | 'failed' | 'refused';
      /** 0..1 while `state === 'uploading'`, null otherwise. */
      readonly progress: number | null;
      readonly error: string | null;
      readonly canRetry: boolean;
      readonly canRemove: boolean;
      /** Offers Keep both, Replace and Skip after a late clash. */
      readonly nameTaken: boolean;
      readonly opening: boolean;
    };
