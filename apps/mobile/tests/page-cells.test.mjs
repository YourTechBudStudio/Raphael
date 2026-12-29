/** What a page draws while a file goes from this phone to the server: never missing, never twice. */

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import { installNativeStubs } from './support/native-stub-loader.mjs';

const hooks = installNativeStubs();
after(() => hooks.deregister());

const { pendingCells, storedCells } = await import('../src/modules/collections/page-cells.ts');

const descriptor = (fileName) => ({ fileName, mediaType: 'application/pdf', sizeBytes: 9 });
const listed = (id, readAt = 1) => ({
  kind: 'file',
  id,
  readAt,
  file: { id, parentId: 7, title: `File ${id}`, file: descriptor(`${id}.pdf`) },
});
const pending = (id, over = {}) => ({
  id,
  owner: { parent: { id: 7, type: 'area' } },
  ...descriptor(`${id}.pdf`),
  stagingKey: id,
  status: 'waiting',
  reason: null,
  error: null,
  replaces: null,
  unresolved: false,
  ...over,
});
const landing = (fileId, nodeId, at, over = {}) => ({
  fileId,
  nodeId,
  parentId: 7,
  parentType: 'area',
  slug: `${fileId}.pdf`,
  ...descriptor(`${fileId}.pdf`),
  replaces: null,
  at,
  ...over,
});
const stored = (over = {}) => {
  const { items = [], firstReadAt = 1, ...rest } = over;

  return storedCells({
    view: { items, firstReadAt },
    pending: [],
    landed: [],
    removed: [],
    rowKeys: {},
    notesWithLocalWork: new Set(),
    parentId: 7,
    ...rest,
  });
};
const ids = (cells) => cells.map((cell) => cell.id);

describe('a file that lands', () => {
  const rowKeys = { 40: 'p1' };

  it('keeps its card, and its key, from pending through to the next read', () => {
    const waiting = pending('p1');

    assert.deepEqual(
      pendingCells([waiting], {}).map((cell) => cell.key),
      ['p1'],
    );
    // For the instant both are known, only the pending one is drawn.
    const landed = [landing('p1', 40, 5)];
    assert.deepEqual(stored({ pending: [waiting], landed, rowKeys }), []);

    const [between] = stored({ landed, rowKeys });
    assert.equal(between.key, 'p1');
    assert.equal(between.file, null, 'nothing can act on it before a read gives its revision');

    const [read] = stored({ items: [listed(40, 5)], firstReadAt: 5, landed, rowKeys });
    assert.equal(read.key, 'p1');
    assert.ok(read.file !== null);
  });

  it('is drawn once when the read already has it', () => {
    const cells = stored({ items: [listed(40, 1)], landed: [landing('p1', 40, 5)], rowKeys });

    assert.deepEqual(ids(cells), [40]);
  });

  it('is not brought back once a later read of the first page no longer has it', () => {
    assert.deepEqual(stored({ firstReadAt: 5, landed: [landing('p1', 40, 5)] }), []);
  });

  it('hides what it replaced, while it is going and after', () => {
    const items = [listed(30)];

    assert.deepEqual(stored({ items, pending: [pending('p1', { replaces: 30 })] }), []);
    assert.deepEqual(
      ids(stored({ items, landed: [landing('p1', 40, 5, { replaces: 30 })] })),
      [40],
    );
  });

  it('is left to its note when that is where it went', () => {
    const landed = [
      landing('p1', 40, 5, { parentId: 9, parentType: 'note' }),
      landing('p2', 41, 6),
    ];

    assert.deepEqual(ids(stored({ parentId: null, landed })), [41]);
  });
});

describe('a file that was removed', () => {
  it('is hidden on a page read before that, and not on one read after', () => {
    const removed = [{ nodeId: 30, parentId: 7, at: 4 }];

    assert.deepEqual(stored({ items: [listed(30, 3)], removed }), []);
    assert.deepEqual(ids(stored({ items: [listed(30, 4)], removed })), [30]);
  });
});

describe('what is on its way', () => {
  it('leads with the newest, each in its own state', () => {
    const cells = pendingCells(
      [
        pending('a', { reason: 'name_taken', status: 'refused' }),
        pending('b', { status: 'failed', reason: 'missing_local' }),
        pending('c'),
      ],
      { c: 0.5 },
    );

    assert.deepEqual(
      cells.map((cell) => [cell.id, cell.state.kind]),
      [
        ['c', 'uploading'],
        ['b', 'failed'],
        ['a', 'name_taken'],
      ],
    );
    assert.equal(cells[0].state.progress, 0.5);
    assert.equal(cells[1].state.canRetry, false);
  });
});
