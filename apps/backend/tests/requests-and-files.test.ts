import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { describe, test } from 'node:test';

import { encodeContentDisposition } from '@raphael/contracts/nodes';
import { Effect, Layer } from 'effect';

import { Db } from '../src/infrastructure/database/index.ts';
import {
  FileStorage,
  ObjectMissing,
  type FileStorageService,
} from '../src/infrastructure/file-storage/index.ts';
import { collectUnlinkedFiles } from '../src/modules/nodes/collection.ts';
import { createNode } from '../src/modules/nodes/create.ts';
import { deleteFile } from '../src/modules/nodes/delete-file.ts';
import { previewStorageKey } from '../src/modules/nodes/file-store.ts';
import {
  call,
  download,
  envelope,
  sleep,
  upload,
  withServer,
  type TestServer,
} from './server-support.ts';
import { openMigrated, tempDatabase, withMigrated } from './support.ts';

const createNote = async (
  server: TestServer,
  slug: string,
  extra: Record<string, unknown> = {},
): Promise<{
  id: number;
  slug: string;
  revision: number;
  updatedAt: string;
  attachments: { id: number; slug: string }[];
}> => {
  const res = await call(server, '/api/nodes/create', {
    body: JSON.stringify({
      type: 'resource',
      kind: 'note',
      parent: { path: '/work' },
      title: slug,
      slug,
      ...extra,
    }),
  });
  assert.equal(res.status, 201, res.text);
  return (res.json as { entity: never }).entity;
};

const uploadOne = async (server: TestServer, fileName: string, text = 'hello'): Promise<number> => {
  const res = await upload(server, fileName, Buffer.from(text));
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return (res.json as { upload: { id: number } }).upload.id;
};

