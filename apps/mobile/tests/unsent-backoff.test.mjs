/**
 * Call-counting regression tests through the real public actions in `client/unsent.ts`:
 * 1. Settling stuck on `503` for a draft with a file follows the backoff schedule (5s, 15s, 60s)
 *    with zero ping-pong looping between timer fires.
 * 2. During a zero-byte hold on a draft, there are zero repeated `transfer.jobs()` passes until
 *    the hold timer fires.
 * 3. Per-item retry isolation: when item A's settle fails (`503`) and item B's settle succeeds,
 *    A's retry timer stays active and retries A without any other event.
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
  renameFile,
  saveDraft,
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

const flush = async (ticks = 6) => {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('public action backoff and per-item retry isolation (call-counting)', () => {
  it('follows backoff without looping on settle 503, stays idle during zero-byte hold, and isolates per-item retries', async () => {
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
    let jobsCallCount = 0;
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
      jobs: async () => {
        jobsCallCount += 1;

        return [...nativeJobs.values()];
      },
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

    const scheduledTimers = [];
    const setTimer = (run, ms) => {
      const entry = { run, ms, cancelled: false, fired: false };

      scheduledTimers.push(entry);

      return () => {
        entry.cancelled = true;
      };
    };

    const activeTimers = () => scheduledTimers.filter((t) => !t.cancelled && !t.fired);

    const settleCalls = [];
    const failingSettleIds = new Set();
    let failCreate503 = false;

    const fakeTransport = {
      invoke: async (call) => {
        if (call.route.path === '/api/nodes/create' && failCreate503) {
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
        if (call.route.path === '/api/requests/settle') {
          const reqId = call.body.requestId;

          settleCalls.push(reqId);
          if (failingSettleIds.has(reqId)) {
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

        return {
          ok: false,
          failure: { kind: 'network', effect: 'write', delivery: 'not_sent', message: 'unused' },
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

    await startUnsent({ driver, transfer, staging, setTimer });
    await flush();

    // === 1. Settling stuck on 503 for a draft with a file follows 5s -> 15s -> 60s backoff ===
    const draft1 = await startDraft({
      nodeType: 'resource',
      kind: 'note',
      destination: { type: 'area', id: 1 },
    });

    await writeDraft(draft1, { title: 'Unresolved draft' });
    failCreate503 = true;
    const saved1 = await saveDraft(draft1);

    assert.equal(saved1.kind, 'sent');
    assert.equal(saved1.outcome, 'waiting');
    const draft1ReqId = useUnsentState.getState().rows.find((r) => r.id === draft1).requestId;

    failingSettleIds.add(draft1ReqId);
    settleCalls.length = 0;
    scheduledTimers.length = 0;

    // Add a file to the pending draft -> wakes handoff, attempts settle ONCE, gets 503, schedules 5s timer.
    await addFiles({ draftId: draft1 }, [
      { sourceUri: 'file:///a.pdf', fileName: 'a.pdf', mediaType: 'application/pdf' },
    ]);
    await flush();
    assert.equal(settleCalls.length, 1, 'exactly 1 settle attempt, no ping-pong loop');
    assert.equal(activeTimers().length, 1);
    assert.equal(activeTimers()[0].ms, 5_000);

    // Fire 5s timer -> exactly 1 more settle attempt, schedules 15s timer.
    const t1 = activeTimers()[0];

    t1.fired = true;
    t1.run();
    await flush();
    assert.equal(settleCalls.length, 2, 'exactly 2 settle attempts after 5s timer');
    assert.equal(activeTimers().length, 1);
    assert.equal(activeTimers()[0].ms, 15_000);

    // Fire 15s timer -> exactly 1 more settle attempt, schedules 60s timer.
    const t2 = activeTimers()[0];

    t2.fired = true;
    t2.run();
    await flush();
    assert.equal(settleCalls.length, 3, 'exactly 3 settle attempts after 15s timer');
    assert.equal(activeTimers().length, 1);
    assert.equal(activeTimers()[0].ms, 60_000);

    // Let settle succeed so draft1 hands off and clears cleanly.
    failingSettleIds.delete(draft1ReqId);
    const t3 = activeTimers()[0];

    t3.fired = true;
    t3.run();
    await flush();
    const draft1JobId = useUnsentState.getState().rows.find((r) => r.id === draft1).jobId;

    assert.notEqual(draft1JobId, null, 'draft1 handed off once settle succeeded');

    // === 2. During a zero-byte hold on a draft, there are zero repeated passes ===
    scheduledTimers.length = 0;
    nativeJobs.get(draft1JobId).result = { kind: 'failed', fileId: null, bytesSent: false };
    emitTransfer({ kind: 'updated', jobId: draft1JobId });
    await flush();

    assert.equal(useUnsentState.getState().rows.find((r) => r.id === draft1).jobId, null);
    assert.equal(activeTimers().length, 1, 'zero-byte hold timer scheduled');
    assert.equal(activeTimers()[0].ms, 5_000);

    // Wait 50ms during the hold and verify zero extra `transfer.jobs()` calls happen!
    const jobsBeforeIdle = jobsCallCount;

    await flush(5);
    assert.equal(jobsCallCount, jobsBeforeIdle, 'no repeated passes during zero-byte hold');

    // Cancel draft1's hold timer and remove draft1 from active tests.
    activeTimers()[0].cancelled = true;
    await db.run('DELETE FROM unsent_files WHERE draft_id = ?', [draft1]);
    await db.run('DELETE FROM unsent WHERE id = ?', [draft1]);

    // === 3. Per-item isolation: item A's settle fails (503), item B's settle succeeds -> A still retries ===
    scheduledTimers.length = 0;
    settleCalls.length = 0;

    const addA = await addFiles({ parent: { id: 30, type: 'note' } }, [
      { sourceUri: 'file:///itemA.pdf', fileName: 'itemA.pdf', mediaType: 'application/pdf' },
    ]);
    const addB = await addFiles({ parent: { id: 31, type: 'note' } }, [
      { sourceUri: 'file:///itemB.pdf', fileName: 'itemB.pdf', mediaType: 'application/pdf' },
    ]);
    const idA = addA.added[0].id;
    const idB = addB.added[0].id;

    await flush();
    const jobA = useUnsentState.getState().files.find((f) => f.id === idA).jobId;
    const jobB = useUnsentState.getState().files.find((f) => f.id === idB).jobId;
    const reqA = useUnsentState.getState().files.find((f) => f.id === idA).requestId;

    // Mark both refused (slug_conflict, finalMayHaveBeenSent = true) so renaming triggers settle.
    for (const jId of [jobA, jobB]) {
      nativeJobs.get(jId).finalMayHaveBeenSent = true;
      nativeJobs.get(jId).result = {
        kind: 'answered',
        fileId: null,
        status: 409,
        body: JSON.stringify({ error: { code: 'slug_conflict', message: 'Taken.' } }),
      };
      emitTransfer({ kind: 'updated', jobId: jId });
    }
    await flush();

    // Make A's settle fail with 503, then rename A -> schedules A's retry timer.
    failingSettleIds.add(reqA);
    assert.equal(await renameFile(idA, 'itemA-2.pdf'), true);
    await flush();
    assert.equal(activeTimers().length, 1, 'A has its own retry timer');
    const timerA = activeTimers()[0];

    // Now rename B -> B's settle succeeds and hands B off. A's timer MUST NOT be cancelled!
    assert.equal(await renameFile(idB, 'itemB-2.pdf'), true);
    await flush();
    assert.equal(timerA.cancelled, false, 'B succeeding must not cancel A retry timer');
    assert.notEqual(
      useUnsentState.getState().files.find((f) => f.id === idB).jobId,
      null,
      'B handed off',
    );
    assert.equal(
      useUnsentState.getState().files.find((f) => f.id === idA).jobId,
      null,
      'A still waiting for its timer',
    );

    // Allow A's settle to succeed and fire ONLY A's timer (no other event).
    failingSettleIds.delete(reqA);
    timerA.fired = true;
    timerA.run();
    await flush();
    assert.notEqual(
      useUnsentState.getState().files.find((f) => f.id === idA).jobId,
      null,
      'A retried and handed off from its own timer',
    );

    await db.close();
  });
});
