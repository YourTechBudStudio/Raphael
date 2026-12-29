import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { S3Client } from '@aws-sdk/client-s3';
import {
  ColorSpace,
  ImageMagick,
  MagickColors,
  MagickFormat,
  initializeImageMagick,
} from '@imagemagick/magick-wasm';
import { FILE_ROUTES, NODE_ROUTES } from '@raphael/contracts/nodes';
import Database from 'better-sqlite3';
import { Effect, Exit, Layer, Scope } from 'effect';

import { ApiCredential, S3Credentials } from '../src/infrastructure/config/credential.ts';
import { Db } from '../src/infrastructure/database/index.ts';
import { diskStorage } from '../src/infrastructure/file-storage/disk.ts';
import {
  FileStorage,
  StorageFailure,
  filesDirectoryFor,
  type FileStorageService,
} from '../src/infrastructure/file-storage/index.ts';
import { s3Layer, s3Storage } from '../src/infrastructure/file-storage/s3.ts';
import { recordingLogger } from '../src/infrastructure/http/log.ts';
import { collectUnlinkedFiles } from '../src/modules/nodes/collection.ts';
import { previewStorageKey } from '../src/modules/nodes/file-store.ts';
import { detectPreviewImageFormat } from '../src/modules/nodes/preview-signature.ts';
import { serve, type ServeConfiguration } from '../src/server.ts';
import { FAKE_SETTINGS, FakeS3 } from './s3-fake.ts';
import {
  call,
  download,
  envelope,
  testKey,
  testOptions,
  upload,
  withServer,
  type TestServer,
} from './server-support.ts';
import { seedUpload, tempDatabase, withMigrated } from './support.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, 'fixtures', 'previews');
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(join(FIXTURES, name)));

const require = createRequire(import.meta.url);
let magickReady: Promise<void> | undefined;
const ensureMagick = (): Promise<void> => {
  if (magickReady === undefined) {
    const wasmBytes = readFileSync(require.resolve('@imagemagick/magick-wasm/magick.wasm'));
    magickReady = initializeImageMagick(wasmBytes);
  }
  return magickReady;
};

interface DecodedJpeg {
  readonly width: number;
  readonly height: number;
  readonly format: MagickFormat;
  readonly colorSpace: ColorSpace;
  readonly profileNames: readonly string[];
  readonly pixelAt: (x: number, y: number) => readonly number[];
}

const inspectJpeg = async (bytes: Uint8Array): Promise<DecodedJpeg> => {
  await ensureMagick();
  let result!: DecodedJpeg;
  ImageMagick.read(bytes, (img) => {
    const width = img.width;
    const height = img.height;
    const format = img.format;
    const colorSpace = img.colorSpace;
    const profileNames = [...img.profileNames];
    const pixelsCopy = new Map<string, readonly number[]>();
    img.getPixels((pixels) => {
      const sample = (x: number, y: number): void => {
        pixelsCopy.set(`${x},${y}`, Array.from(pixels.getPixel(x, y)));
      };
      sample(4, 4);
      sample(Math.max(0, width - 5), 4);
      sample(4, Math.max(0, height - 5));
      sample(Math.max(0, width - 5), Math.max(0, height - 5));
    });
    result = {
      width,
      height,
      format,
      colorSpace,
      profileNames,
      pixelAt: (x, y) => {
        const cached = pixelsCopy.get(`${x},${y}`);
        if (cached !== undefined) return cached;
        let sampled: readonly number[] = [];
        ImageMagick.read(bytes, (inner) => {
          inner.getPixels((pixels) => {
            sampled = Array.from(pixels.getPixel(x, y));
          });
        });
        return sampled;
      },
    };
  });
  return result;
};

const makeSyntheticImage = async (
  format: MagickFormat,
  width: number,
  height: number,
): Promise<Uint8Array> => {
  await ensureMagick();
  let output!: Uint8Array;
  ImageMagick.read(MagickColors.CornflowerBlue, width, height, (img) => {
    img.write(format, (data) => {
      output = new Uint8Array(data);
    });
  });
  return output;
};

const uploadAndCreateFile = async (
  server: Pick<TestServer, 'host' | 'port' | 'key'>,
  options: {
    readonly name: string;
    readonly mediaType: string;
    readonly bytes: Uint8Array;
    readonly parent?: { readonly id: number } | { readonly path: string };
    readonly replaces?: number;
  },
): Promise<{ readonly nodeId: number; readonly uploadId: number }> => {
  const uploaded = await upload(server, options.name, Buffer.from(options.bytes), {
    'content-type': options.mediaType,
  });
  assert.equal(uploaded.status, 201, `upload failed: ${uploaded.body.toString('utf8')}`);
  const uploadId = (uploaded.json as { upload: { id: number } }).upload.id;
  const created = await call(server, NODE_ROUTES.create.path, {
    body: JSON.stringify({
      type: 'resource',
      kind: 'file',
      parent: options.parent ?? { path: '/work' },
      upload: uploadId,
      ...(options.replaces === undefined ? {} : { replaces: options.replaces }),
    }),
  });
  assert.equal(created.status, 201, `create failed: ${created.text}`);
  const nodeId = (created.json as { entity: { id: number } }).entity.id;
  return { nodeId, uploadId };
};

const createNote = async (
  server: Pick<TestServer, 'host' | 'port' | 'key'>,
  title: string,
): Promise<number> => {
  const res = await call(server, NODE_ROUTES.create.path, {
    body: JSON.stringify({
      type: 'resource',
      kind: 'note',
      parent: { path: '/work' },
      slug: title.toLowerCase().replace(/\s+/gu, '-'),
      title,
    }),
  });
  assert.equal(res.status, 201, `note create failed: ${res.text}`);
  return (res.json as { entity: { id: number } }).entity.id;
};

const fetchPreview = async (
  server: Pick<TestServer, 'host' | 'port' | 'key'>,
  query: string,
  options: { readonly authorize?: boolean } = {},
): Promise<{
  status: number;
  headers: Headers;
  bytes: Uint8Array;
  json: unknown;
  text: string;
}> => {
  const headers: Record<string, string> = {};
  if (options.authorize !== false) headers.authorization = `Bearer ${server.key}`;
  const response = await fetch(
    `http://${server.host}:${server.port}${FILE_ROUTES.preview.path}?${query}`,
    { method: 'GET', headers },
  );
  const bytes = new Uint8Array(await response.arrayBuffer());
  const text = Buffer.from(bytes).toString('utf8');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, headers: response.headers, bytes, json, text };
};

