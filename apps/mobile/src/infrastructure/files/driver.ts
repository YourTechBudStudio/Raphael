/**
 * Native file, picker, download, and viewer driver for iOS and Android.
 *
 * This is the ONLY file in `apps/mobile/src/` allowed to import `expo-file-system`,
 * `expo-image-picker`, `expo-document-picker`, or `@react-native-documents/viewer`. Web resolves
 * `driver.web.ts` instead so none of those native modules enter the web bundle.
 *
 * This file never names an API key: `nativeFileDownloadSender` receives opaque HTTP headers
 * already constructed by `@raphael/client`.
 */

import type { FileDownloadSender } from '@raphael/client';
import { DEFAULT_MEDIA_TYPE } from '@raphael/contracts/nodes';
import { viewDocument } from '@react-native-documents/viewer';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { Platform, Share } from 'react-native';

import { codedError, describeError } from '../errors.ts';
import { resolveAndroidMimeType, storageKeyFileName, storageKeyId } from './mime.ts';
import type {
  FilePickerPort,
  OpenCachePort,
  PickedAsset,
  PickOutcome,
  PlatformViewerPort,
  PreviewCachePort,
  StagingDirectoryPort,
  ViewOutcome,
} from './port.ts';

export const FILES_SUPPORTED = true;

const STAGING_DIR_NAME = 'raphael-staging';
const OPEN_CACHE_DIR_NAME = 'raphael-open';
const PREVIEW_CACHE_DIR_NAME = 'raphael-previews';
const TEMP_DOWNLOAD_NAME = '.download.tmp';

let previewTempCounter = 0;

const stagingRoot = (): Directory => new Directory(Paths.document, STAGING_DIR_NAME);
const openCacheRoot = (): Directory => new Directory(Paths.cache, OPEN_CACHE_DIR_NAME);
const previewCacheRoot = (): Directory => new Directory(Paths.cache, PREVIEW_CACHE_DIR_NAME);

const safeDeleteFile = (file: File): void => {
  try {
    if (file.exists) file.delete();
  } catch {
    // Best-effort cleanup of partial or leftover files.
  }
};

const safeDeleteDirectory = (dir: Directory): void => {
  try {
    if (dir.exists) dir.delete();
  } catch {
    // Best-effort cleanup of cache/staging directories.
  }
};

const clearDirectoryContents = (root: Directory): void => {
  if (!root.exists) return;
  for (const entry of root.list()) {
    try {
      entry.delete();
    } catch {
      // Continue clearing remaining entries.
    }
  }
};

const abortError = (): Error => {
  const err = new Error('Download aborted');
  err.name = 'AbortError';
  return err;
};

/**
 * Downloads directly to disk through `File.downloadFileAsync` (never `DownloadTask`).
 *
 * Guards against two platform quirks observed in WT-01:
 * 1. `File.downloadFileAsync` ignores an abort made in the same tick as the start, so we check
 *    `signal.aborted` before starting and after resolving, and race against the abort event so
 *    callers settle immediately without waiting for the native promise.
 * 2. On Android (or when a native download finishes after abort), partial or late files can be
 *    left at `destinationUri`, so we delete the destination whenever the download is aborted or
 *    fails, including after the underlying native promise eventually settles.
 */
export const nativeFileDownloadSender: FileDownloadSender = async ({
  url,
  headers,
  destinationUri,
  signal,
}) => {
  const destFile = new File(destinationUri);
  if (signal.aborted) {
    safeDeleteFile(destFile);
    throw abortError();
  }

  let aborted = false;
  let onAbort: (() => void) | undefined;

  const nativePromise = File.downloadFileAsync(url, destFile, {
    headers: { ...headers },
    signal,
    idempotent: true,
  });

  // Ensure a late-settling native download after abort never leaves a file behind.
  const cleanupOnLateSettle = nativePromise.then(
    () => {
      if (aborted || signal.aborted) {
        safeDeleteFile(destFile);
      }
    },
    () => {
      safeDeleteFile(destFile);
    },
  );
  void cleanupOnLateSettle;

  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      aborted = true;
      safeDeleteFile(destFile);
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

  try {
    await Promise.race([nativePromise, abortPromise]);
    if (signal.aborted) {
      aborted = true;
      safeDeleteFile(destFile);
      throw abortError();
    }
  } catch (error) {
    safeDeleteFile(destFile);
    throw error;
  } finally {
    if (onAbort !== undefined) {
      signal.removeEventListener('abort', onAbort);
    }
  }
};

