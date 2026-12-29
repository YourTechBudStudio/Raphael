/** The one sheet that settles taken names, for every page that adds or moves files. */

import assert from 'node:assert/strict';
import { after, afterEach, describe, it } from 'node:test';

import { installDom } from './support/browser-dom.mjs';
import { installNativeStubs } from './support/native-stub-loader.mjs';

const hooks = installNativeStubs();
const dom = installDom();
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { NameTakenSheet, FileRows } = await import('../src/modules/files/index.ts');
const { FileCard } = await import('../src/modules/resources/components/FileCard.tsx');

let unmount = () => {};

afterEach(() => unmount());
after(async () => {
  await new Promise((done) => setTimeout(done, 0));
  dom.teardown();
  hooks.deregister();
});

const render = (element) => {
  const host = dom.window.document.createElement('div');
  dom.window.document.body.append(host);
  const root = createRoot(host);
  const draw = (next) => act(() => root.render(next));

  draw(element);
  unmount = () => {
    act(() => root.unmount());
    host.remove();
    unmount = () => {};
  };

  return {
    draw,
    text: () => host.textContent,
    at: (id) => host.querySelector(`[data-testid="${id}"]`),
    labelled: (label) => host.querySelector(`[aria-label="${label}"]`),
    press: (id) => {
      act(() => host.querySelector(`[data-testid="${id}"]`).click());
    },
  };
};

const PDF = { mediaType: 'application/pdf' };
const item = (key, fileName, holder) => ({ key, fileName, file: PDF, holder });
const stored = (id, archived = false) => ({ kind: 'file', id, archived, ...PDF });

const open = (items, over = {}) => {
  const done = [];
  let closed = 0;
  const props = {
    visible: true,
    items,
    taken: new Set(['a.pdf', 'b.pdf', 'c.pdf']),
    onClose: () => {
      closed += 1;
    },
    onDone: (answers) => {
      done.push(answers.map(({ key, choice, fileName }) => [key, choice, fileName]));
    },
    ...over,
  };

  return { ...render(createElement(NameTakenSheet, props)), props, done, closed: () => closed };
};

describe('names that are taken', () => {
  it('starts every file on Keep both, under a name nothing has', () => {
    const sheet = open([item('1', 'a.pdf', stored(5)), item('2', 'a.pdf', stored(5))]);

    assert.ok(sheet.text().includes('2 names are taken'));
    assert.ok(sheet.text().includes('Adds a-2.pdf'));
    assert.ok(sheet.text().includes('Adds a-3.pdf'), 'each other’s new names count too');
    sheet.press('name-taken-done');
    sheet.press('name-taken-done');
    assert.deepEqual(
      sheet.done,
      [
        [
          ['1', 'both', 'a-2.pdf'],
          ['2', 'both', 'a-3.pdf'],
        ],
      ],
      'once, however often it is pressed',
    );
  });

  it('sets them all at once, except where that cannot be done', () => {
    const sheet = open([
      item('1', 'a.pdf', stored(5)),
      item('2', 'b.pdf', { kind: 'note' }),
      item('3', 'c.pdf', stored(6, true)),
    ]);

    assert.equal(sheet.at('name-taken-1-replace'), null, 'a file cannot take a note’s place');
    assert.ok(sheet.text().includes('A note has this name, so it can’t be replaced.'));
    assert.ok(sheet.text().includes('The old file is in the archive.'));

    sheet.press('name-taken-all-replace');
    assert.equal(sheet.at('name-taken-all-replace').getAttribute('aria-checked'), 'true');
    assert.ok(sheet.text().includes('The old file is deleted for good.'));
    assert.ok(sheet.text().includes('Adds b-2.pdf'));

    sheet.press('name-taken-all-skip');
    assert.equal(sheet.at('name-taken-done').textContent, 'Skip them all');
    sheet.press('name-taken-0-replace');
    assert.equal(sheet.at('name-taken-done').textContent, 'Add 1 file');
    sheet.press('name-taken-done');
    assert.deepEqual(sheet.done, [
      [
        ['1', 'replace', 'a.pdf'],
        ['2', 'skip', 'b.pdf'],
        ['3', 'skip', 'c.pdf'],
      ],
    ]);
  });

  it('lets only one of two files take one place', () => {
    const sheet = open([item('1', 'a.pdf', stored(5)), item('2', 'a.pdf', stored(5))]);

    sheet.press('name-taken-0-replace');
    sheet.press('name-taken-1-replace');
    sheet.press('name-taken-done');
    assert.deepEqual(sheet.done[0], [
      ['1', 'both', 'a-2.pdf'],
      ['2', 'replace', 'a.pdf'],
    ]);
  });

  it('offers no Replace for a file that may be on the server, or for something unnamed', () => {
    const sheet = open([
      item('1', 'a.pdf', {
        kind: 'pending',
        id: 'x',
        stagingKey: 'x/a.pdf',
        removable: false,
        ...PDF,
      }),
      item('2', 'b.pdf', { kind: 'unknown' }),
    ]);

    assert.equal(sheet.at('name-taken-0-replace'), null);
    assert.equal(sheet.at('name-taken-1-replace'), null);
    assert.equal(sheet.at('name-taken-all-replace'), null);
  });

  it('answers nothing when closed, and asks from the start when opened again', async () => {
    const sheet = open([item('1', 'a.pdf', stored(5))]);

    sheet.press('name-taken-0-skip');
    act(() => sheet.labelled('Close').click());
    assert.equal(sheet.closed(), 1);
    assert.deepEqual(sheet.done, []);
    sheet.draw(createElement(NameTakenSheet, { ...sheet.props, visible: false }));
    // It leaves, and only then is it gone.
    await act(async () => {});
    sheet.draw(createElement(NameTakenSheet, sheet.props));
    assert.equal(sheet.at('name-taken-0-both').getAttribute('aria-checked'), 'true');
  });

  it('speaks of moving where files are being moved', () => {
    const sheet = open([item('1', 'a.pdf', stored(5))], { action: 'move' });

    assert.ok(sheet.text().includes('Both stay. This one’s ID becomes a-2.pdf'));
    assert.equal(sheet.at('name-taken-done').textContent, 'Move 1 file');
  });
});

