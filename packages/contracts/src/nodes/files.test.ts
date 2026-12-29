import assert from 'node:assert/strict';
import test from 'node:test';

import { Either, Schema } from 'effect';

import { TITLE_MAX_CODE_POINTS } from './fields.ts';
import {
  DEFAULT_MEDIA_TYPE,
  FileDescriptor,
  MEDIA_TYPE_MAX_LENGTH,
  describeFileNameRejection,
  encodeContentDisposition,
  fileNameFromContentDisposition,
  inspectFileName,
  inspectMediaType,
  isPreviewableImageMediaType,
  normalizeFileName,
  safeFileName,
} from './files.ts';
import { SLUG_MAX_CODE_POINTS } from './slug.ts';

test('a Content-Disposition header round-trips any name', () => {
  for (const name of [
    'spec.docx',
    'Ünïcödé — notes.pdf',
    '日本語.txt',
    'emoji 🔥.png',
    'quote " and \\ backslash.txt',
    'semi; colon=value.txt',
    "it's (really) *starred*.md",
    'percent %20 and %00 literal.txt',
    'nul\0inside.bin',
  ]) {
    const header = encodeContentDisposition(name);
    assert.equal(fileNameFromContentDisposition(header), name, name);
    // The header itself is ASCII, so it can travel in any HTTP stack.
    assert.match(header, /^[\x20-\x7e]*$/u, name);
  }
});

test('the ASCII fallback replaces what a quoted filename cannot carry', () => {
  assert.equal(
    encodeContentDisposition('a"b\\c é.txt'),
    `attachment; filename="a_b_c _.txt"; filename*=UTF-8''a%22b%5Cc%20%C3%A9.txt`,
  );
});

test('decoding prefers filename*, falls back to filename, and gives up otherwise', () => {
  assert.equal(
    fileNameFromContentDisposition(
      `attachment; filename="plain.txt"; filename*=UTF-8''fancy%C3%A9.txt`,
    ),
    'fancyé.txt',
  );
  assert.equal(fileNameFromContentDisposition('attachment; filename="a; b.txt"'), 'a; b.txt');
  assert.equal(fileNameFromContentDisposition('attachment; filename=token.txt'), 'token.txt');
  assert.equal(
    fileNameFromContentDisposition(`attachment; filename*=ISO-8859-1''x.txt; filename=y.txt`),
    'y.txt',
  );
  assert.equal(
    fileNameFromContentDisposition(`attachment; filename*=UTF-8''%E0%A4%A; filename=z.txt`),
    'z.txt',
  );
  // An unquoted value must be a token: a space or a quote needs quoting.
  assert.equal(fileNameFromContentDisposition('attachment; filename=unquoted name.pdf'), undefined);
  assert.equal(fileNameFromContentDisposition('attachment; filename=a"b.pdf'), undefined);
  assert.equal(fileNameFromContentDisposition('attachment; filename=x.pdf; size=1 2'), 'x.pdf');
  assert.equal(
    fileNameFromContentDisposition(`attachment; filename=bad name.pdf; filename*=UTF-8''ok.pdf`),
    'ok.pdf',
  );
  // A quoted value ends at its closing quote: anything but whitespace before the next `;` is malformed.
  assert.equal(
    fileNameFromContentDisposition(`attachment; filename="bad.pdf"junk; filename*=UTF-8''good.pdf`),
    'good.pdf',
  );
  assert.equal(fileNameFromContentDisposition('attachment; filename="bad.pdf"junk'), undefined);
  assert.equal(
    fileNameFromContentDisposition('attachment; filename="bad.pdf" x; filename=ok.pdf'),
    'ok.pdf',
  );
  assert.equal(
    fileNameFromContentDisposition('attachment; filename="spaced.pdf"  ; a=b'),
    'spaced.pdf',
  );
  assert.equal(fileNameFromContentDisposition('attachment'), undefined);
  assert.equal(fileNameFromContentDisposition(undefined), undefined);
  assert.equal(fileNameFromContentDisposition('attachment; filename="unterminated'), undefined);
});