export const stagingDirectory: StagingDirectoryPort = {
  copyToStaging: async (sourceUri, stagingKey) => {
    const id = storageKeyId(stagingKey);
    const fileName = storageKeyFileName(stagingKey);
    const entryDir = new Directory(stagingRoot(), id);
    entryDir.create({ idempotent: true, intermediates: true });
    const destFile = new File(entryDir, fileName);
    if (destFile.exists) destFile.delete();

    const sourceFile = new File(sourceUri);
    await sourceFile.copy(destFile);
    const sizeBytes = destFile.size;

    // Best-effort cleanup of picker cache copies so we do not double disk usage.
    const cachePrefix = Paths.cache.uri;
    if (sourceUri.startsWith(cachePrefix) && sourceUri !== destFile.uri) {
      safeDeleteFile(sourceFile);
    }

    return { sizeBytes };
  },

  resolveStagingUri: (stagingKey) => {
    const id = storageKeyId(stagingKey);
    const fileName = storageKeyFileName(stagingKey);
    return new File(stagingRoot(), id, fileName).uri;
  },

  existsInStaging: async (stagingKey) => {
    const id = storageKeyId(stagingKey);
    const fileName = storageKeyFileName(stagingKey);
    return new File(stagingRoot(), id, fileName).exists;
  },

  removeFromStaging: async (stagingKey) => {
    const id = storageKeyId(stagingKey);
    safeDeleteDirectory(new Directory(stagingRoot(), id));
  },

  listStagingIds: async () => {
    const root = stagingRoot();
    if (!root.exists) return [];
    return root
      .list()
      .filter((entry): entry is Directory => entry instanceof Directory)
      .map((entry) => entry.name);
  },

  removeStagingId: async (id) => {
    safeDeleteDirectory(new Directory(stagingRoot(), id));
  },

  clearStaging: async () => {
    clearDirectoryContents(stagingRoot());
  },
};

export const openCache: OpenCachePort = {
  prepareEntry: async (cacheKey) => {
    const id = storageKeyId(cacheKey);
    const entryDir = new Directory(openCacheRoot(), id);
    entryDir.create({ idempotent: true, intermediates: true });
    const tempFile = new File(entryDir, TEMP_DOWNLOAD_NAME);
    safeDeleteFile(tempFile);
    return { temporaryUri: tempFile.uri };
  },

  commitEntry: async (cacheKey, expectedBytes) => {
    const id = storageKeyId(cacheKey);
    const fileName = storageKeyFileName(cacheKey);
    const entryDir = new Directory(openCacheRoot(), id);
    const tempFile = new File(entryDir, TEMP_DOWNLOAD_NAME);
    if (!tempFile.exists || tempFile.size !== expectedBytes) {
      safeDeleteDirectory(entryDir);
      throw codedError(
        `Downloaded file size mismatch: expected ${expectedBytes} bytes, got ${tempFile.exists ? tempFile.size : 'missing'}.`,
        'commit_size_mismatch',
      );
    }
    const finalFile = new File(entryDir, fileName);
    safeDeleteFile(finalFile);
    await tempFile.move(finalFile);
    return { fileUri: finalFile.uri };
  },

  discardEntry: async (cacheKey) => {
    const id = storageKeyId(cacheKey);
    safeDeleteDirectory(new Directory(openCacheRoot(), id));
  },

  evictCacheOver: async (maxBytes, keepEntryId) => {
    const root = openCacheRoot();
    if (!root.exists) return;

    const entries: {
      readonly dir: Directory;
      readonly id: string;
      readonly size: number;
      readonly mtime: number;
    }[] = [];
    let totalBytes = 0;

    for (const item of root.list()) {
      if (!(item instanceof Directory)) {
        safeDeleteFile(item);
        continue;
      }
      let dirSize = 0;
      let latestMtime = 0;
      for (const child of item.list()) {
        if (child instanceof File) {
          dirSize += child.size;
          const mtime = child.lastModified ?? 0;
          if (mtime > latestMtime) latestMtime = mtime;
        }
      }
      totalBytes += dirSize;
      entries.push({ dir: item, id: item.name, size: dirSize, mtime: latestMtime });
    }

    if (totalBytes <= maxBytes) return;

    entries.sort((a, b) => a.mtime - b.mtime);
    for (const entry of entries) {
      if (totalBytes <= maxBytes) break;
      if (keepEntryId !== undefined && entry.id === keepEntryId) continue;
      safeDeleteDirectory(entry.dir);
      totalBytes -= entry.size;
    }
  },

  clearCache: async () => {
    clearDirectoryContents(openCacheRoot());
  },
};

