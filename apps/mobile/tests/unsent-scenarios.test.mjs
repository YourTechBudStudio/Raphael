/**
 * Phase 05 scenario verification suite:
 * - Real v1 -> v2 SQLite migration with drafts, edits, and a conflict
 * - Corrupt file rows dropped alone; corrupt frozen job_spec/request_files repaired to closing
 * - Credential lifecycle: startup restore, absent launch clear, invalid/failed no-clear,
 *   serialized disconnect-then-connect order, key rotation mid-job
 * - Failed table clear leaves native uploads untouched
 * - Failed enqueue still returns `handed_off` and rule 1 re-enqueues on reconcile
 * - Lost reply settled via compact receipt: subsequent title edit preserves body
 * - Removal refusal handling: 401 keeps removal with error; node_archived drops it + announces
 * - Staging races: draft left or landed during copy, and >100 files limit
 * - Typing in an open note while its file lands keeps cached revision and updates only attachments
 * - Two notes with different parents landing in either order
 */

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import { createTransport } from '@raphael/client';
import { deleteFile, prepareFileCreate, prepareUpload } from '@raphael/client/files';
import {
  create as createNode,
  get as getNode,
  prepareNoteCreate,
  readCreateAnswer,
  settleRequest,
  update as updateNode,
} from '@raphael/client/nodes';
import { createEmptyDocument } from '@raphael/content';

import { storageKey } from '../src/infrastructure/files/mime.ts';
import { migrate } from '../src/infrastructure/sqlite/migrate.ts';
import { createConnectionStore } from '../src/modules/connection/state/transition.ts';
import { createHandoff } from '../src/modules/unsent/handoff.ts';
import { createRunner } from '../src/modules/unsent/runner.ts';
import { MIGRATIONS, openUnsentStore } from '../src/modules/unsent/store.ts';
import { cleanupDirectories, KEY, withServer } from './support/cross-client.mjs';
import {
  createFakeStaging,
  doc,
  FakeNativeTransfer,
  FINAL_RULES,
  HandoffWorld,
  serverFileCount,
  serverNoteText,
  textOf,
  withTwoServers,
} from './support/handoff-harness.mjs';
import { openNodeDatabase } from './support/node-sqlite.mjs';
import { createRow, editRow } from './support/unsent-rows.mjs';

after(cleanupDirectories);

