/**
 * Home and an area with their notes and files, over a real server and a real outbox: paging, opening,
 * selecting, moving and archiving several, the create button, and adding files.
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
const { createTransport } = await import('@raphael/client');
const { upload } = await import('@raphael/client/files');
const nodes = await import('@raphael/client/nodes');
const { Effect, Exit, Scope } = await import('effect');
const { ApiCredential, serve, silentLogger } = await import('@raphael/backend');
const { cleanupDirectories, KEY, temporaryDir } = await import('./support/cross-client.mjs');
const { setPickedPhotos } = await import('expo-image-picker');
const { navigations, resetNavigations, setPathname } = await import('expo-router');
const { Alert, pressSystemBack } = await import('react-native');
const { HomeScreen } = await import('../src/modules/home/index.ts');
const { AreaScreen } = await import('../src/modules/collections/index.ts');
const { CreateDock } = await import('../src/modules/capture/components/CreateDock.tsx');
const { RequestHost } = await import('../src/modules/capture/components/RequestHost.tsx');
const { useSheetsStore } = await import('../src/modules/navigation/index.ts');
const unsent = await import('../src/modules/unsent/client/unsent.ts');
const { useConnectionStore } = await import('../src/modules/connection/state/connection.ts');
const { nodeKey } = await import('../src/infrastructure/query/keys.ts');
const { queryClient } = await import('../src/infrastructure/query/query-client.ts');

queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 0, staleTime: 0 } });

const scope = Effect.runSync(Scope.make());
let transport;
let db;
/** What the app sent, by path. `intercept` may answer one instead of the server. */
let calls = [];
let intercept = () => undefined;
let missing = new Set();
let screen = null;

const value = (result) => {
  assert.ok(result.ok, result.failure?.message);

  return result.value;
};
let named = 0;
const area = async (title) => {
  named += 1;

  return value(
    await nodes.create(transport, {
      type: 'area',
      parent: { path: '/' },
      title,
      slug: `area-${String(named)}`,
    }),
  ).entity;
};
const note = async (parent, title, attach = []) =>
  value(
    await nodes.create(transport, {
      type: 'resource',
      kind: 'note',
      parent: { id: parent.id },
      title,
      slug: title.toLowerCase().replaceAll(' ', '-'),
      body: { format: 'tiptap', value: { type: 'doc', content: [{ type: 'paragraph' }] } },
      ...(attach.length === 0 ? {} : { attach }),
    }),
  ).entity;
const uploaded = async (fileName) => {
  const bytes = new TextEncoder().encode(fileName);

  return value(
    await upload(transport, {
      fileName,
      mediaType: 'application/pdf',
      sizeBytes: bytes.length,
      body: new Blob([bytes]).stream(),
    }),
  ).upload.id;
};
const file = async (parent, fileName) =>
  value(
    await nodes.create(transport, {
      type: 'resource',
      kind: 'file',
      parent: { id: parent.id },
      upload: await uploaded(fileName),
    }),
  ).entity;
const read = (id) => nodes.get(transport, { target: { id } });

const settle = async (ms = 0) => {
  for (let turn = 0; turn < 3; turn += 1) {
    await act(async () => {
      await new Promise((done) => setTimeout(done, ms));
    });
  }
};
const until = async (predicate, label) => {
  for (let turn = 0; turn < 200; turn += 1) {
    if (predicate()) return;
    await settle(3);
  }
  throw new Error(`Timed out waiting for: ${label}\n${screen?.text() ?? ''}`);
};

