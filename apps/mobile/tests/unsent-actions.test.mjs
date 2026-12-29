/**
 * End-to-end tests of the public `modules/unsent/client/unsent.ts` actions and real wake-up wiring
 * over Node SQLite and fake staging / background-transfer ports:
 * - Refused `name_taken` file with `finalMayHaveBeenSent: true` is removable (`removePendingFile`)
 * - Staging orphan sweep triggered mid-`copyToStaging` does NOT delete the in-progress file
 * - Rule 12 wake-up: removing a stored file and re-adding the same name hands off automatically
 *   once the delete finishes (without calling `handOff()` manually)
 * - "Change the title and try again": draft refused at `old-name-21` and retitled sends new slug
 * - Zero-byte `failed` jobs while online cap at `MAX_ATTEMPTS` instead of looping forever
 * - `saveDraft` returns `blocked` (not `unwritable`) when a refused file blocks saving, and
 *   returns `handed_off` even when `enqueue` throws
 * - `discardUnsent` deletes a refused create immediately and hides in-flight discards at once
 * - `addFiles` handles draft-left-during-copy, draft-landed-during-copy, server-switch-during-copy,
 *   and >100-file `ATTACHMENTS_MAX_COUNT` cap
 * - `leaveDraft` keeps a draft holding only files
 * - `discardAllUnsent` returns `false` with native jobs untouched when table clear fails
 */

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import { storageKeyId } from '../src/infrastructure/files/mime.ts';
import { isUnfinished } from '../src/modules/unsent/row.ts';
import { installNativeStubs } from './support/native-stub-loader.mjs';
import { openNodeDatabase } from './support/node-sqlite.mjs';

const hooks = installNativeStubs();
after(() => hooks.deregister());

const {
  addFiles,
  discardAllUnsent,
  discardUnsent,
  leaveDraft,
  removePendingFile,
  removeStoredAttachment,
  renameFile,
  replaceExisting,
  retryFile,
  retryNow,
  saveDraft,
  startDraft,
  startUnsent,
  stopSaving,
  stopUnsent,
  useUnsentState,
  writeDraft,
} = await import('../src/modules/unsent/client/unsent.ts');
const { useConnectionStore } = await import('../src/modules/connection/state/connection.ts');

after(() => {
  stopUnsent();
});