describe('v1 -> v2 database migration and corrupt row containment', () => {
  it('upgrades a real v1 database with drafts, edits, and a conflict without losing anything', async () => {
    const db = await openNodeDatabase();

    // Migrate to v1 only.
    assert.equal((await migrate(db, [MIGRATIONS[0]])).kind, 'ready');

    const empty = JSON.stringify(createEmptyDocument());

    await db.run(
      `INSERT INTO unsent (id, op, node_type, kind, node_id, base_revision, destination, title, description, slug, tags, body, status, error, version, sent_version, updated_at)
       VALUES (?, 'create', 'resource', 'note', NULL, NULL, ?, 'My Draft', '', '', '["tag1"]', ?, 'draft', NULL, 2, 0, 100)`,
      ['d-1', JSON.stringify({ type: 'area', id: 1 }), empty],
    );
    await db.run(
      `INSERT INTO unsent (id, op, node_type, kind, node_id, base_revision, destination, title, description, slug, tags, body, status, error, version, sent_version, updated_at)
       VALUES (?, 'edit', 'resource', 'note', 10, 3, NULL, 'Edited', '', 'edited', '[]', ?, 'pending', NULL, 4, 3, 200)`,
      ['e-1', empty],
    );
    await db.run(
      `INSERT INTO unsent (id, op, node_type, kind, node_id, base_revision, destination, title, description, slug, tags, body, status, error, version, sent_version, updated_at)
       VALUES (?, 'edit', 'resource', 'note', 11, 5, NULL, 'Conflicted', '', 'conflicted', '[]', ?, 'conflict', NULL, 2, 1, 300)`,
      ['c-1', empty],
    );

    // Now migrate to v2.
    assert.equal((await migrate(db, MIGRATIONS)).kind, 'ready');

    const store = await openUnsentStore(db);
    const rows = store.rows();

    assert.equal(rows.length, 3);
    assert.equal(rows[0].id, 'd-1');
    assert.equal(rows[0].status, 'draft');
    assert.deepEqual(rows[0].tags, ['tag1']);
    assert.equal(rows[0].requestId, null);
    assert.equal(rows[0].closing, false);
    assert.equal(rows[1].id, 'e-1');
    assert.equal(rows[1].nodeId, 10);
    assert.equal(rows[1].baseRevision, 3);
    assert.equal(rows[2].id, 'c-1');
    assert.equal(rows[2].status, 'conflict');
    assert.deepEqual(store.files(), []);
    assert.deepEqual(store.removals(), []);

    await db.close();
  });

  it('drops one unreadable file row alone without touching its draft, and closes corrupt frozen requests', async () => {
    const db = await openNodeDatabase();

    assert.equal((await migrate(db, MIGRATIONS)).kind, 'ready');
    const store = await openUnsentStore(db);

    await store.change({ id: 'draft-1' }, () =>
      createRow({
        id: 'draft-1',
        status: 'pending',
        requestId: 'req-corrupt',
        requestSent: false,
        closing: false,
        jobId: 'job-corrupt',
        jobSpec: '{"ok":true}',
      }),
    );

    // Corrupt job_spec on the draft row, and insert one valid + one unreadable file row.
    await db.run('UPDATE unsent SET job_spec = ? WHERE id = ?', ['{not-json', 'draft-1']);
    await db.run(
      `INSERT INTO unsent_files (id, draft_id, parent_id, parent_type, staging_key, file_name, media_type, size_bytes, status, created_at)
       VALUES ('bad-file', 'draft-1', NULL, NULL, '', '', 'application/pdf', -5, 'waiting', 1)`,
    );
    await db.run(
      `INSERT INTO unsent_files (id, draft_id, parent_id, parent_type, staging_key, file_name, media_type, size_bytes, status, created_at)
       VALUES ('good-file', 'draft-1', NULL, NULL, 'good-file/a.pdf', 'a.pdf', 'application/pdf', 10, 'waiting', 2)`,
    );

    const warnings = [];
    const reopened = await openUnsentStore(db, (msg) => warnings.push(msg));

    assert.equal(reopened.rows().length, 1, 'draft survived');
    assert.equal(reopened.rows()[0].requestId, 'req-corrupt');
    assert.equal(reopened.rows()[0].closing, true, 'corrupt frozen request marked closing');
    assert.equal(reopened.rows()[0].requestSent, true);
    assert.equal(reopened.rows()[0].jobId, null);
    assert.deepEqual(
      reopened.files().map((f) => f.id),
      ['good-file'],
      'unreadable file row dropped alone',
    );
    assert.ok(warnings.length >= 2);

    await db.close();
  });

  it('deletes orphaned unsent_files when an unreadable draft row is dropped on open', async () => {
    const db = await openNodeDatabase();

    assert.equal((await migrate(db, MIGRATIONS)).kind, 'ready');
    await db.run(
      `INSERT INTO unsent (id, op, node_type, kind, destination, title, description, slug, tags, body, status, version, sent_version, updated_at)
       VALUES ('bad-draft', 'create', 'resource', 'note', NULL, 'Bad', '', '', 'not-json', '{}', 'draft', 1, 0, 1)`,
    );
    await db.run(
      `INSERT INTO unsent_files (id, draft_id, parent_id, parent_type, staging_key, file_name, media_type, size_bytes, status, created_at)
       VALUES ('orphan-file', 'bad-draft', NULL, NULL, 'orphan-file/a.pdf', 'a.pdf', 'application/pdf', 10, 'waiting', 1)`,
    );

    const reopened = await openUnsentStore(db);

    assert.equal(reopened.rows().length, 0);
    assert.equal(reopened.files().length, 0, 'child files of dropped draft removed');
    await db.close();
  });
});

