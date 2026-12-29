/**
 * Public-action tests verifying that when settling discovers a note already landed, any follow-up
 * pending edit and any queued removal of a dropped file are sent automatically by the runner
 * (with no manual passes or extra transfer events):
 * 1. Lost final reply -> user types more and removes a file -> saves -> settle answers `landed`
 *    -> both the follow-up `update` edit and the `delete` file removal are sent.
 * 2. `settleBeforeOpen()` discovers a landed note with newer text -> the follow-up `update` edit
 *    is sent.
 */

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import { storageKeyId } from '../src/infrastructure/files/mime.ts';
import { installNativeStubs } from './support/native-stub-loader.mjs';
import { openNodeDatabase } from './support/node-sqlite.mjs';

const hooks = installNativeStubs();
after(() => hooks.deregister());

const {
  addFiles,
  removePendingFile,
  saveDraft,
  settleBeforeOpen,
  startDraft,
  startUnsent,
  stopUnsent,
  useUnsentState,
  writeDraft,
} = await import('../src/modules/unsent/client/unsent.ts');
const { useConnectionStore } = await import('../src/modules/connection/state/connection.ts');

after(() => {
  stopUnsent();
});

const doc = (text) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const flush = async (ticks = 12) => {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('settle-landed runner wake-ups through public actions', () => {
  it('sends follow-up edits and dropped-file removals after saveDraft and settleBeforeOpen discover a landed note', async () => {
    const db = await openNodeDatabase();
    const driver = { open: async () => db, remove: async () => {} };

    const stagingMap = new Map();
    const staging = {
      copyToStaging: async (sourceUri, key) => {
        const bytes = new TextEncoder().encode(`data:${sourceUri}`);

        stagingMap.set(key, bytes);

        return { sizeBytes: bytes.byteLength };
      },
      resolveStagingUri: (key) => `staging://${key}`,
      existsInStaging: async (key) => stagingMap.has(key),
      removeFromStaging: async (key) => {
        stagingMap.delete(key);
      },
      listStagingIds: async () => [...new Set([...stagingMap.keys()].map((k) => storageKeyId(k)))],
      removeStagingId: async () => {},
      clearStaging: async () => {
        stagingMap.clear();
      },
    };

    const nativeJobs = new Map();
    const transferListeners = new Set();
    const emitTransfer = (event) => {
      for (const listener of transferListeners) listener(event);
    };

    const transfer = {
      setCredential: async () => {},
      clearCredential: async () => {},
      enqueue: async (job) => {
        nativeJobs.set(job.jobId, {
          jobId: job.jobId,
          uploads: {},
          finalMayHaveBeenSent: false,
          result: null,
        });
      },
      cancel: async () => {},
      jobs: async () => [...nativeJobs.values()],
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

    const landedSettleReceipts = new Map();
    const updateCalls = [];
    const deleteCalls = [];

    const fakeTransport = {
      invoke: async (call) => {
        if (call.route.path === '/api/nodes/update') {
          updateCalls.push(call.body);

          return {
            ok: true,
            value: {
              entity: {
                id: call.body.target.id,
                type: 'resource',
                kind: 'note',
                parentId: 1,
                slug: 'landed-note',
                title: call.body.title ?? 'Landed',
                description: call.body.description ?? '',
                tags: call.body.tags ?? [],
                active: false,
                body: call.body.body?.value ?? doc(''),
                revision: 2,
                createdAt: '2026-12-29T00:00:00.000Z',
                updatedAt: '2026-12-29T00:00:01.000Z',
                archivedAt: null,
                attachments: [],
              },
            },
          };
        }
        if (call.route.path === '/api/files/delete') {
          deleteCalls.push(call.body);

          return { ok: true, value: { deleted: true } };
        }
        if (call.route.path === '/api/requests/settle') {
          const reqId = call.body.requestId;

          if (landedSettleReceipts.has(reqId)) {
            return {
              ok: true,
              value: { state: 'landed', receipt: landedSettleReceipts.get(reqId) },
            };
          }

          return { ok: true, value: { state: 'closed' } };
        }

        return {
          ok: false,
          failure: {
            kind: 'network',
            effect: 'write',
            delivery: 'not_sent',
            message: `unexpected route: ${call.route.path}`,
          },
        };
      },
    };

    useConnectionStore.setState({
      phase: {
        kind: 'active',
        rejection: null,
        session: {
          activation: 1,
          transport: fakeTransport,
          connection: {
            connectionId: 'c-1',
            base: 'http://127.0.0.1:9999',
            origin: '127.0.0.1:9999',
            protocolVersion: '2026-10-01',
            verifiedAt: '2026-12-29T00:00:00.000Z',
            storage: { kind: 'saved' },
          },
        },
      },
    });

    await startUnsent({ driver, transfer, staging });
    await flush();

    // 1. Lost final reply -> type more + remove a file -> save -> settle answers landed.
    // Both the follow-up edit AND the file deletion must be sent automatically with no manual pass.
    const draft1 = await startDraft({
      nodeType: 'resource',
      kind: 'note',
      destination: { type: 'area', id: 1 },
    });

    await writeDraft(draft1, { title: 'Lost reply note', body: doc('Initial body') });
    const add1 = await addFiles({ draftId: draft1 }, [
      { sourceUri: 'file:///keep.pdf', fileName: 'keep.pdf', mediaType: 'application/pdf' },
      { sourceUri: 'file:///drop.pdf', fileName: 'drop.pdf', mediaType: 'application/pdf' },
    ]);

    assert.equal(add1.added.length, 2);
    assert.equal((await saveDraft(draft1)).kind, 'handed_off');
    await flush();

    const row1 = useUnsentState.getState().rows.find((r) => r.id === draft1);
    const job1 = row1.jobId;
    const req1 = row1.requestId;

    assert.notEqual(job1, null);

    // Simulate lost final reply -> row becomes failed with requestSent: true.
    nativeJobs.get(job1).finalMayHaveBeenSent = true;
    nativeJobs.get(job1).result = { kind: 'failed', fileId: null, bytesSent: true };
    emitTransfer({ kind: 'updated', jobId: job1 });
    await flush();

    assert.equal(useUnsentState.getState().rows.find((r) => r.id === draft1).failed, true);

    // User types more text and removes the second file, then saves again.
    await writeDraft(draft1, { body: doc('Initial body + newer text') });
    assert.equal(await removePendingFile(add1.added[1].id), true);

    landedSettleReceipts.set(req1, {
      id: 401,
      nodeType: 'resource',
      slug: 'lost-reply-note',
      revision: 1,
      attachments: [
        { id: 402, slug: 'keep-pdf' },
        { id: 403, slug: 'drop-pdf' },
      ],
    });

    assert.equal((await saveDraft(draft1)).kind, 'handed_off');
    await flush();

    assert.equal(updateCalls.length, 1, 'follow-up edit sent automatically');
    assert.equal(updateCalls[0].target.id, 401);
    assert.deepEqual(updateCalls[0].body.value, doc('Initial body + newer text'));
    assert.equal(deleteCalls.length, 1, 'dropped file removal sent automatically');
    assert.equal(deleteCalls[0].target.id, 403);
    assert.equal(
      useUnsentState.getState().rows.find((r) => r.id === draft1),
      undefined,
    );
    assert.equal(useUnsentState.getState().removals.length, 0);

    // 2. settleBeforeOpen finds a landed note with newer text -> follow-up edit is sent.
    updateCalls.length = 0;

    const draft2 = await startDraft({
      nodeType: 'resource',
      kind: 'note',
      destination: { type: 'area', id: 1 },
    });

    await writeDraft(draft2, { title: 'Before open note', body: doc('V1') });
    await addFiles({ draftId: draft2 }, [
      { sourceUri: 'file:///one.pdf', fileName: 'one.pdf', mediaType: 'application/pdf' },
    ]);
    assert.equal((await saveDraft(draft2)).kind, 'handed_off');
    await flush();

    const row2 = useUnsentState.getState().rows.find((r) => r.id === draft2);
    const job2 = row2.jobId;
    const req2 = row2.requestId;

    nativeJobs.get(job2).finalMayHaveBeenSent = true;
    nativeJobs.get(job2).result = { kind: 'failed', fileId: null, bytesSent: true };
    emitTransfer({ kind: 'updated', jobId: job2 });
    await flush();

    await writeDraft(draft2, { body: doc('V2 typed before open') });
    landedSettleReceipts.set(req2, {
      id: 501,
      nodeType: 'resource',
      slug: 'before-open-note',
      revision: 1,
      attachments: [{ id: 502, slug: 'one-pdf' }],
    });

    assert.equal(await settleBeforeOpen(), true);
    await flush();

    assert.equal(updateCalls.length, 1, 'follow-up edit after settleBeforeOpen sent automatically');
    assert.equal(updateCalls[0].target.id, 501);
    assert.deepEqual(updateCalls[0].body.value, doc('V2 typed before open'));
    assert.equal(
      useUnsentState.getState().rows.find((r) => r.id === draft2),
      undefined,
    );

    await db.close();
  });
});
