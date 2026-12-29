/**
 * Web driver for file infrastructure.
 *
 * Imports none of the native file, picker, or viewer packages so `expo export --platform all`
 * builds cleanly (`@react-native-documents/viewer` crashes on web if ever imported).
 */

import type { FileDownloadSender } from '@raphael/client';

import type {
  FilePickerPort,
  OpenCachePort,
  PickOutcome,
  PlatformViewerPort,
  PreviewCachePort,
  StagingDirectoryPort,
  ViewOutcome,
} from './port.ts';

export const FILES_SUPPORTED = false;

const UNAVAILABLE_MESSAGE = 'Files are only available on Android and iOS.';

const unavailablePick = (): Promise<PickOutcome> =>
  Promise.resolve({ kind: 'unavailable', message: UNAVAILABLE_MESSAGE });

const unavailableView = (): Promise<ViewOutcome> =>
  Promise.resolve({ kind: 'failed', message: UNAVAILABLE_MESSAGE });

export const nativeFileDownloadSender: FileDownloadSender = () =>
  Promise.reject(new Error(UNAVAILABLE_MESSAGE));

export const stagingDirectory: StagingDirectoryPort = {
  copyToStaging: () => Promise.reject(new Error(UNAVAILABLE_MESSAGE)),
  resolveStagingUri: () => '',
  existsInStaging: () => Promise.resolve(false),
  removeFromStaging: () => Promise.resolve(),
  listStagingIds: () => Promise.resolve([]),
  removeStagingId: () => Promise.resolve(),
  clearStaging: () => Promise.resolve(),
};

export const openCache: OpenCachePort = {
  prepareEntry: () => Promise.reject(new Error(UNAVAILABLE_MESSAGE)),
  commitEntry: () => Promise.reject(new Error(UNAVAILABLE_MESSAGE)),
  discardEntry: () => Promise.resolve(),
  evictCacheOver: () => Promise.resolve(),
  clearCache: () => Promise.resolve(),
};

export const previewCache: PreviewCachePort = {
  prepareEntry: () => Promise.reject(new Error(UNAVAILABLE_MESSAGE)),
  commitEntry: () => Promise.reject(new Error(UNAVAILABLE_MESSAGE)),
  discardTemporary: () => Promise.resolve(),
  getCachedUri: () => Promise.resolve(null),
  evictCacheOver: () => Promise.resolve(),
  clearCache: () => Promise.resolve(),
};

export const filePicker: FilePickerPort = {
  pickFromCamera: unavailablePick,
  pickFromPhotos: unavailablePick,
  pickFromFiles: unavailablePick,
};

export const platformViewer: PlatformViewerPort = {
  openDocument: unavailableView,
  openIn: unavailableView,
};