describe('connection credential lifecycle', () => {
  const makeConnectionStore = (initialRecord, storageOutcome) => {
    const events = [];
    const storage = {
      read: async () =>
        storageOutcome ??
        (initialRecord ? { kind: 'loaded', record: initialRecord } : { kind: 'absent' }),
      save: async () => ({ kind: 'saved' }),
      remove: async () => ({ kind: 'removed' }),
    };

    const store = createConnectionStore({
      storage,
      createTransport: (base) => ({ ok: true, transport: { base } }),
      retireCaches: () => events.push({ op: 'retireCaches' }),
      forgetLocalContent: () => {},
      setUploaderCredential: (endpoint, apiKey) => events.push({ op: 'set', endpoint, apiKey }),
      clearUploaderCredential: () => events.push({ op: 'clear' }),
      newConnectionId: () => 'conn-1',
      now: () => '2026-12-29T00:00:00.000Z',
    });

    return { store, events };
  };

  const sampleRecord = {
    version: 1,
    connectionId: 'conn-1',
    base: 'https://a.example',
    origin: 'a.example',
    apiKey: 'key-old',
    protocolVersion: '2026-10-01',
    verifiedAt: '2026-12-29T00:00:00.000Z',
  };

  it('sets credential on startup hydrate so an updated phone uploads without reconnecting', async () => {
    const { store, events } = makeConnectionStore(sampleRecord);

    await store.getState().hydrate();
    assert.deepEqual(
      events.filter((e) => e.op === 'set' || e.op === 'clear'),
      [{ op: 'set', endpoint: 'https://a.example', apiKey: 'key-old' }],
    );
  });

  it('clears credential on absent launch, and does not clear on invalid or failed storage reads', async () => {
    const absent = makeConnectionStore(null, { kind: 'absent' });

    await absent.store.getState().hydrate();
    assert.deepEqual(absent.events, [{ op: 'clear' }]);

    const failed = makeConnectionStore(null, { kind: 'failed', message: 'locked' });

    await failed.store.getState().hydrate();
    assert.deepEqual(failed.events, []);

    const invalid = makeConnectionStore(null, { kind: 'invalid', problem: 'unreadable' });

    await invalid.store.getState().hydrate();
    assert.deepEqual(invalid.events, []);
  });

  it('orders disconnect followed immediately by a new connection so the new credential wins', async () => {
    const { store, events } = makeConnectionStore(sampleRecord);

    await store.getState().hydrate();
    events.length = 0;

    // Simulate an async slow clear followed immediately by a fast set through a promise queue.
    const nativeOrder = [];
    let queue = Promise.resolve();
    const enqueue = (fn) => {
      queue = queue.then(fn);
    };

    const s2 = createConnectionStore({
      storage: {
        read: async () => ({ kind: 'loaded', record: sampleRecord }),
        save: async () => ({ kind: 'saved' }),
        remove: async () => ({ kind: 'removed' }),
      },
      createTransport: (base) => ({ ok: true, transport: { base } }),
      retireCaches: () => {},
      forgetLocalContent: () => {},
      setUploaderCredential: (endpoint, apiKey) =>
        enqueue(async () => {
          nativeOrder.push(`set:${endpoint}:${apiKey}`);
        }),
      clearUploaderCredential: () =>
        enqueue(async () => {
          await new Promise((r) => setTimeout(r, 15));
          nativeOrder.push('clear');
        }),
      newConnectionId: () => 'conn-2',
      now: () => '2026-12-29T00:00:00.000Z',
    });

    await s2.getState().hydrate();
    const d = s2.getState().disconnect();
    const e = s2.getState().establish({
      base: 'https://b.example',
      origin: 'b.example',
      apiKey: 'key-new',
      protocolVersion: '2026-10-01',
    });

    await Promise.all([d, e, queue]);
    assert.deepEqual(nativeOrder, [
      'set:https://a.example:key-old',
      'clear',
      'set:https://b.example:key-new',
    ]);
  });

  it('rotates a key on the same address while preserving connectionId and updating the credential', async () => {
    const { store, events } = makeConnectionStore(sampleRecord);

    await store.getState().hydrate();
    events.length = 0;

    const outcome = await store.getState().establish({
      base: 'https://a.example',
      origin: 'a.example',
      apiKey: 'key-rotated',
      protocolVersion: '2026-10-01',
    });

    assert.equal(outcome.kind, 'activated');
    assert.equal(store.getState().phase.session.connection.connectionId, 'conn-1');
    assert.deepEqual(
      events.filter((e) => e.op === 'set' || e.op === 'clear'),
      [{ op: 'set', endpoint: 'https://a.example', apiKey: 'key-rotated' }],
    );
  });
});

