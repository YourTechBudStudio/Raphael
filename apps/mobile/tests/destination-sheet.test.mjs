/**
 * Choosing where a note goes, and making somewhere to put it without leaving.
 *
 * The real sheet, over the app's own `QueryClient`, a configured connection and a substituted
 * transport. The rules it owns are presentational - which chip is offered, what a refusal leaves
 * behind, whether success closes - so a helper extracted to avoid mounting it would test something
 * else. The hierarchy is seeded into the cache rather than fetched, because what is under test is
 * the sheet, not the traversal `collections` already has its own tests for.
 *
 * What is real: the sheet, the selectable tree, the `unsent` row and its runner over Node SQLite, the
 * client and the cache. What is substituted is `fetch`, so the request that goes out is the one the
 * app would send.
 */

import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';

import { installDom } from './support/browser-dom.mjs';
import { installNativeStubs } from './support/native-stub-loader.mjs';
import { nodeDriver } from './support/node-sqlite.mjs';

const hooks = installNativeStubs();
const dom = installDom();
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { QueryClientProvider } = await import('@tanstack/react-query');
const { createTransport } = await import('@raphael/client');
const { DestinationSheet } = await import('../src/modules/capture/components/DestinationSheet.tsx');
const { useConnectionStore } = await import('../src/modules/connection/state/connection.ts');
const { queryClient } = await import('../src/infrastructure/query/query-client.ts');
const { scopeKey } = await import('../src/infrastructure/query/keys.ts');
const { discardAllUnsent, resumeUnsent, startUnsent, stopUnsent } =
  await import('../src/modules/unsent/client/unsent.ts');

await startUnsent(nodeDriver());

after(async () => {
  stopUnsent();
  queryClient.clear();
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  dom.teardown();
  hooks.deregister();
});

const KEY = `test-${'k'.repeat(40)}`;
const ENDPOINT = 'https://raphael.example';
const ACTIVATION = 1;

const node = (id, type, title, children = []) => ({
  id,
  type,
  parentId: null,
  slug: title.toLowerCase(),
  title,
  description: '',
  children,
});

/** Work (an area) holding Notes (a project). Enough to exercise both chips. */
const hierarchy = () => {
  const notes = { ...node(2, 'project', 'Notes'), parentId: 1 };
  const work = node(1, 'area', 'Work', [notes]);

  return {
    roots: [work],
    byId: new Map([
      [1, work],
      [2, notes],
    ]),
  };
};

const entity = (over = {}) => ({
  id: 9,
  type: 'area',
  kind: null,
  parentId: null,
  slug: 'reading',
  revision: 1,
  title: 'Reading',
  description: '',
  tags: [],
  active: false,
  archived: false,
  isFavorite: false,
  updatedAt: '2026-10-19T10:42:07.123Z',
  archiveCauses: [],
  body: { format: 'markdown', value: '' },
  metadata: {},
  ...over,
});

const activate = (transport, activation) => {
  useConnectionStore.setState({
    phase: {
      kind: 'active',
      rejection: null,
      session: {
        activation,
        transport,
        connection: {
          connectionId: 'c1',
          base: ENDPOINT,
          origin: ENDPOINT,
          protocolVersion: 1,
        },
      },
    },
  });
};

