/**
 * Live Inbox screen, emptying transitions, mixed-type MoveHost, AddFilesScreen default,
 * CreateDock context preservation, and CaptureScreen late-hierarchy default.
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
const { navigations, resetNavigations, setPathname } =
  await import('./support/stubs/expo-router.mjs');
const { InboxScreen } = await import('../src/modules/inbox/components/InboxScreen.tsx');
const { inboxListKey } = await import('../src/modules/inbox/client/queries.ts');
const { AddFilesScreen } = await import('../src/modules/capture/components/AddFilesScreen.tsx');
const { CaptureScreen } = await import('../src/modules/capture/components/CaptureScreen.tsx');
const { CreateDock } = await import('../src/modules/capture/components/CreateDock.tsx');
const { RequestHost } = await import('../src/modules/capture/components/RequestHost.tsx');
const { useConnectionStore } = await import('../src/modules/connection/state/connection.ts');
const { useSheetsStore } = await import('../src/modules/navigation/state/sheets.ts');
const { discardAllUnsent, resumeUnsent, startDraft, startUnsent, stopUnsent, useUnsentState } =
  await import('../src/modules/unsent/client/unsent.ts');
const { queryClient } = await import('../src/infrastructure/query/query-client.ts');
const { scopeKey } = await import('../src/infrastructure/query/keys.ts');

queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 0 } });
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

const ENDPOINT = 'https://raphael.example';
const KEY = `test-${'k'.repeat(40)}`;

const INBOX = {
  id: 99,
  type: 'area',
  systemRole: 'inbox',
  parentId: null,
  slug: 'inbox',
  revision: 1,
  title: 'Inbox',
  description: '',
  active: false,
  children: [],
};

const WORK_PROJECT = {
  id: 20,
  type: 'project',
  parentId: 1,
  slug: 'apollo',
  revision: 1,
  title: 'Apollo',
  description: '',
  active: false,
  children: [],
};

const WORK = {
  id: 1,
  type: 'area',
  parentId: null,
  slug: 'work',
  revision: 1,
  title: 'Work',
  description: '',
  active: false,
  children: [WORK_PROJECT],
};

const setSession = (transport = () => Promise.reject(new Error('no server in this test'))) => {
  useConnectionStore.setState({
    phase: {
      kind: 'active',
      rejection: null,
      session: {
        activation: 1,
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

const seedHierarchy = (roots = [INBOX, WORK]) => {
  const byId = new Map();
  const walk = (nodes) => {
    for (const node of nodes) {
      byId.set(node.id, node);
      walk(node.children);
    }
  };
  walk(roots);
  queryClient.setQueryData(scopeKey(1, 'hierarchy'), { roots, byId });
};

const seedInbox = (items) => {
  seedHierarchy([INBOX, WORK]);
  queryClient.setQueryData(inboxListKey(1, INBOX.id), {
    pages: [{ items, skip: 0, limit: 50, hasMore: false }],
    pageParams: [0],
  });
};

const mount = (...children) => {
  const host = dom.window.document.createElement('div');
  dom.window.document.body.append(host);
  const root = createRoot(host);

  act(() => {
    root.render(createElement(QueryClientProvider, { client: queryClient }, ...children));
  });

  return {
    host,
    text: () => host.textContent ?? '',
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
};

const wait = (ms) =>
  act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  });

const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i += 1) {
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
    }
  });

beforeEach(async () => {
  resetNavigations();
  queryClient.clear();
  useSheetsStore.setState({ open: null, session: 0, selecting: false });
  await discardAllUnsent();
  resumeUnsent();
  setSession();
});

describe('InboxScreen', () => {
  it('shows the approved empty state when Inbox has no direct children', () => {
    seedInbox([]);
    const screen = mount(createElement(InboxScreen));

    try {
      assert.ok(screen.host.querySelector('[data-testid="inbox-empty"]') !== null);
      assert.ok(screen.text().includes('Suspiciously tidy.'));
      assert.ok(screen.text().includes('Everything is filed.'));
    } finally {
      screen.unmount();
    }
  });

  it('lists direct children and routes taps by kind', () => {
    seedInbox([
      {
        id: 10,
        kind: 'note',
        title: 'Garden note',
        slug: 'garden',
        revision: 1,
        parentId: 99,
        file: null,
      },
      {
        id: 11,
        kind: 'project',
        title: 'Lisbon trip',
        slug: 'lisbon',
        revision: 2,
        parentId: 99,
        file: null,
      },
    ]);
    const screen = mount(createElement(InboxScreen));

    try {
      assert.ok(screen.text().includes('Safely delivered. Forwarding address pending.'));
      const buttons = [...screen.host.querySelectorAll('button')];
      const noteRow = buttons.find((el) => el.textContent?.includes('Garden note'));
      const projectRow = buttons.find((el) => el.textContent?.includes('Lisbon trip'));

      assert.ok(noteRow !== undefined);
      assert.ok(projectRow !== undefined);

      act(() => {
        noteRow.click();
      });
      act(() => {
        projectRow.click();
      });

      assert.deepEqual(navigations, [
        { method: 'push', target: { pathname: '/edit/[id]', params: { id: '10' } } },
        { method: 'push', target: { pathname: '/project/[id]', params: { id: '11' } } },
      ]);
    } finally {
      screen.unmount();
    }
  });

  it('archives the last item and transitions smoothly without flickering to empty and back', async () => {
    let items = [
      {
        id: 10,
        type: 'resource',
        kind: 'note',
        parentId: 99,
        slug: 'garden',
        revision: 1,
        title: 'Garden note',
        description: '',
        tags: [],
        active: false,
        archived: false,
        isFavorite: false,
        updatedAt: '2026-10-19T10:42:07.123Z',
      },
    ];
    const archivedIds = [];
    const transport = createTransport({
      endpoint: ENDPOINT,
      apiKey: KEY,
      fetch: async (url, init) => {
        const path = String(url);
        if (path.endsWith('/list')) {
          const body = JSON.parse(init.body);
          const isHierarchy = body.recursive === true;
          return new Response(
            JSON.stringify({
              items: isHierarchy
                ? [
                    {
                      id: 99,
                      type: 'area',
                      kind: null,
                      systemRole: 'inbox',
                      parentId: null,
                      slug: 'inbox',
                      revision: 1,
                      title: 'Inbox',
                      description: '',
                      tags: [],
                      active: false,
                      archived: false,
                      isFavorite: false,
                      updatedAt: '2026-10-19T10:42:07.123Z',
                    },
                  ]
                : items,
              skip: 0,
              limit: 50,
              hasMore: false,
              archivedLeftOut: false,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (path.endsWith('/archive')) {
          const body = JSON.parse(init.body);
          archivedIds.push(body.target.id);
          items = [];
          return new Response(
            JSON.stringify({
              node: {
                id: 10,
                type: 'resource',
                kind: 'note',
                parentId: 99,
                slug: 'garden',
                revision: 2,
                title: 'Garden note',
                description: '',
                tags: [],
                active: false,
                archived: true,
                isFavorite: false,
                updatedAt: '2026-10-19T10:42:07.123Z',
              },
              archiveCauses: [],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        throw new Error(`Unexpected request: ${path}`);
      },
    });
    setSession(transport);
    seedInbox([
      {
        id: 10,
        kind: 'note',
        title: 'Garden note',
        slug: 'garden',
        revision: 1,
        parentId: 99,
        file: null,
      },
    ]);

    const screen = mount(createElement(InboxScreen));

    try {
      const noteRow = [...screen.host.querySelectorAll('button')].find((el) =>
        el.textContent?.includes('Garden note'),
      );
      assert.ok(noteRow !== undefined);

      act(() => {
        noteRow.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true }));
      });
      const archiveButton = [...screen.host.querySelectorAll('button')].find(
        (el) => el.getAttribute('aria-label') === 'Archive',
      );
      assert.ok(archiveButton !== undefined);

      act(() => {
        archiveButton.click();
      });
      await settle();

      assert.deepEqual(archivedIds, [10]);
      // Immediately after the fast refetch empties the list, the populated page holds briefly
      // (with 0 rows) rather than flashing empty -> populated -> empty.
      assert.equal(screen.host.querySelector('[data-testid="inbox-empty"]'), null);
      assert.ok(!screen.text().includes('Garden note'));

      await wait(280);
      assert.ok(screen.host.querySelector('[data-testid="inbox-empty"]') !== null);
    } finally {
      screen.unmount();
    }
  });

  it('does not flicker or reappear a moved item when refetch is slower than LEAVE_MS', async () => {
    let items = [
      {
        id: 10,
        type: 'resource',
        kind: 'note',
        parentId: 99,
        slug: 'garden',
        revision: 1,
        title: 'Garden note',
        description: '',
        tags: [],
        active: false,
        archived: false,
        isFavorite: false,
        updatedAt: '2026-10-19T10:42:07.123Z',
      },
    ];
    let releaseRefetch = () => {};
    const transport = createTransport({
      endpoint: ENDPOINT,
      apiKey: KEY,
      fetch: async (url, init) => {
        const path = String(url);
        if (path.endsWith('/list')) {
          const body = JSON.parse(init.body);
          if (body.recursive === true) {
            return new Response(
              JSON.stringify({
                items: [
                  {
                    id: 99,
                    type: 'area',
                    kind: null,
                    systemRole: 'inbox',
                    parentId: null,
                    slug: 'inbox',
                    revision: 1,
                    title: 'Inbox',
                    description: '',
                    tags: [],
                    active: false,
                    archived: false,
                    isFavorite: false,
                    updatedAt: '2026-10-19T10:42:07.123Z',
                  },
                ],
                skip: 0,
                limit: 50,
                hasMore: false,
                archivedLeftOut: false,
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          await new Promise((resolve) => {
            releaseRefetch = resolve;
          });
          return new Response(
            JSON.stringify({
              items,
              skip: 0,
              limit: 50,
              hasMore: false,
              archivedLeftOut: false,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        throw new Error(`Unexpected request: ${path}`);
      },
    });
    setSession(transport);
    seedInbox([
      {
        id: 10,
        kind: 'note',
        title: 'Garden note',
        slug: 'garden',
        revision: 1,
        parentId: 99,
        file: null,
      },
    ]);

    const screen = mount(createElement(InboxScreen));

    try {
      // Simulate Move finishing and triggering a slow refetch.
      items = [];
      void queryClient.invalidateQueries({ queryKey: inboxListKey(1, INBOX.id) });

      // While the slow refetch is still in flight (> 240ms), the page stays populated without
      // prematurely hiding and then re-showing the row.
      await wait(300);
      assert.equal(screen.host.querySelector('[data-testid="inbox-empty"]'), null);
      assert.ok(screen.text().includes('Garden note'));

      // Once the refetch completes with an empty list, it holds for LEAVE_MS then empties.
      releaseRefetch();
      await wait(40);
      assert.equal(screen.host.querySelector('[data-testid="inbox-empty"]'), null);
      assert.ok(!screen.text().includes('Garden note'));

      await wait(280);
      assert.ok(screen.host.querySelector('[data-testid="inbox-empty"]') !== null);
    } finally {
      screen.unmount();
    }
  });
});

describe('MoveHost mixed-type multi-select', () => {
  it('offers areas only when a mixed selection includes a project', () => {
    seedHierarchy([INBOX, WORK]);
    useSheetsStore.getState().openMove(
      [
        {
          id: 10,
          kind: 'note',
          title: 'Garden note',
          slug: 'garden',
          revision: 1,
          parentId: 99,
          mediaType: null,
        },
        {
          id: 11,
          kind: 'project',
          title: 'Lisbon trip',
          slug: 'lisbon',
          revision: 2,
          parentId: 99,
          mediaType: null,
        },
      ],
      () => {},
    );

    const screen = mount(createElement(RequestHost));

    try {
      assert.ok(screen.text().includes('Work'), 'areas are offered');
      assert.ok(screen.text().includes('Inbox'), 'Inbox is offered as an area');
      assert.ok(
        !screen.text().includes('Apollo'),
        'projects are excluded when selection includes a project',
      );
    } finally {
      screen.unmount();
    }
  });
});

describe('AddFilesScreen default destination', () => {
  it('defaults to Inbox when opened with startIn = null', () => {
    seedHierarchy([INBOX, WORK]);
    const screen = mount(
      createElement(AddFilesScreen, { visible: true, startIn: null, onClose: () => {} }),
    );

    try {
      const placeChip = screen.host.querySelector('[data-testid="add-files-place"]');
      assert.ok(placeChip !== null);
      assert.equal(placeChip.textContent, 'Inbox');
    } finally {
      screen.unmount();
    }
  });
});

describe('CreateDock context preservation', () => {
  it('pre-selects the route area for a note and project even before its Get answers', async () => {
    setPathname('/area/1');
    seedHierarchy([INBOX, WORK]);
    // Area 1's entity Get is NOT seeded, simulating a slow initial Get.
    const screen = mount(createElement(CreateDock));

    try {
      const createBtn = screen.host.querySelector('[data-testid="create"]');
      assert.ok(createBtn !== null);

      act(() => {
        createBtn.click();
      });
      const newNoteBtn = screen.host.querySelector('[data-testid="new-note"]');
      assert.ok(newNoteBtn !== null);
      act(() => {
        newNoteBtn.click();
      });
      await settle();

      const rows = useUnsentState.getState().rows;
      assert.equal(rows.length, 1);
      assert.deepEqual(
        rows[0].destination,
        { type: 'area', id: 1 },
        'must not fall back to Inbox while Area 1 is loading',
      );

      act(() => {
        createBtn.click();
      });
      const newProjectBtn = screen.host.querySelector('[data-testid="new-project"]');
      assert.ok(newProjectBtn !== null);
      act(() => {
        newProjectBtn.click();
      });

      const sheet = useSheetsStore.getState().open;
      assert.equal(sheet?.kind, 'new-container');
      assert.equal(sheet.containerType, 'project');
      assert.equal(sheet.parentAreaId, 1);
    } finally {
      screen.unmount();
    }
  });

  it('asks instead of choosing Inbox for a new project on a project page whose hierarchy is absent', () => {
    setPathname('/project/20');
    // Hierarchy is intentionally absent (loading/failed).
    const screen = mount(createElement(CreateDock));

    try {
      const createBtn = screen.host.querySelector('[data-testid="create"]');
      assert.ok(createBtn !== null);

      act(() => {
        createBtn.click();
      });
      const newProjectBtn = screen.host.querySelector('[data-testid="new-project"]');
      assert.ok(newProjectBtn !== null);
      act(() => {
        newProjectBtn.click();
      });

      const sheet = useSheetsStore.getState().open;
      assert.equal(sheet?.kind, 'new-container');
      assert.equal(sheet.containerType, 'project');
      assert.equal(sheet.parentAreaId, null);
      assert.equal(sheet.defaultToInbox, false);
    } finally {
      screen.unmount();
    }
  });
});

describe('CaptureScreen late-hierarchy default', () => {
  it('defaults an unplaced draft to Inbox once hierarchy loads, without overwriting an explicit pick', async () => {
    let releaseHierarchy = () => {};
    let hierarchyReady = false;
    const listBody = JSON.stringify({
      items: [
        {
          id: 99,
          type: 'area',
          kind: null,
          systemRole: 'inbox',
          parentId: null,
          slug: 'inbox',
          revision: 1,
          title: 'Inbox',
          description: '',
          tags: [],
          active: false,
          archived: false,
          isFavorite: false,
          updatedAt: '2026-10-19T10:42:07.123Z',
        },
        {
          id: 1,
          type: 'area',
          kind: null,
          parentId: null,
          slug: 'work',
          revision: 1,
          title: 'Work',
          description: '',
          tags: [],
          active: false,
          archived: false,
          isFavorite: false,
          updatedAt: '2026-10-19T10:42:07.123Z',
        },
      ],
      skip: 0,
      limit: 500,
      hasMore: false,
      archivedLeftOut: false,
    });
    setSession(
      createTransport({
        endpoint: ENDPOINT,
        apiKey: KEY,
        fetch: async () => {
          if (!hierarchyReady) {
            await new Promise((resolve) => {
              releaseHierarchy = resolve;
            });
          }

          return new Response(listBody, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      }),
    );

    const draftId = await startDraft({ nodeType: 'resource', kind: 'note', destination: null });
    assert.ok(draftId !== null);

    // Hierarchy is absent when CaptureScreen mounts.
    const screen = mount(createElement(CaptureScreen, { draftId }));

    try {
      const eyebrow = () => screen.host.querySelector('[data-testid="capture-eyebrow"]');
      assert.ok(eyebrow()?.textContent?.includes('Choose a place'));

      // Hierarchy arrives later -> defaults to Inbox.
      hierarchyReady = true;
      releaseHierarchy();
      await wait(40);
      assert.equal(eyebrow()?.textContent, 'Inbox');

      // Explicit user pick replaces Inbox and stays even if hierarchy refreshes again.
      act(() => {
        eyebrow()?.click();
      });
      const workRow = screen.host.querySelector('[aria-label="Work"]');
      assert.ok(workRow !== null);
      act(() => {
        workRow.click();
      });
      await settle();
      assert.equal(eyebrow()?.textContent, 'Work');

      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: scopeKey(1, 'hierarchy') });
      });
      await wait(40);
      assert.equal(eyebrow()?.textContent, 'Work', 'late hierarchy never overwrites explicit pick');
    } finally {
      screen.unmount();
    }
  });
});