/** Queries a `files` row by `node_id` once the server's exclusive lock has been released. */
const queryFileRow = (
  databasePath: string,
  nodeId: number,
): {
  readonly id: number;
  readonly storageKey: string;
  readonly previewState: string | null;
  readonly previewSizeBytes: number | null;
} => {
  const db = new Database(databasePath, { readonly: true });
  try {
    return db
      .prepare(
        'SELECT id, storage_key AS storageKey, preview_state AS previewState, preview_size_bytes AS previewSizeBytes FROM files WHERE node_id = ?',
      )
      .get(nodeId) as {
      id: number;
      storageKey: string;
      previewState: string | null;
      previewSizeBytes: number | null;
    };
  } finally {
    db.close();
  }
};

/** Runs `body` against a server, closes the server cleanly, then lets `after` inspect SQLite. */
const withServerAndInspect = async (
  tag: string,
  serveOverrides: Partial<
    Pick<
      ServeConfiguration,
      | 'storageLayer'
      | 'previewDecodeTimeoutMs'
      | 'previewIdleTimeoutMs'
      | 'previewMaxInputBytes'
      | 'previewMaxPixels'
      | 'previewWorkerUrl'
    >
  >,
  body: (server: {
    readonly host: string;
    readonly port: number;
    readonly key: string;
    readonly databasePath: string;
    readonly logger: ReturnType<typeof recordingLogger>;
  }) => Promise<void>,
  after?: (
    databasePath: string,
    logger: ReturnType<typeof recordingLogger>,
  ) => Promise<void> | void,
): Promise<void> => {
  const temp = tempDatabase(tag);
  const key = testKey();
  const logger = recordingLogger();
  const scope = Effect.runSync(Scope.make());
  try {
    try {
      const running = await Effect.runPromise(
        Scope.extend(
          serve({
            options: testOptions(temp.file),
            credential: ApiCredential.fromKey(key),
            release: '0.0.0-test',
            logger,
            ...serveOverrides,
          }),
          scope,
        ),
      );
      await body({ ...running, key, logger });
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
    await after?.(temp.file, logger);
  } finally {
    temp.cleanup();
  }
};

describe('preview signature detection and derived storage keys', () => {
  test('detectPreviewImageFormat recognizes allowed raster formats and rejects everything else', async () => {
    assert.equal(detectPreviewImageFormat(fixture('oriented-gps.jpg')), 'jpeg');
    assert.equal(detectPreviewImageFormat(fixture('transparent.png')), 'png');
    assert.equal(detectPreviewImageFormat(fixture('photo.heic')), 'heic');
    assert.equal(detectPreviewImageFormat(fixture('rotated.heic')), 'heic');
    assert.equal(
      detectPreviewImageFormat(await makeSyntheticImage(MagickFormat.WebP, 16, 16)),
      'webp',
    );
    assert.equal(
      detectPreviewImageFormat(await makeSyntheticImage(MagickFormat.Gif, 16, 16)),
      'gif',
    );
    assert.equal(
      detectPreviewImageFormat(await makeSyntheticImage(MagickFormat.Avif, 16, 16)),
      'avif',
    );

    assert.equal(
      detectPreviewImageFormat(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')),
      undefined,
    );
    assert.equal(detectPreviewImageFormat(Buffer.from('%PDF-1.7\n...')), undefined);
    assert.equal(detectPreviewImageFormat(new Uint8Array([0, 1, 2, 3])), undefined);
  });

  test('previewStorageKey is deterministic, 32 lowercase hex chars, and distinct from original', () => {
    const key = '0123456789abcdef0123456789abcdef';
    const derived = previewStorageKey(key);
    assert.equal(derived, previewStorageKey(key));
    assert.match(derived, /^[0-9a-f]{32}$/u);
    assert.notEqual(derived, key);
  });

  test('SQLite CHECK constraints reject inconsistent preview_state and preview_size_bytes rows', () => {
    withMigrated('preview-check-constraints', ({ db }) => {
      const id = seedUpload(db, { fileName: 'a.jpg', createdAt: 1_700_000_000_000 });
      db.prepare('UPDATE files SET preview_state = ?, preview_size_bytes = ? WHERE id = ?').run(
        'ready',
        512,
        id,
      );
      db.prepare('UPDATE files SET preview_state = ?, preview_size_bytes = ? WHERE id = ?').run(
        'unavailable',
        null,
        id,
      );
      db.prepare('UPDATE files SET preview_state = ?, preview_size_bytes = ? WHERE id = ?').run(
        null,
        null,
        id,
      );

      const invalid: readonly [string | null, number | null][] = [
        ['ready', null],
        ['ready', 0],
        ['ready', -5],
        ['unavailable', 100],
        [null, 100],
        ['pending', null],
      ];
      for (const [state, size] of invalid) {
        assert.throws(
          () =>
            db
              .prepare('UPDATE files SET preview_state = ?, preview_size_bytes = ? WHERE id = ?')
              .run(state, size, id),
          /CHECK constraint failed/u,
          `expected CHECK failure for (${String(state)}, ${String(size)})`,
        );
      }
    });
  });
});

describe('photo previews over HTTP', () => {
  test('each allowed format produces a valid JPEG, resizes large inputs without upscaling, and requires the API key', async () => {
    const expectedSizes = new Map<number, number>();
    await withServerAndInspect(
      'preview-formats',
      {},
      async (server) => {
        const cases: readonly {
          readonly name: string;
          readonly mediaType: string;
          readonly bytes: Uint8Array;
          readonly expectedWidth: number;
          readonly expectedHeight: number;
        }[] = [
          {
            name: 'big.jpg',
            mediaType: 'image/jpeg',
            bytes: await makeSyntheticImage(MagickFormat.Jpeg, 960, 480),
            expectedWidth: 480,
            expectedHeight: 240,
          },
          {
            name: 'small.png',
            mediaType: 'image/png',
            bytes: await makeSyntheticImage(MagickFormat.Png, 64, 48),
            expectedWidth: 64,
            expectedHeight: 48,
          },
          {
            name: 'pic.webp',
            mediaType: 'image/webp',
            bytes: await makeSyntheticImage(MagickFormat.WebP, 120, 80),
            expectedWidth: 120,
            expectedHeight: 80,
          },
          {
            name: 'anim.gif',
            mediaType: 'image/gif',
            bytes: await makeSyntheticImage(MagickFormat.Gif, 80, 60),
            expectedWidth: 80,
            expectedHeight: 60,
          },
          {
            name: 'photo.heic',
            mediaType: 'image/heic',
            bytes: fixture('photo.heic'),
            expectedWidth: 64,
            expectedHeight: 48,
          },
          {
            name: 'photo.avif',
            mediaType: 'image/avif',
            bytes: await makeSyntheticImage(MagickFormat.Avif, 100, 50),
            expectedWidth: 100,
            expectedHeight: 50,
          },
        ];

        for (const item of cases) {
          const { nodeId } = await uploadAndCreateFile(server, item);
          const res = await fetchPreview(server, `id=${nodeId}`);
          assert.equal(res.status, 200, `${item.name}: ${res.text}`);
          assert.equal(res.headers.get('content-type'), 'image/jpeg');
          assert.equal(res.headers.get('cache-control'), 'no-store');
          assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
          assert.equal(res.headers.get('content-disposition'), null);
          assert.equal(res.headers.get('content-length'), String(res.bytes.byteLength));

          const info = await inspectJpeg(res.bytes);
          assert.equal(info.format, MagickFormat.Jpeg);
          assert.equal(info.width, item.expectedWidth, item.name);
          assert.equal(info.height, item.expectedHeight, item.name);
          expectedSizes.set(nodeId, res.bytes.byteLength);

          // Unauthenticated request is refused with 401.
          const unauth = await fetchPreview(server, `id=${nodeId}`, { authorize: false });
          assert.equal(unauth.status, 401);
          assert.equal(envelope(unauth.json).code, 'unauthorized');
        }

        // Route rejects path selector, non-file nodes, and missing nodes.
        const byPath = await fetchPreview(server, `path=${encodeURIComponent('/work/big.jpg')}`);
        assert.equal(byPath.status, 400);
        assert.equal(envelope(byPath.json).code, 'invalid_input');

        const missing = await fetchPreview(server, 'id=999999');
        assert.equal(missing.status, 404);
        assert.equal(envelope(missing.json).code, 'node_not_found');

        const noteId = await createNote(server, 'Just a note');
        const onNote = await fetchPreview(server, `id=${noteId}`);
        assert.equal(onNote.status, 400);
        assert.equal(envelope(onNote.json).code, 'invalid_input');
        assert.deepEqual((onNote.json as { error: { details?: unknown } }).error.details, {
          field: 'target',
          reason: 'not_file',
        });

        // Archived photo still serves its preview.
        const { nodeId: archId } = await uploadAndCreateFile(server, {
          name: 'archived.heic',
          mediaType: 'image/heic',
          bytes: fixture('photo.heic'),
        });
        const archived = await call(server, NODE_ROUTES.archive.path, {
          body: JSON.stringify({ target: { id: archId }, revision: 1 }),
        });
        assert.equal(archived.status, 200);
        const archPreview = await fetchPreview(server, `id=${archId}`);
        assert.equal(archPreview.status, 200);
        assert.equal(archPreview.headers.get('content-type'), 'image/jpeg');
        expectedSizes.set(archId, archPreview.bytes.byteLength);
      },
      (databasePath) => {
        for (const [nodeId, size] of expectedSizes) {
          const row = queryFileRow(databasePath, nodeId);
          assert.equal(row.previewState, 'ready');
          assert.equal(row.previewSizeBytes, size);
        }
      },
    );
  });

  test('rotated HEIC and oriented JPEG with GPS produce upright, metadata-free JPEGs, and transparent PNG composites on white', () =>
    withServer('preview-orientation-metadata-alpha', async (server) => {
      // 1. Rotated HEIC
      const { nodeId: heicId } = await uploadAndCreateFile(server, {
        name: 'rotated.heic',
        mediaType: 'image/heic',
        bytes: fixture('rotated.heic'),
      });
      const heicRes = await fetchPreview(server, `id=${heicId}`);
      assert.equal(heicRes.status, 200);
      const heicInfo = await inspectJpeg(heicRes.bytes);
      assert.equal(heicInfo.width, 64);
      assert.equal(heicInfo.height, 48);
      const [tlR, tlG, tlB] = heicInfo.pixelAt(4, 4);
      const [trR, trG, trB] = heicInfo.pixelAt(59, 4);
      const [blR, blG, blB] = heicInfo.pixelAt(4, 43);
      const [brR, brG, brB] = heicInfo.pixelAt(59, 43);
      assert.ok((tlR ?? 0) > 200 && (tlG ?? 255) < 50 && (tlB ?? 255) < 50);
      assert.ok((trR ?? 255) < 50 && (trG ?? 0) > 200 && (trB ?? 255) < 50);
      assert.ok((blR ?? 255) < 50 && (blG ?? 255) < 50 && (blB ?? 0) > 200);
      assert.ok((brR ?? 0) > 200 && (brG ?? 0) > 200 && (brB ?? 255) < 50);
      assert.deepEqual(heicInfo.profileNames, []);

      // 2. Oriented JPEG with GPS EXIF metadata
      const { nodeId: jpgId } = await uploadAndCreateFile(server, {
        name: 'oriented-gps.jpg',
        mediaType: 'image/jpeg',
        bytes: fixture('oriented-gps.jpg'),
      });
      const jpgRes = await fetchPreview(server, `id=${jpgId}`);
      assert.equal(jpgRes.status, 200);
      const jpgInfo = await inspectJpeg(jpgRes.bytes);
      assert.equal(jpgInfo.width, 64);
      assert.equal(jpgInfo.height, 48);
      assert.deepEqual(jpgInfo.profileNames, []);
      assert.equal(Buffer.from(jpgRes.bytes).includes(Buffer.from('Exif')), false);
      const [jtlR, jtlG, jtlB] = jpgInfo.pixelAt(4, 4);
      assert.ok((jtlR ?? 0) > 200 && (jtlG ?? 255) < 50 && (jtlB ?? 255) < 50);

      // 3. Transparent PNG -> white background on left half, blue on right half
      const { nodeId: pngId } = await uploadAndCreateFile(server, {
        name: 'transparent.png',
        mediaType: 'image/png',
        bytes: fixture('transparent.png'),
      });
      const pngRes = await fetchPreview(server, `id=${pngId}`);
      assert.equal(pngRes.status, 200);
      const pngInfo = await inspectJpeg(pngRes.bytes);
      const [leftR, leftG, leftB] = pngInfo.pixelAt(4, 4);
      const [rightR, rightG, rightB] = pngInfo.pixelAt(59, 4);
      assert.ok((leftR ?? 0) > 240 && (leftG ?? 0) > 240 && (leftB ?? 0) > 240);
      assert.ok((rightR ?? 255) < 30 && (rightG ?? 255) < 30 && (rightB ?? 0) > 220);
    }));

  test('unsupported type (unrecorded), corrupt, wrong signature, and oversized images return preview_unavailable and keep listing/downloading working', async () => {
    let ids: {
      pdfId: number;
      svgId: number;
      spoofId: number;
      truncId: number;
      hugePxId: number;
      hugeBytesId: number;
    } = { pdfId: 0, svgId: 0, spoofId: 0, truncId: 0, hugePxId: 0, hugeBytesId: 0 };

    await withServerAndInspect(
      'preview-unavailable-cases',
      { previewMaxInputBytes: 4096, previewMaxPixels: 4000 },
      async (server) => {
        const { nodeId: pdfId } = await uploadAndCreateFile(server, {
          name: 'doc.pdf',
          mediaType: 'application/pdf',
          bytes: Buffer.from('%PDF-1.4\nhello'),
        });
        const pdfPreview = await fetchPreview(server, `id=${pdfId}`);
        assert.equal(pdfPreview.status, 404);
        assert.equal(envelope(pdfPreview.json).code, 'preview_unavailable');

        const { nodeId: svgId } = await uploadAndCreateFile(server, {
          name: 'icon.svg',
          mediaType: 'image/svg+xml',
          bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        });
        const svgPreview = await fetchPreview(server, `id=${svgId}`);
        assert.equal(svgPreview.status, 404);
        assert.equal(envelope(svgPreview.json).code, 'preview_unavailable');

        const { nodeId: spoofId } = await uploadAndCreateFile(server, {
          name: 'spoof.jpg',
          mediaType: 'image/jpeg',
          bytes: Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
          ),
        });
        const spoofPreview = await fetchPreview(server, `id=${spoofId}`);
        assert.equal(spoofPreview.status, 404);
        assert.equal(envelope(spoofPreview.json).code, 'preview_unavailable');

        const { nodeId: truncId } = await uploadAndCreateFile(server, {
          name: 'truncated.jpg',
          mediaType: 'image/jpeg',
          bytes: fixture('truncated.jpg'),
        });
        const truncPreview = await fetchPreview(server, `id=${truncId}`);
        assert.equal(truncPreview.status, 404);
        assert.equal(envelope(truncPreview.json).code, 'preview_unavailable');

        const { nodeId: hugePxId } = await uploadAndCreateFile(server, {
          name: 'too-many-pixels.png',
          mediaType: 'image/png',
          bytes: await makeSyntheticImage(MagickFormat.Png, 100, 100),
        });
        const hugePxPreview = await fetchPreview(server, `id=${hugePxId}`);
        assert.equal(hugePxPreview.status, 404);
        assert.equal(envelope(hugePxPreview.json).code, 'preview_unavailable');

        const bigBytes = Buffer.alloc(5000, 0);
        bigBytes[0] = 0xff;
        bigBytes[1] = 0xd8;
        bigBytes[2] = 0xff;
        const { nodeId: hugeBytesId } = await uploadAndCreateFile(server, {
          name: 'too-many-bytes.jpg',
          mediaType: 'image/jpeg',
          bytes: bigBytes,
        });
        const hugeBytesPreview = await fetchPreview(server, `id=${hugeBytesId}`);
        assert.equal(hugeBytesPreview.status, 404);
        assert.equal(envelope(hugeBytesPreview.json).code, 'preview_unavailable');

        ids = { pdfId, svgId, spoofId, truncId, hugePxId, hugeBytesId };

        // Listing and downloading every one of these files still work normally.
        const listed = await call(server, NODE_ROUTES.list.path, {
          body: JSON.stringify({ scopes: [{ path: '/work' }] }),
        });
        assert.equal(listed.status, 200);
        const listedIds = (listed.json as { items: { id: number }[] }).items.map((item) => item.id);
        for (const id of Object.values(ids)) {
          assert.ok(listedIds.includes(id));
          const dl = await download(server, { id });
          assert.equal(dl.status, 200);
        }
      },
      (databasePath) => {
        // Unsupported declared types are NOT recorded.
        assert.equal(queryFileRow(databasePath, ids.pdfId).previewState, null);
        assert.equal(queryFileRow(databasePath, ids.svgId).previewState, null);
        // Wrong signature, corrupt, oversized pixels, and oversized bytes ARE recorded.
        assert.equal(queryFileRow(databasePath, ids.spoofId).previewState, 'unavailable');
        assert.equal(queryFileRow(databasePath, ids.truncId).previewState, 'unavailable');
        assert.equal(queryFileRow(databasePath, ids.hugePxId).previewState, 'unavailable');
        assert.equal(queryFileRow(databasePath, ids.hugeBytesId).previewState, 'unavailable');
      },
    );
  });

  test('storage failure is not recorded and retries cleanly; missing ready cache regenerates; partial object is never served', async () => {
    const temp = tempDatabase('preview-storage-recovery');
    const filesDir = filesDirectoryFor(temp.file);
    mkdirSync(filesDir, { recursive: true, mode: 0o700 });
    const base = diskStorage(filesDir);
    let failNextPreviewPut = true;
    let uploadedKey = '';

    const wrapped: FileStorageService = {
      open: (key, signal) => base.open(key, signal),
      remove: (key) => base.remove(key),
      put: (key, body, sizeBytes, signal) => {
        if (uploadedKey === '') {
          uploadedKey = key;
          return base.put(key, body, sizeBytes, signal);
        }
        if (failNextPreviewPut) {
          failNextPreviewPut = false;
          return Effect.fail(
            new StorageFailure({ operation: 'put', source: 'store', detail: 'injected failure' }),
          );
        }
        return base.put(key, body, sizeBytes, signal);
      },
    };

    const key = testKey();
    let nodeId = 0;
    const scope = Effect.runSync(Scope.make());
    try {
      try {
        const running = await Effect.runPromise(
          Scope.extend(
            serve({
              options: testOptions(temp.file),
              credential: ApiCredential.fromKey(key),
              release: '0.0.0-test',
              storageLayer: Layer.succeed(FileStorage, wrapped),
            }),
            scope,
          ),
        );
        const server = { ...running, key };

        const created = await uploadAndCreateFile(server, {
          name: 'photo.heic',
          mediaType: 'image/heic',
          bytes: fixture('photo.heic'),
        });
        nodeId = created.nodeId;
        assert.ok(uploadedKey.length === 32);
        const derivedKey = previewStorageKey(uploadedKey);

        // Pre-plant a partial garbage object at the derived key while preview_state is NULL.
        writeFileSync(join(filesDir, derivedKey), Buffer.from('not-a-jpeg-partial'));

        // First request hits injected storage put failure -> 503, NOT recorded as unavailable.
        const failed = await fetchPreview(server, `id=${nodeId}`);
        assert.equal(failed.status, 503);
        assert.equal(envelope(failed.json).code, 'file_storage_unavailable');

        // Next request succeeds and replaces the partial object with a valid JPEG.
        const ok = await fetchPreview(server, `id=${nodeId}`);
        assert.equal(ok.status, 200);
        assert.equal((await inspectJpeg(ok.bytes)).format, MagickFormat.Jpeg);

        // Delete only the cached preview object while DB says ready -> transparently regenerated.
        rmSync(join(filesDir, derivedKey));
        const regenerated = await fetchPreview(server, `id=${nodeId}`);
        assert.equal(regenerated.status, 200);
        assert.equal((await inspectJpeg(regenerated.bytes)).format, MagickFormat.Jpeg);

        // Delete both preview AND original -> 404 file_missing, preview_state was cleared to NULL
        // before attempting regeneration and not flipped to unavailable.
        rmSync(join(filesDir, derivedKey));
        rmSync(join(filesDir, uploadedKey));
        const missingBoth = await fetchPreview(server, `id=${nodeId}`);
        assert.equal(missingBoth.status, 404);
        assert.equal(envelope(missingBoth.json).code, 'file_missing');
      } finally {
        await Effect.runPromise(Scope.close(scope, Exit.void));
      }
      assert.equal(queryFileRow(temp.file, nodeId).previewState, null);
    } finally {
      temp.cleanup();
    }
  });

  test('two concurrent requests for one photo decode once', async () => {
    const temp = tempDatabase('preview-singleflight');
    const filesDir = filesDirectoryFor(temp.file);
    mkdirSync(filesDir, { recursive: true, mode: 0o700 });
    const base = diskStorage(filesDir);
    const openCounts = new Map<string, number>();
    let originalKey = '';

    const counting: FileStorageService = {
      put: (key, body, sizeBytes, signal) => {
        if (originalKey === '') originalKey = key;
        return base.put(key, body, sizeBytes, signal);
      },
      remove: (key) => base.remove(key),
      open: (key, signal) =>
        Effect.suspend(() => {
          openCounts.set(key, (openCounts.get(key) ?? 0) + 1);
          return base.open(key, signal);
        }),
    };

    const key = testKey();
    const scope = Effect.runSync(Scope.make());
    try {
      const running = await Effect.runPromise(
        Scope.extend(
          serve({
            options: testOptions(temp.file),
            credential: ApiCredential.fromKey(key),
            release: '0.0.0-test',
            storageLayer: Layer.succeed(FileStorage, counting),
          }),
          scope,
        ),
      );
      const server = { ...running, key };
      const { nodeId } = await uploadAndCreateFile(server, {
        name: 'photo.heic',
        mediaType: 'image/heic',
        bytes: fixture('photo.heic'),
      });

      const [first, second] = await Promise.all([
        fetchPreview(server, `id=${nodeId}`),
        fetchPreview(server, `id=${nodeId}`),
      ]);
      assert.equal(first.status, 200);
      assert.equal(second.status, 200);
      assert.deepEqual(first.bytes, second.bytes);
      assert.equal(openCounts.get(originalKey), 1, 'original must be opened and decoded once');
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      temp.cleanup();
    }
  });

  test('removal, Replace, and collection remove both original and preview on both disk and FakeS3', async () => {
    const verifyStore = async (
      name: string,
      setup: (databasePath: string) => {
        readonly layer?: Layer.Layer<FileStorage, Error>;
        readonly storageService: () => FileStorageService;
        readonly hasObject: (key: string) => boolean;
        readonly listObjects: () => readonly string[];
      },
    ): Promise<void> => {
      const temp = tempDatabase(`preview-cleanup-${name}`);
      const store = setup(temp.file);
      const key = testKey();
      const scope = Effect.runSync(Scope.make());
      let attNodeId = 0;
      let firstFileId = 0;
      try {
        try {
          const running = await Effect.runPromise(
            Scope.extend(
              serve({
                options: testOptions(temp.file),
                credential: ApiCredential.fromKey(key),
                release: '0.0.0-test',
                ...(store.layer === undefined ? {} : { storageLayer: store.layer }),
              }),
              scope,
            ),
          );
          const server = { ...running, key };

          // 1. Attachment on a note -> generate preview -> delete attachment
          const noteId = await createNote(server, 'Photo note');
          const att = await uploadAndCreateFile(server, {
            name: 'att.heic',
            mediaType: 'image/heic',
            bytes: fixture('photo.heic'),
            parent: { id: noteId },
          });
          attNodeId = att.nodeId;
          assert.equal((await fetchPreview(server, `id=${attNodeId}`)).status, 200);
          assert.equal(store.listObjects().length, 2);

          const delRes = await call(server, FILE_ROUTES.delete.path, {
            body: JSON.stringify({ target: { id: attNodeId } }),
          });
          assert.equal(delRes.status, 200);

          // 2. Standalone file -> generate preview -> Replace with a new file
          const firstFile = await uploadAndCreateFile(server, {
            name: 'cover.heic',
            mediaType: 'image/heic',
            bytes: fixture('photo.heic'),
          });
          firstFileId = firstFile.nodeId;
          assert.equal((await fetchPreview(server, `id=${firstFileId}`)).status, 200);
          assert.equal(store.listObjects().length, 4);

          const replaced = await uploadAndCreateFile(server, {
            name: 'cover.heic',
            mediaType: 'image/heic',
            bytes: fixture('rotated.heic'),
            replaces: firstFileId,
          });
          assert.notEqual(replaced.nodeId, firstFileId);
          // 5 objects: 2 marked originals + 2 marked previews + 1 replacement original
          assert.equal(store.listObjects().length, 5);
        } finally {
          await Effect.runPromise(Scope.close(scope, Exit.void));
        }

        const db = new Database(temp.file);
        try {
          const markedKeys = (
            db
              .prepare('SELECT storage_key AS storageKey FROM files WHERE marked_at IS NOT NULL')
              .all() as { storageKey: string }[]
          ).map((r) => r.storageKey);
          assert.equal(markedKeys.length, 2);
          for (const k of markedKeys) {
            assert.equal(store.hasObject(k), true);
            assert.equal(store.hasObject(previewStorageKey(k)), true);
          }

          const report = await Effect.runPromise(
            collectUnlinkedFiles(() => Effect.void).pipe(
              Effect.provideService(Db, { db, databasePath: temp.file }),
              Effect.provideService(FileStorage, store.storageService()),
            ),
          );
          assert.equal(report.removed, 2);
          assert.equal(report.deferred, 0);
          for (const k of markedKeys) {
            assert.equal(store.hasObject(k), false);
            assert.equal(store.hasObject(previewStorageKey(k)), false);
          }
          // Only the replacement file's original remains.
          assert.equal(store.listObjects().length, 1);
        } finally {
          db.close();
        }
      } finally {
        temp.cleanup();
      }
    };

    await verifyStore('disk', (databasePath) => {
      const dir = filesDirectoryFor(databasePath);
      return {
        storageService: () => diskStorage(dir),
        hasObject: (k) => existsSync(join(dir, k)),
        listObjects: () => (existsSync(dir) ? readdirSync(dir) : []),
      };
    });

    const fakeS3 = new FakeS3();
    const s3Creds = S3Credentials.of('AKIA_TEST', 'SECRET_TEST');
    const layer = s3Layer(FAKE_SETTINGS, s3Creds, { requestHandler: fakeS3.handler });
    const client = new S3Client({
      credentials: s3Creds.forClient(),
      endpoint: FAKE_SETTINGS.endpoint,
      region: FAKE_SETTINGS.region,
      forcePathStyle: FAKE_SETTINGS.forcePathStyle,
      requestHandler: fakeS3.handler,
    });
    try {
      await verifyStore('s3', () => ({
        layer,
        storageService: () => s3Storage(client, FAKE_SETTINGS),
        hasObject: (k) => fakeS3.objects.has(`${FAKE_SETTINGS.prefix}${k}`),
        listObjects: () => [...fakeS3.objects.keys()],
      }));
    } finally {
      client.destroy();
    }
  });

  test('a file deleted while its preview is being made leaves no preview object behind', async () => {
    const temp = tempDatabase('preview-delete-race');
    const filesDir = filesDirectoryFor(temp.file);
    mkdirSync(filesDir, { recursive: true, mode: 0o700 });
    const base = diskStorage(filesDir);

    let pauseOpen!: () => void;
    let openedOriginal!: () => void;
    const originalOpened = new Promise<void>((resolve) => {
      openedOriginal = resolve;
    });
    const resumeOpen = new Promise<void>((resolve) => {
      pauseOpen = resolve;
    });

    let targetOriginalKey = '';
    const racingStorage: FileStorageService = {
      put: (key, body, sizeBytes, signal) => {
        if (targetOriginalKey === '') targetOriginalKey = key;
        return base.put(key, body, sizeBytes, signal);
      },
      remove: (key) => base.remove(key),
      open: (key, signal) =>
        Effect.gen(function* () {
          if (key === targetOriginalKey) {
            openedOriginal();
            yield* Effect.promise(() => resumeOpen);
          }
          return yield* base.open(key, signal);
        }),
    };

    const key = testKey();
    const scope = Effect.runSync(Scope.make());
    try {
      const running = await Effect.runPromise(
        Scope.extend(
          serve({
            options: testOptions(temp.file),
            credential: ApiCredential.fromKey(key),
            release: '0.0.0-test',
            storageLayer: Layer.succeed(FileStorage, racingStorage),
          }),
          scope,
        ),
      );
      const server = { ...running, key };

      const noteId = await createNote(server, 'Race note');
      const att = await uploadAndCreateFile(server, {
        name: 'race.heic',
        mediaType: 'image/heic',
        bytes: fixture('photo.heic'),
        parent: { id: noteId },
      });
      assert.ok(targetOriginalKey.length === 32);
      const derivedKey = previewStorageKey(targetOriginalKey);

      const previewPromise = fetchPreview(server, `id=${att.nodeId}`);
      await originalOpened;

      const delRes = await call(server, FILE_ROUTES.delete.path, {
        body: JSON.stringify({ target: { id: att.nodeId } }),
      });
      assert.equal(delRes.status, 200);

      pauseOpen();
      const previewRes = await previewPromise;
      assert.equal(previewRes.status, 404);
      assert.equal(
        existsSync(join(filesDir, derivedKey)),
        false,
        'orphan preview object must be removed',
      );
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      temp.cleanup();
    }
  });

  test('a hung decode is ended by the timeout, logged cleanly, and the next image works', async () => {
    const temp = tempDatabase('preview-hang-timeout');
    const workerScriptPath = join(temp.dir, 'hang-once-worker.mjs');
    const stateFile = join(temp.dir, 'hang-state.txt');
    writeFileSync(stateFile, 'hang');
    const realWorkerUrl = new URL('../src/modules/nodes/preview-worker.ts', import.meta.url).href;
    writeFileSync(
      workerScriptPath,
      `
import { readFileSync, writeFileSync } from 'node:fs';
import { parentPort } from 'node:worker_threads';

const state = readFileSync(${JSON.stringify(stateFile)}, 'utf8');
if (state === 'hang') {
  writeFileSync(${JSON.stringify(stateFile)}, 'ok');
  parentPort.on('message', () => {
    // Deliberately hang until terminated by timeout.
  });
} else {
  await import(${JSON.stringify(realWorkerUrl)});
}
`,
    );

    let firstId = 0;
    try {
      await withServerAndInspect(
        'preview-hang-server',
        {
          previewDecodeTimeoutMs: 150,
          previewWorkerUrl: pathToFileURL(workerScriptPath),
        },
        async (server) => {
          const uploaded = await uploadAndCreateFile(server, {
            name: 'secret-first-name.heic',
            mediaType: 'image/heic',
            bytes: fixture('photo.heic'),
          });
          firstId = uploaded.nodeId;

          const timedOut = await fetchPreview(server, `id=${firstId}`);
          assert.equal(timedOut.status, 500);
          assert.equal(envelope(timedOut.json).code, 'internal_error');

          // Next request respawns the worker and succeeds.
          const secondTry = await fetchPreview(server, `id=${firstId}`);
          assert.equal(secondTry.status, 200);
          assert.equal((await inspectJpeg(secondTry.bytes)).format, MagickFormat.Jpeg);
        },
        (databasePath, logger) => {
          const row = queryFileRow(databasePath, firstId);
          assert.equal(row.previewState, 'ready');
          const serializedLogs = JSON.stringify(logger.lines);
          assert.ok(serializedLogs.includes('preview.timeout'));
          assert.equal(serializedLogs.includes('secret-first-name.heic'), false);
          assert.equal(serializedLogs.includes(row.storageKey), false);
        },
      );
    } finally {
      temp.cleanup();
    }
  });

  test('built dist backend serves a rotated HEIC preview end to end', async () => {
    const dist = await import('../dist/index.js');
    const temp = tempDatabase('preview-dist');
    const key = testKey();
    const scope = Effect.runSync(Scope.make());
    try {
      const running = await Effect.runPromise(
        Scope.extend(
          dist.serve({
            options: testOptions(temp.file),
            credential: dist.ApiCredential.fromKey(key),
            release: '0.0.0-dist-test',
          }),
          scope,
        ),
      );
      const server = { ...running, key };
      const { nodeId } = await uploadAndCreateFile(server, {
        name: 'rotated.heic',
        mediaType: 'image/heic',
        bytes: fixture('rotated.heic'),
      });
      const res = await fetchPreview(server, `id=${nodeId}`);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.headers.get('content-type'), 'image/jpeg');
      const info = await inspectJpeg(res.bytes);
      assert.equal(info.format, MagickFormat.Jpeg);
      assert.equal(info.width, 64);
      assert.equal(info.height, 48);
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      temp.cleanup();
    }
  });

  test('Display P3 HEIC and CMYK JPEG convert to accurate sRGB colors before stripping profiles', () =>
    withServer('preview-color-conversion', async (server) => {
      // 1. Display P3 HEIC (sRGB target ~[201, 60, 40], unconverted would be duller ~[185, 70, 49])
      const { nodeId: p3Id } = await uploadAndCreateFile(server, {
        name: 'display-p3.heic',
        mediaType: 'image/heic',
        bytes: fixture('display-p3.heic'),
      });
      const p3Res = await fetchPreview(server, `id=${p3Id}`);
      assert.equal(p3Res.status, 200);
      const p3Info = await inspectJpeg(p3Res.bytes);
      assert.equal(p3Info.colorSpace, ColorSpace.sRGB);
      assert.deepEqual(p3Info.profileNames, []);
      const [p3R, p3G, p3B] = p3Info.pixelAt(16, 16);
      assert.ok(
        Math.abs((p3R ?? 0) - 201) <= 6 &&
          Math.abs((p3G ?? 0) - 60) <= 6 &&
          Math.abs((p3B ?? 0) - 40) <= 6,
        `expected sRGB ~[201,60,40], got [${p3R},${p3G},${p3B}]`,
      );

      // 2. CMYK JPEG converts to sRGB (not CMYK)
      await ensureMagick();
      let cmykBytes!: Uint8Array;
      ImageMagick.read(MagickColors.Red, 32, 32, (img) => {
        img.colorSpace = ColorSpace.CMYK;
        img.write(MagickFormat.Jpeg, (data) => {
          cmykBytes = new Uint8Array(data);
        });
      });
      const { nodeId: cmykId } = await uploadAndCreateFile(server, {
        name: 'cmyk.jpg',
        mediaType: 'image/jpeg',
        bytes: cmykBytes,
      });
      const cmykRes = await fetchPreview(server, `id=${cmykId}`);
      assert.equal(cmykRes.status, 200);
      const cmykInfo = await inspectJpeg(cmykRes.bytes);
      assert.equal(cmykInfo.colorSpace, ColorSpace.sRGB);
      assert.deepEqual(cmykInfo.profileNames, []);
      const [cR, cG, cB] = cmykInfo.pixelAt(16, 16);
      assert.ok(
        (cR ?? 0) > 200 && (cG ?? 255) < 50 && (cB ?? 255) < 50,
        `CMYK->sRGB=[${cR},${cG},${cB}]`,
      );

      // 3. Valid JPEG with a damaged/junk ICC profile APP2 segment falls back to decoded pixels (200)
      let baseJpg!: Uint8Array;
      ImageMagick.read(MagickColors.White, 32, 32, (img) => {
        img.getPixels((px) => {
          for (let y = 0; y < 32; y += 1) {
            for (let x = 0; x < 32; x += 1) px.setPixel(x, y, [201, 60, 40]);
          }
        });
        img.quality = 95;
        img.write(MagickFormat.Jpeg, (data) => {
          baseJpg = new Uint8Array(data);
        });
      });
      // Inject an APP2 ICC_PROFILE segment with junk bytes immediately after the SOI marker (FF D8).
      const iccHeader = Buffer.from('ICC_PROFILE\0\x01\x01', 'binary');
      const junkProfile = Buffer.from('not-a-valid-icc-profile-payload-at-all', 'ascii');
      const segmentLength = 2 + iccHeader.length + junkProfile.length;
      const app2 = Buffer.alloc(2 + segmentLength);
      app2[0] = 0xff;
      app2[1] = 0xe2;
      app2.writeUInt16BE(segmentLength, 2);
      iccHeader.copy(app2, 4);
      junkProfile.copy(app2, 4 + iccHeader.length);
      const damagedIccJpg = Buffer.concat([baseJpg.subarray(0, 2), app2, baseJpg.subarray(2)]);

      const { nodeId: badIccId } = await uploadAndCreateFile(server, {
        name: 'damaged-icc.jpg',
        mediaType: 'image/jpeg',
        bytes: damagedIccJpg,
      });
      const badIccRes = await fetchPreview(server, `id=${badIccId}`);
      assert.equal(badIccRes.status, 200, badIccRes.text);
      const badIccInfo = await inspectJpeg(badIccRes.bytes);
      assert.equal(badIccInfo.format, MagickFormat.Jpeg);
      assert.deepEqual(badIccInfo.profileNames, []);
      const [bR, bG, bB] = badIccInfo.pixelAt(16, 16);
      assert.ok(
        Math.abs((bR ?? 0) - 201) <= 6 &&
          Math.abs((bG ?? 0) - 60) <= 6 &&
          Math.abs((bB ?? 0) - 40) <= 6,
        `expected intact pixels ~[201,60,40], got [${bR},${bG},${bB}]`,
      );
    }));

  test('worker initialization failure leaves preview_state NULL and the same server previews the same photo on retry', async () => {
    const temp = tempDatabase('preview-init-fail');
    const workerScriptPath = join(temp.dir, 'fail-init-once-worker.mjs');
    const stateFile = join(temp.dir, 'init-state.txt');
    writeFileSync(stateFile, 'fail');
    const realWorkerUrl = new URL('../src/modules/nodes/preview-worker.ts', import.meta.url).href;
    writeFileSync(
      workerScriptPath,
      `
import { readFileSync, writeFileSync } from 'node:fs';
const state = readFileSync(${JSON.stringify(stateFile)}, 'utf8');
if (state === 'fail') {
  writeFileSync(${JSON.stringify(stateFile)}, 'ok');
  WebAssembly.instantiate = () => Promise.reject(new RangeError('WebAssembly.instantiate OOM'));
  await import(${JSON.stringify(realWorkerUrl)});
} else {
  await import(${JSON.stringify(realWorkerUrl)});
}
`,
    );

    let fileId = 0;
    try {
      await withServerAndInspect(
        'preview-init-fail-server',
        { previewWorkerUrl: pathToFileURL(workerScriptPath) },
        async (server) => {
          const uploaded = await uploadAndCreateFile(server, {
            name: 'photo.heic',
            mediaType: 'image/heic',
            bytes: fixture('photo.heic'),
          });
          fileId = uploaded.nodeId;

          // First request crashes worker during WebAssembly.instantiate -> 500, NOT recorded.
          const first = await fetchPreview(server, `id=${fileId}`);
          assert.equal(first.status, 500);
          assert.equal(envelope(first.json).code, 'internal_error');

          // Second request for the SAME photo on the SAME server respawns the worker and succeeds.
          const second = await fetchPreview(server, `id=${fileId}`);
          assert.equal(second.status, 200, second.text);
          assert.equal((await inspectJpeg(second.bytes)).format, MagickFormat.Jpeg);
        },
        (databasePath) => {
          assert.equal(queryFileRow(databasePath, fileId).previewState, 'ready');
        },
      );
    } finally {
      temp.cleanup();
    }
  });

  test('server shutdown ends a hung preview decode immediately without waiting for drainMs, and joins storage calls before FileStorage release', async () => {
    const temp = tempDatabase('preview-shutdown-fast');
    const workerScriptPath = join(temp.dir, 'hang-forever-worker.mjs');
    writeFileSync(
      workerScriptPath,
      `
import { parentPort } from 'node:worker_threads';
parentPort.on('message', () => {
  // Hang forever until terminated by shutdown.
});
`,
    );

    const filesDir = filesDirectoryFor(temp.file);
    mkdirSync(filesDir, { recursive: true, mode: 0o700 });
    const base = diskStorage(filesDir);
    let storageReleased = false;
    let storageUsedAfterRelease = false;

    const trackedStorageLayer = Layer.scoped(
      FileStorage,
      Effect.acquireRelease(
        Effect.succeed<FileStorageService>({
          put: (k, b, s, sig) => {
            if (storageReleased) storageUsedAfterRelease = true;
            return base.put(k, b, s, sig);
          },
          open: (k, sig) => {
            if (storageReleased) storageUsedAfterRelease = true;
            return base.open(k, sig);
          },
          remove: (k) => {
            if (storageReleased) storageUsedAfterRelease = true;
            return base.remove(k);
          },
        }),
        () =>
          Effect.sync(() => {
            storageReleased = true;
          }),
      ),
    );

    const key = testKey();
    const scope = Effect.runSync(Scope.make());
    try {
      const running = await Effect.runPromise(
        Scope.extend(
          serve({
            options: testOptions(temp.file),
            credential: ApiCredential.fromKey(key),
            release: '0.0.0-test',
            drainMs: 5_000,
            previewDecodeTimeoutMs: 30_000,
            previewWorkerUrl: pathToFileURL(workerScriptPath),
            storageLayer: trackedStorageLayer,
          }),
          scope,
        ),
      );
      const server = { ...running, key };
      const { nodeId } = await uploadAndCreateFile(server, {
        name: 'photo.heic',
        mediaType: 'image/heic',
        bytes: fixture('photo.heic'),
      });

      // Kick off a preview request that hangs inside the worker.
      const pending = fetchPreview(server, `id=${nodeId}`).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 100));

      const t0 = Date.now();
      await Effect.runPromise(Scope.close(scope, Exit.void));
      const shutdownMs = Date.now() - t0;
      await pending;

      assert.ok(
        shutdownMs < 2_000,
        `expected shutdown to end hung decode immediately (<< 5000ms drainMs), took ${shutdownMs}ms`,
      );
      assert.equal(
        storageUsedAfterRelease,
        false,
        'no storage call may run after FileStorage release',
      );
    } finally {
      temp.cleanup();
    }
  });
});
