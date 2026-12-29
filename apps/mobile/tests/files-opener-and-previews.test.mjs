/**
 * Fake-port tests for the shared file opener, preview manager, cache lifecycle, and
 * late-settling native download cleanup after abort/wipe.
 */

import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';

import { installNativeStubs } from './support/native-stub-loader.mjs';

const hooks = installNativeStubs();
after(() => {
  hooks.deregister();
});

const { createFileOpenerController, serverFileKey, stagedFileKey } =
  await import('../src/modules/files/client/open.ts');
const { createPreviewManager } = await import('../src/modules/files/client/previews.ts');
const { createFilesLifecycle } = await import('../src/modules/files/client/cache.ts');
const { nativeFileDownloadSender } = await import('../src/infrastructure/files/driver.ts');
const { mockFiles, resetMockFileSystem, setMockDownloadHandler } =
  await import('./support/stubs/expo-file-system.mjs');
const { UNOPENABLE_ANDROID_MESSAGE, UNOPENABLE_IOS_MESSAGE } =
  await import('../src/modules/files/copy.ts');

const fakeTransport = {
  endpoint: { origin: 'https://example.invalid', basePath: '' },
  timeoutMs: 1000,
};

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const flush = async () => {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

describe('file opener controller', () => {
  const makeFakeEnv = ({ platform = 'ios', waitForLaunchClear = () => Promise.resolve() } = {}) => {
    const entries = new Map();
    const calls = {
      discarded: [],
      evicted: [],
      opened: [],
      openedIn: [],
      cleared: 0,
    };
    let seq = 0;

    const openCache = {
      prepareEntry: async (cacheKey) => {
        entries.set(cacheKey, { temp: true });
        return { temporaryUri: `file:///cache/${cacheKey}.tmp` };
      },
      commitEntry: async (cacheKey, expectedBytes) => {
        const entry = entries.get(cacheKey);
        if (!entry || entry.size !== expectedBytes) {
          entries.delete(cacheKey);
          throw new Error('size mismatch');
        }
        entries.set(cacheKey, { committed: true, size: expectedBytes });
        return { fileUri: `file:///cache/${cacheKey}` };
      },
      discardEntry: async (cacheKey) => {
        calls.discarded.push(cacheKey);
        entries.delete(cacheKey);
      },
      evictCacheOver: async (maxBytes, keepEntryId) => {
        calls.evicted.push({ maxBytes, keepEntryId });
      },
      clearCache: async () => {
        calls.cleared += 1;
        entries.clear();
      },
    };

    const stagingDirectory = {
      copyToStaging: async () => ({ sizeBytes: 0 }),
      resolveStagingUri: (key) => `file:///staging/${key}`,
      existsInStaging: async (key) => key !== 'missing/a.pdf',
      removeFromStaging: async () => undefined,
      listStagingIds: async () => [],
      removeStagingId: async () => undefined,
      clearStaging: async () => undefined,
    };

    let nextViewOutcome = { kind: 'opened' };
    let nextOpenInOutcome = { kind: 'opened' };
    const platformViewer = {
      openDocument: async (input) => {
        calls.opened.push(input);
        return nextViewOutcome;
      },
      openIn: async (fileUri) => {
        calls.openedIn.push(fileUri);
        return nextOpenInOutcome;
      },
    };

    const downloads = [];
    const downloadToFile = async (_transport, target, destUri, signal) => {
      const gate = deferred();
      const cacheKey = destUri.replace(/^file:\/\/\/cache\//u, '').replace(/\.tmp$/u, '');
      downloads.push({ target, destUri, signal, gate, cacheKey });
      signal?.addEventListener('abort', () => {
        gate.resolve({ ok: false, failure: { kind: 'cancelled', message: 'Cancelled.' } });
      });
      return gate.promise;
    };

    const opener = createFileOpenerController({
      openCache,
      stagingDirectory,
      platformViewer,
      getTransport: () => fakeTransport,
      downloadToFile,
      platform,
      waitForLaunchClear,
      newId: () => `0000-000${++seq}`,
    });

    return {
      opener,
      entries,
      calls,
      downloads,
      setViewOutcome: (v) => {
        nextViewOutcome = v;
      },
      setOpenInOutcome: (v) => {
        nextOpenInOutcome = v;
      },
    };
  };

  it('runs one download at a time and cancels when tapping the same file again', async () => {
    const env = makeFakeEnv();
    const target1 = { id: 1, fileName: 'a.pdf', mediaType: 'application/pdf', sizeBytes: 100 };
    const target2 = { id: 2, fileName: 'b.pdf', mediaType: 'application/pdf', sizeBytes: 200 };

    const p1 = env.opener.openServerFile(target1);
    await flush();
    assert.equal(env.opener.getSnapshot().busyKey, serverFileKey(1));
    assert.equal(env.downloads.length, 1);

    // Tapping a different file cancels the first and starts the second.
    const p2 = env.opener.openServerFile(target2);
    await flush();
    assert.equal(env.downloads[0].signal.aborted, true);
    assert.equal(env.opener.getSnapshot().busyKey, serverFileKey(2));
    assert.ok(env.calls.discarded.includes(env.downloads[0].cacheKey));

    // Tapping the currently downloading file cancels it and clears busy state.
    await env.opener.openServerFile(target2);
    await Promise.all([p1, p2]);
    assert.equal(env.downloads[1].signal.aborted, true);
    assert.equal(env.opener.getSnapshot().busyKey, null);
    assert.equal(env.opener.getSnapshot().error, null);
    assert.equal(env.entries.size, 0);
  });

  it('treats a size mismatch as an error and leaves nothing behind', async () => {
    const env = makeFakeEnv();
    const p = env.opener.openServerFile({
      id: 7,
      fileName: 'bad.pdf',
      mediaType: 'application/pdf',
      sizeBytes: 500,
    });
    await flush();
    env.entries.set(env.downloads[0].cacheKey, { size: 123 });
    env.downloads[0].gate.resolve({ ok: true, value: undefined });
    await p;

    assert.equal(env.opener.getSnapshot().busyKey, null);
    assert.equal(env.opener.getSnapshot().error?.key, serverFileKey(7));
    assert.equal(env.entries.size, 0);
    assert.equal(env.calls.opened.length, 0);
  });

  it('evicts cache over limit without ever removing the file just opened', async () => {
    const env = makeFakeEnv();
    const p = env.opener.openServerFile({
      id: 9,
      fileName: 'ok.pdf',
      mediaType: 'application/pdf',
      sizeBytes: 64,
    });
    await flush();
    env.entries.set(env.downloads[0].cacheKey, { size: 64 });
    env.downloads[0].gate.resolve({ ok: true, value: undefined });
    await p;

    assert.equal(env.calls.opened.length, 1);
    assert.equal(env.calls.evicted.length, 1);
    assert.equal(env.calls.evicted[0].keepEntryId, '0000-0001');
  });

  it('shows platform-specific unopenable messages and offers Open in… only on iOS', async () => {
    const ios = makeFakeEnv({ platform: 'ios' });
    ios.setViewOutcome({ kind: 'unopenable' });
    const pIos = ios.opener.openServerFile({
      id: 11,
      fileName: 'mystery.zzqx',
      mediaType: 'application/octet-stream',
      sizeBytes: 22,
    });
    await flush();
    ios.entries.set(ios.downloads[0].cacheKey, { size: 22 });
    ios.downloads[0].gate.resolve({ ok: true, value: undefined });
    await pIos;

    assert.deepEqual(ios.opener.getSnapshot().error, {
      key: serverFileKey(11),
      message: UNOPENABLE_IOS_MESSAGE,
      canOpenIn: true,
    });
    // Dismissing the share sheet keeps the message and Open in… action intact.
    ios.setOpenInOutcome({ kind: 'dismissed' });
    await ios.opener.openIn(serverFileKey(11));
    assert.equal(ios.calls.openedIn.length, 1);
    assert.deepEqual(ios.opener.getSnapshot().error, {
      key: serverFileKey(11),
      message: UNOPENABLE_IOS_MESSAGE,
      canOpenIn: true,
    });

    // Completing the share clears the error.
    ios.setOpenInOutcome({ kind: 'opened' });
    await ios.opener.openIn(serverFileKey(11));
    assert.equal(ios.calls.openedIn.length, 2);
    assert.equal(ios.opener.getSnapshot().error, null);

    const android = makeFakeEnv({ platform: 'android' });
    android.setViewOutcome({ kind: 'unopenable' });
    const pAnd = android.opener.openServerFile({
      id: 12,
      fileName: 'mystery.zzqx',
      mediaType: 'application/octet-stream',
      sizeBytes: 22,
    });
    await flush();
    android.entries.set(android.downloads[0].cacheKey, { size: 22 });
    android.downloads[0].gate.resolve({ ok: true, value: undefined });
    await pAnd;

    assert.deepEqual(android.opener.getSnapshot().error, {
      key: serverFileKey(12),
      message: UNOPENABLE_ANDROID_MESSAGE,
      canOpenIn: false,
    });
    assert.equal(android.entries.size, 0);
  });

  it('waits for launch clear before preparing a cache entry', async () => {
    const launchGate = deferred();
    const env = makeFakeEnv({ waitForLaunchClear: () => launchGate.promise });

    const p = env.opener.openServerFile({
      id: 15,
      fileName: 'early.pdf',
      mediaType: 'application/pdf',
      sizeBytes: 10,
    });
    await flush();
    assert.equal(env.downloads.length, 0, 'download must wait for launch clear');

    launchGate.resolve();
    await flush();
    assert.equal(env.downloads.length, 1);

    env.opener.cancelAndReset();
    await p;
  });

  it('opens staged files directly and reports missing local files', async () => {
    const env = makeFakeEnv();
    await env.opener.openStagedFile({
      id: 'st-1',
      stagingKey: 'abc/report.pdf',
      fileName: 'report.pdf',
      mediaType: 'application/pdf',
    });
    assert.equal(env.calls.opened.length, 1);
    assert.equal(env.calls.opened[0].fileUri, 'file:///staging/abc/report.pdf');

    await env.opener.openStagedFile({
      id: 'st-2',
      stagingKey: 'missing/a.pdf',
      fileName: 'a.pdf',
      mediaType: 'application/pdf',
    });
    assert.equal(env.opener.getSnapshot().error?.key, stagedFileKey('st-2'));
  });

  it('releaseOwner cancels only the download and error belonging to that screen owner', async () => {
    const env = makeFakeEnv();
    const ownerA = Symbol('screen-a');
    const ownerB = Symbol('screen-b');

    const p1 = env.opener.openServerFile(
      { id: 31, fileName: 'a.pdf', mediaType: 'application/pdf', sizeBytes: 100 },
      ownerA,
    );
    await flush();

    // Releasing an unrelated owner does not cancel ownerA's download.
    env.opener.releaseOwner(ownerB);
    assert.equal(env.downloads[0].signal.aborted, false);
    assert.equal(env.opener.getSnapshot().busyKey, serverFileKey(31));

    // Releasing ownerA cancels its download and clears busy state.
    env.opener.releaseOwner(ownerA);
    await p1;
    assert.equal(env.downloads[0].signal.aborted, true);
    assert.equal(env.opener.getSnapshot().busyKey, null);
  });

  it('never logs user filenames or raw native error messages on commit failure, while keeping safe codes', async () => {
    const { codedError, describeError } = await import('../src/infrastructure/errors.ts');
    assert.equal(describeError(new TypeError('sensitive /path/secret.pdf')), 'TypeError');
    assert.equal(
      describeError(codedError('raw /path/secret.pdf', 'ERR_FILESYSTEM_CANNOT_COPY')),
      'Error (ERR_FILESYSTEM_CANNOT_COPY)',
    );
    assert.equal(
      describeError(Object.assign(new Error('raw'), { code: '/unsafe/path/secret.pdf' })),
      'Error',
    );
    assert.equal(describeError('string failure'), 'unknown');

    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...args) => warnings.push(JSON.stringify(args));
    try {
      const env = makeFakeEnv();
      const p = env.opener.openServerFile({
        id: 41,
        fileName: 'secret-tax-return-2026.pdf',
        mediaType: 'application/pdf',
        sizeBytes: 999,
      });
      await flush();
      // Deliberately commit with wrong size (throws Error whose message includes bytes/path details).
      env.entries.set(env.downloads[0].cacheKey, { size: 1 });
      env.downloads[0].gate.resolve({ ok: true, value: undefined });
      await p;

      assert.ok(warnings.length > 0, 'expected commit failure warning');
      for (const line of warnings) {
        assert.ok(!line.includes('secret-tax-return-2026.pdf'), `filename leaked in log: ${line}`);
        assert.ok(!line.includes('size mismatch'), `raw error message leaked in log: ${line}`);
      }
    } finally {
      console.warn = origWarn;
    }
  });
});

describe('preview manager', () => {
  const makePreviewEnv = () => {
    const disk = new Map();
    const downloads = [];
    let maxSeenConcurrent = 0;
    let activeNow = 0;

    const previewCache = {
      prepareEntry: async (fileId) => ({ temporaryUri: `file:///previews/${fileId}.tmp` }),
      commitEntry: async (fileId, _tempUri) => {
        const uri = `file:///previews/${fileId}.jpg`;
        disk.set(fileId, uri);
        return { fileUri: uri };
      },
      discardTemporary: async () => undefined,
      getCachedUri: async (fileId) => disk.get(fileId) ?? null,
      evictCacheOver: async () => undefined,
      clearCache: async () => {
        disk.clear();
      },
    };

    const downloadPreviewToFile = async (_transport, target, destUri, signal) => {
      activeNow += 1;
      maxSeenConcurrent = Math.max(maxSeenConcurrent, activeNow);
      const gate = deferred();
      downloads.push({ id: target.id, destUri, signal, gate });
      signal?.addEventListener('abort', () => {
        gate.resolve({ ok: false, failure: { kind: 'cancelled', message: 'Cancelled' } });
      });
      try {
        return await gate.promise;
      } finally {
        activeNow -= 1;
      }
    };

    const manager = createPreviewManager({
      previewCache,
      getTransport: () => fakeTransport,
      downloadPreviewToFile,
      waitForLaunchClear: () => Promise.resolve(),
    });

    return {
      manager,
      disk,
      downloads,
      getMaxConcurrent: () => maxSeenConcurrent,
    };
  };

  it('limits concurrency to 2, shares one download across subscribers, and drops unmounted queued items', async () => {
    const env = makePreviewEnv();
    const seen1a = [];
    const seen1b = [];

    const u1a = env.manager.subscribe(1, 'image/jpeg', (uri) => seen1a.push(uri));
    const u1b = env.manager.subscribe(1, 'image/jpeg', (uri) => seen1b.push(uri));
    const u2 = env.manager.subscribe(2, 'image/png', () => undefined);
    const u3 = env.manager.subscribe(3, 'image/heic', () => undefined);
    const u4 = env.manager.subscribe(4, 'image/webp', () => undefined);

    await flush();
    assert.equal(env.getMaxConcurrent(), 2);
    assert.equal(env.downloads.length, 2, 'only 2 concurrent downloads should start');
    assert.deepEqual(
      env.downloads.map((d) => d.id),
      [1, 2],
    );

    // Unmount subscriber for queued item 3 before it starts: it must be dropped from queue.
    u3();

    env.downloads[0].gate.resolve({ ok: true, value: undefined });
    await flush();

    // Both subscribers for file 1 received the URI from the single shared download.
    assert.equal(seen1a.at(-1), 'file:///previews/1.jpg');
    assert.equal(seen1b.at(-1), 'file:///previews/1.jpg');
    // File 4 started next; file 3 was skipped!
    assert.deepEqual(
      env.downloads.map((d) => d.id),
      [1, 2, 4],
    );

    env.downloads[1].gate.resolve({ ok: true, value: undefined });
    env.downloads[2].gate.resolve({ ok: true, value: undefined });
    await flush();

    u1a();
    u1b();
    u2();
    u4();
  });

  it('does not repeat failed previews until resetFailedPreviews or cancelAllAndReset', async () => {
    const env = makePreviewEnv();
    const u1 = env.manager.subscribe(10, 'image/jpeg', () => undefined);
    await flush();
    assert.equal(env.downloads.length, 1);

    env.downloads[0].gate.resolve({
      ok: false,
      failure: { kind: 'bad_response', message: 'unavailable' },
    });
    await flush();
    u1();

    // Re-subscribing does not download again while failed.
    const u2 = env.manager.subscribe(10, 'image/jpeg', () => undefined);
    await flush();
    assert.equal(env.downloads.length, 1);

    // Refresh resets failures and triggers a new download.
    env.manager.resetFailedPreviews();
    await flush();
    assert.equal(env.downloads.length, 2);

    env.downloads[1].gate.resolve({ ok: true, value: undefined });
    await flush();
    u2();
  });

  it('re-downloads an evicted preview instead of treating eviction as a failure', async () => {
    const env = makePreviewEnv();
    const seen = [];
    const u1 = env.manager.subscribe(20, 'image/jpeg', (uri) => seen.push(uri));
    await flush();
    env.downloads[0].gate.resolve({ ok: true, value: undefined });
    await flush();
    assert.equal(seen.at(-1), 'file:///previews/20.jpg');
    u1();

    // Simulate disk eviction.
    env.disk.delete(20);

    const u2 = env.manager.subscribe(20, 'image/jpeg', (uri) => seen.push(uri));
    await flush();
    assert.equal(env.downloads.length, 2, 'evicted preview should download again');
    env.downloads[1].gate.resolve({ ok: true, value: undefined });
    await flush();
    assert.equal(seen.at(-1), 'file:///previews/20.jpg');
    u2();
  });

  it('ignores non-previewable media types without hitting the network', async () => {
    const env = makePreviewEnv();
    const seen = [];
    const unsub = env.manager.subscribe(99, 'application/pdf', (uri) => seen.push(uri));
    await flush();
    assert.equal(env.downloads.length, 0);
    assert.deepEqual(seen, [null]);
    unsub();
  });
});

describe('cache lifecycle & late-settling native download cleanup', () => {
  beforeEach(() => {
    resetMockFileSystem();
  });

  it('cancels opener and previews BEFORE wiping directories on disconnect/server switch', async () => {
    const events = [];
    let listener = null;
    const lifecycle = createFilesLifecycle({
      openCache: {
        clearCache: async () => {
          events.push('clear:open');
        },
      },
      previewCache: {
        clearCache: async () => {
          events.push('clear:preview');
        },
      },
      cancelOpener: () => {
        events.push('cancel:opener');
      },
      cancelPreviews: () => {
        events.push('cancel:previews');
      },
      currentSessionKey: () => '1:c1',
      subscribeConnection: (fn) => {
        listener = fn;
        return () => undefined;
      },
    });

    await lifecycle.start();
    events.length = 0;

    listener(null);
    await flush();

    assert.deepEqual(events.slice(0, 2), ['cancel:opener', 'cancel:previews']);
    assert.deepEqual(events.slice(2).sort(), ['clear:open', 'clear:preview']);
    lifecycle.stop();
  });

  it('deletes a file written by a native download that settles AFTER abort and wipe', async () => {
    const nativeGate = deferred();
    const destUri = 'file:///mock-cache/raphael-open/id-late/.download.tmp';

    setMockDownloadHandler(async (_url, dest) => {
      await nativeGate.promise;
      // Native finishes late, AFTER abort and AFTER cache wipe, and writes its file!
      mockFiles.set(dest.uri, { size: 999, lastModified: Date.now() });
      return dest;
    });

    const controller = new AbortController();
    const downloadPromise = nativeFileDownloadSender({
      url: 'https://example.invalid/api/files/get?id=1',
      headers: { authorization: 'Bearer secret' },
      destinationUri: destUri,
      signal: controller.signal,
    });

    // Abort (as happens during a disconnect wipe).
    controller.abort();
    await assert.rejects(downloadPromise, { name: 'AbortError' });

    // Cache wipe happens here.
    mockFiles.clear();

    // Now the native promise finally resolves late and writes the file.
    nativeGate.resolve();
    await flush();

    // Our late-settle cleanup handler must have deleted the leftover file!
    assert.equal(mockFiles.has(destUri), false);
  });
});
