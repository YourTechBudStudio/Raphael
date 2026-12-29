/**
 * Pick + normalize pipeline over `FilePickerPort`.
 */

import { filePicker, type FilePickerPort } from '../../../infrastructure/files';
import {
  CAMERA_PERMISSION_DENIED_MESSAGE,
  PHOTOS_PERMISSION_DENIED_MESSAGE,
  skippedFilesMessage,
} from '../copy.ts';
import { normalizePickedAsset, type FileSource, type NormalizedPickedFile } from '../normalize.ts';

export type PickedFilesResult =
  | {
      readonly kind: 'picked';
      readonly files: readonly NormalizedPickedFile[];
      readonly skippedError: string | null;
    }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'error'; readonly message: string };

export const createPickFiles =
  (port: FilePickerPort) =>
  async (
    source: FileSource,
    options: { readonly multiple: boolean },
  ): Promise<PickedFilesResult> => {
    const outcome =
      source === 'camera'
        ? await port.pickFromCamera()
        : source === 'photos'
          ? await port.pickFromPhotos(options)
          : await port.pickFromFiles(options);

    if (outcome.kind === 'cancelled') return { kind: 'cancelled' };
    if (outcome.kind === 'permission_denied') {
      return {
        kind: 'error',
        message:
          outcome.source === 'camera'
            ? CAMERA_PERMISSION_DENIED_MESSAGE
            : PHOTOS_PERMISSION_DENIED_MESSAGE,
      };
    }
    if (outcome.kind === 'unavailable' || outcome.kind === 'failed') {
      return { kind: 'error', message: outcome.message };
    }

    const files: NormalizedPickedFile[] = [];
    let skipped = 0;
    let firstError: string | null = null;

    for (const asset of outcome.assets) {
      const normalized = normalizePickedAsset(asset, source);
      if (normalized.ok) {
        files.push(normalized.file);
      } else {
        skipped += 1;
        firstError ??= normalized.message;
      }
    }

    if (files.length === 0) {
      return {
        kind: 'error',
        message: firstError ?? skippedFilesMessage(skipped),
      };
    }

    return {
      kind: 'picked',
      files,
      skippedError: skipped > 0 ? skippedFilesMessage(skipped) : null,
    };
  };

export const pickFiles = createPickFiles(filePicker);