const open = async (element) => {
  const host = dom.window.document.createElement('div');
  dom.window.document.body.append(host);
  const root = createRoot(host);

  act(() => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(
          Fragment,
          null,
          element,
          createElement(CreateDock),
          createElement(RequestHost),
        ),
      ),
    );
  });
  const find = (what) =>
    host.querySelector(`[data-testid="${what}"]`) ??
    [...host.querySelectorAll('[aria-label]')].find(
      (entry) => entry.getAttribute('aria-label') === what,
    ) ??
    null;
  const fire = async (what, event) => {
    const control = find(what);

    assert.ok(control !== null, `nothing called ${what}: ${host.textContent}`);
    await act(async () => {
      if (event === 'click') control.click();
      else control.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true }));
    });
    await settle();
  };

  screen = {
    host,
    find,
    text: () => host.textContent ?? '',
    press: (what) => fire(what, 'click'),
    hold: (what) => fire(what, 'contextmenu'),
    unmount: () => {
      act(() => root.unmount());
      host.remove();
      screen = null;
    },
  };
  await settle();

  return screen;
};
const openHome = async (...waitFor) => {
  setPathname('/');
  await open(createElement(HomeScreen));
  await until(() => waitFor.every((entry) => screen.find(entry) !== null), 'Home’s cards');
};
const openArea = async (id, ...waitFor) => {
  setPathname(`/area/${String(id)}`);
  await open(createElement(AreaScreen, { areaId: id }));
  await until(() => waitFor.every((entry) => screen.find(entry) !== null), 'the area’s cards');
};
const fileCard = (entity) => `file-card-${String(entity.id)}`;
const noteCard = (entity) => `note-card-${String(entity.id)}`;
const sent = (path) => calls.filter((call) => call.path === path);
const files = () => unsent.useUnsentState.getState().files;
const count = () => screen.find('select-count')?.textContent ?? null;

before(async () => {
  const dir = await temporaryDir('pages-');
  const running = await Effect.runPromise(
    Scope.extend(
      serve({
        options: {
          server: { host: '127.0.0.1', port: 0 },
          database: { databasePath: `${dir}/raphael.sqlite` },
          storage: { backend: 'disk' },
        },
        credential: ApiCredential.fromKey(KEY),
        release: '0.0.0-test',
        logger: silentLogger,
      }),
      scope,
    ),
  );
  const endpoint = `http://${running.host}:${String(running.port)}`;

  transport = createTransport({ endpoint, apiKey: KEY, fetch });
  useConnectionStore.setState({
    phase: {
      kind: 'active',
      rejection: null,
      session: {
        activation: 1,
        transport: {
          ...transport,
          invoke: async (call) => {
            calls.push({ path: call.route.path, body: call.body });

            return (await intercept(call)) ?? transport.invoke(call);
          },
        },
        connection: { connectionId: 'c', base: endpoint, origin: endpoint },
      },
    },
  });
  db = await openNodeDatabase();
  await unsent.startUnsent({
    driver: { open: async () => db, remove: async () => {} },
    staging: {
      copyToStaging: async (uri) => {
        if (missing.has(uri)) throw new Error('gone');

        return { sizeBytes: 10 };
      },
      resolveStagingUri: (key) => `staging://${key}`,
      existsInStaging: async () => true,
      removeFromStaging: async () => {},
      listStagingIds: async () => [],
      removeStagingId: async () => {},
      clearStaging: async () => {},
    },
    // Takes every job and reports nothing, so files stay on their way.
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
  });
});

after(async () => {
  screen?.unmount();
  unsent.stopUnsent();
  queryClient.clear();
  await new Promise((done) => setTimeout(done, 20));
  await db.close();
  await Effect.runPromise(Scope.close(scope, Exit.void));
  await cleanupDirectories();
  dom.teardown();
  hooks.deregister();
});

beforeEach(async () => {
  screen?.unmount();
  await unsent.discardAllUnsent();
  unsent.resumeUnsent();
  queryClient.clear();
  resetNavigations();
  act(() => useSheetsStore.setState({ open: null, selecting: false }));
  Alert.calls.length = 0;
  calls = [];
  intercept = () => undefined;
  missing = new Set();
});

describe('the pages', () => {
  it('Home’s first page is full with attachments in between, and shows none of them', async () => {
    const place = await area('Crowded');

    for (let index = 0; index < 51; index += 1) await note(place, `Crowded ${String(index)}`);
    const holder = await note(place, 'Holder', [
      await uploaded('attached.pdf'),
      await uploaded('two.pdf'),
    ]);
    const alone = await file(place, 'alone.pdf');

    await openHome(fileCard(alone), noteCard(holder));
    const cards = screen.host.querySelectorAll(
      '[data-testid^="note-card-"], [data-testid^="file-card-"]',
    );

    assert.equal(cards.length, 50);
    assert.ok(!screen.text().includes('attached.pdf'));
    assert.ok(screen.find(noteCard(holder)).getAttribute('aria-label').includes('2 files'));
  });

  it('an area shows its own, and a note opens in the editor', async () => {
    const place = await area('Own');
    const [plan, pdf] = [await note(place, 'Plan'), await file(place, 'own.pdf')];

    await openArea(place.id, noteCard(plan), fileCard(pdf));
    await screen.press(noteCard(plan));
    assert.deepEqual(navigations.at(-1).target, {
      pathname: '/edit/[id]',
      params: { id: String(plan.id) },
    });
  });
});

