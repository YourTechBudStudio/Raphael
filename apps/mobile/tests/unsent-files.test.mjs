/**
 * What the screens need from pending files, through the public actions and the real wake-up wiring:
 * replacing one that has not been sent, who holds a refused name, and what stays on screen between a
 * row going and its parent being read again.
 */

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import { storageKeyId } from '../src/infrastructure/files/mime.ts';
import { installNativeStubs } from './support/native-stub-loader.mjs';
import { openNodeDatabase } from './support/node-sqlite.mjs';

const hooks = installNativeStubs();
after(() => hooks.deregister());

const {
  addFiles,
  discardAllUnsent,
  removePendingFile,
  removeStoredAttachment,
  renameFile,
  resumeUnsent,
  startUnsent,
  stopUnsent,
  useUnsentState,
} = await import('../src/modules/unsent/client/unsent.ts');
const { beginParentRead, useSettledState } = await import('../src/modules/unsent/state/settled.ts');
const { useConnectionStore } = await import('../src/modules/connection/state/connection.ts');

const waitFor = async (predicate, label) => {
  const deadline = Date.now() + 2_000;

  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((done) => setTimeout(done, 5));
  }
  throw new Error(`Timed out waiting for: ${label}`);
};

const NOTE = { parent: { id: 10, type: 'note' } };
const pdf = (fileName, over = {}) => ({
  sourceUri: `file:///${fileName}`,
  fileName,
  mediaType: 'application/pdf',
  ...over,
});

const files = () => useUnsentState.getState().files;
const fileOf = (id) => files().find((file) => file.id === id);