export const previewCache: PreviewCachePort = {
  prepareEntry: async (fileId) => {
    const root = previewCacheRoot();
    root.create({ idempotent: true, intermediates: true });
    previewTempCounter += 1;
    const tempFile = new File(root, `${fileId}-${previewTempCounter}.tmp`);
    safeDeleteFile(tempFile);
    return { temporaryUri: tempFile.uri };
  },

  commitEntry: async (fileId, temporaryUri) => {
    const root = previewCacheRoot();
    const tempFile = new File(temporaryUri);
    if (!tempFile.exists || tempFile.size <= 0) {
      safeDeleteFile(tempFile);
      throw codedError('Preview file is missing or empty.', 'preview_empty');
    }
    const finalFile = new File(root, `${fileId}.jpg`);
    safeDeleteFile(finalFile);
    await tempFile.move(finalFile);
    return { fileUri: finalFile.uri };
  },

  discardTemporary: async (temporaryUri) => {
    safeDeleteFile(new File(temporaryUri));
  },

  getCachedUri: async (fileId) => {
    const root = previewCacheRoot();
    if (!root.exists) return null;
    const file = new File(root, `${fileId}.jpg`);
    return file.exists && file.size > 0 ? file.uri : null;
  },

  evictCacheOver: async (maxBytes, keepFileIds) => {
    const root = previewCacheRoot();
    if (!root.exists) return;

    const entries: {
      readonly file: File;
      readonly id: number | null;
      readonly size: number;
      readonly mtime: number;
    }[] = [];
    let totalBytes = 0;

    for (const item of root.list()) {
      if (!(item instanceof File)) {
        safeDeleteDirectory(item);
        continue;
      }
      if (!item.name.endsWith('.jpg')) continue;
      const stem = item.name.slice(0, -4);
      const parsedId = /^\d+$/u.test(stem) ? Number(stem) : null;
      const size = item.size;
      totalBytes += size;
      entries.push({ file: item, id: parsedId, size, mtime: item.lastModified ?? 0 });
    }

    if (totalBytes <= maxBytes) return;

    entries.sort((a, b) => a.mtime - b.mtime);
    for (const entry of entries) {
      if (totalBytes <= maxBytes) break;
      if (entry.id !== null && keepFileIds?.has(entry.id) === true) continue;
      safeDeleteFile(entry.file);
      totalBytes -= entry.size;
    }
  },

  clearCache: async () => {
    clearDirectoryContents(previewCacheRoot());
  },
};

const toImagePickerAsset = (asset: ImagePicker.ImagePickerAsset): PickedAsset => ({
  uri: asset.uri,
  fileName: asset.fileName ?? null,
  mediaType: asset.mimeType ?? null,
  sizeBytes: asset.fileSize ?? null,
});

export const filePicker: FilePickerPort = {
  pickFromCamera: async (): Promise<PickOutcome> => {
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        return { kind: 'permission_denied', source: 'camera' };
      }
      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 1,
      });
      if (result.canceled || result.assets.length === 0) {
        return { kind: 'cancelled' };
      }
      return { kind: 'picked', assets: result.assets.map(toImagePickerAsset) };
    } catch (error) {
      console.warn('files: camera picker failed', { reason: describeError(error) });
      return {
        kind: 'failed',
        message: 'Could not open the camera.',
      };
    }
  },

  pickFromPhotos: async ({ multiple }): Promise<PickOutcome> => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images', 'videos'],
        allowsMultipleSelection: multiple,
        selectionLimit: multiple ? 0 : 1,
      });
      if (result.canceled || result.assets.length === 0) {
        return { kind: 'cancelled' };
      }
      return { kind: 'picked', assets: result.assets.map(toImagePickerAsset) };
    } catch (error) {
      console.warn('files: photo picker failed', { reason: describeError(error) });
      return {
        kind: 'failed',
        message: 'Could not open photos.',
      };
    }
  },

  pickFromFiles: async ({ multiple }): Promise<PickOutcome> => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        multiple,
        copyToCacheDirectory: true,
      });
      if (result.canceled || result.assets.length === 0) {
        return { kind: 'cancelled' };
      }
      return {
        kind: 'picked',
        assets: result.assets.map((asset) => ({
          uri: asset.uri,
          fileName: asset.name ?? null,
          mediaType: asset.mimeType ?? null,
          sizeBytes: asset.size ?? null,
        })),
      };
    } catch (error) {
      console.warn('files: document picker failed', { reason: describeError(error) });
      return {
        kind: 'failed',
        message: 'Could not open the file picker.',
      };
    }
  },
};

const isUnableToOpenError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error as { code?: unknown }).code === 'UNABLE_TO_OPEN_FILE_TYPE';

export const platformViewer: PlatformViewerPort = {
  openDocument: async ({ fileUri, fileName, mediaType }): Promise<ViewOutcome> => {
    try {
      if (Platform.OS === 'android') {
        const concreteMime = resolveAndroidMimeType(fileName, mediaType);
        if (concreteMime === DEFAULT_MEDIA_TYPE) {
          return { kind: 'unopenable' };
        }
        const contentUri = new File(fileUri).contentUri;
        await viewDocument({ uri: contentUri, mimeType: concreteMime });
        return { kind: 'opened' };
      }

      await viewDocument({ uri: fileUri, mimeType: mediaType });
      return { kind: 'opened' };
    } catch (error) {
      if (isUnableToOpenError(error)) {
        return { kind: 'unopenable' };
      }
      console.warn('files: document viewer failed', { reason: describeError(error) });
      return {
        kind: 'failed',
        message: 'This file could not be opened.',
      };
    }
  },

  openIn: async (fileUri): Promise<ViewOutcome> => {
    if (Platform.OS !== 'ios') {
      return { kind: 'unopenable' };
    }
    try {
      const result = await Share.share({ url: fileUri });
      if (result.action === Share.dismissedAction) {
        return { kind: 'dismissed' };
      }
      return { kind: 'opened' };
    } catch (error) {
      console.warn('files: share sheet failed', { reason: describeError(error) });
      return {
        kind: 'failed',
        message: 'Could not share this file.',
      };
    }
  },
};
