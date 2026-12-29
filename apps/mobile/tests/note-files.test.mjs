/**
 * Files in notes as a person meets them: the composer, the editor and Unfinished, whole, over the real
 * outbox with a pretend uploader and server.
 */

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import { installDom } from './support/browser-dom.mjs';
import { installNativeStubs } from './support/native-stub-loader.mjs';
import { openNodeDatabase } from './support/node-sqlite.mjs';

const hooks = installNativeStubs();
const dom = installDom();
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement, Fragment } = await import('react');
const { createRoot } = await import('react-dom/client');
const { QueryClientProvider } = await import('@tanstack/react-query');
const { answerEditors, mountedEditors } = await import('./support/live-editor.mjs');
const { resetWebViews } = await import('./support/stubs/react-native-webview.mjs');
const { setPickedPhotos } = await import('expo-image-picker');
const { navigations, resetNavigations } = await import('expo-router');
const { setAppState } = await import('react-native');
const { SNAPSHOT_TIMEOUT_MS } = await import('../src/modules/editor/index.ts');
const { EDITOR_DOCUMENT_STAMP } = await import('../src/modules/editor/generated/document.ts');
const { CaptureScreen } = await import('../src/modules/capture/components/CaptureScreen.tsx');
const { EditScreen } = await import('../src/modules/capture/components/EditScreen.tsx');
const { RequestHost } = await import('../src/modules/capture/components/RequestHost.tsx');
const { UnfinishedScreen } = await import('../src/modules/capture/components/UnfinishedScreen.tsx');
const { fileSlug } = await import('../src/modules/files/index.ts');
const unsent = await import('../src/modules/unsent/client/unsent.ts');
const { useNotice } = await import('../src/modules/unsent/index.ts');
const { useConnectionStore } = await import('../src/modules/connection/state/connection.ts');
const { queryClient } = await import('../src/infrastructure/query/query-client.ts');

queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 0, staleTime: 0 } });

const BODY = { type: 'doc', content: [{ type: 'paragraph' }] };
const NOTE = { parent: { id: 10, type: 'note' } };

const node = (id, over = {}) => ({
  id,
  type: 'resource',
  kind: 'note',
  parentId: 3,
  slug: `n-${id}`,
  revision: 1,
  title: `Note ${id}`,
  description: '',
  tags: [],
  active: false,
  archived: false,
  isFavorite: false,
  updatedAt: '2026-12-29T00:00:00.000Z',
  archiveCauses: [],
  body: { format: 'tiptap', value: BODY },
  metadata: {},
  ...over,
});
/** Home stays mounted under the editor, and reads the same notice. */
const HomeNotice = () =>
  createElement('div', { 'data-testid': 'home-notice' }, useNotice().message);
const fileNode = (id, fileName, over = {}) => {
  const {
    body: _body,
    archiveCauses: _causes,
    metadata: _metadata,
    ...summary
  } = node(id, {
    kind: 'file',
    parentId: 10,
    title: fileName,
    slug: fileSlug(fileName),
    file: { fileName, mediaType: 'application/pdf', sizeBytes: 2048 },
    ...over,
  });

  return summary;
};

let screen = null;
const settle = async (ms = 0) => {
  for (let turn = 0; turn < 4; turn += 1) {
    await act(async () => {
      answerEditors(EDITOR_DOCUMENT_STAMP, BODY);
      await new Promise((done) => setTimeout(done, ms));
    });
  }
};
const until = async (predicate, label) => {
  for (let turn = 0; turn < 150; turn += 1) {
    if (predicate()) return;
    await settle(2);
  }
  throw new Error(`Timed out waiting for: ${label}\n${screen?.text() ?? ''}`);
};

const mount = (element) => {
  const host = dom.window.document.createElement('div');
  dom.window.document.body.append(host);
  const root = createRoot(host);

  act(() => {
    root.render(createElement(QueryClientProvider, { client: queryClient }, element));
  });
  screen = {
    host,
    text: () => host.textContent ?? '',
    at: (id) => host.querySelector(`[data-testid="${id}"]`),
    labelled: (label) =>
      [...host.querySelectorAll('[aria-label]')].find(
        (entry) => entry.getAttribute('aria-label') === label,
      ) ?? null,
    press: async (what) => {
      const control = screen.at(what) ?? screen.labelled(what);

      assert.ok(control !== null, `nothing to press called ${what}: ${screen.text()}`);
      await act(async () => {
        control.click();
      });
      await settle();
    },
    unmount: () => {
      act(() => root.unmount());
      host.remove();
      screen = null;
    },
  };

  return screen;
};