const open = (options = {}) => {
  const sent = [];
  const answers = options.answers ?? [];
  let gate = null;
  let openGate = () => {};
  const transport = createTransport({
    endpoint: ENDPOINT,
    apiKey: KEY,
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);

      /**
       * A successful creation invalidates the hierarchy, and the sheet is *observing* it, so the
       * tree really refetches. That read is answered with an empty page rather than queued, because
       * it is a consequence of the creation rather than a thing this test is about - and letting it
       * take the next queued answer would make every assertion depend on how many reads the cache
       * happened to schedule.
       */
      if (String(url).endsWith('/list')) {
        return new Response(
          JSON.stringify({
            items: [],
            skip: 0,
            limit: 500,
            hasMore: false,
            archivedLeftOut: false,
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        );
      }

      sent.push(body);
      await gate;

      const next = answers.shift();

      if (next === undefined || next === 'lost') throw new TypeError('Network request failed');

      return new Response(JSON.stringify(next.body), {
        status: next.status,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  activate(transport, ACTIVATION);
  // Seeded rather than fetched: the query is enabled, finds data, and never asks the transport.
  queryClient.setQueryData(scopeKey(ACTIVATION, 'hierarchy'), hierarchy());

  const selected = [];
  const closed = [];
  const host = dom.window.document.createElement('div');
  dom.window.document.body.append(host);
  const root = createRoot(host);

  act(() => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(DestinationSheet, {
          visible: true,
          sessionId: 1,
          selected: options.selected ?? null,
          onSelect: (destination) => selected.push(destination),
          onClose: () => closed.push(true),
        }),
      ),
    );
  });

  const find = (label) => host.querySelector(`[aria-label="${label}"]`);

  return {
    host,
    sent,
    selected,
    closed,
    /** Keeps the next answers waiting until `release`. */
    hold: () => {
      gate = new Promise((resolve) => {
        openGate = resolve;
      });
    },
    release: () => {
      openGate();
      gate = null;
    },
    text: () => host.textContent ?? '',
    find,
    press: (label) => {
      const control = find(label);

      assert.ok(control !== null, `no control called ${label}`);
      act(() => {
        control.click();
      });
    },
    type: (label, text) => {
      const field = find(label);

      assert.ok(field !== null, `no field called ${label}`);

      const prototype =
        field.tagName === 'TEXTAREA'
          ? dom.window.HTMLTextAreaElement.prototype
          : dom.window.HTMLInputElement.prototype;

      act(() => {
        Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, text);
        field.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      });
    },
    /**
     * Let the request finish and its consequences land.
     *
     * Several turns rather than one: a success runs the whole chain - decode, seed, invalidate, then
     * the sheet's own state - and counting awaits in the implementation would make this fail when a
     * line moves rather than when behaviour changes.
     */
    settle: async () => {
      await act(async () => {
        for (let turn = 0; turn < 20; turn += 1) {
          await new Promise((resolve) => {
            setImmediate(resolve);
          });
        }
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

beforeEach(async () => {
  queryClient.clear();
  await discardAllUnsent();
  // The wipe seals writes for a server switch; a test's reset is not one.
  resumeUnsent();
});

describe('what the sheet offers to create', () => {
  it('offers an area at the root, and asks which area a project goes in', async () => {
    const sheet = open();

    try {
      assert.ok(sheet.find('New area') !== null);
      // The root holds only areas, so a project waits for one to be tapped before it can be made.
      sheet.press('New project');
      sheet.type('Project title', 'Reading');
      assert.ok(sheet.text().includes('Tap the area it goes in.'));
      assert.equal(sheet.find('Create').disabled, true);
      sheet.press('Work');
      assert.ok(sheet.text().includes('Goes in Work.'));
      assert.equal(sheet.find('Create').disabled, false);
      assert.equal(sheet.find('Project title').value, 'Reading', 'the title is still there');
      sheet.press('Cancel');
      await sheet.settle();
      assert.notEqual(
        sheet.find('Work').getAttribute('aria-selected'),
        'true',
        'cancelling leaves nothing looking chosen',
      );

      sheet.press('New area');
      sheet.type('Area title', 'Reading');
      assert.ok(sheet.find('Create') !== null);
    } finally {
      sheet.unmount();
    }
  });

  it('offers a project once an area is chosen, and files it in that area', async () => {
    const sheet = open({
      selected: { type: 'area', id: 1 },
      answers: [{ status: 201, body: { entity: entity({ id: 5, type: 'project', parentId: 1 }) } }],
    });

    try {
      assert.equal(sheet.find('New project').disabled, false);

      sheet.press('New project');
      sheet.type('Project title', 'Reading');
      sheet.press('Create');
      await sheet.settle();

      assert.deepEqual(sheet.sent[0].parent, { id: 1 }, 'inside the area that was chosen');
      assert.equal(sheet.sent[0].type, 'project');
    } finally {
      sheet.unmount();
    }
  });

  it('creates beside a selected project, in the area that project lives in', async () => {
    const sheet = open({
      selected: { type: 'project', id: 2 },
      answers: [{ status: 201, body: { entity: entity({ id: 4, parentId: 1 }) } }],
    });

    try {
      assert.equal(sheet.find('New project').disabled, false);
      // The hint names where it actually goes.
      assert.equal(
        sheet.find('New area').getAttribute('aria-description'),
        'Creates an area inside Work',
      );

      sheet.press('New area');
      sheet.type('Area title', 'Reading');
      sheet.press('Create');
      await sheet.settle();

      assert.deepEqual(sheet.sent[0].parent, { id: 1 });
    } finally {
      sheet.unmount();
    }
  });

  it('creates an area inside the chosen one, not beside it', async () => {
    const sheet = open({
      selected: { type: 'area', id: 1 },
      answers: [{ status: 201, body: { entity: entity({ id: 6, parentId: 1 }) } }],
    });

    try {
      assert.equal(
        sheet.find('New area').getAttribute('aria-description'),
        'Creates an area inside Work',
      );

      sheet.press('New area');
      sheet.type('Area title', 'Reading');
      sheet.press('Create');
      await sheet.settle();

      assert.deepEqual(sheet.sent[0].parent, { id: 1 });
    } finally {
      sheet.unmount();
    }
  });
});

describe('what an answer does to the sheet', () => {
  it('selects exactly what was created, once', async () => {
    const sheet = open({
      answers: [{ status: 201, body: { entity: entity({ id: 9 }) } }],
    });

    try {
      sheet.press('New area');
      sheet.type('Area title', 'Reading');
      sheet.press('Create');
      await sheet.settle();

      // The reference the server returned, not the one the form was aiming at. Read field by
      // field: the decoder hands back an object whose prototype a deep comparison would trip on.
      assert.equal(sheet.selected.length, 1, 'and the caller is told once');
      assert.equal(sheet.selected[0].type, 'area');
      assert.equal(sheet.selected[0].id, 9);
    } finally {
      sheet.unmount();
    }
  });

  it('keeps the title and the chosen parent when the server refuses, and says why', async () => {
    const sheet = open({
      selected: { type: 'area', id: 1 },
      answers: [
        {
          status: 409,
          body: {
            error: { code: 'node_archived', message: 'The parent is inside something archived.' },
          },
        },
        { status: 201, body: { entity: entity({ id: 7, parentId: 1 }) } },
      ],
    });

    try {
      sheet.press('New area');
      sheet.type('Area title', 'Reading');
      sheet.press('Create');
      await sheet.settle();

      assert.ok(sheet.text().includes('Not saved: The parent is inside something archived.'));
      assert.equal(sheet.find('Area title').value, 'Reading', 'the title is kept for another go');
      assert.deepEqual(sheet.selected, [], 'and nothing was selected');

      sheet.press('Create');
      await sheet.settle();

      assert.deepEqual(sheet.sent[1].parent, { id: 1 });
      assert.equal(sheet.selected.length, 1);
    } finally {
      sheet.unmount();
    }
  });

  it('keeps a creation that could not reach the server, without selecting or closing', async () => {
    const sheet = open({ selected: { type: 'area', id: 1 }, answers: ['lost'] });

    try {
      sheet.press('New area');
      sheet.type('Area title', 'Reading');
      sheet.press('Create');
      await sheet.settle();

      assert.ok(sheet.text().includes('It’s kept in Unfinished and will keep trying'));
      assert.deepEqual(sheet.selected, []);
      assert.deepEqual(sheet.closed, []);
      assert.equal(sheet.find('Area title').value, 'Reading');
    } finally {
      sheet.unmount();
    }
  });

  it('still takes a place that exists while a new one is kept for later', async () => {
    const sheet = open({ answers: ['lost'] });

    try {
      sheet.press('New project');
      sheet.type('Project title', 'Reading');
      sheet.press('Work');
      sheet.press('Create');
      await sheet.settle();
      assert.ok(sheet.text().includes('It’s kept in Unfinished and will keep trying'));

      sheet.press('Work');
      assert.deepEqual(sheet.selected, [{ type: 'area', id: 1 }]);
      assert.equal(sheet.find('Project title'), null, 'the kept project lets go of the sheet');
    } finally {
      sheet.unmount();
    }
  });

  it('does not let a late answer replace a place chosen meanwhile', async () => {
    const sheet = open({
      answers: [{ status: 201, body: { entity: entity({ id: 9 }) } }],
    });

    try {
      sheet.press('New area');
      sheet.type('Area title', 'Reading');
      sheet.hold();
      sheet.press('Create');
      await sheet.settle();
      assert.equal(sheet.sent.length, 1, 'the request is out');

      sheet.press('Work');
      sheet.release();
      await sheet.settle();
      assert.deepEqual(sheet.selected, [{ type: 'area', id: 1 }]);
    } finally {
      sheet.unmount();
    }
  });
});

describe('dismissing the sheet', () => {
  it('closes the session, so the next opening is a new question', async () => {
    const sheet = open({
      answers: [{ status: 201, body: { entity: entity({ id: 11 }) } }],
    });

    try {
      sheet.press('New area');
      sheet.type('Area title', 'Reading');
      sheet.press('Create');
      await sheet.settle();

      sheet.press('Close');
      assert.deepEqual(sheet.closed, [true], 'the host is told, and owns the open state');
    } finally {
      sheet.unmount();
    }
  });

  it('picking a place is choosing it, not going there', async () => {
    const sheet = open();

    try {
      sheet.press('Work');

      assert.equal(sheet.selected.length, 1);
      assert.equal(sheet.selected[0].type, 'area');
      assert.equal(sheet.selected[0].id, 1);
      assert.equal(sheet.sent.length, 0, 'nothing is created by choosing somewhere that exists');
    } finally {
      sheet.unmount();
    }
  });
});

describe('creating a new area when Inbox is selected', () => {
  const inboxHierarchy = () => {
    const unfiled = { ...node(100, 'project', 'Unfiled'), parentId: 99 };
    const inbox = { ...node(99, 'area', 'Inbox', [unfiled]), systemRole: 'inbox' };
    const work = node(1, 'area', 'Work');

    return {
      roots: [inbox, work],
      byId: new Map([
        [99, inbox],
        [100, unfiled],
        [1, work],
      ]),
    };
  };

  it('targets Top level when Inbox itself is selected', async () => {
    const sheet = open({
      tree: inboxHierarchy(),
      selected: { type: 'area', id: 99 },
      answers: [{ status: 201, body: { entity: entity({ id: 12, parentId: null }) } }],
    });

    try {
      sheet.press('New area');
      assert.ok(sheet.text().includes('at the top level'));
      sheet.type('Area title', 'Health');
      sheet.press('Create');
      await sheet.settle();

      assert.equal(sheet.sent.length, 1);
      assert.deepEqual(sheet.sent[0].parent, { path: '/' });
    } finally {
      sheet.unmount();
    }
  });

  it('targets Top level when a project inside Inbox is selected', async () => {
    const sheet = open({
      tree: inboxHierarchy(),
      selected: { type: 'project', id: 100 },
      answers: [{ status: 201, body: { entity: entity({ id: 13, parentId: null }) } }],
    });

    try {
      sheet.press('New area');
      assert.ok(sheet.text().includes('at the top level'));
      sheet.type('Area title', 'Finance');
      sheet.press('Create');
      await sheet.settle();

      assert.equal(sheet.sent.length, 1);
      assert.deepEqual(sheet.sent[0].parent, { path: '/' });
    } finally {
      sheet.unmount();
    }
  });
});