test('a file name must be usable as a title and derive a slug', () => {
  assert.equal(inspectFileName('spec.docx'), undefined);
  assert.equal(inspectFileName('  spaced.pdf  '), undefined);
  assert.deepEqual(inspectFileName(''), { reason: 'file_name_required' });
  assert.deepEqual(inspectFileName('   '), { reason: 'file_name_required' });
  assert.deepEqual(inspectFileName('🔥.!'), { reason: 'file_name_unusable' });
  assert.deepEqual(inspectFileName('a'.repeat(TITLE_MAX_CODE_POINTS + 1)), {
    reason: 'file_name_too_long',
    limit: TITLE_MAX_CODE_POINTS,
  });
  assert.deepEqual(inspectFileName('a'.repeat(SLUG_MAX_CODE_POINTS + 1)), {
    reason: 'file_name_too_long',
    limit: SLUG_MAX_CODE_POINTS,
  });
});

test('NUL anywhere in a file name is unusable, including where trimming hides it', () => {
  for (const name of ['\0a.pdf', 'a\0.pdf', 'a.pdf\0', ' \0a.pdf']) {
    assert.deepEqual(inspectFileName(name), { reason: 'file_name_unusable' }, JSON.stringify(name));
  }
});

test('each file-name rejection has its own sentence', () => {
  const sentences = new Set([
    describeFileNameRejection({ reason: 'file_name_required' }),
    describeFileNameRejection({ reason: 'file_name_too_long', limit: 7 }),
    describeFileNameRejection({ reason: 'file_name_unusable' }),
  ]);
  assert.equal(sentences.size, 3);
  assert.match(describeFileNameRejection({ reason: 'file_name_too_long', limit: 7 }), /7/u);
});

test('names are stored in NFC', () => {
  assert.equal(normalizeFileName('Café.txt'), 'Café.txt');
});

test('media types are tokens with parameters, lowercased in type and subtype only', () => {
  assert.equal(inspectMediaType(undefined), DEFAULT_MEDIA_TYPE);
  assert.equal(inspectMediaType('   '), DEFAULT_MEDIA_TYPE);
  assert.equal(inspectMediaType('Application/PDF'), 'application/pdf');
  assert.equal(inspectMediaType(' text/plain; charset=UTF-8 '), 'text/plain; charset=UTF-8');
  assert.equal(
    inspectMediaType('multipart/mixed;boundary="a b;c"'),
    'multipart/mixed;boundary="a b;c"',
  );
  assert.equal(inspectMediaType('application/vnd.api+json'), 'application/vnd.api+json');
  for (const invalid of [
    'pdf',
    'text/',
    '/plain',
    'text/plain;',
    'text/plain; charset',
    'te xt/plain',
    'text/plain; a="unterminated',
    `text/${'a'.repeat(MEDIA_TYPE_MAX_LENGTH)}`,
  ]) {
    assert.equal(inspectMediaType(invalid), undefined, invalid);
  }
});

test('a saved name is safe in one directory', () => {
  assert.equal(safeFileName('spec.docx'), 'spec.docx');
  assert.equal(safeFileName('../../etc/passwd'), '_.._etc_passwd');
  assert.equal(safeFileName('a/b\\c\0d'), 'a_b_c_d');
  assert.equal(safeFileName('x<>:"|?*y'), 'x_______y');
  assert.equal(safeFileName('tab\tand\u0085c1'), 'tab_and_c1');
  assert.equal(safeFileName('.hidden'), 'hidden');
  assert.equal(safeFileName('trailing. . '), 'trailing');
  assert.equal(safeFileName('...'), 'file');
  assert.equal(safeFileName(''), 'file');
  assert.equal(safeFileName('Ünïcödé 🔥.png'), 'Ünïcödé 🔥.png');
});

test('a descriptor carries a non-negative safe size', () => {
  const decode = Schema.decodeUnknownEither(FileDescriptor);
  assert.equal(Either.isRight(decode({ fileName: 'a', mediaType: 'b/c', sizeBytes: 0 })), true);
  assert.equal(Either.isLeft(decode({ fileName: 'a', mediaType: 'b/c', sizeBytes: -1 })), true);
  assert.equal(Either.isLeft(decode({ fileName: 'a', mediaType: 'b/c', sizeBytes: 1.5 })), true);
});

test('previewable image media types match the allowlist and exclude SVG and non-images', () => {
  for (const allowed of [
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'image/heic',
    'image/heif',
    'image/avif',
    'IMAGE/JPEG',
    ' image/heic ; charset=binary ',
  ]) {
    assert.equal(isPreviewableImageMediaType(allowed), true, allowed);
  }
  for (const rejected of [
    'image/svg+xml',
    'image/tiff',
    'image/bmp',
    'image/x-icon',
    'application/pdf',
    'video/mp4',
    'text/plain',
    '',
  ]) {
    assert.equal(isPreviewableImageMediaType(rejected), false, rejected);
  }
});
