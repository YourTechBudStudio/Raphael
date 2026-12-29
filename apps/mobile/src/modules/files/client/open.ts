/**
 * Shared file opener controller: one active download at a time, temp-then-rename size check,
 * platform viewer handoff, iOS "Open in…", and bounded open-cache eviction.
 */

import type { ClientResult, Transport } from '@raphael/client';
import { downloadToFile } from '@raphael/client/files';
import { randomUUID } from 'expo-crypto';
import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { describeError } from '../../../infrastructure/errors.ts';
import {
  openCache,
  platformViewer,
  stagingDirectory,
  storageKey,
  storageKeyId,
  type OpenCachePort,
  type PlatformViewerPort,
  type StagingDirectoryPort,
} from '../../../infrastructure/files';
import { useConnectionStore } from '../../connection';
import {
  DOWNLOAD_FAILED_MESSAGE,
  GENERIC_OPEN_FAILED_MESSAGE,
  MISSING_STAGED_FILE_MESSAGE,
  NOT_CONNECTED_OPEN_MESSAGE,
  UNOPENABLE_ANDROID_MESSAGE,
  UNOPENABLE_IOS_MESSAGE,
} from '../copy.ts';

export const OPEN_CACHE_MAX_BYTES = 100 * 1024 * 1024;

export interface ServerFileTarget {
  readonly id: number;
  readonly fileName: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
}

export interface StagedFileTarget {
  readonly id: string;
  readonly stagingKey: string;
  readonly fileName: string;
  readonly mediaType: string;
}

/** Stable busy/error lookup keys passed to `FileOpener.isBusy(key)` and matched against `FileOpener.error.key`. */
export const serverFileKey = (nodeId: number): string => `server:${String(nodeId)}`;
export const stagedFileKey = (attachmentId: string): string => `staged:${attachmentId}`;

export interface FileOpenError {
  readonly key: string;
  readonly message: string;
  readonly canOpenIn: boolean;
}

export interface FileOpener {
  readonly openServerFile: (target: ServerFileTarget) => void;
  readonly openStagedFile: (target: StagedFileTarget) => void;
  readonly cancel: () => void;
  readonly dismissError: () => void;
  /** Accepts `serverFileKey(nodeId)` or `stagedFileKey(attachmentId)`. */
  readonly isBusy: (key: string) => boolean;
  /** `canOpenIn` is true on iOS when the file downloaded but cannot be previewed. */
  readonly error: FileOpenError | null;
  readonly openIn: (key: string) => void;
}

export interface FileOpenerDeps {
  readonly openCache: OpenCachePort;
  readonly stagingDirectory: StagingDirectoryPort;
  readonly platformViewer: PlatformViewerPort;
  readonly getTransport: () => Transport | null;
  readonly downloadToFile: (
    transport: Transport,
    target: { readonly id: number },
    destinationUri: string,
    signal?: AbortSignal,
  ) => Promise<ClientResult<void>>;
  readonly platform: 'ios' | 'android' | 'web';
  readonly waitForLaunchClear: () => Promise<void>;
  readonly newId: () => string;
  readonly maxCacheBytes?: number;
}

export interface FileOpenerSnapshot {
  readonly busyKey: string | null;
  readonly error: FileOpenError | null;
}

export interface FileOpenerController {
  readonly getSnapshot: () => FileOpenerSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly openServerFile: (target: ServerFileTarget, owner?: symbol) => Promise<void>;
  readonly openStagedFile: (target: StagedFileTarget, owner?: symbol) => Promise<void>;
  readonly cancel: () => void;
  readonly dismissError: () => void;
  readonly openIn: (key: string) => Promise<void>;
  /** Cancels any active open and clears any error owned by `owner` (called on screen unmount). */
  readonly releaseOwner: (owner: symbol) => void;
  /** Cancels active download and clears all error/unopenable state (used on disconnect/switch). */
  readonly cancelAndReset: () => void;
}

