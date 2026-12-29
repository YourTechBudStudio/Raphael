/** Public file infrastructure entry point. Metro resolves `./driver` to `.ts` or `.web.ts`. */

export {
  FILES_SUPPORTED,
  filePicker,
  nativeFileDownloadSender,
  openCache,
  platformViewer,
  previewCache,
  stagingDirectory,
} from './driver';
export {
  extensionToMimeType,
  resolveAndroidMimeType,
  safeDisplayFileName,
  splitStemAndExtension,
  storageKey,
  storageKeyFileName,
  storageKeyId,
} from './mime';
export type {
  FilePickerPort,
  OpenCachePort,
  PickedAsset,
  PickOutcome,
  PlatformViewerPort,
  PreviewCachePort,
  StagingDirectoryPort,
  ViewOutcome,
} from './port';
