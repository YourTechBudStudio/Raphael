/**
 * Pure filename synthesis, contract normalization/validation, and human-readable file sizes.
 *
 * Runs directly under `node --test` with zero native imports.
 */

import {
  DEFAULT_MEDIA_TYPE,
  describeFileNameRejection,
  inspectFileName,
  inspectMediaType,
  normalizeFileName,
} from '@raphael/contracts/nodes';

import { extensionToMimeType } from '../../infrastructure/files/mime.ts';
import type { PickedAsset } from '../../infrastructure/files/port.ts';

export type FileSource = 'camera' | 'photos' | 'files';

export interface NormalizedPickedFile {
  readonly sourceUri: string;
  readonly fileName: string;
  readonly mediaType: string;
}

const MIME_TO_EXTENSION: Readonly<Record<string, string>> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
};

const pad2 = (value: number): string => String(value).padStart(2, '0');

const randomHex4 = (): string =>
  Math.floor(Math.random() * 0x10000)
    .toString(16)
    .padStart(4, '0');

const extensionFromUri = (uri: string): string => {
  const clean = uri.split('?')[0]?.split('#')[0] ?? '';
  const segment = clean.slice(clean.lastIndexOf('/') + 1);
  const dot = segment.lastIndexOf('.');
  if (dot <= 0) return '';
  const ext = segment.slice(dot).toLowerCase();
  return /^\.[a-z0-9]{1,16}$/u.test(ext) ? ext : '';
};

const extensionForSynthesized = (
  source: FileSource,
  mediaType: string | null,
  uri: string,
): string => {
  const baseMime = (mediaType?.split(';')[0] ?? '').trim().toLowerCase();
  const fromMime = MIME_TO_EXTENSION[baseMime];
  if (fromMime !== undefined) return fromMime;
  const fromUri = extensionFromUri(uri);
  if (fromUri !== '') return fromUri;
  if (source === 'camera') return '.jpg';
  return '';
};

const prefixForSynthesized = (source: FileSource, mediaType: string | null): string => {
  const baseMime = (mediaType?.split(';')[0] ?? '').trim().toLowerCase();
  if (baseMime.startsWith('video/')) return 'video';
  if (source === 'camera' || baseMime.startsWith('image/')) return 'photo';
  return 'file';
};

/**
 * Synthesizes a collision-resistant filename when a platform picker returns no name
 * (e.g. iOS camera captures): `<prefix>-<YYYYMMDD>-<HHmmss>-<hex4><ext>`.
 */
export const synthesizeFileName = (options: {
  readonly source: FileSource;
  readonly mediaType: string | null;
  readonly uri: string;
  readonly now?: Date;
  readonly randomHex?: string;
}): string => {
  const now = options.now ?? new Date();
  const datePart = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
  const timePart = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  const hex = (options.randomHex ?? randomHex4()).toLowerCase();
  const prefix = prefixForSynthesized(options.source, options.mediaType);
  const ext = extensionForSynthesized(options.source, options.mediaType, options.uri);
  return `${prefix}-${datePart}-${timePart}-${hex}${ext}`;
};

export type NormalizeAssetResult =
  | { readonly ok: true; readonly file: NormalizedPickedFile }
  | { readonly ok: false; readonly message: string };

/** Normalizes and validates one picked asset against the shared `@raphael/contracts` rules. */
export const normalizePickedAsset = (
  asset: PickedAsset,
  source: FileSource,
  options?: { readonly now?: Date; readonly randomHex?: string },
): NormalizeAssetResult => {
  const rawName =
    asset.fileName !== null && asset.fileName.trim().length > 0
      ? asset.fileName
      : synthesizeFileName({
          source,
          mediaType: asset.mediaType,
          uri: asset.uri,
          ...(options?.now === undefined ? {} : { now: options.now }),
          ...(options?.randomHex === undefined ? {} : { randomHex: options.randomHex }),
        });

  const fileName = normalizeFileName(rawName);
  const rejection = inspectFileName(fileName);
  if (rejection !== undefined) {
    return { ok: false, message: describeFileNameRejection(rejection) };
  }

  const inspectedDeclared =
    asset.mediaType !== null ? inspectMediaType(asset.mediaType) : undefined;
  const mediaType =
    inspectedDeclared !== undefined && inspectedDeclared !== DEFAULT_MEDIA_TYPE
      ? inspectedDeclared
      : (inspectMediaType(extensionToMimeType(fileName) ?? '') ?? DEFAULT_MEDIA_TYPE);

  return {
    ok: true,
    file: {
      sourceUri: asset.uri,
      fileName,
      mediaType,
    },
  };
};

/** Formats a byte count into a short human-readable size label. */
export const formatFileSize = (sizeBytes: number): string => {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return '0 B';
  if (sizeBytes < 1024) return `${Math.round(sizeBytes)} B`;

  const units = ['KB', 'MB', 'GB', 'TB'] as const;
  let value = sizeBytes / 1024;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  const formatted = value >= 10 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, '');
  return `${formatted} ${units[unitIndex] ?? 'TB'}`;
};