describe('request IDs and settle', () => {
  test('repeated requestId returns original compact receipt after later edits and changes nothing', () =>
    withServer('p1-request-id-replay', async (server) => {
      const u1 = await uploadOne(server, 'first.pdf', 'one');
      const u2 = await uploadOne(server, 'second.pdf', 'two');
      const createId = randomUUID().toUpperCase();

      const created = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'note',
          parent: { path: '/work' },
          title: 'Original',
          slug: 'original',
          attach: [u1, u2],
          requestId: createId,
        }),
      });
      assert.equal(created.status, 201, created.text);
      const note = (
        created.json as {
          entity: {
            id: number;
            slug: string;
            revision: number;
            attachments: { id: number; slug: string }[];
          };
        }
      ).entity;

      // Another client edits the note to revision 2.
      const edited = await call(server, '/api/nodes/update', {
        body: JSON.stringify({
          target: { id: note.id },
          revision: 1,
          title: 'Edited by another client',
          slug: 'edited-slug',
        }),
      });
      assert.equal(edited.status, 200, edited.text);

      // Replay the original create requestId (case-insensitively): returns 409 request_settled with
      // the ORIGINAL compact receipt (revision 1, original slug), never the current entity.
      const replay = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'note',
          parent: { path: '/work' },
          title: 'Original',
          slug: 'original',
          requestId: createId.toLowerCase(),
        }),
      });
      assert.equal(replay.status, 409, replay.text);
      const err = (
        replay.json as { error: { code: string; details: { state: string; receipt: unknown } } }
      ).error;
      assert.equal(err.code, 'request_settled');
      assert.equal(err.details.state, 'landed');
      assert.deepEqual(err.details.receipt, {
        id: note.id,
        slug: 'original',
        revision: 1,
        attachments: [
          { id: note.attachments[0]!.id, slug: 'first.pdf' },
          { id: note.attachments[1]!.id, slug: 'second.pdf' },
        ],
      });

      // Settle returns the same landed receipt.
      const settled = await call(server, '/api/requests/settle', {
        body: JSON.stringify({ requestId: createId }),
      });
      assert.equal(settled.status, 200, settled.text);
      assert.deepEqual(settled.json, {
        state: 'landed',
        receipt: err.details.receipt,
      });

      // Repeat update with a requestId after another client advances the revision.
      const updateId = randomUUID();
      const u3 = await uploadOne(server, 'third.pdf', 'three');
      const upd1 = await call(server, '/api/nodes/update', {
        body: JSON.stringify({
          target: { id: note.id },
          revision: 2,
          title: 'Rev 3',
          attach: [u3],
          requestId: updateId,
        }),
      });
      assert.equal(upd1.status, 200, upd1.text);
      const thirdId = (
        upd1.json as { entity: { attachments: { id: number; slug: string }[] } }
      ).entity.attachments.find((a) => a.slug === 'third.pdf')!.id;

      // Advance to revision 4.
      const upd2 = await call(server, '/api/nodes/update', {
        body: JSON.stringify({ target: { id: note.id }, revision: 3, title: 'Rev 4' }),
      });
      assert.equal(upd2.status, 200, upd2.text);

      // Replaying updateId even with a stale revision returns 409 request_settled with rev 3 receipt.
      const replayUpd = await call(server, '/api/nodes/update', {
        body: JSON.stringify({
          target: { id: note.id },
          revision: 2,
          title: 'Rev 3',
          requestId: updateId,
        }),
      });
      assert.equal(replayUpd.status, 409, replayUpd.text);
      const updErr = (
        replayUpd.json as { error: { code: string; details: { state: string; receipt: unknown } } }
      ).error;
      assert.equal(updErr.code, 'request_settled');
      assert.deepEqual(updErr.details, {
        state: 'landed',
        receipt: {
          id: note.id,
          slug: 'edited-slug',
          revision: 3,
          attachments: [{ id: thirdId, slug: 'third.pdf' }],
        },
      });

      // Confirm no-op update with requestId is also recorded as landed.
      const noopId = randomUUID();
      const noop = await call(server, '/api/nodes/update', {
        body: JSON.stringify({
          target: { id: note.id },
          revision: 4,
          title: 'Rev 4',
          requestId: noopId,
        }),
      });
      assert.equal(noop.status, 200, noop.text);
      assert.equal((noop.json as { changed: boolean }).changed, false);
      const settledNoop = await call(server, '/api/requests/settle', {
        body: JSON.stringify({ requestId: noopId }),
      });
      assert.deepEqual(settledNoop.json, {
        state: 'landed',
        receipt: { id: note.id, slug: 'edited-slug', revision: 4, attachments: [] },
      });
    }));

  test('stored receipts in mutation_requests hold only compact fields and no note body or credential', () => {
    withMigrated('p1-compact-receipts-db', (connection) => {
      const requestId = randomUUID();
      const created = Effect.runSync(
        createNode({
          type: 'resource',
          kind: 'note',
          parent: { path: '/work' },
          title: 'Secret Title',
          slug: 'secret-note',
          body: { value: 'Very private note body content' },
          requestId,
        }).pipe(Effect.provideService(Db, connection)),
      );
      const row = connection.db
        .prepare('SELECT id, state, receipt FROM mutation_requests WHERE id = ?')
        .get(requestId) as { id: string; state: string; receipt: string };
      assert.equal(row.state, 'landed');
      const parsed = JSON.parse(row.receipt) as Record<string, unknown>;
      assert.deepEqual(Object.keys(parsed).sort(), ['attachments', 'id', 'revision', 'slug']);
      assert.equal(parsed.id, created.entity.id);
      assert.equal(row.receipt.includes('Very private'), false);
    });
  });

  test('close wins over a late arrival permanently, and refusals record nothing', () =>
    withServer('p1-close-and-rollback', async (server) => {
      const closedId = randomUUID();
      const absent = await call(server, '/api/requests/settle', {
        body: JSON.stringify({ requestId: closedId }),
      });
      assert.deepEqual(absent.json, { state: 'absent' });

      const closed = await call(server, '/api/requests/settle', {
        body: JSON.stringify({ requestId: closedId, close: true }),
      });
      assert.deepEqual(closed.json, { state: 'closed' });

      // A late create with the closed ID is refused permanently.
      const late = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'note',
          parent: { path: '/work' },
          title: 'Late',
          slug: 'late',
          requestId: closedId,
        }),
      });
      assert.equal(late.status, 409, late.text);
      const lateErr = (late.json as { error: { code: string; details: { state: string } } }).error;
      assert.equal(lateErr.code, 'request_settled');
      assert.deepEqual(lateErr.details, { state: 'closed' });

      // A refused create (missing upload) rolls back and records nothing, so the ID can succeed later.
      const retryId = randomUUID();
      const refused = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'note',
          parent: { path: '/work' },
          title: 'Retryable',
          slug: 'retryable',
          attach: [999_999],
          requestId: retryId,
        }),
      });
      assert.equal(refused.status, 409, refused.text);
      assert.equal(envelope(refused.json).code, 'upload_unavailable');

      const stillAbsent = await call(server, '/api/requests/settle', {
        body: JSON.stringify({ requestId: retryId }),
      });
      assert.deepEqual(stillAbsent.json, { state: 'absent' });

      const succeeded = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'note',
          parent: { path: '/work' },
          title: 'Retryable',
          slug: 'retryable',
          requestId: retryId,
        }),
      });
      assert.equal(succeeded.status, 201, succeeded.text);
    }));
});

