/**
 * Component tests for Search file filtering/opening, attachment hints on note rows,
 * ListRow.failureAction, and Snackbar action/hold time.
 */

import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, describe, it } from 'node:test';

import { PROTOCOL_VERSION } from '@raphael/contracts/connection';

import { installDom } from './support/browser-dom.mjs';
import { installNativeStubs } from './support/native-stub-loader.mjs';

const hooks = installNativeStubs();
const dom = installDom();
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { QueryClientProvider } = await import('@tanstack/react-query');
const { SearchScreen } = await import('../src/modules/search/components/SearchScreen.tsx');
const { Snackbar } = await import('../src/ui/core/Snackbar.tsx');
const { useConnectionStore } = await import('../src/modules/connection/state/connection.ts');
const { queryClient } = await import('../src/infrastructure/query/query-client.ts');
const { defaultOpener } = await import('../src/modules/files/client/open.ts');
const { navigations, resetNavigations } = await import('./support/stubs/expo-router.mjs');
const { mockFiles, resetMockFileSystem } = await import('./support/stubs/expo-file-system.mjs');
const { resetViewDocumentHandler, setViewDocumentHandler } =
  await import('./support/stubs/react-native-documents-viewer.mjs');

queryClient.setDefaultOptions({
  queries: { retry: false, gcTime: 0 },
  mutations: { retry: false, gcTime: 0 },
});

after(async () => {
  queryClient.clear();
  await new Promise((resolve) => setTimeout(resolve, 0));
  dom.teardown();
  hooks.deregister();
});

const mounted = [];

beforeEach(() => {
  queryClient.clear();
  resetNavigations();
  resetMockFileSystem();
  resetViewDocumentHandler();
  defaultOpener.cancelAndReset();
});

afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
});

