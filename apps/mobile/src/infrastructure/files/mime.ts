/**
 * Pure file-name, storage-key, and MIME helpers shared across native drivers and pure tests.
 *
 * Kept free of any native imports so unit tests can run directly under `node --test`.
 */

import { DEFAULT_MEDIA_TYPE, safeFileName } from '@raphael/contracts/nodes';

const STORAGE_ID_PATTERN = /^[0-9a-f-]+$/iu;
const EXTENSION_PATTERN = /^\.([a-z0-9]{1,16})$/iu;
const MAX_STEM_UTF8_BYTES = 100;

const encoder = new TextEncoder();

const EXTENSION_MIME_TABLE: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  xml: 'application/xml',
  html: 'text/html',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  rtf: 'application/rtf',
  epub: 'application/epub+zip',
};

const utf8Length = (value: string): number => encoder.encode(value).length;

/** Truncates `value` to at most `maxBytes` UTF-8 bytes without splitting a Unicode scalar value. */
const truncateUtf8 = (value: string, maxBytes: number): string => {
  if (utf8Length(value) <= maxBytes) return value;
  let result = '';
  let bytes = 0;
  for (const ch of value) {
    const chBytes = utf8Length(ch);
    if (bytes + chBytes > maxBytes) break;
    result += ch;
    bytes += chBytes;
  }
  return result;
};

/** Splits a file name into stem and optional `.ext` (1..16 ASCII alphanumeric chars). */
export const splitStemAndExtension = (
  name: string,
): { readonly stem: string; readonly extension: string } => {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { stem: name, extension: '' };
  const ext = name.slice(dot);
  if (!EXTENSION_PATTERN.test(ext)) return { stem: name, extension: '' };
  return { stem: name.slice(0, dot), extension: ext };
};

/**
 * Produces a filesystem-safe display name bounded to <= 120 UTF-8 bytes while preserving the
 * extension (for Quick Look and Android MIME lookup) and a readable title.
 */
export const safeDisplayFileName = (fileName: string): string => {
  const safe = safeFileName(fileName);
  const { stem, extension } = splitStemAndExtension(safe);
  const boundedStem = truncateUtf8(stem, MAX_STEM_UTF8_BYTES).trim() || 'file';
  return `${boundedStem}${extension}`;
};

/** Builds the two-segment relative key `<id>/<safeDisplayFileName>` used in staging and open cache. */
export const storageKey = (id: string, fileName: string): string => {
  if (!STORAGE_ID_PATTERN.test(id)) {
    throw new Error(`Invalid storage key id: ${id}`);
  }
  return `${id}/${safeDisplayFileName(fileName)}`;
};

/** Extracts and validates the leading `<id>` segment from a two-segment storage key. */
export const storageKeyId = (key: string): string => {
  const slash = key.indexOf('/');
  const id = slash === -1 ? '' : key.slice(0, slash);
  const rest = slash === -1 ? '' : key.slice(slash + 1);
  if (
    !STORAGE_ID_PATTERN.test(id) ||
    rest.length === 0 ||
    rest.includes('/') ||
    rest === '.' ||
    rest === '..'
  ) {
    throw new Error(`Invalid storage key: ${key}`);
  }
  return id;
};

/** Extracts the display file name segment from a validated two-segment storage key. */
export const storageKeyFileName = (key: string): string => {
  storageKeyId(key);
  return key.slice(key.indexOf('/') + 1);
};

/** Looks up a MIME type from a file name's extension, or undefined when unknown. */
export const extensionToMimeType = (fileName: string): string | undefined => {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return undefined;
  const ext = fileName.slice(dot + 1).toLowerCase();
  return EXTENSION_MIME_TABLE[ext];
};

/**
 * Resolves a concrete MIME type for Android's `ACTION_VIEW` intent.
 *
 * Strips `;parameters`, falls back to the file extension when blank or `application/octet-stream`,
 * and returns `application/octet-stream` only when still unknown (so callers know not to hand it
 * to Android's viewer, where Google Play Services silently swallows generic binary intents).
 */
export const resolveAndroidMimeType = (fileName: string, mediaType: string): string => {
  const base = (mediaType.split(';')[0] ?? '').trim().toLowerCase();
  if (base.length > 0 && base !== DEFAULT_MEDIA_TYPE) {
    return base;
  }
  return extensionToMimeType(fileName) ?? DEFAULT_MEDIA_TYPE;
};