export const createFileOpenerController = (deps: FileOpenerDeps): FileOpenerController => {
  const maxCacheBytes = deps.maxCacheBytes ?? OPEN_CACHE_MAX_BYTES;
  const listeners = new Set<() => void>();

  let busyKey: string | null = null;
  let error: FileOpenError | null = null;
  let errorOwner: symbol | undefined;
  let lastUnopenable: { readonly key: string; readonly fileUri: string } | null = null;
  let active: {
    readonly key: string;
    readonly controller: AbortController;
    readonly cacheKey: string | null;
    readonly token: number;
    readonly owner: symbol | undefined;
  } | null = null;
  let nextToken = 0;

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  const setState = (
    nextBusy: string | null,
    nextError: FileOpenError | null,
    nextErrorOwner?: symbol,
  ): void => {
    const resolvedOwner = nextError === null ? undefined : nextErrorOwner;
    if (busyKey === nextBusy && error === nextError && errorOwner === resolvedOwner) return;
    busyKey = nextBusy;
    error = nextError;
    errorOwner = resolvedOwner;
    notify();
  };

  const abortActive = (): void => {
    if (active === null) return;
    const current = active;
    active = null;
    current.controller.abort();
    if (current.cacheKey !== null) {
      void deps.openCache.discardEntry(current.cacheKey).catch((err) => {
        console.warn('files: failed to discard cancelled open-cache entry', {
          reason: describeError(err),
        });
      });
    }
  };

  const cancel = (): void => {
    if (active === null && busyKey === null) return;
    abortActive();
    setState(null, error, errorOwner);
  };

  const dismissError = (): void => {
    if (error === null) return;
    lastUnopenable = null;
    setState(busyKey, null);
  };

  const releaseOwner = (owner: symbol): void => {
    const ownsActive = active !== null && active.owner === owner;
    const ownsError = error !== null && errorOwner === owner;
    if (!ownsActive && !ownsError) return;
    if (ownsActive) {
      nextToken += 1;
      abortActive();
    }
    if (ownsError) {
      lastUnopenable = null;
    }
    setState(
      ownsActive ? null : busyKey,
      ownsError ? null : error,
      ownsError ? undefined : errorOwner,
    );
  };

  const cancelAndReset = (): void => {
    nextToken += 1;
    abortActive();
    lastUnopenable = null;
    setState(null, null);
  };

  const handleViewOutcome = async (
    key: string,
    fileUri: string,
    outcome: Awaited<ReturnType<PlatformViewerPort['openDocument']>>,
    owner: symbol | undefined,
    cacheKeyToDiscardOnAndroid?: string,
  ): Promise<void> => {
    if (outcome.kind === 'opened' || outcome.kind === 'dismissed') {
      lastUnopenable = null;
      setState(null, null);
      return;
    }

    if (outcome.kind === 'unopenable') {
      if (deps.platform === 'ios') {
        lastUnopenable = { key, fileUri };
        setState(
          null,
          {
            key,
            message: UNOPENABLE_IOS_MESSAGE,
            canOpenIn: true,
          },
          owner,
        );
      } else {
        lastUnopenable = null;
        if (cacheKeyToDiscardOnAndroid !== undefined) {
          await deps.openCache.discardEntry(cacheKeyToDiscardOnAndroid).catch((err) => {
            console.warn('files: failed to discard unopenable cache entry', {
              reason: describeError(err),
            });
          });
        }
        setState(
          null,
          {
            key,
            message: UNOPENABLE_ANDROID_MESSAGE,
            canOpenIn: false,
          },
          owner,
        );
      }
      return;
    }

    lastUnopenable = null;
    setState(
      null,
      {
        key,
        message: outcome.message || GENERIC_OPEN_FAILED_MESSAGE,
        canOpenIn: false,
      },
      owner,
    );
  };

  const openServerFile = async (target: ServerFileTarget, owner?: symbol): Promise<void> => {
    const key = serverFileKey(target.id);

    // Tapping the currently downloading file cancels it and clears busy state.
    if (active !== null && active.key === key) {
      abortActive();
      setState(null, null);
      return;
    }

    abortActive();
    lastUnopenable = null;

    const transport = deps.getTransport();
    if (transport === null) {
      setState(null, { key, message: NOT_CONNECTED_OPEN_MESSAGE, canOpenIn: false }, owner);
      return;
    }

    const token = ++nextToken;
    const controller = new AbortController();
    const entryId = deps.newId();
    const cacheKey = storageKey(entryId, target.fileName);

    active = { key, controller, cacheKey, token, owner };
    setState(key, null);

    try {
      await deps.waitForLaunchClear();
      if (controller.signal.aborted || active?.token !== token) {
        return;
      }

      const { temporaryUri } = await deps.openCache.prepareEntry(cacheKey);
      if (controller.signal.aborted || active?.token !== token) {
        await deps.openCache.discardEntry(cacheKey).catch(() => undefined);
        return;
      }

      const result = await deps.downloadToFile(
        transport,
        { id: target.id },
        temporaryUri,
        controller.signal,
      );

      if (controller.signal.aborted || active?.token !== token) {
        await deps.openCache.discardEntry(cacheKey).catch(() => undefined);
        return;
      }

      if (!result.ok) {
        await deps.openCache.discardEntry(cacheKey).catch(() => undefined);
        if (result.failure.kind === 'cancelled') {
          active = null;
          setState(null, null);
          return;
        }
        active = null;
        setState(
          null,
          {
            key,
            message: result.failure.message || DOWNLOAD_FAILED_MESSAGE,
            canOpenIn: false,
          },
          owner,
        );
        return;
      }

      let fileUri: string;
      try {
        const committed = await deps.openCache.commitEntry(cacheKey, target.sizeBytes);
        fileUri = committed.fileUri;
      } catch (commitError) {
        console.warn('files: open-cache commit failed', {
          stage: 'commit',
          nodeId: target.id,
          reason: describeError(commitError),
        });
        await deps.openCache.discardEntry(cacheKey).catch(() => undefined);
        if (active?.token === token) {
          active = null;
          setState(null, { key, message: DOWNLOAD_FAILED_MESSAGE, canOpenIn: false }, owner);
        }
        return;
      }

      if (controller.signal.aborted || active?.token !== token) {
        await deps.openCache.discardEntry(cacheKey).catch(() => undefined);
        return;
      }

      // Download succeeded and committed; clear active before launching viewer so cancellation
      // no longer applies to the committed cache entry.
      active = null;

      const viewOutcome = await deps.platformViewer.openDocument({
        fileUri,
        fileName: target.fileName,
        mediaType: target.mediaType,
      });

      if (nextToken !== token) {
        return;
      }

      await handleViewOutcome(key, fileUri, viewOutcome, owner, cacheKey);

      // Evict older entries after opening, never deleting the file just opened (or kept for Open in…).
      if (
        viewOutcome.kind === 'opened' ||
        (viewOutcome.kind === 'unopenable' && deps.platform === 'ios')
      ) {
        await deps.openCache.evictCacheOver(maxCacheBytes, storageKeyId(cacheKey)).catch((err) => {
          console.warn('files: open-cache eviction failed', {
            reason: describeError(err),
          });
        });
      }
    } catch (openError) {
      console.warn('files: open local I/O failed', {
        stage: 'open',
        nodeId: target.id,
        reason: describeError(openError),
      });
      await deps.openCache.discardEntry(cacheKey).catch(() => undefined);
      if (active?.token === token) {
        active = null;
        setState(null, { key, message: DOWNLOAD_FAILED_MESSAGE, canOpenIn: false }, owner);
      }
    }
  };

  const openStagedFile = async (target: StagedFileTarget, owner?: symbol): Promise<void> => {
    const key = stagedFileKey(target.id);
    abortActive();
    lastUnopenable = null;

    const token = ++nextToken;
    setState(key, null);

    try {
      const exists = await deps.stagingDirectory.existsInStaging(target.stagingKey);
      if (nextToken !== token) return;
      if (!exists) {
        setState(null, { key, message: MISSING_STAGED_FILE_MESSAGE, canOpenIn: false }, owner);
        return;
      }

      const fileUri = deps.stagingDirectory.resolveStagingUri(target.stagingKey);
      const outcome = await deps.platformViewer.openDocument({
        fileUri,
        fileName: target.fileName,
        mediaType: target.mediaType,
      });
      if (nextToken !== token) return;

      await handleViewOutcome(key, fileUri, outcome, owner);
    } catch (stagedError) {
      console.warn('files: staged open failed', {
        stage: 'open_staged',
        attachmentId: target.id,
        reason: describeError(stagedError),
      });
      if (nextToken === token) {
        setState(null, { key, message: GENERIC_OPEN_FAILED_MESSAGE, canOpenIn: false }, owner);
      }
    }
  };

  const openIn = async (key: string): Promise<void> => {
    if (lastUnopenable === null || lastUnopenable.key !== key) return;
    const { fileUri } = lastUnopenable;
    const outcome = await deps.platformViewer.openIn(fileUri);
    if (outcome.kind === 'opened') {
      lastUnopenable = null;
      setState(busyKey, null);
    } else if (outcome.kind === 'dismissed') {
      // Keep the unopenable message and "Open in…" action so the person can try again without re-downloading.
      return;
    } else if (outcome.kind === 'failed') {
      setState(
        busyKey,
        {
          key,
          message: outcome.message || GENERIC_OPEN_FAILED_MESSAGE,
          canOpenIn: true,
        },
        errorOwner,
      );
    }
  };

  return {
    getSnapshot: () => ({ busyKey, error }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    openServerFile,
    openStagedFile,
    cancel,
    dismissError,
    openIn,
    releaseOwner,
    cancelAndReset,
  };
};

let launchClearWaiter: () => Promise<void> = () => Promise.resolve();

export const bindOpenerLaunchWaiter = (waiter: () => Promise<void>): void => {
  launchClearWaiter = waiter;
};

const currentPlatform = (): 'ios' | 'android' | 'web' =>
  Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'web';

export const defaultOpener = createFileOpenerController({
  openCache,
  stagingDirectory,
  platformViewer,
  getTransport: () => {
    const phase = useConnectionStore.getState().phase;
    return phase.kind === 'active' ? phase.session.transport : null;
  },
  downloadToFile,
  platform: currentPlatform(),
  waitForLaunchClear: () => launchClearWaiter(),
  newId: () => randomUUID(),
});

export function useFileOpener(): FileOpener {
  const ownerRef = useRef<symbol | null>(null);
  ownerRef.current ??= Symbol('file-opener');
  const owner = ownerRef.current;

  const [snapshot, setSnapshot] = useState<FileOpenerSnapshot>(() => defaultOpener.getSnapshot());

  useEffect(() => {
    setSnapshot(defaultOpener.getSnapshot());
    const unsub = defaultOpener.subscribe(() => {
      setSnapshot(defaultOpener.getSnapshot());
    });
    return () => {
      unsub();
      defaultOpener.releaseOwner(owner);
    };
  }, [owner]);

  return {
    openServerFile: (target) => {
      void defaultOpener.openServerFile(target, owner);
    },
    openStagedFile: (target) => {
      void defaultOpener.openStagedFile(target, owner);
    },
    cancel: () => {
      defaultOpener.cancel();
    },
    dismissError: () => {
      defaultOpener.dismissError();
    },
    isBusy: (key) => snapshot.busyKey === key,
    error: snapshot.error,
    openIn: (key) => {
      void defaultOpener.openIn(key);
    },
  };
}
