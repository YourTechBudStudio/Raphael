/**
 * The editing surfaces a person actually sees, rendered.
 *
 * The route and its composition are deliberately not mounted: `EditScreen` is this view plus the
 * `unsent` row, a node read, a hierarchy query and a connection store, and what they do together is
 * exercised against a real server in `cross-client.test.mjs`.
 */

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import { installDom } from './support/browser-dom.mjs';
import { installNativeStubs } from './support/native-stub-loader.mjs';

const hooks = installNativeStubs();
after(() => hooks.deregister());

const dom = installDom();
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
after(() => dom.teardown());

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { detailsChip, editStatus, MOVE_EYEBROW_HINT, UNAVAILABLE_UNTIL_SAVED_HINT } =
  await import('../src/modules/capture/copy.ts');
const { lifecycleView } = await import('../src/modules/lifecycle/view.ts');
const { EditView } = await import('../src/modules/capture/components/EditView.tsx');
const { DetailsSheet } = await import('../src/modules/capture/components/DetailsSheet.tsx');
const { EntityUnavailable } =
  await import('../src/modules/capture/components/EntityUnavailable.tsx');

/**
 * Put text into a field the way a person does.
 *
 * React tracks a controlled input's value on the node itself, so assigning `.value` directly is
 * ignored as a no-op. Going through the prototype's own setter is what makes the change real.
 */
