/**
 * Pure unit tests for Phase 03 mobile file foundations:
 * - `guardAbortableFetch`
 * - `infrastructure/files/mime.ts`
 * - `modules/files/normalize.ts`
 * - `modules/files/client/names.ts`
 * - `modules/resources/summary.ts`
 * - `modules/search/client/requests.ts`
 */

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import { installNativeStubs } from './support/native-stub-loader.mjs';

const hooks = installNativeStubs();
after(() => {
  hooks.deregister();
});

const { guardAbortableFetch } = await import('../src/infrastructure/api/fetch.ts');
const {
  extensionToMimeType,
  resolveAndroidMimeType,
  safeDisplayFileName,
  storageKey,
  storageKeyFileName,
  storageKeyId,
} = await import('../src/infrastructure/files/mime.ts');
const { formatFileSize, normalizePickedAsset, synthesizeFileName } =
  await import('../src/modules/files/normalize.ts');
const { detectNameClashes, nextFreeName } = await import('../src/modules/files/client/names.ts');
const { toFileSummaryItem, toNoteSummaryItem } =
  await import('../src/modules/resources/summary.ts');
const { searchFilter, toSearchResultItem } =
  await import('../src/modules/search/client/requests.ts');

describe('guardAbortableFetch', () => {
  it('settles a hung response.text() when AbortSignal aborts and cleans up its listener', async () => {
    let added = 0;
    let removed = 0;
    const controller = new AbortController();
    const origAdd = controller.signal.addEventListener.bind(controller.signal);
    const origRemove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = (...args) => {
      added += 1;
      return origAdd(...args);
    };
    controller.signal.removeEventListener = (...args) => {
      removed += 1;
      return origRemove(...args);
    };

    const hangingBase = async () =>
      new Response(null, { status: 200, headers: { 'content-type': 'application/json' } });

    const guarded = guardAbortableFetch(async (url, init) => {
      const real = await hangingBase(url, init);
      return new Proxy(real, {
        get(target, prop, receiver) {
          if (prop === 'text') {
            return () => new Promise(() => undefined);
          }
          const val = Reflect.get(target, prop, receiver);
          return typeof val === 'function' ? val.bind(target) : val;
        },
      });
    });

    const response = await guarded('https://example.invalid/test', {
      method: 'POST',
      signal: controller.signal,
    });
    const pending = response.text();
    controller.abort();

    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(added, 1);
    assert.equal(removed, 1);
  });

  it('returns normal text and removes abort listener on completion', async () => {
    let removed = 0;
    const controller = new AbortController();
    const origRemove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.removeEventListener = (...args) => {
      removed += 1;
      return origRemove(...args);
    };

    const guarded = guardAbortableFetch(
      async () =>
        new Response('{"ok":true}', {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const response = await guarded('https://example.invalid/ok', {
      method: 'GET',
      signal: controller.signal,
    });

    assert.equal(response.status, 201);
    assert.equal(response.ok, true);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.equal(await response.text(), '{"ok":true}');
    assert.equal(removed, 1);
  });
});

describe('infrastructure/files/mime', () => {
  it('resolves Android MIME types from explicit header or extension, leaving unknown as octet-stream', () => {
    assert.equal(
      resolveAndroidMimeType('report.pdf', 'application/pdf; charset=utf-8'),
      'application/pdf',
    );
    assert.equal(
      resolveAndroidMimeType('report.pdf', 'application/octet-stream'),
      'application/pdf',
    );
    assert.equal(resolveAndroidMimeType('photo.HEIC', ''), 'image/heic');
    assert.equal(
      resolveAndroidMimeType('mystery.zzqx', 'application/octet-stream'),
      'application/octet-stream',
    );
    assert.equal(resolveAndroidMimeType('noext', ''), 'application/octet-stream');
    assert.equal(extensionToMimeType('notes.md'), 'text/markdown');
  });

  it('bounds long UTF-8 filenames to <= 120 bytes while preserving the extension', () => {
    const longAscii = `${'a'.repeat(200)}.pdf`;
    const safeAscii = safeDisplayFileName(longAscii);
    assert.ok(safeAscii.endsWith('.pdf'));
    assert.ok(new TextEncoder().encode(safeAscii).length <= 120);

    const longEmoji = `${'🌿'.repeat(60)}.heic`;
    const safeEmoji = safeDisplayFileName(longEmoji);
    assert.ok(safeEmoji.endsWith('.heic'));
    assert.ok(new TextEncoder().encode(safeEmoji).length <= 120);
    // Ensure no unpaired surrogates
    assert.equal(safeEmoji, safeEmoji.toWellFormed());
  });

  it('builds and validates two-segment storage keys', () => {
    const key = storageKey('abc-123', 'report.pdf');
    assert.equal(key, 'abc-123/report.pdf');
    assert.equal(storageKeyId(key), 'abc-123');
    assert.equal(storageKeyFileName(key), 'report.pdf');

    assert.throws(() => storageKey('../bad', 'a.txt'));
    assert.throws(() => storageKeyId('../escape/a.txt'));
    assert.throws(() => storageKeyId('abc/sub/a.txt'));
  });
});

describe('modules/files/normalize', () => {
  it('synthesizes unique filenames when platform pickers omit a name', () => {
    const now = new Date(2026, 11, 28, 14, 5, 9);
    assert.equal(
      synthesizeFileName({
        source: 'camera',
        mediaType: 'image/jpeg',
        uri: 'file:///tmp/IMG',
        now,
        randomHex: 'a1b2',
      }),
      'photo-20261228-140509-a1b2.jpg',
    );
    assert.equal(
      synthesizeFileName({
        source: 'photos',
        mediaType: 'video/quicktime',
        uri: 'file:///tmp/VID',
        now,
        randomHex: 'ff00',
      }),
      'video-20261228-140509-ff00.mov',
    );
  });

  it('normalizes picked assets and rejects invalid contract filenames', () => {
    const ok = normalizePickedAsset(
      { uri: 'file:///tmp/a.pdf', fileName: 'cafe\u0301.pdf', mediaType: null, sizeBytes: 100 },
      'files',
    );
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.file.fileName, 'café.pdf');
      assert.equal(ok.file.mediaType, 'application/pdf');
    }

    const badNul = normalizePickedAsset(
      {
        uri: 'file:///tmp/bad',
        fileName: 'bad\u0000name.pdf',
        mediaType: 'application/pdf',
        sizeBytes: 10,
      },
      'files',
    );
    assert.equal(badNul.ok, false);

    const badPunct = normalizePickedAsset(
      {
        uri: 'file:///tmp/bad2',
        fileName: '!!!',
        mediaType: 'application/pdf',
        sizeBytes: 10,
      },
      'files',
    );
    assert.equal(badPunct.ok, false);

    // Generic, blank, and unparseable media types fall back to the extension before octet-stream.
    for (const rawMime of ['application/octet-stream', '', 'not/a valid/type']) {
      const photo = normalizePickedAsset(
        { uri: 'file:///tmp/a.jpg', fileName: 'a.jpg', mediaType: rawMime, sizeBytes: 100 },
        'photos',
      );
      assert.equal(photo.ok, true);
      if (photo.ok) {
        assert.equal(photo.file.mediaType, 'image/jpeg');
      }
    }
  });

  it('formats file sizes cleanly', () => {
    assert.equal(formatFileSize(0), '0 B');
    assert.equal(formatFileSize(512), '512 B');
    assert.equal(formatFileSize(1536), '1.5 KB');
    assert.equal(formatFileSize(2 * 1024 * 1024), '2 MB');
  });
});

describe('modules/files/client/names', () => {
  it('computes the next free numbered filename using derived slugs, including near the 100-char limit', async () => {
    const { deriveSlug, inspectFileName } = await import('@raphael/contracts/nodes');
    const { Either } = await import('effect');

    const taken = new Set(['report.pdf', 'report-2.pdf']);
    assert.equal(nextFreeName('Report.pdf', taken), 'Report-3.pdf');
    assert.equal(nextFreeName('fresh.pdf', taken), 'fresh.pdf');

    const nearLimit = `${'a'.repeat(95)}.pdf`;
    const nearSlug = Either.getOrThrow(deriveSlug(nearLimit));
    const numbered = nextFreeName(nearLimit, new Set([nearSlug]));
    assert.equal(inspectFileName(numbered), undefined, 'numbered name near limit must be valid');
    assert.ok(numbered.endsWith('-2.pdf'));
    assert.notEqual(Either.getOrThrow(deriveSlug(numbered)), nearSlug);
  });

  it('detects clashes against known files and notes, and auto-numbers in-batch duplicates', () => {
    const known = [
      { slug: 'budget.pdf', holder: { kind: 'file', id: 10, archived: false } },
      { slug: 'notes.txt', holder: { kind: 'note' } },
    ];

    const result = detectNameClashes(['Budget.pdf', 'photo.jpg', 'photo.jpg', 'notes.txt'], known);

    assert.equal(result.clashes.length, 2);
    assert.deepEqual(result.clashes[0], {
      index: 0,
      clash: { fileName: 'Budget.pdf', holder: { kind: 'file', id: 10, archived: false } },
    });
    assert.deepEqual(result.clashes[1], {
      index: 3,
      clash: { fileName: 'notes.txt', holder: { kind: 'note' } },
    });
    // Free duplicate in the same batch gets numbered without prompting.
    assert.deepEqual(result.resolvedNames, ['Budget.pdf', 'photo.jpg', 'photo-2.jpg', 'notes.txt']);
  });
});

describe('resources/summary & search/client/requests', () => {
  const base = {
    id: 42,
    parentId: 1,
    slug: 'spec.pdf',
    revision: 1,
    title: 'spec.pdf',
    description: '',
    tags: [],
    active: false,
    archived: false,
    isFavorite: false,
    updatedAt: '2026-12-28T00:00:00.000Z',
  };

  it('projects valid file summaries and drops malformed ones', () => {
    const valid = toFileSummaryItem({
      ...base,
      type: 'resource',
      kind: 'file',
      file: { fileName: 'spec.pdf', mediaType: 'application/pdf', sizeBytes: 4096 },
    });
    assert.ok(valid !== null);
    assert.equal(valid.file.fileName, 'spec.pdf');

    assert.equal(toFileSummaryItem({ ...base, type: 'resource', kind: 'file' }), null);
    assert.equal(toFileSummaryItem({ ...base, type: 'resource', kind: 'note' }), null);
    assert.equal(
      toFileSummaryItem({
        ...base,
        parentId: null,
        type: 'resource',
        kind: 'file',
        file: { fileName: 'spec.pdf', mediaType: 'application/pdf', sizeBytes: 4096 },
      }),
      null,
    );
  });

  it('carries attachmentCount on NoteSummaryItem and SearchResultItem, and maps file search filter', () => {
    const note = toNoteSummaryItem({
      ...base,
      type: 'resource',
      kind: 'note',
      attachmentCount: 3,
    });
    assert.equal(note?.attachmentCount, 3);

    assert.deepEqual(
      searchFilter({ scope: null, query: 'spec', type: 'file', tags: [], includeArchived: false }),
      { type: 'resource', kind: 'file' },
    );

    const fileHit = toSearchResultItem({
      node: {
        ...base,
        type: 'resource',
        kind: 'file',
        file: { fileName: 'spec.pdf', mediaType: 'application/pdf', sizeBytes: 2048 },
      },
    });
    assert.equal(fileHit?.type, 'file');
    assert.equal(fileHit?.file?.sizeBytes, 2048);

    const noteHit = toSearchResultItem({
      node: { ...base, id: 43, type: 'resource', kind: 'note', attachmentCount: 2 },
    });
    assert.equal(noteHit?.type, 'note');
    assert.equal(noteHit?.attachmentCount, 2);
  });
});