describe('selecting', () => {
  it('starts by holding, then taps choose instead of opening, and ends with the last one', async () => {
    const place = await area('Select');
    const [plan, pdf] = [await note(place, 'Select plan'), await file(place, 'select.pdf')];

    await openArea(place.id, noteCard(plan), fileCard(pdf));
    await screen.hold(noteCard(plan));
    assert.equal(count(), '1 selected');
    assert.equal(
      useSheetsStore.getState().selecting,
      true,
      'the create button gets out of the way',
    );
    await screen.press(fileCard(pdf));
    assert.equal(count(), '2 selected');
    assert.equal(screen.find(fileCard(pdf)).getAttribute('aria-selected'), 'true');
    assert.deepEqual(navigations, []);

    await screen.press(noteCard(plan));
    await screen.press(fileCard(pdf));
    assert.equal(count(), null);
    assert.equal(useSheetsStore.getState().selecting, false);
  });

  it('is offered to a screen reader by name, and Android’s back ends it', async () => {
    const place = await area('Spoken');
    const plan = await note(place, 'Spoken plan');

    await openArea(place.id, noteCard(plan));
    const card = screen.find(noteCard(plan));

    assert.equal(card.dataset.actions, 'select');
    await act(async () => card.runAccessibilityAction({ nativeEvent: { actionName: 'select' } }));
    assert.equal(count(), '1 selected');
    act(() => assert.equal(pressSystemBack(), true));
    assert.equal(count(), null);
    assert.equal(pressSystemBack(), false, 'the next one leaves the page');
  });

  it('leaves out a file that is still on its way', async () => {
    const place = await area('Waiting');
    const plan = await note(place, 'Waiting plan');

    await unsent.addFiles({ parent: { id: place.id, type: 'area' } }, [
      { sourceUri: 'file:///w.pdf', fileName: 'w.pdf', mediaType: 'application/pdf' },
    ]);
    const waiting = `pending-file-${files()[0].id}`;

    await openArea(place.id, noteCard(plan), waiting);
    await screen.hold(waiting);
    assert.equal(count(), null);
    await screen.hold(noteCard(plan));
    await screen.press(waiting);
    assert.equal(count(), '1 selected');
  });

  describe('a note this phone still has something to send for', () => {
    /** Holds what `path` is sent until it is let go. */
    const holdBack = (path) => {
      const waiting = [];

      intercept = (call) =>
        call.route.path === path ? new Promise((done) => waiting.push(done)) : undefined;

      return () => {
        intercept = () => undefined;
        for (const done of waiting) done(undefined);
      };
    };
    const dimmed = (entity) =>
      screen.find(noteCard(entity)).parentElement.dataset.opacity === '0.4';
    const kinds = {
      writing: async (entity) => {
        const release = holdBack('/api/nodes/update');

        queryClient.setQueryDefaults(nodeKey(1, entity.id), { gcTime: Infinity });
        queryClient.setQueryData(
          nodeKey(1, entity.id),
          value(await nodes.get(transport, { target: { id: entity.id }, format: 'tiptap' })).entity,
        );
        assert.equal(await unsent.writeEdit(entity.id, { title: 'Written offline' }), true);

        return release;
      },
      'a file on its way': async (entity) => {
        await unsent.addFiles({ parent: { id: entity.id, type: 'note' } }, [
          { sourceUri: 'file:///n.pdf', fileName: 'n.pdf', mediaType: 'application/pdf' },
        ]);

        return () => unsent.removePendingFile(files()[0].id);
      },
      'a file being removed': async (entity) => {
        const release = holdBack('/api/files/delete');
        const attached = value(await nodes.list(transport, { scopes: [{ id: entity.id }] }))
          .items[0];

        await unsent.removeStoredAttachment(attached.id, entity.id, attached.slug);

        return release;
      },
    };

    for (const [what, start] of Object.entries(kinds)) {
      it(`cannot be chosen, and leaves what was chosen, until it has gone: ${what}`, async () => {
        const place = await area('Unsent');
        const other = await note(place, 'Other');
        const plan = await note(place, 'Busy plan', [await uploaded('attached.pdf')]);
        const card = () => screen.find(noteCard(plan));

        await openArea(place.id, noteCard(plan), noteCard(other));
        await screen.hold(noteCard(plan));
        await screen.press(noteCard(other));
        assert.equal(count(), '2 selected');

        let release;
        await act(async () => {
          release = await start(plan);
        });
        await until(() => count() === '1 selected', 'the note to leave the selection');
        assert.equal(dimmed(plan), true);
        assert.equal(dimmed(other), false);
        await screen.press(noteCard(plan));
        assert.equal(count(), '1 selected');

        await screen.press(noteCard(other));
        assert.equal(count(), null);
        assert.equal(dimmed(plan), false, 'it reads as usual with nothing chosen');
        assert.equal(card().dataset.actions, undefined);
        await screen.hold(noteCard(plan));
        assert.equal(count(), null);
        await screen.press(noteCard(plan));
        assert.equal(navigations.length, 1, 'and still opens');

        await act(async () => {
          await release();
        });
        await until(() => card().dataset.actions === 'select', 'the note to be free again');
        await screen.hold(noteCard(plan));
        assert.equal(count(), '1 selected');
      });
    }
  });

  it('offers nothing on an archived page', async () => {
    const place = await area('Old');
    const plan = await note(place, 'Old plan');

    value(await nodes.archive(transport, { target: { id: place.id }, revision: place.revision }));
    await openArea(place.id, noteCard(plan));
    await screen.hold(noteCard(plan));
    assert.equal(count(), null);
    assert.equal(screen.find('create').disabled, true);
  });
});

