import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { openDatabase } from '../src/infrastructure/database/connection.ts';
import { migrateToLatest, migrationsFolder } from '../src/infrastructure/database/migrate.ts';
import {
  addFavorite,
  archiveNode,
  createNode as createNodeRaw,
  getNode,
  getNodePath,
  listNodes,
  moveNode,
  removeFavorite,
  restoreNode,
  searchNodes,
  toPublicError,
  updateNode,
} from '../src/modules/nodes/index.ts';
import { call, envelope, withServer } from './server-support.ts';
import {
  count,
  expectLeft,
  expectRight,
  insertNode,
  makeFile,
  one,
  rejects,
  runNodes,
  tempDatabase,
  withDerivedSlug,
  withMigrated,
} from './support.ts';

const createNode = (request: unknown) => createNodeRaw(withDerivedSlug(request));

describe('built-in /inbox area', () => {
  test('is seeded as a root area with systemRole "inbox", while ordinary nodes omit systemRole', () => {
    withMigrated('inbox-seeded', (connection) => {
      const inbox = expectRight(
        runNodes(connection, getNode({ target: { path: '/inbox' }, includePaths: true })),
      ).entity;
      assert.equal(inbox.type, 'area');
      assert.equal(inbox.kind, null);
      assert.equal(inbox.parentId, null);
      assert.equal(inbox.slug, 'inbox');
      assert.equal(inbox.title, 'Inbox');
      assert.equal(inbox.systemRole, 'inbox');
      assert.equal(inbox.path, '/inbox');
      assert.equal(inbox.archived, false);
      assert.equal(inbox.isFavorite, false);

      const work = expectRight(runNodes(connection, getNode({ target: { path: '/work' } }))).entity;
      assert.equal('systemRole' in work, false);

      const root = expectRight(runNodes(connection, listNodes({ scopes: [{ path: '/' }] })));
      const inboxSummary = root.items.find((item) => item.slug === 'inbox');
      const workSummary = root.items.find((item) => item.slug === 'work');
      assert.equal(inboxSummary?.systemRole, 'inbox');
      assert.equal(workSummary !== undefined && 'systemRole' in workSummary, false);
    });
  });

  test('migration renames an existing populated root /inbox aside, seeds a clean built-in /inbox, enforces triggers, and keeps FTS sound', () => {
    const temp = tempDatabase('inbox-rename-aside');
    const connection = openDatabase({ databasePath: temp.file });
    try {
      const beforeInbox = join(temp.dir, 'drizzle-before-inbox');
      cpSync(migrationsFolder, beforeInbox, { recursive: true });
      const journalPath = join(beforeInbox, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
      journal.entries = journal.entries.slice(0, 5);
      writeFileSync(journalPath, JSON.stringify(journal));

      migrateToLatest(connection.db, beforeInbox);

      insertNode(connection.db, {
        type: 'area',
        slug: 'inbox',
        title: 'Custom Inbox Title',
      });
      const existingId = one<{ id: number }>(
        connection.db,
        `SELECT id FROM nodes WHERE parent_id IS NULL AND slug = 'inbox'`,
      ).id;
      connection.db
        .prepare(`UPDATE nodes SET description = ?, tags = '["legacy"]' WHERE id = ?`)
        .run('Existing user description', existingId);
      insertNode(connection.db, {
        type: 'area',
        parentId: existingId,
        parentType: 'area',
        slug: 'nested-area',
        title: 'Nested Area',
      });
      const subAreaId = one<{ id: number }>(
        connection.db,
        `SELECT id FROM nodes WHERE parent_id = ? AND slug = 'nested-area'`,
        existingId,
      ).id;
      connection.db
        .prepare(
          `INSERT INTO archive_causes (node_id, owner, reason, created_at) VALUES (?, 'user', 'direct', 1)`,
        )
        .run(existingId);
      connection.db.prepare('INSERT INTO favorites (node_id) VALUES (?)').run(existingId);

      migrateToLatest(connection.db);

      // The existing area was renamed aside with its children, content, archive cause, and favorite intact.
      const renamed = one<{
        id: number;
        slug: string;
        title: string;
        description: string;
        tags: string;
        revision: number;
        system_role: string | null;
      }>(
        connection.db,
        `SELECT id, slug, title, description, tags, revision, system_role FROM nodes WHERE id = ?`,
        existingId,
      );
      assert.equal(renamed.slug, `inbox-${existingId}`);
      assert.equal(renamed.title, 'Custom Inbox Title');
      assert.equal(renamed.description, 'Existing user description');
      assert.equal(renamed.tags, '["legacy"]');
      assert.equal(renamed.revision, 2);
      assert.equal(renamed.system_role, null);
      assert.equal(
        one<{ parent_id: number }>(
          connection.db,
          `SELECT parent_id FROM nodes WHERE id = ?`,
          subAreaId,
        ).parent_id,
        existingId,
      );
      assert.equal(
        count(
          connection.db,
          `SELECT count(*) AS c FROM archive_causes WHERE node_id = ?`,
          existingId,
        ),
        1,
      );
      assert.equal(
        count(connection.db, `SELECT count(*) AS c FROM favorites WHERE node_id = ?`, existingId),
        1,
      );

      // A clean built-in `/inbox` was seeded separately.
      const builtIn = one<{
        id: number;
        slug: string;
        title: string;
        description: string;
        system_role: string | null;
      }>(
        connection.db,
        `SELECT id, slug, title, description, system_role FROM nodes WHERE system_role = 'inbox'`,
      );
      assert.notEqual(builtIn.id, existingId);
      assert.equal(builtIn.slug, 'inbox');
      assert.equal(builtIn.title, 'Inbox');
      assert.equal(builtIn.description, '');
      assert.equal(builtIn.system_role, 'inbox');
      assert.equal(
        count(connection.db, `SELECT count(*) AS c FROM nodes WHERE parent_id = ?`, builtIn.id),
        0,
      );

      // Triggers guard system_role immutability and prevent deletion of system nodes.
      rejects(
        () =>
          connection.db.prepare(`UPDATE nodes SET system_role = NULL WHERE id = ?`).run(builtIn.id),
        /system_role is immutable/u,
      );
      rejects(
        () => connection.db.prepare(`DELETE FROM nodes WHERE id = ?`).run(builtIn.id),
        /system nodes cannot be deleted/u,
      );

      // FTS5 index remains completely sound after rename-aside and seed.
      connection.db.exec(`INSERT INTO nodes_fts(nodes_fts) VALUES ('integrity-check')`);
    } finally {
      connection.close();
      temp.cleanup();
    }
  });

  test('core refuses archive, restore, move, update, and addFavorite on /inbox even with a stale revision', () => {
    withMigrated('inbox-protected', (connection) => {
      const inbox = expectRight(
        runNodes(connection, getNode({ target: { path: '/inbox' } })),
      ).entity;

      const refusals = [
        expectLeft(runNodes(connection, archiveNode({ target: { id: inbox.id }, revision: 99 }))),
        expectLeft(runNodes(connection, restoreNode({ target: { id: inbox.id }, revision: 99 }))),
        expectLeft(
          runNodes(
            connection,
            moveNode({
              target: { id: inbox.id },
              revision: 99,
              destination: { path: '/work' },
            }),
          ),
        ),
        expectLeft(
          runNodes(
            connection,
            moveNode({
              target: { id: inbox.id },
              revision: inbox.revision,
              destination: { path: '/inbox' },
            }),
          ),
        ),
        expectLeft(
          runNodes(
            connection,
            updateNode({
              target: { id: inbox.id },
              revision: 99,
              title: 'Renamed',
            }),
          ),
        ),
        expectLeft(
          runNodes(
            connection,
            updateNode({
              target: { id: inbox.id },
              revision: inbox.revision,
              title: 'Inbox',
            }),
          ),
        ),
        expectLeft(runNodes(connection, addFavorite({ target: { path: '/inbox' } }))),
      ];

      for (const error of refusals) {
        assert.equal(error._tag, 'InvalidInput');
        if (error._tag === 'InvalidInput') {
          assert.equal(error.field, 'target');
          assert.equal(error.reason, 'system_node_protected');
        }
        const pub = toPublicError(error);
        assert.equal(pub.code, 'invalid_input');
        assert.equal(pub.details?.reason, 'system_node_protected');
      }

      // removeFavorite remains an idempotent no-op.
      const removed = expectRight(
        runNodes(connection, removeFavorite({ target: { path: '/inbox' } })),
      );
      assert.equal(removed.changed, false);
      assert.equal(removed.isFavorite, false);
    });
  });

  test('core refuses creating or moving an area into /inbox with inbox_rejects_area', () => {
    withMigrated('inbox-rejects-area', (connection) => {
      const createErr = expectLeft(
        runNodes(
          connection,
          createNode({
            type: 'area',
            parent: { path: '/inbox' },
            title: 'Sub Area',
          }),
        ),
      );
      assert.equal(createErr._tag, 'InvalidParent');
      if (createErr._tag === 'InvalidParent') {
        assert.equal(createErr.field, 'parent');
        assert.equal(createErr.reason, 'inbox_rejects_area');
      }
      const createPub = toPublicError(createErr);
      assert.equal(createPub.code, 'invalid_parent');
      assert.equal(createPub.message, 'Inbox cannot contain areas.');
      assert.equal(createPub.details?.reason, 'inbox_rejects_area');

      const area = expectRight(
        runNodes(
          connection,
          createNode({
            type: 'area',
            parent: { path: '/' },
            title: 'Finance',
          }),
        ),
      ).entity;

      const moveErr = expectLeft(
        runNodes(
          connection,
          moveNode({
            target: { id: area.id },
            revision: area.revision,
            destination: { path: '/inbox' },
          }),
        ),
      );
      assert.equal(moveErr._tag, 'InvalidParent');
      if (moveErr._tag === 'InvalidParent') {
        assert.equal(moveErr.field, 'destination');
        assert.equal(moveErr.reason, 'inbox_rejects_area');
      }
      const movePub = toPublicError(moveErr);
      assert.equal(movePub.code, 'invalid_parent');
      assert.equal(movePub.details?.reason, 'inbox_rejects_area');
    });
  });

  test('supports capturing, listing, searching, filing out with descendants, and moving back into /inbox', () => {
    withMigrated('inbox-workflow', (connection) => {
      const inbox = expectRight(
        runNodes(connection, getNode({ target: { path: '/inbox' } })),
      ).entity;

      const project = expectRight(
        runNodes(
          connection,
          createNode({
            type: 'project',
            parent: { path: '/inbox' },
            title: 'Draft Launch',
          }),
        ),
      ).entity;
      const projectNote = expectRight(
        runNodes(
          connection,
          createNode({
            type: 'resource',
            kind: 'note',
            parent: { id: project.id },
            title: 'Launch Checklist',
            body: { value: 'Verify launch checklist items' },
          }),
        ),
      ).entity;
      const looseNote = expectRight(
        runNodes(
          connection,
          createNode({
            type: 'resource',
            kind: 'note',
            parent: { path: '/inbox' },
            title: 'Quick Thought',
            body: { value: 'Remember to follow up' },
          }),
        ),
      ).entity;
      const looseFile = makeFile(connection, { id: inbox.id }, 'receipt.pdf');

      // Direct listing of /inbox includes project, loose note, and loose file, but not the project's child note.
      const direct = expectRight(runNodes(connection, listNodes({ scopes: [{ path: '/inbox' }] })));
      assert.deepEqual(
        direct.items.map((item) => item.slug),
        ['draft-launch', 'quick-thought', 'receipt.pdf'],
      );

      // Search inside /inbox finds both direct and nested notes.
      const search = expectRight(
        runNodes(
          connection,
          searchNodes({
            scopes: [{ path: '/inbox' }],
            recursive: true,
            queries: ['checklist'],
          }),
        ),
      );
      assert.deepEqual(
        search.items.map((hit) => hit.node.id),
        [projectNote.id],
      );

      // Moving the project out of /inbox into /work moves its child note along with it.
      const movedProject = expectRight(
        runNodes(
          connection,
          moveNode({
            target: { id: project.id },
            revision: project.revision,
            destination: { path: '/work' },
            includePaths: true,
          }),
        ),
      );
      assert.equal(movedProject.previousPath, '/inbox/draft-launch');
      assert.equal(movedProject.node.path, '/work/draft-launch');

      const childPath = expectRight(
        runNodes(connection, getNodePath({ target: { id: projectNote.id } })),
      );
      assert.equal(childPath.path, '/work/draft-launch/launch-checklist');

      // Moving already-filed items (project, note, file) back into /inbox works cleanly.
      const projectBack = expectRight(
        runNodes(
          connection,
          moveNode({
            target: { id: project.id },
            revision: movedProject.node.revision,
            destination: { path: '/inbox' },
            includePaths: true,
          }),
        ),
      );
      assert.equal(projectBack.node.path, '/inbox/draft-launch');

      const noteOut = expectRight(
        runNodes(
          connection,
          moveNode({
            target: { id: looseNote.id },
            revision: looseNote.revision,
            destination: { path: '/work' },
          }),
        ),
      );
      const noteBack = expectRight(
        runNodes(
          connection,
          moveNode({
            target: { id: looseNote.id },
            revision: noteOut.node.revision,
            destination: { path: '/inbox' },
            includePaths: true,
          }),
        ),
      );
      assert.equal(noteBack.node.path, '/inbox/quick-thought');

      const fileOut = expectRight(
        runNodes(
          connection,
          moveNode({
            target: { id: looseFile.id },
            revision: looseFile.revision,
            destination: { path: '/work' },
          }),
        ),
      );
      const fileBack = expectRight(
        runNodes(
          connection,
          moveNode({
            target: { id: looseFile.id },
            revision: fileOut.node.revision,
            destination: { path: '/inbox' },
            includePaths: true,
          }),
        ),
      );
      assert.equal(fileBack.node.path, '/inbox/receipt.pdf');
    });
  });

  test('exposes systemRole and refusal reasons accurately over HTTP', async () => {
    await withServer('http-inbox', async (server) => {
      const got = await call(server, '/api/nodes/get', {
        body: JSON.stringify({ target: { path: '/inbox' } }),
      });
      assert.equal(got.status, 200);
      assert.equal((got.json as { entity: { systemRole?: string } }).entity.systemRole, 'inbox');

      const archived = await call(server, '/api/nodes/archive', {
        body: JSON.stringify({ target: { path: '/inbox' }, revision: 1 }),
      });
      assert.equal(archived.status, 400);
      assert.equal(envelope(archived.json).code, 'invalid_input');
      assert.equal(
        (archived.json as { error: { details?: { reason?: string } } }).error.details?.reason,
        'system_node_protected',
      );

      const areaInInbox = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'area',
          parent: { path: '/inbox' },
          title: 'Sub',
          slug: 'sub',
        }),
      });
      assert.equal(areaInInbox.status, 422);
      assert.equal(envelope(areaInInbox.json).code, 'invalid_parent');
      assert.equal(
        (areaInInbox.json as { error: { details?: { reason?: string } } }).error.details?.reason,
        'inbox_rejects_area',
      );
    });
  });
});