const type = (field, text) => {
  const prototype =
    field.tagName === 'TEXTAREA'
      ? dom.window.HTMLTextAreaElement.prototype
      : dom.window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;

  act(() => {
    setter?.call(field, text);
    field.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
};

const render = (element) => {
  const host = dom.window.document.createElement('div');
  dom.window.document.body.append(host);
  const root = createRoot(host);

  act(() => {
    root.render(element);
  });

  return {
    host,
    text: () => host.textContent ?? '',
    byLabel: (label) => host.querySelector(`[aria-label="${label}"]`),
    byTestId: (id) => host.querySelector(`[data-testid="${id}"]`),
    press: (label) => {
      const control = host.querySelector(`[aria-label="${label}"]`);
      assert.ok(control !== null, `no control called ${label}`);
      act(() => {
        control.click();
      });
    },
    pressTestId: (id) => {
      const control = host.querySelector(`[data-testid="${id}"]`);
      assert.ok(control !== null, `no control at ${id}`);
      act(() => {
        control.click();
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
};

const editor = (over = {}) =>
  createElement(EditView, {
    title: 'Autosave loop notes',
    description: 'How edits reach the server.',
    documentId: '42',
    document: { type: 'doc', content: [] },
    status: editStatus({ kind: 'saved' }),
    location: ['Raphael', 'Sync notes'],
    details: detailsChip({
      nodeType: 'resource',
      kind: 'note',
      slug: 'autosave-loop-notes',
      tagCount: 3,
    }),
    readOnly: false,
    archive: {
      view: lifecycleView(42, []),
      busy: false,
      unavailable: undefined,
      noun: 'note',
      onArchive: () => {},
      onRestore: () => {},
    },
    conflict: null,
    move: null,
    selection: { active: [], available: [] },
    onSelectionChange: () => {},
    onCommand: () => {},
    subject: { kind: 'note', id: 7 },
    onTitleChange: () => {},
    onDescriptionChange: () => {},
    onSnapshot: () => {},
    onDetails: () => {},
    onClose: () => {},
    ...over,
  });

describe('the editor over an existing entity', () => {
  it('says it is saved, names where it is filed, and offers Details and Move', () => {
    let moves = 0;
    const screen = render(
      editor({
        move: {
          disabled: false,
          hint: MOVE_EYEBROW_HINT,
          onPress: () => {
            moves += 1;
          },
        },
      }),
    );

    try {
      assert.equal(screen.byTestId('edit-status').textContent, 'Saved');
      assert.equal(screen.byTestId('edit-details').textContent, '3 tags');
      const eyebrow = screen.byTestId('edit-eyebrow');

      assert.ok(eyebrow.textContent.includes('Raphael / Sync notes'));
      assert.equal(eyebrow.getAttribute('role'), 'button');
      assert.equal(eyebrow.getAttribute('aria-description'), MOVE_EYEBROW_HINT);
      screen.pressTestId('edit-eyebrow');
      assert.equal(moves, 1);
      // No Save on an existing entity: it autosaves.
      assert.equal(screen.byTestId('capture-action'), null);
    } finally {
      screen.unmount();
    }
  });

  it('keeps the eyebrow a label where there is no Move to offer', () => {
    const screen = render(editor({ move: null }));

    try {
      const eyebrow = screen.byTestId('edit-eyebrow');

      assert.equal(eyebrow.textContent, 'Raphael / Sync notes');
      assert.notEqual(eyebrow.getAttribute('role'), 'button');
    } finally {
      screen.unmount();
    }
  });

  it('dims Move and Archive until the writing is saved, and says why', () => {
    let moves = 0;
    const screen = render(
      editor({
        status: editStatus({ kind: 'saving' }),
        move: {
          disabled: true,
          hint: UNAVAILABLE_UNTIL_SAVED_HINT,
          onPress: () => {
            moves += 1;
          },
        },
        archive: {
          view: lifecycleView(42, []),
          busy: false,
          unavailable: UNAVAILABLE_UNTIL_SAVED_HINT,
          noun: 'note',
          onArchive: () => {},
          onRestore: () => {},
        },
      }),
    );

    try {
      const eyebrow = screen.byTestId('edit-eyebrow');

      assert.equal(eyebrow.getAttribute('aria-disabled'), 'true');
      assert.equal(eyebrow.getAttribute('aria-description'), UNAVAILABLE_UNTIL_SAVED_HINT);
      screen.pressTestId('edit-eyebrow');
      assert.equal(moves, 0);
      assert.equal(screen.byTestId('edit-archive').getAttribute('aria-disabled'), 'true');
      assert.equal(
        screen.byTestId('edit-archive').getAttribute('aria-description'),
        UNAVAILABLE_UNTIL_SAVED_HINT,
      );
    } finally {
      screen.unmount();
    }
  });

  it('draws no eyebrow at all when the location could not be established', () => {
    const screen = render(editor({ location: [] }));

    try {
      assert.equal(screen.byTestId('edit-eyebrow'), null);
      assert.ok(!screen.text().includes('/'), 'nothing that looks like a path');
    } finally {
      screen.unmount();
    }
  });

  it('draws the conflict band only for a conflict, and keeps the status line quiet', () => {
    const conflicted = render(
      editor({
        status: editStatus({ kind: 'conflict' }),
        conflict: { onTakeServers: () => {}, onKeepMine: () => {} },
      }),
    );

    try {
      assert.ok(conflicted.text().includes('Which version stays?'));
      assert.ok(conflicted.byLabel('Keep mine') !== null);
      assert.equal(conflicted.byTestId('edit-status').textContent, 'Changed on your server');
      assert.ok(!conflicted.byTestId('edit-status').className.includes('text-danger'));
    } finally {
      conflicted.unmount();
    }

    const ordinary = render(editor());

    try {
      assert.equal(ordinary.byLabel('Keep mine'), null);
    } finally {
      ordinary.unmount();
    }
  });

  it('says every sync state in the accepted words, and only a refusal in the error colour', () => {
    for (const [standing, text, alert] of [
      [{ kind: 'saving' }, 'Saving…', false],
      [{ kind: 'offline' }, 'Offline · kept on this phone', false],
      [{ kind: 'waiting' }, 'Waiting for your server · kept on this phone', false],
      [
        { kind: 'refused', message: 'That slug is already used here.' },
        'Not saved: That slug is already used here.',
        true,
      ],
    ]) {
      const screen = render(editor({ status: editStatus(standing) }));

      try {
        const status = screen.byTestId('edit-status');

        assert.equal(status.textContent, text);
        assert.equal(status.className.includes('text-danger'), alert, text);
      } finally {
        screen.unmount();
      }
    }
  });

  it('names the chip by what is being edited, and never says "slug"', () => {
    for (const [nodeType, kind, expected] of [
      ['resource', 'note', 'note ID'],
      ['area', null, 'area ID'],
      ['project', null, 'project ID'],
    ]) {
      const chip = detailsChip({ nodeType, kind, slug: 'a-thing', tagCount: 1 });

      assert.equal(chip.spoken, `Details: ${expected} a-thing, 1 tag`);
      assert.equal(chip.label, '1 tag');
      assert.ok(!`${chip.label} ${chip.spoken} ${chip.hint}`.toLowerCase().includes('slug'));
    }
  });
});

const sheet = (over = {}) =>
  createElement(DetailsSheet, {
    visible: true,
    sessionId: 1,
    idLabel: 'note ID',
    slug: 'autosave-loop-notes',
    tags: ['sync', 'design'],
    onDone: () => {},
    onClose: () => {},
    ...over,
  });

describe('the details sheet', () => {
  it('holds Done until something differs from what it opened with', () => {
    const screen = render(sheet());

    try {
      assert.equal(screen.byTestId('details-done').getAttribute('aria-disabled'), 'true');

      type(screen.byTestId('details-slug'), 'a-new-id');

      assert.notEqual(screen.byTestId('details-done').getAttribute('aria-disabled'), 'true');
    } finally {
      screen.unmount();
    }
  });

  it('commits the ID and the tags together, once', () => {
    const committed = [];
    const screen = render(
      sheet({
        onDone: (details) => {
          committed.push(details);
        },
      }),
    );

    try {
      type(screen.byTestId('details-slug'), '  spaced-id  ');
      type(screen.byTestId('details-tag-entry'), 'mobile');
      screen.press('Add tag');
      screen.pressTestId('details-done');

      assert.deepEqual(committed, [{ slug: 'spaced-id', tags: ['sync', 'design', 'mobile'] }]);
    } finally {
      screen.unmount();
    }
  });

  /**
   * The obligation phase 05 recorded and handed to whoever built tag entry.
   *
   * `applyTags` reproduces the server's tag rule under raw equality while the server applies it to
   * values its decoder has already trimmed and NFC-normalized. An editor holding `work` and `work `
   * therefore diffs to an addition the contract refuses as a repeat - and `writeEditVersion` resumes
   * autosave on the next keystroke, so the same envelope is sent forever. Normalizing at entry is
   * what keeps the editor's tags and the server's in one identity before `diff` ever sees them.
   */
  it('normalizes a tag on the way in, so the editor and the server share one identity', () => {
    const committed = [];
    const screen = render(
      sheet({
        tags: [],
        onDone: (details) => {
          committed.push(details);
        },
      }),
    );

    try {
      type(screen.byTestId('details-tag-entry'), 'work ');
      screen.press('Add tag');
      // The same tag again, spelled differently. Both normalize onto `work`, and the second is a
      // repeat rather than a second tag.
      type(screen.byTestId('details-tag-entry'), ' work');
      assert.equal(screen.byLabel('Add tag'), null);
      assert.ok(screen.text().includes('Already added.'));
      // Decomposed é, which the contract composes.
      type(screen.byTestId('details-tag-entry'), 'café');
      screen.press('Add tag');
      screen.pressTestId('details-done');

      assert.deepEqual(committed, [{ slug: 'autosave-loop-notes', tags: ['work', 'café'] }]);
    } finally {
      screen.unmount();
    }
  });

  it('forgets what was typed when it is closed any way but Done', () => {
    const committed = [];
    const closes = [];
    const screen = render(
      sheet({
        onDone: (details) => {
          committed.push(details);
        },
        onClose: () => {
          closes.push(true);
        },
      }),
    );

    try {
      type(screen.byTestId('details-slug'), 'half-typed');
      screen.press('Cancel');

      assert.deepEqual(closes, [true]);
      assert.deepEqual(committed, [], 'nothing reached the owner');
    } finally {
      screen.unmount();
    }
  });

  /**
   * The one thing that may forget what was typed is a new opening.
   *
   * `publishRecord` re-reads the row on every acknowledgement and JSON-parses a fresh `tags` array,
   * so seeding from the props' identity meant an ordinary autosave landing while the sheet was open
   * silently replaced a half-typed ID with the stored one and disabled Done - no user action, no
   * explanation. The editor lock the sheet holds gates the renderer, not the autosave tick, so this
   * is the ordinary case rather than a rare one.
   */
  it('survives a record that moves underneath it, and re-seeds only on a new opening', () => {
    const host = dom.window.document.createElement('div');
    dom.window.document.body.append(host);
    const root = createRoot(host);
    const field = () => host.querySelector('[data-testid="details-slug"]');
    const done = () => host.querySelector('[data-testid="details-done"]');

    try {
      act(() => {
        root.render(sheet({ tags: ['sync'] }));
      });
      type(field(), 'half-typed-id');

      // Exactly what an acknowledgement publishes: equal tags, a new array.
      act(() => {
        root.render(sheet({ tags: ['sync'] }));
      });

      assert.equal(field().value, 'half-typed-id', 'what was typed is still there');
      assert.notEqual(done().getAttribute('aria-disabled'), 'true', 'and Done is still offered');

      // A new opening is the one thing that does forget it.
      act(() => {
        root.render(sheet({ sessionId: 2, tags: ['sync'] }));
      });

      assert.equal(field().value, 'autosave-loop-notes');
      assert.equal(done().getAttribute('aria-disabled'), 'true');
    } finally {
      act(() => {
        root.unmount();
      });
      host.remove();
    }
  });

  it('offers tags in use elsewhere, narrowed by what is typed, and adds one on a tap', () => {
    const committed = [];
    const screen = render(
      sheet({
        suggestions: ['sync', 'wood', 'workshop'],
        onDone: (details) => {
          committed.push(details.tags);
        },
      }),
    );

    try {
      assert.equal(screen.byLabel('Add tag sync'), null, 'it is already on this note');
      assert.ok(screen.byLabel('Add tag wood') !== null);

      type(screen.byTestId('details-tag-entry'), 'WORK');
      assert.equal(screen.byLabel('Add tag wood'), null);
      screen.press('Add tag workshop');
      assert.equal(
        screen.byTestId('details-tag-entry').value,
        '',
        'the half-typed one is done with',
      );
      screen.pressTestId('details-done');

      assert.deepEqual(committed, [['sync', 'design', 'workshop']]);
    } finally {
      screen.unmount();
    }
  });

  it('lets nothing change while archived, and still shows the tags and ID', () => {
    const screen = render(sheet({ readOnly: { subtitle: 'Archived.' }, suggestions: ['wood'] }));

    try {
      assert.ok(screen.text().includes('sync'));
      assert.equal(screen.byTestId('details-slug').value, 'autosave-loop-notes');
      assert.equal(screen.byTestId('details-tag-entry'), null);
      assert.equal(screen.byLabel('Remove tag sync'), null);
      assert.equal(screen.byLabel('Add tag wood'), null);
      assert.equal(screen.byTestId('details-done'), null);
    } finally {
      screen.unmount();
    }
  });

  it('shows tags only where there is no ID yet', () => {
    const screen = render(sheet({ slug: null }));

    try {
      assert.equal(screen.byTestId('details-slug'), null);
      assert.ok(screen.byTestId('details-tag-entry') !== null);
    } finally {
      screen.unmount();
    }
  });
});

describe('an entity that could not be opened', () => {
  it('says only what is true of the reason, and offers one way out', () => {
    const screen = render(
      createElement(EntityUnavailable, { reason: 'missing', onClose: () => {} }),
    );

    try {
      assert.ok(screen.text().includes('This is not here.'));
      assert.ok(screen.byLabel('Back to Home') !== null);
    } finally {
      screen.unmount();
    }
  });
});