describe('files in notes', () => {
  const jobs = new Map();
  const listeners = new Set();
  /** Answers by path. */
  let server = {};
  let holdCancel = false;
  let db;

  const files = () => unsent.useUnsentState.getState().files;
  const rowOf = (id) => unsent.useUnsentState.getState().rows.find((row) => row.id === id);
  const finish = async (jobId, status, body) => {
    jobs.set(jobId, {
      ...jobs.get(jobId),
      finalMayHaveBeenSent: true,
      result: { kind: 'answered', fileId: null, status, body: JSON.stringify(body) },
    });
    await act(async () => {
      for (const listener of listeners) listener({ kind: 'updated', jobId });
    });
    await settle();
  };
  const refuseName = (jobId, holder) =>
    finish(jobId, 409, {
      error: {
        code: 'slug_conflict',
        message: 'That name is taken.',
        details: holder === undefined ? {} : { blocking: holder },
      },
    });
  const pdf = (fileName) => ({
    sourceUri: `file:///${fileName}`,
    fileName,
    mediaType: 'application/pdf',
  });
  const photo = (fileName) => ({
    uri: `file:///${fileName}`,
    fileName,
    mimeType: 'image/jpeg',
    fileSize: 10,
  });
  const pickPhotos = async (...names) => {
    setPickedPhotos(names.map(photo));
    await screen.press('Photos');
  };
  const addTo = async (owner, ...names) => {
    let result;

    await act(async () => {
      result = await unsent.addFiles(owner, names.map(pdf));
    });
    await settle();

    return result.added;
  };
  const archive = () => {
    const get = server['/api/nodes/get'];

    server['/api/nodes/get'] = (call) => {
      const answer = get(call);

      return {
        ok: true,
        value: {
          entity: {
            ...answer.value.entity,
            archived: true,
            archiveCauses: [
              {
                origin: { id: 10, type: 'resource', title: 'Note 10' },
                owner: 'user',
                reason: 'direct',
              },
            ],
          },
        },
      };
    };
  };
  const handedOff = async (id) => {
    await until(() => files().find((entry) => entry.id === id)?.jobId != null, 'hand-over');

    return files().find((entry) => entry.id === id).jobId;
  };
  const draftWith = async (patch) => {
    const id = await unsent.startDraft({ nodeType: 'resource', kind: 'note', destination: null });

    await unsent.writeDraft(id, { destination: { type: 'area', id: 3 }, ...patch });

    return id;
  };
  const rowKeys = () =>
    [...screen.host.querySelectorAll('[data-testid^="file-row-"]')].map((entry) =>
      entry.getAttribute('data-testid'),
    );

  before(async () => {
    db = await openNodeDatabase();
    useConnectionStore.setState({
      phase: {
        kind: 'active',
        rejection: null,
        session: {
          activation: 1,
          transport: {
            invoke: async (call) => {
              const answer = server[call.route.path];

              return answer === undefined
                ? { ok: false, failure: { kind: 'network', message: 'offline' } }
                : answer(call);
            },
          },
          connection: { connectionId: 'c', base: 'http://127.0.0.1:9', origin: '127.0.0.1:9' },
        },
      },
    });
    await unsent.startUnsent({
      driver: { open: async () => db, remove: async () => {} },
      staging: {
        copyToStaging: async () => ({ sizeBytes: 10 }),
        resolveStagingUri: (key) => `staging://${key}`,
        existsInStaging: async () => true,
        removeFromStaging: async () => {},
        listStagingIds: async () => [],
        removeStagingId: async () => {},
        clearStaging: async () => {},
      },
      transfer: {
        setCredential: async () => {},
        clearCredential: async () => {},
        enqueue: async (job) => {
          jobs.set(job.jobId, {
            jobId: job.jobId,
            uploads: {},
            finalMayHaveBeenSent: false,
            result: null,
          });
        },
        cancel: async (jobId) => {
          const job = jobs.get(jobId);

          if (holdCancel || job === undefined || job.result !== null) return;
          jobs.set(jobId, { ...job, result: { kind: 'cancelled' } });
          for (const listener of listeners) listener({ kind: 'updated', jobId });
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
    unsent.stopUnsent();
    queryClient.clear();
    await new Promise((done) => setTimeout(done, 20));
    await db.close();
    dom.teardown();
    hooks.deregister();
  });

  let stored = [];

  beforeEach(async () => {
    screen?.unmount();
    holdCancel = false;
    stored = [];
    server = {
      '/api/requests/settle': () => ({ ok: true, value: { state: 'closed' } }),
      '/api/nodes/get': ({ body: input }) => ({
        ok: true,
        value: {
          entity:
            input.target.id === 10
              ? node(10, { attachments: stored })
              : node(input.target.id, { archived: true, title: 'plan.pdf' }),
        },
      }),
    };
    await unsent.discardAllUnsent();
    unsent.resumeUnsent();
    jobs.clear();
    queryClient.clear();
    resetWebViews();
    resetNavigations();
  });

  const back = () => navigations.filter((entry) => entry.method !== 'push').length;

  describe('a new note', () => {
    it('attaches from the photo library, once the sheet that asked is gone', async () => {
      const id = await draftWith({ title: 'Flat' });

      mount(createElement(CaptureScreen, { draftId: id }));
      await settle();
      assert.ok(screen.labelled('Attach file') !== null, 'with no files the chip attaches one');
      await screen.press('files-chip');
      await pickPhotos('a.jpg', 'a.jpg');
      await until(() => files().length === 2, 'both attached');

      assert.deepEqual(
        files().map((file) => file.fileName),
        ['a.jpg', 'a-2.jpg'],
        'the same name twice in one go is not a question',
      );
      assert.equal(screen.labelled('2 files').textContent, '2');
      assert.equal(screen.at('capture-status').textContent, 'Draft · on this phone');
    });

    it('closes on the hand-over when it has files, exactly once, and stays to be stopped', async () => {
      const id = await draftWith({ title: 'Flat' });

      await addTo({ draftId: id }, 'a.pdf', 'b.pdf');
      mount(createElement(CaptureScreen, { draftId: id }));
      await settle();
      await screen.press('capture-action');
      await until(() => back() > 0, 'closed');
      await settle(5);
      assert.equal(back(), 1);
      assert.equal(rowOf(id).status, 'pending', 'the server has not answered');
      screen.unmount();

      // Opened again from Unfinished: nothing can change, and the way out is to stop.
      holdCancel = true;
      mount(createElement(CaptureScreen, { draftId: id }));
      await settle();
      assert.equal(screen.at('capture-status').textContent, 'Uploading 1 of 2…');
      assert.equal(screen.labelled('Note title').readOnly, true);
      assert.equal(screen.at('capture-close').getAttribute('aria-disabled'), null);
      await screen.press('files-chip');
      for (const control of [
        screen.at('capture-eyebrow'),
        screen.at('capture-details'),
        screen.labelled('Remove a.pdf'),
      ]) {
        assert.equal(control.disabled, true);
        assert.equal(control.getAttribute('aria-description'), 'Stop saving this note first');
      }
      await screen.press('capture-action');
      assert.equal(screen.at('capture-status').textContent, 'Stopping…');
      assert.equal(screen.labelled('Note title').readOnly, true, 'still locked while it stops');

      holdCancel = false;
      const [job] = jobs.values();

      jobs.set(job.jobId, { ...job, result: { kind: 'cancelled' } });
      await act(async () => {
        for (const listener of listeners) listener({ kind: 'updated', jobId: job.jobId });
      });
      await until(() => rowOf(id)?.status === 'draft', 'a draft again');
      await settle();
      assert.equal(screen.labelled('Note title').readOnly, false);
      assert.equal(screen.at('capture-action').textContent, 'Save');
      assert.equal(back(), 1, 'stopping does not close it');
    });

    it('waits for the server without files, as before', async () => {
      const id = await draftWith({ title: 'Flat' });
      let answer;

      server['/api/nodes/create'] = () =>
        new Promise((done) => {
          answer = done;
        });
      mount(createElement(CaptureScreen, { draftId: id }));
      await settle();
      await screen.press('capture-action');
      await until(() => answer !== undefined, 'the create to be sent');
      assert.equal(back(), 0);
      assert.equal(screen.at('capture-status').textContent, 'Saving…');
      answer({ ok: true, value: { entity: node(40, { title: 'Flat', slug: 'flat' }) } });
      await until(() => back() > 0, 'closed on the answer');
      assert.equal(back(), 1);
    });

    it('keeps a note that has a file and no words, and still asks for words to save', async () => {
      const id = await draftWith({});

      await addTo({ draftId: id }, 'a.pdf');
      mount(createElement(CaptureScreen, { draftId: id }));
      await settle();
      assert.equal(screen.at('capture-action').disabled, true);
      await screen.press('capture-close');
      await until(() => back() === 1, 'closed');
      assert.ok(rowOf(id) !== undefined);
      assert.equal(files().length, 1);
    });
  });

  describe('a saved note', () => {
    it('opens no editor when an unanswered save cannot be settled', async () => {
      const id = await draftWith({ title: 'Flat' });

      await addTo({ draftId: id }, 'a.pdf');
      await act(() => unsent.saveDraft(id));
      server['/api/requests/settle'] = undefined;
      mount(createElement(EditScreen, { id: 10 }));
      await until(() => screen.text().includes('This could not be opened'), 'unavailable');
      assert.equal(mountedEditors().length, 0);
    });

    it('keeps one row, under one key, from uploading to stored', async () => {
      stored = [fileNode(20, 'old.pdf')];
      mount(createElement(EditScreen, { id: 10 }));
      await until(() => screen.at('files-chip') !== null, 'the note');
      await screen.press('files-chip');
      const [file] = await addTo(NOTE, 'plan.pdf');
      const job = await handedOff(file.id);
      const keysBefore = rowKeys();

      assert.equal(keysBefore.length, 2);
      assert.equal(
        screen.at('edit-status').textContent,
        'Saved',
        'files never change the text’s line',
      );
      assert.equal(screen.at('edit-archive').disabled, true, 'archive waits for the files');

      const seen = [];
      const observer = new dom.window.MutationObserver(() => {
        seen.push(rowKeys().join());
      });

      observer.observe(screen.host, { childList: true, subtree: true });
      stored = [...stored, fileNode(21, 'plan.pdf')];
      const landed = fileNode(21, 'plan.pdf');

      await finish(job, 201, {
        entity: {
          ...landed,
          archiveCauses: [],
          metadata: {},
          body: { format: 'tiptap', value: BODY },
        },
      });
      await until(() => files().length === 0, 'landed');
      await settle(5);
      observer.disconnect();
      assert.deepEqual(rowKeys(), keysBefore);
      assert.ok(
        seen.every((keys) => keys === keysBefore.join()),
        `never missing or there twice: ${seen.join(' | ')}`,
      );
      assert.equal(screen.at('edit-archive').disabled, false);
    });

    it('hides a removed file at once and says so, and brings it back if the server refuses', async () => {
      stored = [fileNode(20, 'old.pdf')];
      let answer;

      server['/api/files/delete'] = () =>
        new Promise((done) => {
          answer = done;
        });
      mount(
        createElement(
          Fragment,
          null,
          createElement(EditScreen, { id: 10 }),
          createElement(HomeNotice),
        ),
      );
      await until(() => screen.at('files-chip') !== null, 'the note');
      await screen.press('files-chip');
      await screen.press('Remove old.pdf');
      assert.deepEqual(rowKeys(), []);
      assert.ok(screen.text().includes('Removed old.pdf.'));
      await until(() => answer !== undefined, 'the removal to be sent');
      answer({
        ok: false,
        failure: {
          kind: 'http',
          status: 409,
          code: 'node_archived',
          message: 'This note is archived.',
        },
      });
      await until(() => rowKeys().length === 1, 'it to come back');
      assert.ok(
        screen.at('files-sheet').textContent.includes('This note is archived.'),
        'said in the sheet, not behind it',
      );
      assert.equal(screen.at('home-notice').textContent, '', 'and not again on Home');
    });

    it('can be restored while a file waits, which is what lets the file go', async () => {
      const [file] = await addTo(NOTE, 'plan.pdf');

      await finish(await handedOff(file.id), 409, {
        error: { code: 'node_archived', message: 'This note is archived.', details: {} },
      });
      archive();
      mount(createElement(EditScreen, { id: 10 }));
      await until(() => screen.at('files-chip') !== null, 'the note');
      assert.equal(files().length, 1);
      assert.equal(screen.at('edit-archive').disabled, false);
    });

    it('cannot be archived while a file waits', async () => {
      const [file] = await addTo(NOTE, 'plan.pdf');

      await handedOff(file.id);
      mount(createElement(EditScreen, { id: 10 }));
      await until(() => screen.at('files-chip') !== null, 'the note');
      assert.equal(screen.at('edit-archive').disabled, true);
    });

    it('lists and opens files in an archived note, and nothing else', async () => {
      stored = [fileNode(20, 'old.pdf', { archived: true })];
      archive();
      mount(createElement(EditScreen, { id: 10 }));
      await until(() => screen.at('files-chip') !== null, 'the note');
      await screen.press('files-chip');
      assert.ok(screen.labelled('old.pdf, 2.0 KB') ?? screen.labelled('old.pdf, 2 KB'));
      assert.equal(screen.labelled('Remove old.pdf'), null);
      assert.equal(screen.labelled('Attach file'), null);
    });

    it('turns the chip into a warning with the number that failed', async () => {
      stored = [fileNode(20, 'old.pdf')];
      mount(createElement(EditScreen, { id: 10 }));
      await until(() => screen.at('files-chip') !== null, 'the note');
      const [file] = await addTo(NOTE, 'plan.pdf');

      await refuseName(await handedOff(file.id), { id: 99, type: 'resource', kind: 'file' });
      await until(() => screen.labelled('2 files, 1 not uploaded') !== null, 'the warning');
      assert.equal(screen.at('files-chip').textContent, '1');
      assert.equal(screen.at('edit-status').textContent, 'Saved');
    });

    it('asks about a name already in the note, and leaves the file out when that is closed', async () => {
      stored = [fileNode(20, 'a.jpg')];
      mount(createElement(EditScreen, { id: 10 }));
      await until(() => screen.at('files-chip') !== null, 'the note');
      await screen.press('files-chip');
      await screen.press('files-attach');
      await pickPhotos('a.jpg', 'b.jpg');
      await until(() => screen.at('name-taken-sheet') !== null, 'the question');
      assert.deepEqual(
        files().map((file) => file.fileName),
        ['b.jpg'],
        'a free name does not wait for the answer',
      );
      assert.ok(screen.text().includes('Adds a-2.jpg'));
      const [, close] = screen.at('name-taken-sheet').querySelectorAll('[aria-label="Close"]');

      await act(async () => close.click());
      await settle();
      assert.equal(screen.at('name-taken-sheet'), null);
      assert.equal(files().length, 1);
    });

    it('replaces the stored file, which goes from the list at once', async () => {
      stored = [fileNode(20, 'a.jpg')];
      mount(createElement(EditScreen, { id: 10 }));
      await until(() => screen.at('files-chip') !== null, 'the note');
      await screen.press('files-chip');
      await screen.press('files-attach');
      await pickPhotos('a.jpg');
      await until(() => screen.at('name-taken-sheet') !== null, 'the question');
      await screen.press('name-taken-0-replace');
      assert.ok(screen.text().includes('The old file is deleted for good.'));
      await screen.press('name-taken-done');
      await until(() => files().length === 1, 'attached');
      assert.equal(files()[0].replaces, 20);
      assert.equal(screen.labelled('1 file').textContent, '1');
    });
  });

  describe('coming back from another app’s screen', () => {
    /** Time passes with the editor's page paused, as Android has it behind a file picker. */
    const paused = () =>
      act(async () => {
        await new Promise((done) => setTimeout(done, SNAPSHOT_TIMEOUT_MS + 50));
      });
    const NOT_KEPT = 'Couldn’t save on this phone';

    it('does not say the writing was lost because the paused editor could not answer', async () => {
      mount(createElement(EditScreen, { id: 10 }));
      await until(() => screen.at('files-chip') !== null, 'the note');
      await act(async () => setAppState('background'));
      await paused();
      await act(async () => setAppState('active'));
      await settle();
      assert.ok(!screen.text().includes(NOT_KEPT), screen.text());
    });

    it('says so when the editor still does not answer once it is back', async () => {
      mount(createElement(EditScreen, { id: 10 }));
      await until(() => screen.at('files-chip') !== null, 'the note');
      await act(async () => setAppState('background'));
      await paused();
      await act(async () => setAppState('active'));
      await paused();
      assert.ok(screen.text().includes(NOT_KEPT));
    });
  });

  describe('Unfinished', () => {
    it('shows a refused file with where it is, and settles its name there', async () => {
      const [file] = await addTo(NOTE, 'plan.pdf');

      await refuseName(await handedOff(file.id), { id: 99, type: 'resource', kind: 'file' });
      mount(
        createElement(Fragment, null, createElement(UnfinishedScreen), createElement(RequestHost)),
      );
      await until(() => screen.text().includes('Note 10'), 'the note’s name');
      assert.ok(screen.text().includes('Name taken'));
      assert.equal(screen.labelled('Try plan.pdf again'), null, 'trying again cannot help');

      await screen.press(`unfinished-file-${file.id}`);
      await until(() => screen.text().includes('The old file is in the archive.'), 'the holder');
      await screen.press('name-taken-0-replace');
      await screen.press('name-taken-done');
      await until(() => files()[0].replaces === 99, 'replaced');
      await settle();
      assert.equal(screen.at('name-taken-sheet'), null);
      assert.ok(screen.text().includes('All caught up!'));
    });
  });
});
