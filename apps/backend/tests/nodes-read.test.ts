import assert from 'node:assert/strict';
import test from 'node:test';

import { asSentence, describePathRejection, parsePath } from '@raphael/contracts/nodes';
import { Either } from 'effect';

import { createNode as createNodeRaw, getNode, toPublicError } from '../src/modules/nodes/index.ts';
import {
  clockAt,
  expectLeft,
  expectRight,
  insertNode,
  one,
  runNodes,
  withMigrated,
  withDerivedSlug,
  makeFile,
  makeNote,
} from './support.ts';

const createNode = (request: unknown) => createNodeRaw(withDerivedSlug(request));

const T0 = 1_700_000_000_000;

const seed = (connection: Parameters<typeof runNodes>[0]) =>
  expectRight(
    runNodes(
      connection,
      createNode({
        type: 'project',
        parent: { path: '/work' },
        title: 'Quarterly plan',
        description: 'The plan',
        tags: ['planning', 'Q3'],
        metadata: { owner: 'me', nested: { depth: 2 } },
        body: { value: '# Goals\n\n- one\n- two' },
      }),
      clockAt(T0),
    ),
  ).entity;

test('an id and its path resolve to the same entity', () => {
  withMigrated('read-parity', (connection) => {
    const created = seed(connection);

    const byId = expectRight(runNodes(connection, getNode({ target: { id: created.id } })));
    const byPath = expectRight(
      runNodes(connection, getNode({ target: { path: '/work/quarterly-plan' } })),
    );

    assert.deepEqual(byId, byPath, 'one resolution path, two ways of naming the same node');
    assert.deepEqual(byId.entity.tags, ['planning', 'Q3']);
    assert.deepEqual(byId.entity.metadata, { owner: 'me', nested: { depth: 2 } });
    assert.equal(byId.entity.description, 'The plan');
    assert.deepEqual(byId.entity.body, { format: 'markdown', value: '# Goals\n\n- one\n- two' });
  });
});

test('the body comes back in the requested format and never carries a path', () => {
  withMigrated('read-format', (connection) => {
    const created = seed(connection);

    const asTipTap = expectRight(
      runNodes(connection, getNode({ target: { id: created.id }, format: 'tiptap' })),
    );
    assert.equal(asTipTap.entity.body.format, 'tiptap');
    const document = asTipTap.entity.body.value as { type: string };
    assert.equal(document.type, 'doc');

    assert.equal('path' in asTipTap.entity, false, 'a full path is only ever produced on request');
  });
});

test('a missing entity is not found, by id or by path', () => {
  withMigrated('read-missing', (connection) => {
    for (const target of [
      { id: 987_654 },
      { path: '/work/nothing-here' },
      { path: '/nope/deep' },
    ]) {
      const error = toPublicError(expectLeft(runNodes(connection, getNode({ target }))));
      assert.equal(error.code, 'node_not_found');
      assert.equal(error.message, 'Nothing exists at that address.');
    }
  });
});

test('the root is a scope, not an entity, and saying so is an input problem', () => {
  withMigrated('read-root', (connection) => {
    const error = toPublicError(
      expectLeft(runNodes(connection, getNode({ target: { path: '/' } }))),
    );
    assert.equal(error.code, 'invalid_input');
    assert.equal(error.message, 'The target is not valid.');
  });
});

test('a resource is read like any other node, and carries its kind', () => {
  withMigrated('read-resource', (connection) => {
    const created = seed(connection);
    insertNode(connection.db, {
      type: 'resource',
      parentId: created.id,
      parentType: 'project',
      slug: 'a-note',
      title: 'A note',
    });
    const resource = one<{ id: number }>(
      connection.db,
      'SELECT id FROM nodes WHERE slug = ?',
      'a-note',
    ).id;

    // Both selector forms reach it, and neither is a special path: a resource resolves and projects
    // exactly as a container does, with `kind` as the one field that tells them apart.
    for (const target of [{ id: resource }, { path: '/work/quarterly-plan/a-note' }]) {
      const { entity } = expectRight(runNodes(connection, getNode({ target })));
      assert.equal(entity.id, resource);
      assert.equal(entity.type, 'resource');
      assert.equal(entity.kind, 'note');
      assert.equal(entity.title, 'A note');
    }
  });
});