describe('archiving several', () => {
  it('goes on past one that fails, which stays chosen, and reads again once', async () => {
    const place = await area('Shelf');
    const three = [
      await note(place, 'Shelf a'),
      await file(place, 'shelf.pdf'),
      await note(place, 'Shelf c'),
    ];

    await openArea(place.id, noteCard(three[0]), fileCard(three[1]), noteCard(three[2]));
    // Changed elsewhere since this page was read.
    value(
      await nodes.update(transport, {
        target: { id: three[0].id },
        revision: three[0].revision,
        title: 'Changed',
      }),
    );
    await screen.hold(noteCard(three[0]));
    await screen.press(fileCard(three[1]));
    await screen.press(noteCard(three[2]));
    calls = [];
    await screen.press('select-archive');
    await until(() => screen.text().includes('Archived 2 items.'), 'the result');

    assert.ok(screen.text().includes('Couldn’t archive 1 item. It changed on your server'));
    await until(() => screen.find(noteCard(three[2])) === null, 'the archived ones gone');
    assert.equal(count(), '1 selected');
    assert.equal(sent('/api/nodes/archive').length, 3);
    const lists = sent('/api/nodes/list').filter((call) => call.body.scopes[0].id === place.id);
    assert.equal(lists.length, 1);

    // With the revision the page has now.
    await screen.press('select-archive');
    await until(() => count() === null, 'the last one archived');
  });
});