describe('files the server does not have yet', () => {
  const staged = new Map();
  const jobs = new Map();
  /** The create request each job was handed over with. */
  const requests = new Map();
  const listeners = new Set();
  let failCopy = false;
  let holdCancel = false;
  let deleteAnswer = { ok: true, value: { deleted: true } };
  let db;

  const finish = (jobId, result, sent = true) => {
    jobs.set(jobId, { ...jobs.get(jobId), finalMayHaveBeenSent: sent, result });
    for (const listener of listeners) listener({ kind: 'updated', jobId });
  };
  const answer = (jobId, status, body) => {
    finish(jobId, { kind: 'answered', fileId: null, status, body: JSON.stringify(body) });
  };
  const land = (jobId, id, fileName) => {
    answer(jobId, 201, {
      entity: {
        id,
        type: 'resource',
        kind: 'file',
        parentId: 10,
        slug: fileName.replace('.', '-'),
        revision: 1,
        title: fileName,
        description: '',
        tags: [],
        active: false,
        archived: false,
        isFavorite: false,
        updatedAt: '2026-12-29T00:00:00.000Z',
        archiveCauses: [],
        body: { format: 'tiptap', value: { type: 'doc', content: [] } },
        metadata: {},
        file: { fileName, mediaType: 'application/pdf', sizeBytes: 10 },
      },
    });
  };
  const handedOff = async (id) => {
    await waitFor(() => typeof fileOf(id)?.jobId === 'string', `${id} handed off`);

    return fileOf(id).jobId;
  };

  before(async () => {
    db = await openNodeDatabase();
    useConnectionStore.setState({
      phase: {
        kind: 'active',
        rejection: null,
        session: {
          activation: 1,
          transport: {
            invoke: async (call) =>
              call.route.path === '/api/files/delete'
                ? deleteAnswer
                : { ok: true, value: { state: 'closed' } },
          },
          connection: { connectionId: 'c', base: 'http://127.0.0.1:9', origin: '127.0.0.1:9' },
        },
      },
    });
    await startUnsent({
      driver: { open: async () => db, remove: async () => {} },
      staging: {
        copyToStaging: async (uri, key) => {
          if (failCopy) throw new Error('disk full');
          staged.set(key, uri);

          return { sizeBytes: 10 };
        },
        resolveStagingUri: (key) => `staging://${key}`,
        existsInStaging: async (key) => staged.has(key),
        removeFromStaging: async (key) => {
          staged.delete(key);
        },
        listStagingIds: async () => [...staged.keys()].map((key) => storageKeyId(key)),
        removeStagingId: async () => {},
        clearStaging: async () => {
          staged.clear();
        },
      },
      transfer: {
        setCredential: async () => {},
        clearCredential: async () => {},
        enqueue: async (job) => {
          requests.set(job.jobId, JSON.parse(job.final.body));
          jobs.set(job.jobId, {
            jobId: job.jobId,
            uploads: {},
            finalMayHaveBeenSent: false,
            result: null,
          });
        },
        cancel: async (jobId) => {
          if (!holdCancel && jobs.get(jobId)?.result === null) {
            finish(jobId, { kind: 'cancelled' }, false);
          }
        },
        jobs: async () => [...jobs.values()],
        acknowledge: async (jobId) => {
          jobs.delete(jobId);
        },
        resume: async () => {},
        onChange: (listener) => {
          listeners.add(listener);

          return () => listeners.delete(listener);
        },
        beginGracePeriod: async () => null,
        endGracePeriod: async () => {},
      },
      setTimer: (run) => {
        const id = setTimeout(run, 10);

        return () => clearTimeout(id);
      },
    });
  });

  after(async () => {
    stopUnsent();
    await db.close();
  });

  beforeEach(async () => {
    failCopy = false;
    holdCancel = false;
    deleteAnswer = { ok: true, value: { deleted: true } };
    await discardAllUnsent();
    resumeUnsent();
    jobs.clear();
    requests.clear();
  });

  it('sends the replacement by itself once the old file is settled, with no removal to wake it', async () => {
    const [old] = (await addFiles(NOTE, [pdf('plan.pdf', { replaces: 77 })])).added;

    await handedOff(old.id);
    const { added, failed } = await addFiles(NOTE, [pdf('plan.pdf', { replacesPending: old.id })]);

    assert.deepEqual(failed, []);
    assert.equal(added[0].replaces, 77, 'it takes over what the old one was replacing');
    await handedOff(added[0].id);
    assert.equal(fileOf(old.id), undefined);
    assert.equal(useUnsentState.getState().removals.length, 0);
  });

  it('holds the replacement while the old file’s fate is unknown', async () => {
    const [old] = (await addFiles(NOTE, [pdf('plan.pdf')])).added;
    const oldJob = await handedOff(old.id);

    holdCancel = true;
    const [fresh] = (await addFiles(NOTE, [pdf('plan.pdf', { replacesPending: old.id })])).added;

    await new Promise((done) => setTimeout(done, 60));
    assert.equal(fileOf(fresh.id).jobId, null, 'not sent into the old file’s name');
    land(oldJob, 501, 'plan.pdf');
    await handedOff(fresh.id);
    assert.equal(useUnsentState.getState().removals.length, 0, 'the old file was removed first');
  });

  it('keeps the old file when the new one cannot be copied', async () => {
    const [old] = (await addFiles(NOTE, [pdf('plan.pdf')])).added;

    failCopy = true;
    const { added, failed } = await addFiles(NOTE, [pdf('plan.pdf', { replacesPending: old.id })]);

    assert.equal(added.length, 0);
    assert.equal(failed[0].holderChanged, false);
    assert.equal(fileOf(old.id).dropped, false);
  });

  it('adds nothing when the file to replace was sent meanwhile, and says to ask again', async () => {
    const [old] = (await addFiles(NOTE, [pdf('plan.pdf')])).added;

    land(await handedOff(old.id), 502, 'plan.pdf');
    await waitFor(() => fileOf(old.id) === undefined, 'old file landed');
    const { added, failed } = await addFiles(NOTE, [pdf('plan.pdf', { replacesPending: old.id })]);

    assert.equal(added.length, 0);
    assert.equal(failed[0].holderChanged, true);
    assert.equal(files().length, 0);
  });

  it('keeps who holds a refused name, and forgets it once the file has another', async () => {
    const [file] = (await addFiles(NOTE, [pdf('plan.pdf')])).added;

    answer(await handedOff(file.id), 409, {
      error: {
        code: 'slug_conflict',
        message: 'Taken.',
        details: { blocking: { id: 33, type: 'resource', kind: 'file' } },
      },
    });
    await waitFor(() => fileOf(file.id)?.status === 'refused', 'refused');
    assert.deepEqual(fileOf(file.id).clashHolder, { id: 33, kind: 'file' });
    await renameFile(file.id, 'plan-2.pdf');
    assert.equal(fileOf(file.id).clashHolder, null);
  });

  it('deletes nothing for Keep both, even after an earlier Replace', async () => {
    const [file] = (await addFiles(NOTE, [pdf('plan.pdf', { replaces: 20 })])).added;

    assert.equal(requests.get(await handedOff(file.id)).replaces, 20);
    // Meanwhile 20 took another name, and 33 has this one.
    answer(await handedOff(file.id), 409, {
      error: {
        code: 'slug_conflict',
        message: 'Taken.',
        details: { blocking: { id: 33, type: 'resource', kind: 'file' } },
      },
    });
    await waitFor(() => fileOf(file.id)?.status === 'refused', 'refused');
    await renameFile(file.id, 'plan-2.pdf');
    assert.equal(fileOf(file.id).replaces, null, 'so the list shows 20 again');
    const again = requests.get(await handedOff(file.id));

    assert.equal(fileOf(file.id).fileName, 'plan-2.pdf');
    assert.equal('replaces' in again, false, 'so the server deletes nothing');
  });

  it('always shows the file, as pending or as landed, while its row goes', async () => {
    const [file] = (await addFiles(NOTE, [pdf('plan.pdf')])).added;
    const jobId = await handedOff(file.id);
    const gaps = [];
    const stop = useUnsentState.subscribe((state) => {
      const pending = state.files.some((entry) => entry.id === file.id);
      const landed = useSettledState.getState().landed.some((entry) => entry.fileId === file.id);

      if (!pending && !landed) gaps.push('gone');
    });

    land(jobId, 503, 'plan.pdf');
    await waitFor(() => fileOf(file.id) === undefined, 'landed');
    stop();
    assert.deepEqual(gaps, []);
    assert.equal(useSettledState.getState().rowKeys[503], file.id);
  });

  it('forgets a landing only after a read of that parent which started later', async () => {
    const early = beginParentRead(10);
    const [file] = (await addFiles(NOTE, [pdf('plan.pdf')])).added;

    land(await handedOff(file.id), 504, 'plan.pdf');
    await waitFor(() => fileOf(file.id) === undefined, 'landed');
    const landed = () => useSettledState.getState().landed.length;

    early();
    assert.equal(landed(), 1, 'a read from before cannot show it');
    beginParentRead(11)();
    assert.equal(landed(), 1, 'another parent’s read says nothing');
    beginParentRead(10)();
    assert.equal(landed(), 0);
    assert.equal(useSettledState.getState().rowKeys[504], file.id, 'its key stays');
  });

  it('keeps a removed file away after its removal is done, and brings back a refused one', async () => {
    await removeStoredAttachment(601, 10, 'a-pdf');
    await waitFor(() => useUnsentState.getState().removals.length === 0, 'removed');
    assert.deepEqual(
      useSettledState.getState().removed.map((entry) => entry.nodeId),
      [601],
    );

    deleteAnswer = {
      ok: false,
      failure: {
        kind: 'http',
        status: 409,
        code: 'node_archived',
        effect: 'write',
        delivery: 'answered',
        message: 'Archived.',
      },
    };
    await removeStoredAttachment(602, 10, 'b-pdf');
    await waitFor(() => useUnsentState.getState().removals.length === 0, 'refused');
    assert.ok(!useSettledState.getState().removed.some((entry) => entry.nodeId === 602));
  });

  it('forgets everything it held about the old server', async () => {
    const [file] = (await addFiles(NOTE, [pdf('plan.pdf')])).added;

    land(await handedOff(file.id), 505, 'plan.pdf');
    await waitFor(() => fileOf(file.id) === undefined, 'landed');
    await discardAllUnsent();
    assert.deepEqual(useSettledState.getState(), { landed: [], removed: [], rowKeys: {} });
  });

  it('sends a re-added file once the dropped one with its name is gone', async () => {
    const [old] = (await addFiles(NOTE, [pdf('plan.pdf')])).added;

    await handedOff(old.id);
    await removePendingFile(old.id);
    const [again] = (await addFiles(NOTE, [pdf('plan.pdf')])).added;

    await handedOff(again.id);
  });
});