test('a noncanonical path is an input problem rather than a missing node', () => {
  withMigrated('read-path-grammar', (connection) => {
    for (const path of ['/Work', '/work/', 'work', '/work//plan', '/work/../personal']) {
      const error = toPublicError(expectLeft(runNodes(connection, getNode({ target: { path } }))));
      assert.equal(error.code, 'invalid_input', path);
      // The path rule it broke, in the contract's words; never the path itself.
      const rejection = parsePath(path);
      assert.ok(Either.isLeft(rejection), path);
      assert.equal(error.message, asSentence(describePathRejection(rejection.left)));
    }
  });
});

test('the seeded root areas read cleanly on a fresh instance', () => {
  withMigrated('read-seeded', (connection) => {
    for (const slug of ['work', 'personal']) {
      const response = expectRight(runNodes(connection, getNode({ target: { path: `/${slug}` } })));
      assert.equal(response.entity.type, 'area');
      assert.equal(response.entity.parentId, null);
      assert.equal(response.entity.revision, 1);
      assert.deepEqual(response.entity.body, { format: 'markdown', value: '' });
      assert.deepEqual(response.entity.tags, []);
      assert.deepEqual(response.entity.metadata, {});
    }
  });
});

test('a read says whether the project is selected, without being asked', () => {
  withMigrated('read-active', (connection) => {
    const created = seed(connection);
    assert.equal(
      expectRight(runNodes(connection, getNode({ target: { id: created.id } }))).entity.active,
      false,
    );

    connection.db.prepare('UPDATE nodes SET active = 1 WHERE id = ?').run(created.id);
    assert.equal(
      expectRight(runNodes(connection, getNode({ target: { id: created.id } }))).entity.active,
      true,
    );

    // And an area answers the same field truthfully rather than omitting it or answering null: "not
    // selected" is the honest answer for something that cannot be, and a consumer that needs "not
    // applicable" already has `type`.
    const work = expectRight(runNodes(connection, getNode({ target: { path: '/work' } }))).entity;
    assert.equal(work.type, 'area');
    assert.equal(work.active, false);
  });
});

test('get reports archived status and its causes, nearest origin first', () => {
  withMigrated('read-archived', (connection) => {
    const make = (request: Record<string, unknown>) =>
      expectRight(runNodes(connection, createNode(request), clockAt(T0))).entity;
    const shelf = make({ type: 'area', parent: { path: '/work' }, title: 'Shelf' });
    const apollo = make({ type: 'project', parent: { id: shelf.id }, title: 'Apollo' });
    const note = make({ type: 'resource', kind: 'note', parent: { id: apollo.id }, title: 'Note' });
    const get = (id: number) =>
      expectRight(runNodes(connection, getNode({ target: { id } }))).entity;
    const cause = (id: number, owner: string, reason: string) =>
      connection.db
        .prepare(
          'INSERT INTO archive_causes (node_id, owner, reason, created_at) VALUES (?, ?, ?, ?)',
        )
        .run(id, owner, reason, T0);

    assert.equal(get(note.id).archived, false);
    assert.deepEqual(get(note.id).archiveCauses, []);

    // Direct.
    cause(apollo.id, 'user', 'direct');
    assert.deepEqual(get(apollo.id).archiveCauses, [
      {
        origin: { id: apollo.id, type: 'project', title: 'Apollo' },
        owner: 'user',
        reason: 'direct',
      },
    ]);

    // Inherited, through the project.
    const inherited = get(note.id);
    assert.equal(inherited.archived, true);
    assert.deepEqual(
      inherited.archiveCauses.map((c) => c.origin),
      [{ id: apollo.id, type: 'project', title: 'Apollo' }],
    );

    // Mixed: its own, the project's, and two on the area, ordered by distance, then owner, then reason.
    cause(note.id, 'user', 'direct');
    cause(shelf.id, 'user', 'direct');
    cause(shelf.id, 'ext_calendar', 'expired');
    assert.deepEqual(
      get(note.id).archiveCauses.map((c) => [c.origin.id, c.owner, c.reason]),
      [
        [note.id, 'user', 'direct'],
        [apollo.id, 'user', 'direct'],
        [shelf.id, 'ext_calendar', 'expired'],
        [shelf.id, 'user', 'direct'],
      ],
    );

    // An archived entity is still read, by path too, and its revision was never touched.
    const byPath = expectRight(
      runNodes(connection, getNode({ target: { path: '/work/shelf/apollo' } })),
    ).entity;
    assert.equal(byPath.archived, true);
    assert.equal(byPath.revision, apollo.revision);
  });
});