describe('permanent file deletion and replaces', () => {
  test('deleting an attachment frees slug, leaves search/favorites, marks for collection, and is idempotent', () =>
    withServer('p1-delete-attachment', async (server) => {
      const u1 = await uploadOne(server, 'unique-report.pdf', 'bytes-1');
      const note = await createNote(server, 'holder', { attach: [u1] });
      const fileId = note.attachments[0]!.id;

      // Search finds the file before deletion.
      const foundBefore = await call(server, '/api/nodes/search', {
        body: JSON.stringify({ scopes: [{ path: '/' }], recursive: true, queries: ['unique'] }),
      });
      assert.equal((foundBefore.json as { items: unknown[] }).items.length, 1);

      // Delete via POST /api/files/delete leaves note revision & updatedAt unchanged.
      const deleted = await call(server, '/api/files/delete', {
        body: JSON.stringify({ target: { id: fileId } }),
      });
      assert.equal(deleted.status, 200, deleted.text);
      assert.deepEqual(deleted.json, { deleted: true });

      // Repeat answers { deleted: false }.
      const again = await call(server, '/api/files/delete', {
        body: JSON.stringify({ target: { id: fileId } }),
      });
      assert.equal(again.status, 200);
      assert.deepEqual(again.json, { deleted: false });

      // Note revision and updatedAt did not move.
      const noteAfter = await call(server, '/api/nodes/get', {
        body: JSON.stringify({ target: { id: note.id } }),
      });
      assert.equal(
        (noteAfter.json as { entity: { revision: number } }).entity.revision,
        note.revision,
      );
      assert.equal(
        (noteAfter.json as { entity: { updatedAt: string } }).entity.updatedAt,
        note.updatedAt,
      );

      // Search no longer finds it.
      const foundAfter = await call(server, '/api/nodes/search', {
        body: JSON.stringify({ scopes: [{ path: '/' }], recursive: true, queries: ['unique'] }),
      });
      assert.equal((foundAfter.json as { items: unknown[] }).items.length, 0);

      // The old upload cannot be claimed again (it is marked for collection).
      const reclaim = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'file',
          parent: { id: note.id },
          upload: u1,
        }),
      });
      assert.equal(reclaim.status, 409);
      assert.equal(envelope(reclaim.json).code, 'upload_unavailable');

      // The slug is free for a new upload with the same filename.
      const u2 = await uploadOne(server, 'unique-report.pdf', 'bytes-2');
      const recreated = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'file',
          parent: { id: note.id },
          upload: u2,
        }),
      });
      assert.equal(recreated.status, 201, recreated.text);

      // Standalone files cannot be deleted via /api/files/delete.
      const uStandalone = await uploadOne(server, 'standalone.pdf', 'bytes-s');
      const standalone = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'file',
          parent: { path: '/work' },
          upload: uStandalone,
        }),
      });
      const standaloneId = (standalone.json as { entity: { id: number } }).entity.id;
      const refusedStandalone = await call(server, '/api/files/delete', {
        body: JSON.stringify({ target: { id: standaloneId } }),
      });
      assert.equal(refusedStandalone.status, 400);
      assert.equal(envelope(refusedStandalone.json).code, 'invalid_input');

      // Archiving the parent note refuses deletion of its attachment.
      const arch = await call(server, '/api/nodes/archive', {
        body: JSON.stringify({ target: { id: note.id }, revision: note.revision }),
      });
      assert.equal(arch.status, 200);
      const newFileId = (recreated.json as { entity: { id: number } }).entity.id;
      const refusedArchived = await call(server, '/api/files/delete', {
        body: JSON.stringify({ target: { id: newFileId } }),
      });
      assert.equal(refusedArchived.status, 409);
      assert.equal(envelope(refusedArchived.json).code, 'node_archived');
    }));

  test('replaces is atomic on create and move, keeps old file on failure, and respects guards', () =>
    withServer('p1-replaces', async (server) => {
      const uOld = await uploadOne(server, 'report.pdf', 'old-bytes');
      const oldRes = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'file',
          parent: { path: '/work' },
          upload: uOld,
        }),
      });
      const oldId = (oldRes.json as { entity: { id: number } }).entity.id;

      // Failed create with replaces (bad upload) keeps old file intact.
      const failedCreate = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'file',
          parent: { path: '/work' },
          upload: 999_999,
          replaces: oldId,
        }),
      });
      assert.equal(failedCreate.status, 409);
      const stillThere = await call(server, '/api/nodes/get', {
        body: JSON.stringify({ target: { id: oldId } }),
      });
      assert.equal(stillThere.status, 200);

      // Refuses replacing a note or a file under a different parent.
      const note = await createNote(server, 'other-note');
      const uNew = await uploadOne(server, 'report.pdf', 'new-bytes');
      const refusedNote = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'file',
          parent: { path: '/work' },
          upload: uNew,
          replaces: note.id,
        }),
      });
      assert.equal(refusedNote.status, 400);
      assert.equal(envelope(refusedNote.json).code, 'invalid_input');

      const refusedOtherParent = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'file',
          parent: { path: '/personal' },
          upload: uNew,
          replaces: oldId,
        }),
      });
      assert.equal(refusedOtherParent.status, 400);

      // Archiving oldId does not prevent replacing it.
      await call(server, '/api/nodes/archive', {
        body: JSON.stringify({ target: { id: oldId }, revision: 1 }),
      });
      const replaced = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'file',
          parent: { path: '/work' },
          upload: uNew,
          replaces: oldId,
        }),
      });
      assert.equal(replaced.status, 201, replaced.text);
      const newId = (replaced.json as { entity: { id: number } }).entity.id;
      assert.notEqual(newId, oldId);
      const oldGone = await call(server, '/api/nodes/get', {
        body: JSON.stringify({ target: { id: oldId } }),
      });
      assert.equal(oldGone.status, 404);

      // Move with replaces: create a file in /personal and move it over /work/report.pdf using `{ path }`.
      const uMover = await uploadOne(server, 'mover.pdf', 'mover-bytes');
      const moverRes = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'file',
          parent: { path: '/personal' },
          upload: uMover,
        }),
      });
      const moverId = (moverRes.json as { entity: { id: number } }).entity.id;

      // Self-replace on move is refused.
      const selfReplace = await call(server, '/api/nodes/move', {
        body: JSON.stringify({
          target: { id: moverId },
          revision: 1,
          destination: { path: '/personal' },
          replaces: moverId,
        }),
      });
      assert.equal(selfReplace.status, 400);

      // No-op move (to current location) with a valid sibling replaces deletes nothing.
      const uSibling = await uploadOne(server, 'sibling.pdf', 'sib');
      const sibRes = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'file',
          parent: { path: '/personal' },
          upload: uSibling,
        }),
      });
      const sibId = (sibRes.json as { entity: { id: number } }).entity.id;
      const noopMove = await call(server, '/api/nodes/move', {
        body: JSON.stringify({
          target: { id: moverId },
          revision: 1,
          destination: { path: '/personal' },
          replaces: sibId,
        }),
      });
      assert.equal(noopMove.status, 200, noopMove.text);
      assert.equal((noopMove.json as { changed: boolean }).changed, false);
      const sibStillThere = await call(server, '/api/nodes/get', {
        body: JSON.stringify({ target: { id: sibId } }),
      });
      assert.equal(sibStillThere.status, 200, 'no-op move must not delete replaces target');

      // Real move replacing /work/report.pdf via `{ path: '/work/report.pdf' }`.
      const moved = await call(server, '/api/nodes/move', {
        body: JSON.stringify({
          target: { id: moverId },
          revision: 1,
          destination: { path: '/work/report.pdf' },
          replaces: newId,
        }),
      });
      assert.equal(moved.status, 200, moved.text);
      assert.equal((moved.json as { changed: boolean; node: { slug: string } }).changed, true);
      assert.equal((moved.json as { node: { slug: string } }).node.slug, 'report.pdf');
      const newGone = await call(server, '/api/nodes/get', {
        body: JSON.stringify({ target: { id: newId } }),
      });
      assert.equal(newGone.status, 404);

      // Move with already-gone replaces proceeds as a plain move.
      const movedAgain = await call(server, '/api/nodes/move', {
        body: JSON.stringify({
          target: { id: moverId },
          revision: 2,
          destination: { path: '/personal/moved-plain.pdf' },
          replaces: newId,
        }),
      });
      assert.equal(movedAgain.status, 200, movedAgain.text);
    }));

  test('collection removes bytes of a deleted attachment immediately after unlinking', async () => {
    const temp = tempDatabase('p1-delete-collected');
    const connection = openMigrated(temp.file);
    try {
      const removedKeys: string[] = [];
      const fakeStorage: FileStorageService = {
        put: () => Effect.void,
        open: () => Effect.fail(new ObjectMissing()),
        remove: (key) =>
          Effect.sync(() => {
            removedKeys.push(key);
          }),
      };
      const storageKey = 'a'.repeat(32);
      const now = Date.now();
      const uploadRow = connection.db
        .prepare(
          `INSERT INTO files (storage_key, file_name, media_type, size_bytes, created_at) VALUES (?, 'collect-me.txt', 'text/plain', 10, ?) RETURNING id`,
        )
        .get(storageKey, now) as { id: number };
      const created = Effect.runSync(
        createNode({
          type: 'resource',
          kind: 'note',
          parent: { path: '/work' },
          title: 'Holder',
          slug: 'collect-holder',
          attach: [uploadRow.id],
        }).pipe(Effect.provideService(Db, connection)),
      );
      const fileId = created.entity.attachments![0]!.id;

      const del = Effect.runSync(
        deleteFile({ target: { id: fileId } }).pipe(Effect.provideService(Db, connection)),
      );
      assert.deepEqual(del, { deleted: true });

      // Row is unlinked and marked_at is set immediately.
      const beforeCollect = connection.db
        .prepare('SELECT node_id, marked_at FROM files WHERE id = ?')
        .get(uploadRow.id) as { node_id: number | null; marked_at: number | null };
      assert.equal(beforeCollect.node_id, null);
      assert.ok(beforeCollect.marked_at !== null && beforeCollect.marked_at > 0);

      // Ordinary collection removes the stored object and deletes the row without waiting for grace period.
      const report = await Effect.runPromise(
        collectUnlinkedFiles(() => Effect.void).pipe(
          Effect.provideService(Db, connection),
          Effect.provideService(FileStorage, fakeStorage),
        ),
      );
      assert.deepEqual(removedKeys, [storageKey, previewStorageKey(storageKey)]);
      assert.equal(report.removed, 1);
      const afterCollect = connection.db
        .prepare('SELECT id FROM files WHERE id = ?')
        .get(uploadRow.id);
      assert.equal(afterCollect, undefined);
    } finally {
      connection.close();
      temp.cleanup();
    }
  });
});

