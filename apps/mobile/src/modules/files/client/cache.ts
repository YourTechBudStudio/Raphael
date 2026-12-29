/**
 * Lifecycle owner for the disposable open cache and preview cache.
 *
 * Mounted once at process startup in `src/app/_layout.tsx` via `startFiles()`:
 * - Clears both directories on launch; opens and previews wait for that clear before writing.
 * - Subscribes to `useConnectionStore` so disconnect or server switch first cancels the active
 *   open download, all in-flight previews, and the preview queue, and then empties both caches.
 */

import { describeError } from '../../../infrastructure/errors.ts';
import {
  openCache,
  previewCache,
  type OpenCachePort,
  type PreviewCachePort,
} from '../../../infrastructure/files';
import { useConnectionStore } from '../../connection';
import { bindOpenerLaunchWaiter, defaultOpener } from './open.ts';
import { bindPreviewLaunchWaiter, defaultPreviewManager } from './previews.ts';

export interface FilesLifecycleDeps {
  readonly openCache: OpenCachePort;
  readonly previewCache: PreviewCachePort;
  readonly cancelOpener: () => void;
  readonly cancelPreviews: () => void;
  readonly subscribeConnection: (listener: (sessionKey: string | null) => void) => () => void;
  readonly currentSessionKey: () => string | null;
}

const sessionKeyOf = (state: ReturnType<typeof useConnectionStore.getState>): string | null =>
  state.phase.kind === 'active'
    ? `${state.phase.session.activation}:${state.phase.session.connection.connectionId}`
    : null;

export const createFilesLifecycle = (deps: FilesLifecycleDeps) => {
  let started = false;
  let launchClear: Promise<void> = Promise.resolve();
  let unsubscribe: (() => void) | null = null;

  const wipeCaches = async (): Promise<void> => {
    await Promise.all([
      deps.openCache.clearCache().catch((err) => {
        console.warn('files: failed to clear open cache', { reason: describeError(err) });
      }),
      deps.previewCache.clearCache().catch((err) => {
        console.warn('files: failed to clear preview cache', { reason: describeError(err) });
      }),
    ]);
  };

  const handleDisconnectOrSwitch = async (): Promise<void> => {
    // Cancel in-flight work and queues BEFORE emptying directories so no late completion writes back.
    deps.cancelOpener();
    deps.cancelPreviews();
    await wipeCaches();
  };

  const start = async (): Promise<void> => {
    if (started) return launchClear;
    started = true;

    let previousKey = deps.currentSessionKey();
    unsubscribe = deps.subscribeConnection((nextKey) => {
      if (nextKey === previousKey) return;
      const hadSession = previousKey !== null;
      previousKey = nextKey;
      if (hadSession) {
        void handleDisconnectOrSwitch();
      }
    });

    launchClear = wipeCaches();
    await launchClear;
  };

  const waitForLaunchClear = (): Promise<void> => launchClear;

  const stop = (): void => {
    unsubscribe?.();
    unsubscribe = null;
    started = false;
  };

  return { start, waitForLaunchClear, handleDisconnectOrSwitch, stop };
};

const defaultLifecycle = createFilesLifecycle({
  openCache,
  previewCache,
  cancelOpener: () => {
    defaultOpener.cancelAndReset();
  },
  cancelPreviews: () => {
    defaultPreviewManager.cancelAllAndReset();
  },
  currentSessionKey: () => sessionKeyOf(useConnectionStore.getState()),
  subscribeConnection: (listener) =>
    useConnectionStore.subscribe((state) => {
      listener(sessionKeyOf(state));
    }),
});

bindOpenerLaunchWaiter(() => defaultLifecycle.waitForLaunchClear());
bindPreviewLaunchWaiter(() => defaultLifecycle.waitForLaunchClear());

export const startFiles = (): Promise<void> => defaultLifecycle.start();
