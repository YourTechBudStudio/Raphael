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

/* ----------------------------------------------------------------------------------- file rows */

export const OPEN_FILE_HINT = 'Opens this file';
export const CANCEL_DOWNLOAD_HINT = 'Cancels download';
export const RESOLVE_NAME_HINT = 'Chooses what to do about its name';

export const UPLOADING_TEXT = 'Uploading…';
export const SAVING_FILE_TEXT = 'Saving…';
export const NAME_TAKEN_TEXT = 'Name taken';
export const UPLOAD_FAILED_TEXT = 'Couldn’t upload';

/** `progress` is 0..1, or null when nothing has been reported yet. */
export const uploadingText = (progress: number | null): string =>
  progress === null || progress <= 0
    ? UPLOADING_TEXT
    : `Uploading ${String(Math.min(99, Math.floor(progress * 100)))}%`;

/* ----------------------------------------------------------------------------- name-taken sheet */

/** What the person is doing with the files: adding them here, or moving them here. */
export type NameTakenAction = 'add' | 'move';

export const nameTakenTitle = (count: number): string =>
  count === 1 ? 'This name is taken' : `${String(count)} names are taken`;

export const nameTakenButton = (action: NameTakenAction, adding: number, of: number): string => {
  if (adding === 0) return of === 1 ? 'Skip this file' : 'Skip them all';

  return `${action === 'move' ? 'Move' : 'Add'} ${String(adding)} ${adding === 1 ? 'file' : 'files'}`;
};

export const keepBothText = (action: NameTakenAction, name: string): string =>
  action === 'move' ? `Both stay. This one’s ID becomes ${name}.` : `Adds ${name}`;
export const skipText = (action: NameTakenAction): string =>
  action === 'move' ? 'This file stays where it is.' : 'The new file won’t be added.';
export const REPLACE_STORED_TEXT = 'The old file is deleted for good.';
export const REPLACE_PENDING_TEXT = 'The old file won’t be uploaded.';
export const HOLDER_ARCHIVED_TEXT = 'The old file is in the archive.';
export const HOLDER_LOCKED_TEXT = 'The old file is being saved, so it can’t be replaced yet.';
export const HOLDER_UNKNOWN_TEXT = 'Something else has this name, so it can’t be replaced.';
export const holderKindText = (kind: 'note' | 'area' | 'project'): string =>
  `${kind === 'note' ? 'A note' : kind === 'area' ? 'An area' : 'A project'} has this name, so it can’t be replaced.`;
