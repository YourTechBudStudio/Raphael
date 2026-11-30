import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { Either } from 'effect';

/**
 * Exercises the package through its published entry points rather than its sources, so a passing
 * source test cannot hide a missing export, a wrong exports path, or absent declarations. Run after
 * `pnpm build`, which is the order `pnpm check` uses.
 */
const dist = fileURLToPath(new URL('../dist/', import.meta.url));

test('the package is built before its public surface is exercised', () => {
  assert.ok(existsSync(dist), 'dist/ is missing: run `pnpm build` first');
});

test('every capability entry point resolves with its declarations', async () => {
  for (const file of [
    'index.js',
    'index.d.ts',
    'nodes/index.js',
    'nodes/index.d.ts',
    'connection/index.js',
    'connection/index.d.ts',
  ]) {
    assert.ok(existsSync(new URL(file, new URL('../dist/', import.meta.url))), file);
  }
});

test('the shared root exposes the error envelope and decoding policies', async () => {
  const contracts = await import('@raphael/contracts');
  assert.equal(contracts.API_ERROR_STATUS.slug_conflict, 409);
  assert.equal(typeof contracts.requestDecoder, 'function');
  assert.equal(typeof contracts.responseDecoder, 'function');

  const decoded = contracts.decodeApiErrorEnvelope({
    error: { code: 'node_not_found', message: 'Gone.' },
  });
  assert.equal(Either.isRight(decoded), true);
});

test('the root does not re-export capability vocabulary', async () => {
  const contracts: Record<string, unknown> = await import('@raphael/contracts');
  for (const name of ['CreateRequest', 'NODE_ROUTES', 'deriveSlug', 'PROTOCOL_VERSION']) {
    assert.equal(name in contracts, false, name);
  }
});

test('the nodes entry point decodes a request and a response', async () => {
  const nodes = await import('@raphael/contracts/nodes');
  assert.equal(nodes.NODE_ROUTES.create.path, '/api/nodes/create');
  assert.equal(
    Either.isRight(
      nodes.decodeCreateRequest({
        type: 'area',
        parent: { path: '/' },
        title: 'Backend',
        slug: 'backend',
      }),
    ),
    true,
  );
  assert.equal(Either.getOrUndefined(nodes.deriveSlug('Backend Work')), 'backend-work');
});

test('the nodes entry point publishes the update vocabulary', async () => {
  const nodes = await import('@raphael/contracts/nodes');
  assert.equal(nodes.NODE_ROUTES.update.path, '/api/nodes/update');
  assert.equal(
    Either.isRight(nodes.decodeUpdateRequest({ target: { id: 1 }, revision: 3, title: 'Backend' })),
    true,
  );
  assert.equal(
    Either.isLeft(nodes.decodeUpdateRequest({ target: { id: 1 }, revision: 3 })),
    true,
    'an update that changes nothing is refused',
  );
  assert.equal(nodes.normalizeTag(' Cafe\u0301 '), 'Caf\u00e9');
});

test('the nodes entry point publishes the favorites vocabulary', async () => {
  const nodes = await import('@raphael/contracts/nodes');
  assert.equal(nodes.NODE_ROUTES.addFavorite.path, '/api/favorites/add');
  assert.equal(nodes.NODE_ROUTES.removeFavorite.path, '/api/favorites/remove');
  assert.equal(nodes.NODE_ROUTES.listFavorites.path, '/api/favorites/list');
  assert.equal(Either.isRight(nodes.decodeFavoriteRequest({ target: { id: 1 } })), true);
  assert.equal(Either.isRight(nodes.decodeFavoriteListRequest({})), true);
  const node = {
    id: 1,
    type: 'area',
    kind: null,
    parentId: null,
    slug: 'work',
    revision: 1,
    title: 'Work',
    description: '',
    tags: [],
    active: false,
    archived: false,
    isFavorite: true,
    updatedAt: '2026-10-19T10:42:07.123Z',
  };
  assert.equal(
    Either.isRight(
      nodes.decodeAddFavoriteResponse({ nodeId: 1, isFavorite: true, changed: true, node }),
    ),
    true,
  );
  assert.equal(
    Either.isRight(
      nodes.decodeRemoveFavoriteResponse({
        nodeId: 1,
        isFavorite: false,
        changed: false,
        node: null,
      }),
    ),
    true,
  );
  assert.equal(nodes.formatUpdatedAt(0), '1970-01-01T00:00:00.000Z');
  assert.equal('PageWindowFields' in nodes, false, 'the window stays internal to the contracts');
});

test('the connection entry point decodes verification', async () => {
  const connection = await import('@raphael/contracts/connection');
  assert.equal(connection.CONNECTION_ROUTES.verify.path, '/api/connection/verify');
  assert.equal(
    Either.isRight(
      connection.decodeVerifyResponse({ protocolVersion: connection.PROTOCOL_VERSION }),
    ),
    true,
  );
});

test('the nodes entry point publishes the file vocabulary', async () => {
  const contracts = await import('@raphael/contracts');
  const nodes = await import('@raphael/contracts/nodes');
  assert.equal(nodes.FILE_ROUTES.upload.path, '/api/files/upload');
  assert.equal(nodes.FILE_ROUTES.download.path, '/api/files/get');
  assert.equal(
    nodes.canPlace({ type: 'resource', kind: 'note' }, { type: 'resource', kind: 'file' }),
    true,
  );
  assert.equal(nodes.safeFileName('../x'), '_x');
  assert.equal(
    Either.isRight(
      nodes.decodeCreateRequest({ type: 'resource', kind: 'file', parent: { id: 1 }, upload: 2 }),
    ),
    true,
  );
  assert.equal(Either.isRight(nodes.decodeDownloadRequest({ target: { id: 3 } })), true);
  assert.equal(
    Either.isRight(
      nodes.decodeUploadResponse({
        upload: { id: 4, fileName: 'a.pdf', mediaType: 'application/pdf', sizeBytes: 0 },
      }),
    ),
    true,
  );
  assert.equal(contracts.API_ERROR_STATUS.upload_unavailable, 409);
  assert.equal(typeof contracts.UNLINKED_UPLOAD_RETENTION_MS, 'number');
});