describe('attachmentCount, includeAttachments, GET downloads, and 102 heartbeat', () => {
  test('attachmentCount matches entity.attachments.length and includeAttachments filters before paging', () =>
    withServer('p1-listings-and-counts', async (server) => {
      const note = await createNote(server, 'with-files');
      const u1 = await uploadOne(server, 'a1.pdf', '1');
      const u2 = await uploadOne(server, 'a2.pdf', '2');
      const u3 = await uploadOne(server, 'a3.pdf', '3');
      const upd = await call(server, '/api/nodes/update', {
        body: JSON.stringify({ target: { id: note.id }, revision: 1, attach: [u1, u2, u3] }),
      });
      assert.equal(upd.status, 200);
      const entity = (upd.json as { entity: { attachments: { id: number }[] } }).entity;
      assert.equal('attachmentCount' in entity, false);

      // Archive one attachment directly (legacy case): both loadAttachments and attachmentCount omit it.
      await call(server, '/api/nodes/archive', {
        body: JSON.stringify({ target: { id: entity.attachments[0]!.id }, revision: 1 }),
      });

      const refreshed = await call(server, '/api/nodes/get', {
        body: JSON.stringify({ target: { id: note.id } }),
      });
      const refreshedEntity = (refreshed.json as { entity: { attachments: unknown[] } }).entity;
      assert.equal(refreshedEntity.attachments.length, 2);

      // Standalone file in /work alongside the note.
      const uStandalone = await uploadOne(server, 'standalone.pdf', 's');
      await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'file',
          parent: { path: '/work' },
          upload: uStandalone,
        }),
      });
      await createNote(server, 'second-note');

      // Listing with includeAttachments: false fills page size 2 without note attachments, and
      // archivedLeftOut is false because the only archived item is a note attachment.
      const page1 = await call(server, '/api/nodes/list', {
        body: JSON.stringify({
          scopes: [{ path: '/work' }],
          recursive: true,
          includeAttachments: false,
          limit: 2,
          skip: 0,
        }),
      });
      assert.equal(page1.status, 200, page1.text);
      const p1 = page1.json as {
        items: { id: number; kind: string | null; slug: string; attachmentCount?: number }[];
        hasMore: boolean;
        archivedLeftOut: boolean;
      };
      assert.equal(p1.items.length, 2);
      assert.equal(p1.hasMore, true);
      assert.equal(p1.archivedLeftOut, false);
      assert.equal(
        p1.items.every((item) => !['a1.pdf', 'a2.pdf', 'a3.pdf'].includes(item.slug)),
        true,
      );

      const page2 = await call(server, '/api/nodes/list', {
        body: JSON.stringify({
          scopes: [{ path: '/work' }],
          recursive: true,
          includeAttachments: false,
          limit: 2,
          skip: 2,
        }),
      });
      const p2 = page2.json as {
        items: { id: number; kind: string | null; slug: string; attachmentCount?: number }[];
        hasMore: boolean;
      };
      assert.equal(p2.items.length, 1);
      assert.equal(p2.hasMore, false);

      const all = [...p1.items, ...p2.items];
      const listedNote = all.find((item) => item.id === note.id);
      assert.equal(listedNote?.attachmentCount, refreshedEntity.attachments.length);

      // With includeAttachments: true (default), the archived attachment DOES trigger archivedLeftOut.
      const withAtt = await call(server, '/api/nodes/list', {
        body: JSON.stringify({
          scopes: [{ path: '/' }],
          recursive: true,
        }),
      });
      assert.equal((withAtt.json as { archivedLeftOut: boolean }).archivedLeftOut, true);
    }));

  test('includeAttachments: false keeps root areas in List, Search, and archivedLeftOut', () =>
    withServer('p1-root-include-attachments', async (server) => {
      const u1 = await uploadOne(server, 'attached-root.pdf', 'a');
      await createNote(server, 'root-holder', { attach: [u1] });

      // Non-recursive root list keeps top-level areas (whose kind and parent_type are NULL).
      const rootFlat = await call(server, '/api/nodes/list', {
        body: JSON.stringify({
          scopes: [{ path: '/' }],
          recursive: false,
          includeAttachments: false,
        }),
      });
      assert.equal(rootFlat.status, 200, rootFlat.text);
      assert.deepEqual(
        (rootFlat.json as { items: { slug: string }[] }).items.map((item) => item.slug),
        ['inbox', 'personal', 'work'],
      );

      // Recursive root list keeps top-level areas and notes, leaving out note attachments.
      const rootRecursive = await call(server, '/api/nodes/list', {
        body: JSON.stringify({
          scopes: [{ path: '/' }],
          recursive: true,
          includeAttachments: false,
        }),
      });
      assert.equal(rootRecursive.status, 200, rootRecursive.text);
      assert.deepEqual(
        (rootRecursive.json as { items: { slug: string }[] }).items.map((item) => item.slug),
        ['inbox', 'personal', 'root-holder', 'work'],
      );

      // Recursive root search finds the top-level 'work' area and skips the note attachment.
      const searchWork = await call(server, '/api/nodes/search', {
        body: JSON.stringify({
          scopes: [{ path: '/' }],
          recursive: true,
          queries: ['work'],
          includeAttachments: false,
        }),
      });
      assert.equal(searchWork.status, 200, searchWork.text);
      assert.equal((searchWork.json as { items: unknown[] }).items.length, 1);

      const searchAttachment = await call(server, '/api/nodes/search', {
        body: JSON.stringify({
          scopes: [{ path: '/' }],
          recursive: true,
          queries: ['attached'],
          includeAttachments: false,
        }),
      });
      assert.equal(searchAttachment.status, 200, searchAttachment.text);
      assert.equal((searchAttachment.json as { items: unknown[] }).items.length, 0);

      // Archiving a top-level area triggers archivedLeftOut: true even with includeAttachments: false.
      const personal = (
        rootFlat.json as { items: { id: number; slug: string; revision: number }[] }
      ).items.find((item) => item.slug === 'personal')!;
      const archived = await call(server, '/api/nodes/archive', {
        body: JSON.stringify({ target: { id: personal.id }, revision: personal.revision }),
      });
      assert.equal(archived.status, 200, archived.text);

      const rootAfterArchive = await call(server, '/api/nodes/list', {
        body: JSON.stringify({
          scopes: [{ path: '/' }],
          recursive: false,
          includeAttachments: false,
        }),
      });
      assert.equal(rootAfterArchive.status, 200, rootAfterArchive.text);
      assert.deepEqual(
        (
          rootAfterArchive.json as { items: { slug: string }[]; archivedLeftOut: boolean }
        ).items.map((item) => item.slug),
        ['inbox', 'work'],
      );
      assert.equal((rootAfterArchive.json as { archivedLeftOut: boolean }).archivedLeftOut, true);
    }));

  test('GET /api/files/get query validation and per-route 405/Allow', () =>
    withServer('p1-get-download-and-405', async (server) => {
      const u1 = await uploadOne(server, 'hello.txt', 'world');
      const created = await call(server, '/api/nodes/create', {
        body: JSON.stringify({
          type: 'resource',
          kind: 'file',
          parent: { path: '/work' },
          upload: u1,
        }),
      });
      const fileId = (created.json as { entity: { id: number } }).entity.id;

      // POST /api/files/get is removed -> 405 with Allow: GET.
      const postDownload = await call(server, '/api/files/get', {
        method: 'POST',
        body: JSON.stringify({ target: { id: fileId } }),
      });
      assert.equal(postDownload.status, 405);
      assert.equal(postDownload.headers.get('allow'), 'GET');
      assert.equal(envelope(postDownload.json).code, 'method_not_allowed');

      // GET /api/nodes/list -> 405 with Allow: POST.
      const getList = await call(server, '/api/nodes/list', { method: 'GET' });
      assert.equal(getList.status, 405);
      assert.equal(getList.headers.get('allow'), 'POST');

      // Valid GET by id and by path.
      const byId = await download(server, { id: fileId });
      assert.equal(byId.status, 200);
      assert.equal(byId.body.toString(), 'world');

      const byPath = await download(server, { path: '/work/hello.txt' });
      assert.equal(byPath.status, 200);
      assert.equal(byPath.body.toString(), 'world');

      // Malformed queries are refused with 400 invalid_input.
      for (const bad of [
        '/api/files/get',
        '/api/files/get?',
        `/api/files/get?id=${fileId}&path=%2Fwork%2Fhello.txt`,
        `/api/files/get?id=${fileId}&id=${fileId}`,
        `/api/files/get?id=${fileId}&extra=1`,
        '/api/files/get?id=0',
        '/api/files/get?id=abc',
        '/api/files/get?path=%2F',
      ]) {
        const res = await call(server, bad, { method: 'GET' });
        assert.equal(res.status, 400, bad);
        assert.equal(envelope(res.json).code, 'invalid_input', bad);
      }
    }));

  test('slow upload finalization emits interim 102 Processing heartbeats and one final 201', () => {
    const slowStorage: FileStorageService = {
      put: (_key, body, _size, _signal) =>
        Effect.tryPromise({
          try: async () => {
            for await (const chunk of body) {
              void chunk;
            }
            await sleep(160);
          },
          catch: (cause) => cause as never,
        }),
      open: () => Effect.fail(new ObjectMissing()),
      remove: () => Effect.void,
    };

    return withServer(
      'p1-upload-102-heartbeat',
      async (server) => {
        const bytes = Buffer.from('heartbeat-payload');
        const raw = await new Promise<string>((resolve, reject) => {
          const socket = connect(server.port, server.host, () => {
            socket.write(
              `POST /api/files/upload HTTP/1.1\r\n` +
                `Host: 127.0.0.1:${server.port}\r\n` +
                `Authorization: Bearer ${server.key}\r\n` +
                `Content-Type: text/plain\r\n` +
                `Content-Disposition: ${encodeContentDisposition('hb.txt')}\r\n` +
                `Content-Length: ${bytes.length}\r\n` +
                `Connection: close\r\n\r\n`,
            );
            socket.write(bytes);
          });
          let received = '';
          socket.on('data', (chunk) => {
            received += chunk.toString('utf8');
          });
          socket.once('end', () => resolve(received));
          socket.once('error', reject);
        });

        const processingCount = (raw.match(/HTTP\/1\.1 102 Processing\r\n\r\n/gu) ?? []).length;
        assert.ok(
          processingCount >= 2,
          `expected >= 2 102 responses, got ${processingCount}:\n${raw}`,
        );
        assert.ok(raw.includes('HTTP/1.1 201 Created\r\n'), raw);
        const bodyPart = raw.slice(raw.lastIndexOf('\r\n\r\n') + 4);
        const parsed = JSON.parse(bodyPart) as { upload: { fileName: string; sizeBytes: number } };
        assert.equal(parsed.upload.fileName, 'hb.txt');
        assert.equal(parsed.upload.sizeBytes, bytes.length);
      },
      {
        serve: {
          heartbeatIntervalMs: 40,
          storageLayer: Layer.succeed(FileStorage, slowStorage),
        },
      },
    );
  });
});