const settle = async (step) => {
  await act(async () => {
    step?.();
    await new Promise((resolve) => setTimeout(resolve, 350));
    for (let i = 0; i < 8; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
};

const WORK = {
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
  updatedAt: '2026-12-28T00:00:00.000Z',
};

const FILE_HIT = {
  id: 50,
  type: 'resource',
  kind: 'file',
  parentId: 1,
  slug: 'proposal.pdf',
  revision: 1,
  title: 'proposal.pdf',
  description: '',
  tags: [],
  active: false,
  archived: false,
  isFavorite: false,
  updatedAt: '2026-12-28T00:00:00.000Z',
  file: { fileName: 'proposal.pdf', mediaType: 'application/pdf', sizeBytes: 2048 },
};

const NOTE_WITH_FILES = {
  id: 51,
  type: 'resource',
  kind: 'note',
  parentId: 1,
  slug: 'design-notes',
  revision: 1,
  title: 'Design notes',
  description: '',
  tags: [],
  active: false,
  archived: false,
  isFavorite: false,
  attachmentCount: 3,
  updatedAt: '2026-12-28T00:00:00.000Z',
};

const mountSearch = async (hits, { downloadToFile } = {}) => {
  const searches = [];
  const transport = {
    endpoint: { origin: 'https://example.invalid', basePath: '' },
    timeoutMs: 1000,
    invoke: async (call) => {
      if (call.route.path === '/api/nodes/list') {
        return { ok: true, value: { items: [WORK], skip: 0, limit: 200, hasMore: false } };
      }
      searches.push(call.body);
      return {
        ok: true,
        value: {
          items: hits.map((node) => ({ node })),
          skip: 0,
          limit: 50,
          hasMore: false,
          archivedLeftOut: false,
        },
      };
    },
    downloadToFile:
      downloadToFile ??
      (async (call) => {
        mockFiles.set(call.destinationUri, { size: 2048, lastModified: Date.now() });
        return { ok: true, value: undefined };
      }),
  };

  useConnectionStore.setState({
    phase: {
      kind: 'active',
      rejection: null,
      session: {
        activation: 1,
        transport,
        connection: {
          connectionId: 'c1',
          base: 'https://raphael.example',
          origin: 'https://raphael.example',
          protocolVersion: PROTOCOL_VERSION,
        },
      },
    },
  });

  const host = dom.window.document.createElement('div');
  dom.window.document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      createElement(QueryClientProvider, { client: queryClient }, createElement(SearchScreen)),
    );
  });
  mounted.push(() => {
    act(() => root.unmount());
    host.remove();
  });

  const field = host.querySelector('input[aria-label="Search"]');
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value');
  await settle(() => {
    setter.set.call(field, 'proposal');
    field.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
  await settle();

  return { host, searches };
};

describe('Search files & FilterSheet', () => {
  it('offers the Files filter in FilterSheet and sends kind: file', async () => {
    const { host, searches } = await mountSearch([FILE_HIT]);

    await settle(() => {
      host.querySelector('[aria-label="Filters"]').click();
    });

    const filesChoice = host.querySelector('[aria-label="Files"]');
    assert.ok(filesChoice !== null, 'FilterSheet renders the Files choice');

    await settle(() => {
      filesChoice.click();
    });

    const lastSearch = searches.at(-1);
    assert.deepEqual(lastSearch.filter, { type: 'resource', kind: 'file' });
  });

  it('renders file rows with size, attachment hint on note rows, and opens files in place', async () => {
    const opened = [];
    setViewDocumentHandler(async (opts) => {
      opened.push(opts);
    });

    const { host } = await mountSearch([FILE_HIT, NOTE_WITH_FILES]);

    const rows = [...host.querySelectorAll('[data-testid="search-result"] [role="button"]')];
    const labels = rows.map((row) => row.getAttribute('aria-label'));
    assert.ok(labels[0].includes('proposal.pdf, File, 2 KB'));
    assert.ok(labels[1].includes('Design notes, Note, 3 files'));

    // Tap file row: opens in place without leaving Search.
    await settle(() => {
      rows[0].click();
    });

    assert.equal(navigations.length, 0, 'opening a file must not leave Search');
    assert.equal(opened.length, 1);
  });

  it('renders busy state while downloading and inline failure with Open in… on unopenable iOS file', async () => {
    let releaseDownload;
    const downloadGate = new Promise((resolve) => {
      releaseDownload = resolve;
    });

    setViewDocumentHandler(async () => {
      const err = new Error('unopenable');
      err.code = 'UNABLE_TO_OPEN_FILE_TYPE';
      throw err;
    });

    const { host } = await mountSearch([FILE_HIT], {
      downloadToFile: async (call) => {
        await downloadGate;
        mockFiles.set(call.destinationUri, { size: 2048, lastModified: Date.now() });
        return { ok: true, value: undefined };
      },
    });

    const rowBtn = host.querySelector('[data-testid="search-result"] [role="button"]');
    act(() => {
      rowBtn.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    assert.equal(rowBtn.getAttribute('aria-description'), 'Cancels download');

    releaseDownload();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    assert.ok(host.textContent.includes('This file can’t be previewed here.'));
    const actionBtn = host.querySelector('[data-testid="list-row-failure-action"]');
    assert.ok(
      actionBtn !== null,
      'Open in… action button is rendered outside the row press target',
    );
    assert.equal(actionBtn.getAttribute('aria-label'), 'Open in…');
    assert.equal(
      rowBtn.contains(actionBtn),
      false,
      'failureAction must not be nested inside row button',
    );
  });

  it('cancels an in-flight download when SearchScreen unmounts', async () => {
    let seenSignal;
    const { host } = await mountSearch([FILE_HIT], {
      downloadToFile: async (call) => {
        seenSignal = call.signal;
        return new Promise((resolve) => {
          call.signal?.addEventListener('abort', () => {
            resolve({ ok: false, failure: { kind: 'cancelled', message: 'Cancelled.' } });
          });
        });
      },
    });

    const rowBtn = host.querySelector('[data-testid="search-result"] [role="button"]');
    act(() => {
      rowBtn.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    assert.equal(seenSignal?.aborted, false);

    // Unmount SearchScreen (leaving Search).
    for (const unmount of mounted.splice(0)) unmount();
    assert.equal(seenSignal?.aborted, true);
    assert.equal(defaultOpener.getSnapshot().busyKey, null);
  });
});

describe('Snackbar action and holdMs', () => {
  it('renders an action button when provided and invokes onPress', async () => {
    let pressed = 0;
    let hidden = 0;
    const host = dom.window.document.createElement('div');
    dom.window.document.body.append(host);
    const root = createRoot(host);

    act(() => {
      root.render(
        createElement(Snackbar, {
          message: 'This file can’t be previewed here.',
          action: {
            label: 'Open in…',
            onPress: () => {
              pressed += 1;
            },
          },
          holdMs: 60,
          onHidden: () => {
            hidden += 1;
          },
        }),
      );
    });
    mounted.push(() => {
      act(() => root.unmount());
      host.remove();
    });

    const btn = host.querySelector('[data-testid="snackbar-action"]');
    assert.ok(btn !== null);
    act(() => {
      btn.click();
    });
    assert.equal(pressed, 1);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    assert.equal(hidden, 1);
  });
});
