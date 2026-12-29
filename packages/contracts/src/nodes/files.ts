import { Either, Schema } from 'effect';

import { codePointLength } from '../shared/json.ts';
import { NonNegativeSafeInt, PositiveSafeInt } from '../shared/numbers.ts';
import { TITLE_MAX_CODE_POINTS } from './fields.ts';
import { SLUG_MAX_CODE_POINTS, deriveSlug } from './slug.ts';

/**
 * The rules every client and the server apply to stored files: upload identity, original names,
 * media types, and how a name travels in a `Content-Disposition` header and lands on a disk.
 *
 * Pure and portable, with no Node imports, because mobile applies the same rules before it uploads.
 */

/** The identity of an upload: the `files` row its bytes were recorded under. */
export const UploadId = PositiveSafeInt;

/** How many entries one `attach` or `removeAttachments` list may hold. Each list is bounded alone. */
export const ATTACHMENTS_MAX_COUNT = 100;
export const MEDIA_TYPE_MAX_LENGTH = 255;

/** The two attachment lists a note update takes; a note create takes only `attach`. */
export type AttachmentListField = 'attach' | 'removeAttachments';

export type AttachmentListRejection =
  | { readonly reason: 'too_many'; readonly limit: number }
  | { readonly reason: 'repeat' };

/**
 * Inspects one attachment list's own bounds: its count, then literal repeats. Each list is bounded
 * alone, so a request may carry up to the maximum of each.
 */
export const inspectAttachmentList = (
  entries: readonly unknown[],
): AttachmentListRejection | undefined => {
  if (entries.length > ATTACHMENTS_MAX_COUNT) {
    return { reason: 'too_many', limit: ATTACHMENTS_MAX_COUNT };
  }
  return new Set(entries).size === entries.length ? undefined : { reason: 'repeat' };
};

/** One fixed sentence per list and reason, as a lowercase clause. */
export const describeAttachmentListRejection = (
  field: AttachmentListField,
  rejection: AttachmentListRejection,
): string => {
  const verb = field === 'attach' ? 'attached' : 'removed';
  return rejection.reason === 'too_many'
    ? `at most ${rejection.limit} files may be ${verb} in one request`
    : `the same file must not be ${verb} twice in one request`;
};
export const DEFAULT_MEDIA_TYPE = 'application/octet-stream';

export type FileNameRejection =
  | { readonly reason: 'file_name_required' }
  | { readonly reason: 'file_name_too_long'; readonly limit: number }
  | { readonly reason: 'file_name_unusable' };

/** The stored spelling of an original name. */
export const normalizeFileName = (name: string): string => name.normalize('NFC');

/**
 * Whether a name can become a file node: free of NUL, usable as a title (non-empty after trimming, at
 * most TITLE_MAX_CODE_POINTS) and deriving a slug. Checked at upload, so node creation never fails on it.
 * NUL is refused as `file_name_unusable` because SQLite measures text only up to its first NUL, so a
 * name such as " \0a.pdf" would pass every JavaScript check and still fail `nodes_title_present`.
 *
 * A name within the title bound whose derived slug is longer than the slug bound is `too_long` with
 * the slug's limit, because shortening the name is what fixes it.
 */
export const inspectFileName = (name: string): FileNameRejection | undefined => {
  if (name.includes('\0')) return { reason: 'file_name_unusable' };
  const trimmed = name.trim();
  if (trimmed.length === 0) return { reason: 'file_name_required' };
  if (codePointLength(trimmed) > TITLE_MAX_CODE_POINTS) {
    return { reason: 'file_name_too_long', limit: TITLE_MAX_CODE_POINTS };
  }
  const slug = deriveSlug(name);
  if (Either.isLeft(slug)) {
    return slug.left.reason === 'slug_too_long'
      ? { reason: 'file_name_too_long', limit: SLUG_MAX_CODE_POINTS }
      : { reason: 'file_name_unusable' };
  }
  return undefined;
};

