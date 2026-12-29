/**
 * User-facing copy for file picking, opening, and name-clash surfaces.
 *
 * Pure module with no native imports so tests can assert against the exact strings.
 */

export const UNOPENABLE_IOS_MESSAGE = 'This file can’t be previewed here.';
export const UNOPENABLE_ANDROID_MESSAGE = 'This file can’t be opened on this device.';
export const OPEN_IN_LABEL = 'Open in…';

export const DOWNLOAD_FAILED_MESSAGE = 'The file could not be downloaded. Try again.';
export const NOT_CONNECTED_OPEN_MESSAGE = 'Connect to a server to open this file.';
export const MISSING_STAGED_FILE_MESSAGE = 'This file is no longer on this device.';
export const GENERIC_OPEN_FAILED_MESSAGE = 'This file could not be opened.';

export const CAMERA_PERMISSION_DENIED_MESSAGE =
  'Camera access is turned off. Allow it in Settings to take a photo.';
export const PHOTOS_PERMISSION_DENIED_MESSAGE =
  'Photo library access is turned off. Allow it in Settings to attach photos.';

export const skippedFilesMessage = (skippedCount: number): string =>
  skippedCount === 1
    ? '1 file could not be attached because its name is not supported.'
    : `${skippedCount} files could not be attached because their names are not supported.`;