describe('moving several', () => {
  const chooseAll = async (cards) => {
    await screen.hold(cards[0]);
    for (const card of cards.slice(1)) await screen.press(card);
  };
  const moveTo = async (place) => {
    await screen.press('select-move');
    await until(() => screen.find('move-sheet') !== null, 'the move sheet');
    const row = [...screen.find('move-sheet').querySelectorAll('button')].find((entry) =>
      entry.getAttribute('aria-label')?.includes(place.title),
    );

    assert.ok(row !== undefined, `no row for ${place.title}: ${screen.text()}`);
    await act(async () => row.click());
    await settle();
  };

  it('asks about the one whose name is taken, and replaces it when told to', async () => {
    const [from, to] = [await area('From one'), await area('To one')];
    const [plan, mine] = [await note(from, 'Moving plan'), await file(from, 'clash.pdf')];
    const theirs = await file(to, 'clash.pdf');

    await openArea(from.id, noteCard(plan), fileCard(mine));
    await chooseAll([noteCard(plan), fileCard(mine)]);
    await moveTo(to);
    await until(() => screen.find('name-taken-sheet') !== null, 'the clash');
    assert.ok(screen.text().includes('This one’s ID becomes clash-2.pdf'));
    assert.equal(value(await read(plan.id)).entity.parentId, to.id, 'the other has gone already');
    await screen.press('name-taken-0-replace');
    await screen.press('name-taken-done');
    await until(() => screen.text().includes('Moved 2 items to To one.'), 'the result');

    assert.equal((await read(theirs.id)).ok, false, 'the old one is deleted');
    assert.equal(value(await read(mine.id)).entity.parentId, to.id);
    assert.equal(count(), null);
  });

  it('keeps both under the ID it promised', async () => {
    const [from, to] = [await area('From two'), await area('To two')];
    const mine = await file(from, 'pair.pdf');
    const theirs = await file(to, 'pair.pdf');

    await openArea(from.id, fileCard(mine));
    await chooseAll([fileCard(mine)]);
    await moveTo(to);
    await until(() => screen.find('name-taken-sheet') !== null, 'the clash');
    await screen.press('name-taken-done');
    await until(() => screen.text().includes('Moved 1 item to To two.'), 'the result');
    assert.equal(value(await read(mine.id)).entity.slug, 'pair-2.pdf');
    assert.ok((await read(theirs.id)).ok);
  });

  it('leaves it chosen, and says nothing went wrong, when the question is closed', async () => {
    const [from, to] = [await area('From three'), await area('To three')];
    const [plan, mine] = [await note(from, 'Third plan'), await file(from, 'third.pdf')];

    await file(to, 'third.pdf');
    await openArea(from.id, noteCard(plan), fileCard(mine));
    await chooseAll([noteCard(plan), fileCard(mine)]);
    await moveTo(to);
    await until(() => screen.find('name-taken-sheet') !== null, 'the clash');
    const close = [...screen.find('name-taken-sheet').querySelectorAll('[aria-label]')].find(
      (entry) => entry.getAttribute('aria-label').startsWith('Close'),
    );

    await act(async () => close.click());
    await until(() => screen.text().includes('Moved 1 item to To three.'), 'the result');
    assert.ok(!screen.text().includes('Couldn’t'));
    assert.equal(count(), '1 selected');
  });

  it('never lets one chosen file delete another, even when an answer is lost', async () => {
    const [one, two, to] = [await area('Lost one'), await area('Lost two'), await area('Lost to')];
    const [first, second] = [await file(one, 'same.pdf'), await file(two, 'same.pdf')];
    let lost = false;

    intercept = async (call) => {
      if (call.route.path !== '/api/nodes/move' || lost) return undefined;
      lost = true;
      await transport.invoke(call);

      return {
        ok: false,
        failure: { kind: 'timeout', effect: 'write', delivery: 'unknown', message: 'timed out' },
      };
    };
    await openHome(fileCard(first), fileCard(second));
    await chooseAll([fileCard(first), fileCard(second)]);
    await moveTo(to);
    await until(() => screen.text().includes('Moved 1 item to Lost to.'), 'the result');

    assert.equal(screen.find('name-taken-sheet'), null, 'nobody is asked');
    const slugs = [value(await read(first.id)), value(await read(second.id))].map(({ entity }) => [
      entity.parentId,
      entity.slug,
    ]);
    assert.deepEqual(slugs, [
      // The newest is first on the page, and so first to go.
      [to.id, 'same-2.pdf'],
      [to.id, 'same.pdf'],
    ]);
  });
});

describe('the create button', () => {
  it('opens into four choices, and back closes it before leaving', async () => {
    const place = await area('Make');

    await openArea(place.id, 'create');
    assert.equal(screen.find('new-note').disabled, true);
    await screen.press('create');
    for (const id of ['new-note', 'add-files', 'new-project', 'new-area']) {
      assert.equal(screen.find(id).disabled, false, id);
    }
    act(() => assert.equal(pressSystemBack(), true));
    assert.equal(screen.find('new-note').disabled, true);
    assert.equal(pressSystemBack(), false);
  });
});