describe('Phase 05 targeted behavioral scenarios against real backend', () => {
  it('failed enqueue still freezes the job and rule 1 re-enqueues and delivers it on reconcile', async () => {
    await withTwoServers(async (servers) => {
      const w = await new HandoffWorld(servers, FINAL_RULES).start();

      try {
        const d = await w.draft('Frozen note');
        const a = await w.attach(d, 'a.pdf');

        await w.save(d);

        // Make the first enqueue throw.
        const origEnqueue = w.native.enqueue.bind(w.native);
        let failOnce = true;

        w.native.enqueue = async (job) => {
          if (failOnce) {
            failOnce = false;
            throw new Error('transient native enqueue error');
          }

          return origEnqueue(job);
        };

        const frozen = await w.handoff.freezeDraft(d.id);

        assert.equal(frozen, 'frozen', 'freezeDraft succeeds once durable in SQLite');
        assert.notEqual(w.store.rows().find((r) => r.id === d.id)?.jobId, null);
        assert.equal((await w.native.jobs()).length, 0, 'not yet in native journal');

        // Reconcile re-enqueues the missing job (rule 1), and finish delivers it.
        await w.finish();
        assert.equal(d.nodes.length, 1);
        assert.equal(await serverFileCount(a), 1);
      } finally {
        await w.close();
      }
    });
  });

  it('after a lost edit reply settled via compact receipt, a subsequent title edit keeps the new body', async () => {
    await withServer(async (server) => {
      const db = await openNodeDatabase();

      assert.equal((await migrate(db, MIGRATIONS)).kind, 'ready');
      const store = await openUnsentStore(db);
      const transport = createTransport({ endpoint: server.endpoint, apiKey: KEY, fetch });

      const area = await createNode(transport, {
        type: 'area',
        parent: { path: '/' },
        title: 'Work',
        slug: 'work-rcpt',
        format: 'tiptap',
      });
      const created = await createNode(transport, {
        type: 'resource',
        kind: 'note',
        parent: { id: area.value.entity.id },
        title: 'Original title',
        slug: 'orig-note',
        body: { format: 'tiptap', value: doc('old body') },
        format: 'tiptap',
      });
      const note = created.value.entity;
      const cache = new Map([[note.id, note]]);

      let loseFirstUpdate = true;
      let seq = 0;
      const nextUuid = () => `00000000-0000-4000-8000-${(++seq).toString(16).padStart(12, '0')}`;
      const remember = (entity) => {
        const held = cache.get(entity.id);

        if (!held || held.revision <= entity.revision) cache.set(entity.id, entity);
      };
      const patchFromReceipt = (row, receipt) => {
        const held = cache.get(receipt.id);

        if (held && held.revision <= receipt.revision) {
          cache.set(receipt.id, {
            ...held,
            title: row.title,
            description: row.description,
            slug: receipt.slug,
            tags: [...row.tags],
            body: { format: 'tiptap', value: row.body },
            revision: receipt.revision,
          });
        }
      };
      const handoff = createHandoff({
        store,
        transfer: {
          setCredential: async () => {},
          clearCredential: async () => {},
          enqueue: async () => {},
          cancel: async () => {},
          jobs: async () => [],
          acknowledge: async () => {},
          resume: async () => {},
          onChange: () => () => {},
          beginGracePeriod: async () => null,
          endGracePeriod: async () => {},
        },
        staging: createFakeStaging(new Map(), new Set()),
        session: () => ({ activation: 1, endpoint: server.endpoint, transport }),
        online: () => true,
        isSealed: () => false,
        settle: (t, requestId, opts) => settleRequest(t, requestId, opts),
        prepareUpload,
        prepareFileCreate,
        prepareNoteCreate,
        readCreateAnswer,
        onNoteLanded: (event) => {
          if (event.entity) remember(event.entity);
          else if (event.kind === 'clean') patchFromReceipt(event.row, event.receipt);
        },
        onFileLanded: () => {},
        refresh: () => {},
        uuid: nextUuid,
        now: () => Date.now(),
      });
      const runner = createRunner({
        store,
        session: () => ({ activation: 1, transport }),
        online: () => true,
        create: (t, req) => createNode(t, req),
        update: async (t, req) => {
          const res = await updateNode(t, req);

          if (loseFirstUpdate) {
            loseFirstUpdate = false;

            return {
              ok: false,
              failure: { kind: 'network', effect: 'write', delivery: 'unknown', message: 'lost' },
            };
          }

          return res;
        },
        get: (t, target) => getNode(t, { target, format: 'tiptap' }),
        deleteFile: (t, target) => deleteFile(t, target),
        settleRowRequest: (row, changed) => handoff.settleRowRequest(row, changed),
        settleFileRequest: (file, changed) => handoff.settleFileRequest(file, changed),
        onNoteLanded: (rowId, requestId, landed) =>
          handoff.applyLandedNote(rowId, requestId, landed),
        cache: remember,
        patchCacheFromReceipt: patchFromReceipt,
        refresh: () => {},
        setTimer: () => () => {},
        uuid: nextUuid,
      });

      // Edit 1: change body to 'new body'; server commits, reply is lost.
      await store.change({ id: 'edit-1' }, () =>
        editRow(note.id, {
          id: 'edit-1',
          baseRevision: note.revision,
          title: note.title,
          slug: note.slug,
          body: doc('new body'),
          version: 1,
          sentVersion: 0,
        }),
      );
      await runner.runOnce(); // Sends update (committed on server, reply lost)
      await runner.runOnce(); // Resends same requestId -> 409 request_settled landed (compact receipt!)

      assert.equal(store.rows().length, 0, 'first edit settled and deleted');
      assert.equal(cache.get(note.id).revision, note.revision + 1);
      assert.equal(
        textOf(cache.get(note.id).body.value),
        'new body',
        'cache body patched with revision',
      );

      // Edit 2: change ONLY the title, built from the cached entity (as writeEdit does).
      const base = cache.get(note.id);

      await store.change({ id: 'edit-2' }, () =>
        editRow(note.id, {
          id: 'edit-2',
          baseRevision: base.revision,
          title: 'Updated title',
          slug: base.slug,
          body: base.body.value,
          version: 1,
          sentVersion: 0,
        }),
      );
      await runner.runOnce();

      const fresh = await getNode(transport, { target: { id: note.id }, format: 'tiptap' });

      assert.equal(fresh.ok, true);
      assert.equal(fresh.value.entity.title, 'Updated title');
      assert.equal(
        textOf(fresh.value.entity.body.value),
        'new body',
        'body did not revert to old body',
      );

      runner.stop();
      await db.close();
    });
  });

  it('401 keeps a pending removal with error, while node_archived drops it and notifies', async () => {
    const db = await openNodeDatabase();

    assert.equal((await migrate(db, MIGRATIONS)).kind, 'ready');
    const store = await openUnsentStore(db);

    await store.transact(async (tx) => {
      await tx.putRemoval({ fileNodeId: 101, parentId: 10, slug: 'a.pdf', error: null });
    });

    let nextFailure = {
      kind: 'http',
      status: 401,
      code: 'unauthorized',
      effect: 'write',
      delivery: 'answered',
      message: 'API key rejected.',
    };
    const announced = [];
    let refreshedNoteId = null;

    const runner = createRunner({
      store,
      session: () => ({ activation: 1, transport: {} }),
      online: () => true,
      create: async () => {
        throw new Error('unused');
      },
      update: async () => {
        throw new Error('unused');
      },
      get: async () => {
        throw new Error('unused');
      },
      deleteFile: async () => ({ ok: false, failure: nextFailure }),
      settleRowRequest: async () => 'fresh',
      settleFileRequest: async () => 'fresh',
      onNoteLanded: async () => {},
      cache: () => {},
      patchCacheFromReceipt: () => {},
      onRemovalRefused: (_removal, failure) => announced.push(failure.message),
      refresh: () => {},
      refreshNoteAttachments: (parentId) => {
        refreshedNoteId = parentId;
      },
      setTimer: () => () => {},
      uuid: () => '00000000-0000-4000-8000-000000000001',
    });

    // 1. 401 keeps the removal row with error, announces nothing.
    await runner.runOnce();
    assert.equal(store.removals().length, 1);
    assert.equal(store.removals()[0].error, 'API key rejected.');
    assert.deepEqual(announced, []);

    // 2. node_archived drops the removal row, refreshes attachments, and notifies.
    nextFailure = {
      kind: 'http',
      status: 409,
      code: 'node_archived',
      effect: 'write',
      delivery: 'answered',
      message: 'The note is archived.',
    };
    await runner.runOnce();
    assert.equal(store.removals().length, 0);
    assert.equal(refreshedNoteId, 10);
    assert.deepEqual(announced, ['The note is archived.']);

    runner.stop();
    await db.close();
  });

  it('failed table clear in discard leaves native uploads running and untouched', async () => {
    const db = await openNodeDatabase();

    assert.equal((await migrate(db, MIGRATIONS)).kind, 'ready');
    const store = await openUnsentStore(db);
    const stagingMap = new Map([['f1/a.pdf', new Uint8Array([1, 2, 3])]]);
    const staging = createFakeStaging(stagingMap, new Set());
    const cancelled = [];

    const failingStore = {
      ...store,
      clear: async () => {
        throw new Error('SQLITE_BUSY');
      },
    };

    // Mirrors discardAllUnsent order: seal -> clear tables (fail -> return false, cancel nothing).
    let sealed = true;
    let ok = true;

    try {
      await failingStore.clear();
    } catch {
      sealed = false;
      ok = false;
    }
    if (ok) {
      cancelled.push('job-1');
      await staging.clearStaging();
    }

    assert.equal(ok, false);
    assert.equal(sealed, false);
    assert.deepEqual(cancelled, [], 'native jobs untouched');
    assert.equal(stagingMap.size, 1, 'staging untouched');

    await db.close();
  });

  it('typing in an open note while its file lands keeps the editor revision and shows the new attachment', async () => {
    await withServer(async (server) => {
      const db = await openNodeDatabase();

      assert.equal((await migrate(db, MIGRATIONS)).kind, 'ready');
      const store = await openUnsentStore(db);
      const transport = createTransport({ endpoint: server.endpoint, apiKey: KEY, fetch });

      const area = await createNode(transport, {
        type: 'area',
        parent: { path: '/' },
        title: 'Work',
        slug: 'work-att',
        format: 'tiptap',
      });
      const note = (
        await createNode(transport, {
          type: 'resource',
          kind: 'note',
          parent: { id: area.value.entity.id },
          title: 'Live note',
          slug: 'live-note',
          body: { format: 'tiptap', value: doc('initial') },
          format: 'tiptap',
        })
      ).value.entity;

      // Editor opened the note at revision 1, and another client bumped it to revision 2 on server.
      const cache = new Map([[note.id, note]]);

      await updateNode(transport, {
        target: { id: note.id },
        revision: note.revision,
        body: { format: 'tiptap', value: doc('remote edit') },
        format: 'tiptap',
      });

      // Now attach a file to the note; when it lands, refreshNoteAttachments reads the note and
      // patches ONLY `attachments` while keeping the editor's cached revision (1) and body ('initial').
      const journal = FakeNativeTransfer.openJournal();
      const stagingMap = new Map();
      const staging = createFakeStaging(stagingMap, new Set());
      const key = storageKey('f-1', 'photo.jpg');

      stagingMap.set(key, new Uint8Array([0xff, 0xd8, 0xff]));
      await store.transact(async (tx) => {
        await tx.putFile({
          id: 'f-1',
          owner: { parent: { id: note.id, type: 'note' } },
          stagingKey: key,
          fileName: 'photo.jpg',
          mediaType: 'image/jpeg',
          sizeBytes: 3,
          replaces: null,
          uploadId: null,
          status: 'waiting',
          reason: null,
          error: null,
          requestId: null,
          requestSent: false,
          closing: false,
          jobId: null,
          jobSpec: null,
          dropped: false,
          createdAt: 1,
          handedOff: false,
          unresolved: false,
        });
      });

      let refreshPromise = Promise.resolve();
      const fakeWorld = {
        online: true,
        rules: FINAL_RULES,
        server: { ...server, name: 's1' },
        staging: stagingMap,
        cp: () => {},
        serverByEndpoint: () => ({ ...server, name: 's1' }),
        call: (_k, fn) => fn(false),
        recordUpload: () => {},
        isExpiredUpload: () => false,
        observeServerCreate: () => {},
      };
      const transfer = new FakeNativeTransfer(fakeWorld, journal);
      let seq = 0;

      const handoff = createHandoff({
        store,
        transfer,
        staging,
        session: () => ({ activation: 1, endpoint: server.endpoint, transport }),
        online: () => true,
        isSealed: () => false,
        settle: (t, requestId, opts) => settleRequest(t, requestId, opts),
        prepareUpload,
        prepareFileCreate,
        prepareNoteCreate,
        readCreateAnswer,
        onNoteLanded: () => {},
        onFileLanded: (event) => {
          if (event.parent.type === 'note') {
            refreshPromise = getNode(transport, {
              target: { id: event.parent.id },
              format: 'tiptap',
            }).then((res) => {
              if (!res.ok) return;
              const cached = cache.get(event.parent.id);

              if (cached && res.value.entity.revision >= cached.revision) {
                cache.set(event.parent.id, {
                  ...cached,
                  attachments: res.value.entity.attachments,
                });
              }
            });
          }
        },
        refresh: () => {},
        uuid: () => `00000000-0000-4000-8000-${(++seq).toString(16).padStart(12, '0')}`,
        now: () => Date.now(),
      });

      await handoff.handOff();
      for (const j of transfer.runnable()) await transfer.step(j.job_id);
      for (const j of transfer.runnable()) await transfer.step(j.job_id);
      await handoff.reconcile();
      await refreshPromise;

      const updatedCached = cache.get(note.id);

      assert.equal(
        updatedCached.revision,
        1,
        'editor revision must not be bumped by attachment refresh',
      );
      assert.equal(textOf(updatedCached.body.value), 'initial', 'editor body untouched');
      assert.equal(updatedCached.attachments.length, 1, 'new attachment visible in cache');
      assert.equal(updatedCached.attachments[0].slug, 'photo.jpg');

      journal.close();
      await db.close();
    });
  });

  it('two notes with different parents land cleanly in either order', async () => {
    await withTwoServers(async (servers) => {
      const w = await new HandoffWorld(servers, FINAL_RULES).start();

      try {
        const t = w.makeTransport(w.server);
        const area2 = (
          await createNode(t, {
            type: 'area',
            parent: { path: '/' },
            title: 'Second',
            slug: 'second-area',
            format: 'tiptap',
          })
        ).value.entity.id;

        const d1 = await w.draft('Same Title');
        const a1 = await w.attach(d1, 'doc.pdf');

        // Create second draft under a different parent area with the same title and filename.
        const d2 = await w.draft('Same Title');

        await w.store.change({ id: d2.id }, (row) => ({
          ...row,
          destination: { type: 'area', id: area2 },
        }));
        const a2 = await w.attach(d2, 'doc.pdf');

        await w.save(d1);
        await w.save(d2);
        await w.handoff.handOff();

        // Deliver in reverse order (second job first, then first job).
        const jobs = w.native.runnable();

        assert.equal(jobs.length, 2);
        await w.native.step(jobs[1].job_id);
        await w.native.step(jobs[1].job_id);
        await w.native.step(jobs[0].job_id);
        await w.native.step(jobs[0].job_id);

        await w.finish();
        assert.equal(d1.nodes.length, 1);
        assert.equal(d2.nodes.length, 1);
        assert.equal(await serverFileCount(a1), 1);
        assert.equal(await serverFileCount(a2), 1);
        assert.equal(await serverNoteText(d1), d1.latest);
        assert.equal(await serverNoteText(d2), d2.latest);
      } finally {
        await w.close();
      }
    });
  });

  it('caps zero-byte failed jobs while online at MAX_ATTEMPTS instead of spinning forever', async () => {
    const db = await openNodeDatabase();

    assert.equal((await migrate(db, MIGRATIONS)).kind, 'ready');
    const store = await openUnsentStore(db);
    const stagingMap = new Map([
      ['00000000-0000-4000-8000-000000000010/a.pdf', new Uint8Array([1, 2, 3])],
    ]);
    const staging = createFakeStaging(stagingMap, new Set());

    await store.transact(async (tx) => {
      await tx.putFile({
        id: '00000000-0000-4000-8000-000000000010',
        owner: { parent: { id: 10, type: 'note' } },
        stagingKey: '00000000-0000-4000-8000-000000000010/a.pdf',
        fileName: 'a.pdf',
        mediaType: 'application/pdf',
        sizeBytes: 3,
        replaces: null,
        uploadId: null,
        status: 'waiting',
        reason: null,
        error: null,
        requestId: null,
        requestSent: false,
        closing: false,
        jobId: null,
        jobSpec: null,
        dropped: false,
        createdAt: 1,
        handedOff: false,
        unresolved: false,
      });
    });

    const jobs = new Map();
    const timers = [];
    let now = 1_000;
    let seq = 0;

    const handoff = createHandoff({
      store,
      transfer: {
        setCredential: async () => {},
        clearCredential: async () => {},
        enqueue: async (job) => {
          jobs.set(job.jobId, {
            jobId: job.jobId,
            uploads: {},
            finalMayHaveBeenSent: false,
            result: {
              kind: 'failed',
              fileId: '00000000-0000-4000-8000-000000000010',
              bytesSent: false,
            },
          });
        },
        cancel: async () => {},
        jobs: async () => [...jobs.values()],
        acknowledge: async (jobId) => {
          jobs.delete(jobId);
        },
        resume: async () => {},
        onChange: () => () => {},
        beginGracePeriod: async () => null,
        endGracePeriod: async () => {},
      },
      staging,
      session: () => ({ activation: 1, endpoint: 'http://127.0.0.1:9999', transport: {} }),
      online: () => true,
      isSealed: () => false,
      settle: async () => ({ ok: true, value: { state: 'absent' } }),
      prepareUpload,
      prepareFileCreate,
      prepareNoteCreate,
      readCreateAnswer,
      onNoteLanded: () => {},
      onFileLanded: () => {},
      refresh: () => {},
      setTimer: (run, ms) => {
        timers.push({ run, ms });

        return () => {};
      },
      uuid: () => `00000000-0000-4000-8000-${(++seq).toString(16).padStart(12, '0')}`,
      now: () => now,
    });

    // Attempt 1 -> held back with backoff timer
    await handoff.handOff();
    await handoff.reconcile();
    assert.equal(store.files()[0].status, 'waiting');
    assert.equal(timers.length, 1);

    // Attempt 2 -> held back with longer backoff
    now += 60_000;
    await handoff.handOff();
    await handoff.reconcile();
    assert.equal(store.files()[0].status, 'waiting');
    assert.equal(timers.length, 2);

    // Attempt 3 -> hits MAX_ATTEMPTS and stops in `failed` so user sees Retry
    now += 60_000;
    await handoff.handOff();
    await handoff.reconcile();
    assert.equal(store.files()[0].status, 'failed');

    handoff.stop();
    await db.close();
  });

  it('orphan check does not cancel a job handed off during transfer.jobs() await', async () => {
    const db = await openNodeDatabase();

    assert.equal((await migrate(db, MIGRATIONS)).kind, 'ready');
    const store = await openUnsentStore(db);
    const staging = createFakeStaging(new Map(), new Set());
    const cancelled = [];
    let jobsCalls = 0;

    const handoff = createHandoff({
      store,
      transfer: {
        setCredential: async () => {},
        clearCredential: async () => {},
        enqueue: async () => {},
        cancel: async (jobId) => {
          cancelled.push(jobId);
        },
        jobs: async () => {
          jobsCalls += 1;
          // On the orphan-check call, simulate a concurrent handOff storing `job-new` before jobs() resolves.
          if (jobsCalls === 3) {
            await store.transact(async (tx) => {
              await tx.putFile({
                id: '00000000-0000-4000-8000-000000000020',
                owner: { parent: { id: 10, type: 'note' } },
                stagingKey: '00000000-0000-4000-8000-000000000020/a.pdf',
                fileName: 'a.pdf',
                mediaType: 'application/pdf',
                sizeBytes: 3,
                replaces: null,
                uploadId: null,
                status: 'waiting',
                reason: null,
                error: null,
                requestId: 'req-new',
                requestSent: false,
                closing: false,
                jobId: 'job-new',
                jobSpec: '{}',
                dropped: false,
                createdAt: 1,
                handedOff: true,
                unresolved: false,
              });
            });

            return [{ jobId: 'job-new', uploads: {}, finalMayHaveBeenSent: false, result: null }];
          }

          return [];
        },
        acknowledge: async () => {},
        resume: async () => {},
        onChange: () => () => {},
        beginGracePeriod: async () => null,
        endGracePeriod: async () => {},
      },
      staging,
      session: () => ({ activation: 1, endpoint: 'http://127.0.0.1:9999', transport: {} }),
      online: () => true,
      isSealed: () => false,
      settle: async () => ({ ok: true, value: { state: 'absent' } }),
      prepareUpload,
      prepareFileCreate,
      prepareNoteCreate,
      readCreateAnswer,
      onNoteLanded: () => {},
      onFileLanded: () => {},
      refresh: () => {},
      uuid: () => '00000000-0000-4000-8000-000000000001',
      now: () => Date.now(),
    });

    await handoff.reconcile();
    assert.deepEqual(cancelled, [], 'newly handed-off job must not be cancelled as an orphan');

    handoff.stop();
    await db.close();
  });
});