const get = (connection: Parameters<typeof runNodes>[0], request: unknown) =>
  expectRight(runNodes(connection, getNode(request))).entity;

test('a file reads with its descriptor and no attachments, from the row its upload links', () => {
  withMigrated('read-file', (connection) => {
    const file = makeFile(connection, { path: '/work' }, 'Budget 2026.xlsx');
    const entity = get(connection, { target: { path: '/work/budget-2026.xlsx' } });
    assert.equal(entity.id, file.id);
    assert.equal(entity.kind, 'file');
    assert.deepEqual(entity.file, {
      fileName: 'Budget 2026.xlsx',
      mediaType: 'application/octet-stream',
      sizeBytes: 0,
    });
    assert.equal('attachments' in entity, false);
    assert.equal('attachments' in get(connection, { target: { path: '/work' } }), false);
  });
});

test('a note reads with the files it holds, in id order, and none when it holds none', () => {
  withMigrated('read-note-attachments', (connection) => {
    const empty = makeNote(connection, { path: '/work' }, 'Empty');
    assert.deepEqual(get(connection, { target: { id: empty.id } }).attachments, []);

    const note = makeNote(connection, { path: '/work' }, 'Spec', ['b.pdf', 'a.pdf', 'c.pdf']);
    const entity = get(connection, { target: { id: note.id }, includePaths: true });
    assert.deepEqual(
      entity.attachments?.map((file) => [file.slug, file.path, file.archived, file.file?.fileName]),
      [
        ['b.pdf', '/work/spec/b.pdf', false, 'b.pdf'],
        ['a.pdf', '/work/spec/a.pdf', false, 'a.pdf'],
        ['c.pdf', '/work/spec/c.pdf', false, 'c.pdf'],
      ],
    );
    const ids = entity.attachments!.map((file) => file.id);
    assert.deepEqual(
      ids,
      [...ids].sort((x, y) => x - y),
    );
    // Without paths, no entry carries one.
    assert.ok(
      get(connection, { target: { id: note.id } }).attachments!.every((file) => !('path' in file)),
    );
  });
});

test("a file with its own cause leaves the note's attachments; one archived through the note stays", () => {
  withMigrated('read-note-attachments-archived', (connection) => {
    const note = makeNote(connection, { path: '/work' }, 'Spec', ['a.pdf', 'b.pdf']);
    const [kept, removed] = note.attachments!;
    const archive = connection.db.prepare(
      `INSERT INTO archive_causes (node_id, owner, reason, created_at) VALUES (?, 'user', 'direct', ?)`,
    );
    archive.run(removed!.id, T0);
    assert.deepEqual(
      get(connection, { target: { id: note.id } }).attachments?.map((file) => file.id),
      [kept!.id],
    );

    archive.run(note.id, T0);
    const archived = get(connection, { target: { id: note.id } });
    assert.equal(archived.archived, true);
    assert.deepEqual(
      archived.attachments?.map((file) => [file.id, file.archived]),
      [[kept!.id, true]],
    );
  });
});