describe('how a file shows its state', () => {
  const pending = (over) => ({
    kind: 'pending',
    key: 'k',
    fileId: 'k',
    stagingKey: 'k/a.pdf',
    fileName: 'a.pdf',
    mediaType: 'application/pdf',
    sizeBytes: 2048,
    state: 'uploading',
    progress: null,
    error: null,
    canRetry: false,
    canRemove: true,
    nameTaken: false,
    opening: false,
    ...over,
  });
  const row = (file, over = {}) =>
    render(
      createElement(FileRows, {
        items: [file],
        readOnly: false,
        removeUnavailableHint: 'Later',
        onPress: () => {},
        onRetry: () => {},
        onRemove: () => {},
        ...over,
      }),
    );

  it('says how far an upload is, and why Remove waits', () => {
    const rows = row(pending({ progress: 0.42, canRemove: false }));

    assert.ok(rows.text().includes('Uploading 42%'));
    assert.equal(rows.labelled('Remove a.pdf').disabled, true);
    assert.equal(rows.labelled('Remove a.pdf').getAttribute('aria-description'), 'Later');
  });

  it('gives a failed file its own Retry, and one whose copy is gone none', () => {
    const failed = { state: 'failed', error: 'Couldn’t upload. Try again.' };

    assert.ok(row(pending({ ...failed, canRetry: true })).labelled('Try a.pdf again') !== null);
    unmount();
    assert.equal(row(pending(failed)).labelled('Try a.pdf again'), null);
  });

  it('puts a failed card’s controls beside the card, never inside it', () => {
    const card = render(
      createElement(FileCard, {
        fileName: 'a.pdf',
        ...PDF,
        sizeBytes: 2048,
        state: { kind: 'failed', canRetry: true },
        parent: { kind: 'area', id: 1, title: 'Work' },
        onPress: () => {},
        onRetry: () => {},
        onRemove: () => {},
        testID: 'card',
      }),
    );

    assert.equal(card.at('card').querySelector('button'), null);
    assert.ok(card.labelled('Try a.pdf again') !== null);
    assert.ok(card.at('card').getAttribute('aria-label').includes('In Work'));
    assert.ok(!card.text().includes('Work'), 'its state takes the place’s room');
  });

  it('says under a photo why it was refused, and which photo on a mixed page', () => {
    const photo = {
      fileName: 'beach.jpg',
      mediaType: 'image/jpeg',
      fileNodeId: null,
      stagingKey: '0a1b2c3d-1111-4222-8333-444455556666/beach.jpg',
      sizeBytes: 2048,
      parent: { kind: 'area', id: 1, title: 'Work' },
      onPress: () => {},
    };
    const refused = { kind: 'failed', canRetry: true, message: 'This note is archived.' };
    const card = render(createElement(FileCard, { ...photo, state: refused }));

    assert.ok(card.text().includes('This note is archived.'));
    assert.ok(!card.text().includes('beach.jpg'), 'a grid shows the picture alone');
    card.draw(createElement(FileCard, { ...photo, state: refused, alwaysNameParent: true }));
    assert.ok(card.text().includes('beach.jpg'));
    card.draw(
      createElement(FileCard, { ...photo, state: { kind: 'uploading' }, alwaysNameParent: true }),
    );
    assert.ok(!card.text().includes('beach.jpg'));
  });
});