/** One fixed sentence per reason, as a lowercase clause. Never repeats the name. */
export const describeFileNameRejection = (rejection: FileNameRejection): string => {
  switch (rejection.reason) {
    case 'file_name_required':
      return 'a file name is required';
    case 'file_name_too_long':
      return `a file name may contain at most ${rejection.limit} characters`;
    case 'file_name_unusable':
      return 'a file name must contain a letter or number and no NUL character';
  }
};

const TOKEN = "[!#$%&'*+.^_`|~0-9A-Za-z-]+";
const QUOTED =
  '"(?:[\\t \\x21\\x23-\\x5B\\x5D-\\x7E\\x80-\\xFF]|\\\\[\\t \\x21-\\x7E\\x80-\\xFF])*"';
const MEDIA_TYPE = new RegExp(
  `^(${TOKEN})/(${TOKEN})((?:[ \\t]*;[ \\t]*${TOKEN}=(?:${TOKEN}|${QUOTED}))*)$`,
  'u',
);

/**
 * `type/subtype` RFC 9110 tokens with optional `; name=value` parameters, at most MEDIA_TYPE_MAX_LENGTH.
 * Type and subtype are lowercased, parameters kept as sent after trimming. Absent or blank is the default.
 * `undefined` means the value is not a media type.
 */
export const inspectMediaType = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim() ?? '';
  if (trimmed.length === 0) return DEFAULT_MEDIA_TYPE;
  if (trimmed.length > MEDIA_TYPE_MAX_LENGTH) return undefined;
  const match = MEDIA_TYPE.exec(trimmed);
  if (match === null) return undefined;
  const [, type = '', subtype = '', parameters = ''] = match;
  return `${type.toLowerCase()}/${subtype.toLowerCase()}${parameters}`;
};

/** Lone surrogates become U+FFFD, so percent-encoding cannot throw. */
const wellFormed = (text: string): string => {
  let result = '';
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    result += point >= 0xd800 && point <= 0xdfff ? '�' : char;
  }
  return result;
};

const asciiFallback = (fileName: string): string => {
  let result = '';
  for (const char of fileName) {
    const point = char.codePointAt(0) ?? 0;
    result += point < 0x20 || point > 0x7e || char === '"' || char === '\\' ? '_' : char;
  }
  return result;
};

/** RFC 8187 `attr-char` safe: `encodeURIComponent` leaves `'()*` alone, so they are encoded too. */
const percentEncode = (text: string): string =>
  encodeURIComponent(wellFormed(text)).replace(
    /['()*]/gu,
    (char) => `%${(char.codePointAt(0) ?? 0).toString(16).toUpperCase()}`,
  );

/** `attachment; filename="<ASCII fallback>"; filename*=UTF-8''<percent-encoded>`. */
export const encodeContentDisposition = (fileName: string): string =>
  `attachment; filename="${asciiFallback(fileName)}"; filename*=UTF-8''${percentEncode(fileName)}`;

const WHOLE_TOKEN = new RegExp(`^${TOKEN}$`, 'u');

/**
 * The parameters of a header value after its first token, lowercased names, values unquoted. A value
 * is a quoted string or an RFC 9110 token; an unquoted value that is not a token (`a b.pdf`), or a
 * quoted one followed by anything but whitespace before the next `;` (`"a.pdf"junk`), is malformed
 * and dropped, so it is never read as a name.
 */
const dispositionParameters = (header: string): ReadonlyMap<string, string> => {
  const parameters = new Map<string, string>();
  let position = header.indexOf(';');
  if (position < 0) return parameters;
  while (position < header.length) {
    if (header[position] !== ';') break;
    position += 1;
    while (header[position] === ' ' || header[position] === '\t') position += 1;
    const equals = header.indexOf('=', position);
    if (equals < 0) break;
    const name = header.slice(position, equals).trim().toLowerCase();
    position = equals + 1;
    while (header[position] === ' ' || header[position] === '\t') position += 1;
    let value = '';
    let valid = true;
    if (header[position] === '"') {
      position += 1;
      let closed = false;
      while (position < header.length) {
        const char = header[position];
        if (char === '\\' && position + 1 < header.length) {
          value += header[position + 1];
          position += 2;
        } else if (char === '"') {
          position += 1;
          closed = true;
          break;
        } else {
          value += char;
          position += 1;
        }
      }
      if (!closed) break;
      // Only whitespace may follow the closing quote before the next `;`. Anything else makes the
      // parameter malformed: it is dropped, and parsing resumes at the next `;`, so a valid later
      // `filename*` still counts.
      while (header[position] === ' ' || header[position] === '\t') position += 1;
      if (position < header.length && header[position] !== ';') {
        valid = false;
        const end = header.indexOf(';', position);
        position = end < 0 ? header.length : end;
      }
    } else {
      const end = header.indexOf(';', position);
      value = header.slice(position, end < 0 ? header.length : end).trim();
      valid = WHOLE_TOKEN.test(value);
      position = end < 0 ? header.length : end;
    }
    if (!parameters.has(name) && valid) parameters.set(name, value);
    while (header[position] === ' ' || header[position] === '\t') position += 1;
  }
  return parameters;
};

const extendedValue = (value: string): string | undefined => {
  const match = /^utf-8'[^']*'(.*)$/iu.exec(value);
  if (match === null) return undefined;
  try {
    return decodeURIComponent(match[1] ?? '');
  } catch {
    return undefined;
  }
};