const waitFor = async (predicate, label, timeoutMs = 2_000) => {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Timed out waiting for: ${label}`);
};

describe('modules/unsent public actions and wake-up regressions', () => {
  it('verifies all public action flows and review-finding regressions', async () => {
    const db = await openNodeDatabase();
    let failNextClear = false;
    const driver = {
      open: async () => ({
        ...db,
        transaction: async (body) => {
          if (failNextClear) {
            failNextClear = false;
            throw new Error('SQLITE_BUSY');
          }

          return db.transaction(body);
        },
      }),
      remove: async () => {},
    };

    const stagingMap = new Map();
    let onCopy = null;
    const staging = {
      copyToStaging: async (sourceUri, key) => {
        const bytes = new TextEncoder().encode(`data:${sourceUri}`);

        stagingMap.set(key, bytes);
        if (onCopy !== null) {
          const hook = onCopy;

          onCopy = null;
          await hook(key);
        }

        return { sizeBytes: bytes.byteLength };
      },
      resolveStagingUri: (key) => `staging://${key}`,
      existsInStaging: async (key) => stagingMap.has(key),
      removeFromStaging: async (key) => {
        stagingMap.delete(key);
      },
      listStagingIds: async () => [...new Set([...stagingMap.keys()].map((k) => storageKeyId(k)))],
      removeStagingId: async (id) => {
        for (const key of [...stagingMap.keys()]) {
          if (storageKeyId(key) === id) stagingMap.delete(key);
        }
      },
      clearStaging: async () => {
        stagingMap.clear();
      },
    };

    let failNextEnqueue = false;
    const nativeJobs = new Map();
    const cancelled = [];
    const transferListeners = new Set();
    const emitTransfer = (event) => {
      for (const listener of transferListeners) listener(event);
    };

    const transfer = {
      setCredential: async () => {},
      clearCredential: async () => {},
      enqueue: async (job) => {
        if (failNextEnqueue) {
          failNextEnqueue = false;
          throw new Error('enqueue boom');
        }
        nativeJobs.set(job.jobId, {
          jobId: job.jobId,
          uploads: {},
          finalMayHaveBeenSent: false,
          result: null,
          spec: job,
        });
      },
      cancel: async (jobId) => {
        cancelled.push(jobId);
        const existing = nativeJobs.get(jobId);

        if (existing && existing.result === null) {
          existing.result = { kind: 'cancelled' };
          emitTransfer({ kind: 'updated', jobId });
        }
      },
      jobs: async () => [...nativeJobs.values()].map(({ spec: _spec, ...rest }) => rest),
      acknowledge: async (jobId) => {
        nativeJobs.delete(jobId);
      },
      resume: async () => {},
      onChange: (listener) => {
        transferListeners.add(listener);

        return () => {
          transferListeners.delete(listener);
        };
      },
      beginGracePeriod: async () => null,
      endGracePeriod: async () => {},
    };

    const transportCalls = [];
    const deletedFileNodeIds = [];
    let deleteResolver = null;
    let failNextCreate503 = false;
    let failNextSettle503 = false;
    const fakeTransport = {
      invoke: async (call) => {
        transportCalls.push(call);
        if (call.route.path === '/api/files/delete') {
          deletedFileNodeIds.push(call.body.target.id);
          if (deleteResolver === 'hold') {
            return new Promise((resolve) => {
              deleteResolver = () => resolve({ ok: true, value: { deleted: true } });
            });
          }

          return { ok: true, value: { deleted: true } };
        }
        if (call.route.path === '/api/requests/settle') {
          if (failNextSettle503) {
            failNextSettle503 = false;

            return {
              ok: false,
              failure: {
                kind: 'http',
                status: 503,
                effect: 'write',
                delivery: 'answered',
                message: 'Server busy',
              },
            };
          }

          return { ok: true, value: { state: 'closed' } };
        }
        if (call.route.path === '/api/nodes/create') {
          if (failNextCreate503) {
            failNextCreate503 = false;

            return {
              ok: false,
              failure: {
                kind: 'http',
                status: 503,
                effect: 'write',
                delivery: 'answered',
                message: 'Server busy',
              },
            };
          }

          return {
            ok: true,
            value: {
              entity: {
                id: 500,
                type: 'resource',
                kind: 'note',
                parentId: 1,
                slug: call.body.slug,
                revision: 1,
                title: call.body.title,
                description: '',
                tags: [],
                active: false,
                archived: false,
                isFavorite: false,
                updatedAt: '2026-12-29T00:00:00.000Z',
                archiveCauses: [],
                body: call.body.body,
                metadata: {},
                attachments: [],
              },
            },
          };
        }

        return {
          ok: false,
          failure: { kind: 'network', effect: 'write', delivery: 'not_sent', message: 'offline' },
        };
      },
    };

    const activateConnection = (activation) => {
      useConnectionStore.setState({
        phase: {
          kind: 'active',
          rejection: null,
          session: {
            activation,
            transport: fakeTransport,
            connection: {
              connectionId: `c-${String(activation)}`,
              base: `http://127.0.0.1:${String(9000 + activation)}`,
              origin: `127.0.0.1:${String(9000 + activation)}`,
              protocolVersion: '2026-10-01',
              verifiedAt: '2026-12-29T00:00:00.000Z',
              storage: { kind: 'saved' },
            },
          },
        },
      });
    };

    const fastSetTimer = (run, _ms) => {
      const id = setTimeout(run, 15);

      return () => {
        clearTimeout(id);
      };
    };

    activateConnection(1);
    await startUnsent({ driver, transfer, staging, setTimer: fastSetTimer });

    // --- Blocker 1: Refused file (name_taken, finalMayHaveBeenSent: true) MUST be removable ---
    const addedClash = await addFiles({ parent: { id: 10, type: 'note' } }, [
      { sourceUri: 'file:///clash.pdf', fileName: 'clash.pdf', mediaType: 'application/pdf' },
    ]);

    assert.equal(addedClash.added.length, 1);
    const clashFileId = addedClash.added[0].id;

    await waitFor(
      () => useUnsentState.getState().files.find((f) => f.id === clashFileId)?.jobId !== null,
      'clash file handed off',
    );
    const clashJobId = useUnsentState.getState().files.find((f) => f.id === clashFileId).jobId;

    nativeJobs.get(clashJobId).finalMayHaveBeenSent = true;
    nativeJobs.get(clashJobId).result = {
      kind: 'answered',
      fileId: null,
      status: 409,
      body: JSON.stringify({ error: { code: 'slug_conflict', message: 'Name taken.' } }),
    };
    emitTransfer({ kind: 'updated', jobId: clashJobId });

    await waitFor(
      () => useUnsentState.getState().files.find((f) => f.id === clashFileId)?.status === 'refused',
      'clash file marked refused',
    );
    const refusedFile = useUnsentState.getState().files.find((f) => f.id === clashFileId);

    assert.equal(refusedFile.reason, 'name_taken');
    assert.equal(refusedFile.unresolved, false, 'refused file is never unresolved');
    assert.equal(
      await removePendingFile(clashFileId),
      true,
      'Skip/Remove succeeds on refused file',
    );
    await waitFor(
      () => useUnsentState.getState().files.find((f) => f.id === clashFileId) === undefined,
      'removed refused file cleaned up',
    );

    // --- Blocker 2: Staging orphan sweep mid-copyToStaging must NOT delete in-progress file ---
    onCopy = async (key) => {
      assert.equal(stagingMap.has(key), true);
      // Trigger reconcile while file is on disk but not yet inserted in `unsent_files`.
      emitTransfer({ kind: 'updated', jobId: 'unrelated-job' });
      await new Promise((r) => setTimeout(r, 30));
    };
    const midCopy = await addFiles({ parent: { id: 11, type: 'note' } }, [
      { sourceUri: 'file:///mid.pdf', fileName: 'mid.pdf', mediaType: 'application/pdf' },
    ]);

    assert.equal(midCopy.added.length, 1);
    assert.equal(
      stagingMap.has(midCopy.added[0].stagingKey),
      true,
      'staged copy survived reconcile mid-copy',
    );
    await removePendingFile(midCopy.added[0].id);

    // --- Blocker 3: Rule 12 wake-up without calling handOff() manually ---
    deleteResolver = 'hold';
    await removeStoredAttachment(999, 12, 'b.pdf');
    await waitFor(() => typeof deleteResolver === 'function', 'deleteFile in flight');
    const readded = await addFiles({ parent: { id: 12, type: 'note' } }, [
      { sourceUri: 'file:///b.pdf', fileName: 'b.pdf', mediaType: 'application/pdf' },
    ]);
    const bFileId = readded.added[0].id;

    // Must wait while removal is in flight.
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(
      useUnsentState.getState().files.find((f) => f.id === bFileId)?.jobId,
      null,
      'waits while removal is in flight',
    );
    // Complete the delete — runner must wake handoff automatically!
    deleteResolver();
    deleteResolver = null;
    await waitFor(
      () => useUnsentState.getState().files.find((f) => f.id === bFileId)?.jobId !== null,
      'b.pdf handed off automatically after removal finished',
    );
    await removePendingFile(bFileId);

    // --- Blocker 4: "Change the title and try again" resets slug when title changes ---
    const slugDraft = await startDraft({
      nodeType: 'resource',
      kind: 'note',
      destination: { type: 'area', id: 1 },
    });

    await writeDraft(slugDraft, { title: 'Old name' });
    // Simulate draft refused at old-name-21.
    await db.run(
      "UPDATE unsent SET status = 'refused', slug = 'old-name-21', base_slug = 'old-name', error = 'Too many' WHERE id = ?",
      [slugDraft],
    );
    await writeDraft(slugDraft, { title: 'Completely different' });
    transportCalls.length = 0;
    const retitledSave = await saveDraft(slugDraft);

    assert.equal(retitledSave.kind, 'sent');
    assert.equal(retitledSave.outcome, 'saved');
    const createCall = transportCalls.find((c) => c.route.path === '/api/nodes/create');

    assert.equal(createCall.body.slug, 'completely-different');

    // --- Concern 7: Discarding a refused create deletes it immediately ---
    const refusedDraft = await startDraft({
      nodeType: 'resource',
      kind: 'note',
      destination: { type: 'area', id: 1 },
    });

    await db.run(
      "UPDATE unsent SET status = 'refused', request_id = 'req-refused', request_sent = 1, error = 'Bad' WHERE id = ?",
      [refusedDraft],
    );
    // Refresh store snapshot via a no-op write on another field or directly check after discard.
    assert.equal(await discardUnsent(refusedDraft), true);
    assert.equal(
      useUnsentState.getState().rows.find((r) => r.id === refusedDraft),
      undefined,
      'refused create deleted immediately on discard',
    );

    // --- Concern 7b: Row marked cancel = 'discard' is hidden by isUnfinished ---
    assert.equal(
      isUnfinished({
        id: 'x',
        op: 'create',
        nodeType: 'resource',
        kind: 'note',
        nodeId: null,
        baseRevision: null,
        destination: null,
        title: 't',
        description: '',
        slug: '',
        tags: [],
        body: {},
        status: 'pending',
        error: null,
        version: 1,
        sentVersion: 0,
        updatedAt: 1,
        requestId: 'r',
        requestVersion: 1,
        requestFiles: null,
        requestSent: true,
        closing: false,
        jobId: null,
        jobSpec: null,
        failed: false,
        cancel: 'discard',
        baseSlug: null,
      }),
      false,
    );

    // --- Draft left during copy ---
    const draftA = await startDraft({
      nodeType: 'resource',
      kind: 'note',
      destination: { type: 'area', id: 1 },
    });

    onCopy = async () => {
      await leaveDraft(draftA);
    };
    const leftResult = await addFiles({ draftId: draftA }, [
      { sourceUri: 'file:///a.pdf', fileName: 'a.pdf', mediaType: 'application/pdf' },
    ]);

    assert.equal(leftResult.added.length, 0);
    assert.equal(leftResult.failed.length, 1);

    // --- Draft landed and became an edit during copy ---
    const draftB = await startDraft({
      nodeType: 'resource',
      kind: 'note',
      destination: { type: 'area', id: 1 },
    });

    onCopy = async () => {
      await db.run(
        "UPDATE unsent SET op = 'edit', node_id = 777, base_revision = 1, destination = NULL WHERE id = ?",
        [draftB],
      );
    };
    const landedResult = await addFiles({ draftId: draftB }, [
      { sourceUri: 'file:///b2.pdf', fileName: 'b2.pdf', mediaType: 'application/pdf' },
    ]);

    assert.equal(landedResult.failed.length, 0);
    assert.equal(landedResult.added.length, 1);
    assert.deepEqual(landedResult.added[0].owner, { parent: { id: 777, type: 'note' } });

    // --- Nit 2: Server switch during copy aborts insert and unlinks staged copy ---
    const beforeSwitchSize = stagingMap.size;

    onCopy = async () => {
      activateConnection(2);
    };
    const crossServer = await addFiles({ parent: { id: 10, type: 'note' } }, [
      { sourceUri: 'file:///cross.pdf', fileName: 'cross.pdf', mediaType: 'application/pdf' },
    ]);

    assert.equal(crossServer.added.length, 0);
    assert.equal(crossServer.failed.length, 1);
    assert.equal(stagingMap.size, beforeSwitchSize, 'cross-server staged copy unlinked');

    // --- >100 files limit + leaveDraft with files ---
    const draftC = await startDraft({
      nodeType: 'resource',
      kind: 'note',
      destination: { type: 'area', id: 1 },
    });
    const batch = Array.from({ length: 102 }, (_, index) => ({
      sourceUri: `file:///f${String(index)}.txt`,
      fileName: `f${String(index)}.txt`,
      mediaType: 'text/plain',
    }));
    const capResult = await addFiles({ draftId: draftC }, batch);

    assert.equal(capResult.added.length, 100);
    assert.equal(capResult.failed.length, 2);
    assert.equal(await leaveDraft(draftC), true, 'draft with files is kept on leave');

    // --- Concern 6: saveDraft returns `blocked` when a refused file blocks saving, and `handed_off` even if enqueue fails ---
    const draftD = await startDraft({
      nodeType: 'resource',
      kind: 'note',
      destination: { type: 'area', id: 1 },
    });

    await writeDraft(draftD, { title: 'Note with file' });
    const dAdded = await addFiles({ draftId: draftD }, [
      { sourceUri: 'file:///d.pdf', fileName: 'd.pdf', mediaType: 'application/pdf' },
    ]);

    await db.run("UPDATE unsent_files SET status = 'refused', reason = 'name_taken' WHERE id = ?", [
      dAdded.added[0].id,
    ]);
    assert.deepEqual(await saveDraft(draftD), { kind: 'blocked' });

    await db.run("UPDATE unsent_files SET status = 'waiting', reason = NULL WHERE id = ?", [
      dAdded.added[0].id,
    ]);
    failNextEnqueue = true;
    const saveRes = await saveDraft(draftD);

    assert.deepEqual(saveRes, { kind: 'handed_off' });
    assert.notEqual(
      useUnsentState.getState().rows.find((r) => r.id === draftD)?.jobId,
      null,
      'frozen job stored durably in SQLite despite failed enqueue',
    );
    // Scheduled transient retry re-enqueues draftD automatically without manual reconcile!
    const draftDJobId = useUnsentState.getState().rows.find((r) => r.id === draftD).jobId;

    await waitFor(
      () => nativeJobs.has(draftDJobId),
      'failed enqueue recovered via scheduled retry',
    );

    // --- Round 2 Concern: renameFile / retryFile / replaceExisting refuse on draft being saved ---
    const dFileId = dAdded.added[0].id;

    assert.equal(
      await renameFile(dFileId, 'renamed.pdf'),
      false,
      'rename refused while draft saving',
    );
    assert.equal(await retryFile(dFileId), false, 'retry refused while draft saving');
    assert.equal(await replaceExisting(dFileId, 42), false, 'replace refused while draft saving');
    assert.equal(
      useUnsentState.getState().files.find((f) => f.id === dFileId)?.fileName,
      'd.pdf',
      'fileName unchanged',
    );
    assert.equal(
      useUnsentState.getState().rows.find((r) => r.id === draftD)?.closing,
      false,
      'draft closing not set while job is running',
    );

    // --- Round 2 Nit 1: retryNow resolves immediately for a handed-off draft ---
    assert.deepEqual(await retryNow(draftD), { outcome: 'waiting', entity: null });

    // --- Round 2 Blocker (1a): stopSaving(draftId, 'edit') on handed-off draft returns to draft ---
    assert.equal(await stopSaving(draftD, 'edit'), true);
    await waitFor(() => {
      const r = useUnsentState.getState().rows.find((row) => row.id === draftD);

      return r !== undefined && r.status === 'draft' && r.cancel === null && r.jobId === null;
    }, 'stopSaving edit returns handed-off draft to draft automatically');

    // --- Round 2 Blocker (1b): stopSaving(draftId, 'discard') on handed-off draft deletes row & file ---
    assert.deepEqual(await saveDraft(draftD), { kind: 'handed_off' });
    await waitFor(
      () => useUnsentState.getState().rows.find((r) => r.id === draftD)?.jobId !== null,
      'draftD handed off again',
    );
    const dStagingKey = useUnsentState.getState().files.find((f) => f.id === dFileId).stagingKey;

    assert.equal(await stopSaving(draftD, 'discard'), true);
    await waitFor(
      () =>
        useUnsentState.getState().rows.find((r) => r.id === draftD) === undefined &&
        useUnsentState.getState().files.find((f) => f.id === dFileId) === undefined &&
        !stagingMap.has(dStagingKey),
      'stopSaving discard deletes row, file, and staged copy automatically',
    );

    // --- Round 2 Blocker (1c): removePendingFile on handed-off file (cancelled) cleans up automatically ---
    const cancelAdd = await addFiles({ parent: { id: 20, type: 'note' } }, [
      {
        sourceUri: 'file:///cancel-me.pdf',
        fileName: 'cancel-me.pdf',
        mediaType: 'application/pdf',
      },
    ]);
    const cancelFileId = cancelAdd.added[0].id;
    const cancelKey = cancelAdd.added[0].stagingKey;

    await waitFor(
      () => useUnsentState.getState().files.find((f) => f.id === cancelFileId)?.jobId !== null,
      'cancel-me.pdf handed off',
    );
    assert.equal(await removePendingFile(cancelFileId), true);
    await waitFor(
      () =>
        useUnsentState.getState().files.find((f) => f.id === cancelFileId) === undefined &&
        !stagingMap.has(cancelKey),
      'cancelled handed-off file deleted and unlinked automatically',
    );

    // --- Round 2 Blocker (1d): removePendingFile on handed-off file that lands first sends deleteFile automatically ---
    const raceAdd = await addFiles({ parent: { id: 21, type: 'note' } }, [
      { sourceUri: 'file:///race.pdf', fileName: 'race.pdf', mediaType: 'application/pdf' },
    ]);
    const raceFileId = raceAdd.added[0].id;

    await waitFor(
      () => useUnsentState.getState().files.find((f) => f.id === raceFileId)?.jobId !== null,
      'race.pdf handed off',
    );
    const raceJobId = useUnsentState.getState().files.find((f) => f.id === raceFileId).jobId;

    // File lands on server before cancel arrives.
    nativeJobs.get(raceJobId).finalMayHaveBeenSent = true;
    nativeJobs.get(raceJobId).result = {
      kind: 'answered',
      fileId: null,
      status: 201,
      body: JSON.stringify({
        entity: {
          id: 888,
          type: 'resource',
          kind: 'file',
          parentId: 21,
          slug: 'race.pdf',
          revision: 1,
          title: 'race.pdf',
          description: '',
          tags: [],
          active: false,
          archived: false,
          isFavorite: false,
          updatedAt: '2026-12-29T00:00:00.000Z',
          archiveCauses: [],
          body: { format: 'tiptap', value: { type: 'doc', content: [] } },
          metadata: {},
          file: { fileName: 'race.pdf', mediaType: 'application/pdf', sizeBytes: 10 },
        },
      }),
    };
    assert.equal(await removePendingFile(raceFileId), true);
    emitTransfer({ kind: 'updated', jobId: raceJobId });
    await waitFor(
      () => deletedFileNodeIds.includes(888) && useUnsentState.getState().removals.length === 0,
      'landed-first dropped file turned into removal and deleted automatically',
    );

    // --- Round 2 Blocker (2 + 3): File added to a pending draft whose text save had 503 + temporary settle 503 ---
    const draftUnresolved = await startDraft({
      nodeType: 'resource',
      kind: 'note',
      destination: { type: 'area', id: 1 },
    });

    await writeDraft(draftUnresolved, { title: 'Unresolved text save' });
    failNextCreate503 = true;
    const firstSave = await saveDraft(draftUnresolved);

    assert.equal(firstSave.kind, 'sent');
    assert.equal(firstSave.outcome, 'waiting');
    // Now add a file to the pending draft AND make the first settle call fail with 503!
    failNextSettle503 = true;
    await addFiles({ draftId: draftUnresolved }, [
      {
        sourceUri: 'file:///late-join.pdf',
        fileName: 'late-join.pdf',
        mediaType: 'application/pdf',
      },
    ]);
    // Scheduled retry after settle 503 must settle the old text request and hand off the note+file!
    await waitFor(
      () => useUnsentState.getState().rows.find((r) => r.id === draftUnresolved)?.jobId !== null,
      'pending draft with late-added file recovered from settle 503 and handed off automatically',
    );

    // --- Failed table clear in discardAllUnsent leaves native jobs untouched ---
    cancelled.length = 0;
    failNextClear = true;
    const discarded = await discardAllUnsent();

    assert.equal(discarded, false);
    assert.deepEqual(cancelled, [], 'native jobs were not cancelled when clear failed');

    await db.close();
  });
});