describe('adding files', () => {
  const pick = async (...names) => {
    setPickedPhotos(
      names.map((fileName) => ({
        uri: `file:///${fileName}`,
        fileName,
        mimeType: 'image/jpeg',
        fileSize: 10,
      })),
    );
    await screen.press('add-from-photos');
  };
  const openAdd = async (place) => {
    await openArea(place.id, 'create');
    await until(() => screen.find('container-menu') !== null, 'the area');
    await screen.press('create');
    await screen.press('add-files');
  };
  const names = () => files().map((entry) => entry.fileName);

  it('keeps nothing until Add, then sends them all to the place it was opened on', async () => {
    const place = await area('Album');

    await openAdd(place);
    assert.equal(screen.find('add-files-add').disabled, true);
    await pick('a.jpg', 'b.jpg');
    assert.deepEqual(files(), []);
    await screen.press('add-files-add');
    await until(() => files().length === 2, 'both added');
    assert.deepEqual(files()[0].owner, { parent: { id: place.id, type: 'area' } });
    await until(() => screen.text().includes('Adding 2 files to Album.'), 'what is happening');
    assert.equal(screen.find('add-files-add'), null, 'the page is gone');
    assert.ok(screen.find(`pending-file-${files()[0].id}`) !== null);
  });

  it('sends free names at once, asks about the rest, and keeps those when the question closes', async () => {
    const place = await area('Clashes');
    const old = await file(place, 'taken.jpg');

    // Archived things are on no list this phone has, and still hold their names.
    value(await nodes.archive(transport, { target: { id: old.id }, revision: old.revision }));
    await openAdd(place);
    await pick('free.jpg', 'taken.jpg');
    await screen.press('add-files-add');
    await until(() => screen.find('name-taken-sheet') !== null, 'the clash');
    assert.deepEqual(names(), ['free.jpg']);
    assert.ok(screen.text().includes('The old file is in the archive.'));
    const close = [...screen.find('name-taken-sheet').querySelectorAll('[aria-label]')].find(
      (entry) => entry.getAttribute('aria-label').startsWith('Close'),
    );

    await act(async () => close.click());
    await settle();
    assert.ok(screen.find('Remove taken.jpg') !== null, 'still on the page');
    await screen.press('add-files-add');
    await until(() => screen.find('name-taken-sheet') !== null, 'asked again');
    await screen.press('name-taken-0-replace');
    await screen.press('name-taken-done');
    await until(() => files().length === 2, 'the other one added');
    assert.equal(files()[1].replaces, old.id);
    await until(() => screen.text().includes('Adding 2 files to Clashes.'), 'both counted');
  });

  it('says which file could not be copied, and sends the others', async () => {
    const place = await area('Missing');

    missing = new Set(['file:///gone.jpg']);
    await openAdd(place);
    await pick('here.jpg', 'gone.jpg');
    await screen.press('add-files-add');
    await until(() => screen.text().includes('Couldn’t copy this file onto this phone.'), 'why');
    assert.deepEqual(names(), ['here.jpg']);
    assert.ok(screen.find('Remove gone.jpg') !== null || screen.text().includes('gone.jpg'));
  });

  it('asks before leaving with files on the page, and leaving while names are read adds nothing', async () => {
    const place = await area('Leaving');
    let release;

    await openAdd(place);
    await pick('a.jpg');
    intercept = (call) =>
      call.body?.includeArchived === true
        ? new Promise((done) => {
            release = () => done(undefined);
          })
        : undefined;
    await screen.press('add-files-add');
    await screen.press('add-files-close');
    const [title, , buttons] = Alert.calls.at(-1);

    assert.equal(title, 'Leave without adding 1 file?');
    await act(async () => buttons.find((entry) => entry.text === 'Leave').onPress());
    release();
    await settle(5);
    assert.equal(screen.find('add-files-add'), null);
    assert.deepEqual(files(), []);
  });

  it('adds nothing when the names arrive while it asks about leaving, and Stay can add again', async () => {
    const place = await area('Asked');
    let release;

    await file(place, 'taken.jpg');
    await openAdd(place);
    await pick('free.jpg', 'taken.jpg');
    intercept = (call) =>
      call.body?.includeArchived === true
        ? new Promise((done) => {
            release = () => done(undefined);
          })
        : undefined;
    await screen.press('add-files-add');
    await screen.press('add-files-close');
    release();
    await settle(5);
    assert.deepEqual(files(), []);
    assert.equal(screen.find('name-taken-sheet'), null, 'and asks nothing about names');

    const [, , buttons] = Alert.calls.at(-1);
    await act(async () => buttons.find((entry) => entry.text === 'Stay').onPress());
    assert.equal(screen.find('add-files-add').disabled, false);
    intercept = () => undefined;
    await screen.press('add-files-add');
    await until(() => files().length === 1, 'the free one to go');
    assert.deepEqual(names(), ['free.jpg']);
  });
});