/** Prefers `filename*` (UTF-8 only); falls back to a quoted or token `filename`; undefined otherwise. */
export const fileNameFromContentDisposition = (header: string | undefined): string | undefined => {
  if (header === undefined) return undefined;
  const parameters = dispositionParameters(header);
  const extended = parameters.get('filename*');
  const decoded = extended === undefined ? undefined : extendedValue(extended);
  if (decoded !== undefined) return decoded;
  return parameters.get('filename');
};

// oxlint-disable-next-line no-control-regex -- control characters are exactly what is replaced
const UNSAFE_IN_FILE_NAME = /[/\\\u0000-\u001f\u007f-\u009f<>:"|?*]/gu;

/**
 * A name that is safe to create in one directory: `/ \ NUL`, C0/C1 controls and `<>:"|?*` become `_`,
 * leading dots and trailing dots and spaces are trimmed, and `file` replaces an empty, `.` or `..` result.
 *
 * No length cap and no slug fallback: a name that passed `inspectFileName` holds a letter or number,
 * so sanitizing it cannot leave nothing, and the constant exists only for robustness.
 */
export const safeFileName = (fileName: string): string => {
  const safe = fileName
    .replace(UNSAFE_IN_FILE_NAME, '_')
    .replace(/^\.+/u, '')
    .replace(/[. ]+$/u, '');
  return safe === '' || safe === '.' || safe === '..' ? 'file' : safe;
};

/** Media types the server can render into a photo preview. SVG is deliberately excluded. */
export const PREVIEWABLE_IMAGE_MEDIA_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
  'image/avif',
] as const;

const PREVIEWABLE_IMAGE_MEDIA_TYPE_SET: ReadonlySet<string> = new Set(
  PREVIEWABLE_IMAGE_MEDIA_TYPES,
);

/**
 * Whether a stored file's media type can have a server-made photo preview. Shared by the server
 * and the phone so summaries do not need a separate flag. Ignores case and media-type parameters.
 */
export const isPreviewableImageMediaType = (mediaType: string): boolean => {
  const base = (mediaType.split(';')[0] ?? '').trim().toLowerCase();
  return PREVIEWABLE_IMAGE_MEDIA_TYPE_SET.has(base);
};

/** What a file node's summary says about its stored content. */
export const FileDescriptor = Schema.Struct({
  fileName: Schema.String,
  mediaType: Schema.String,
  sizeBytes: NonNegativeSafeInt,
});
export type FileDescriptor = Schema.Schema.Type<typeof FileDescriptor>;
