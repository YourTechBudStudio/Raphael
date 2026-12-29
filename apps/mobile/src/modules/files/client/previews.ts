/**
 * Bounded, deduplicated photo preview downloader and cache manager.
 *
 * Previews are downloaded straight to disk through `@raphael/client`'s `downloadPreviewToFile` so
 * the API key never reaches an image view. At most two preview downloads run at once; queued items
 * with no remaining mounted subscribers are dropped; failed previews are not requested again until
 * `resetFailedPreviews()` or disconnect/restart; eviction is a normal cache miss, not a failure.
 */

import type { ClientResult, Transport } from '@raphael/client';
import { downloadPreviewToFile } from '@raphael/client/files';
import { isPreviewableImageMediaType } from '@raphael/contracts/nodes';
import { useEffect, useState } from 'react';

import { describeError } from '../../../infrastructure/errors.ts';
import { previewCache, type PreviewCachePort } from '../../../infrastructure/files';
import { useConnectionStore } from '../../connection';

export const PREVIEW_CACHE_MAX_BYTES = 50 * 1024 * 1024;
export const MAX_CONCURRENT_PREVIEWS = 2;

export interface PreviewManagerDeps {
  readonly previewCache: PreviewCachePort;
  readonly getTransport: () => Transport | null;
  readonly downloadPreviewToFile: (
    transport: Transport,
    target: { readonly id: number },
    destinationUri: string,
    signal?: AbortSignal,
  ) => Promise<ClientResult<void>>;
  readonly waitForLaunchClear: () => Promise<void>;
  readonly maxCacheBytes?: number;
  readonly maxConcurrent?: number;
}

export interface PreviewManager {
  readonly subscribe: (
    fileId: number,
    mediaType: string,
    listener: (uri: string | null) => void,
  ) => () => void;
  readonly getUri: (fileId: number) => string | null;
  /** Asked for and not to be had, until failures are reset. */
  readonly hasFailed: (fileId: number) => boolean;
  readonly resetFailedPreviews: () => void;
  readonly cancelAllAndReset: () => void;
}

export const createPreviewManager = (deps: PreviewManagerDeps): PreviewManager => {
  const maxCacheBytes = deps.maxCacheBytes ?? PREVIEW_CACHE_MAX_BYTES;
  const maxConcurrent = deps.maxConcurrent ?? MAX_CONCURRENT_PREVIEWS;

  const subscribers = new Map<number, Set<(uri: string | null) => void>>();
  const subscriberMediaTypes = new Map<number, string>();
  const cachedUris = new Map<number, string>();
  const failedIds = new Set<number>();
  const inFlight = new Map<number, AbortController>();
  const queue: number[] = [];
  let generation = 0;

  const notifyFile = (fileId: number, uri: string | null): void => {
    const listeners = subscribers.get(fileId);
    if (listeners === undefined) return;
    for (const listener of listeners) {
      listener(uri);
    }
  };

  const hasSubscribers = (fileId: number): boolean => {
    const set = subscribers.get(fileId);
    return set !== undefined && set.size > 0;
  };

  const removeFromQueue = (fileId: number): void => {
    const idx = queue.indexOf(fileId);
    if (idx !== -1) {
      queue.splice(idx, 1);
    }
  };

  const pump = (): void => {
    while (inFlight.size < maxConcurrent && queue.length > 0) {
      const nextId = queue.shift();
      if (nextId === undefined) break;
      if (!hasSubscribers(nextId)) continue;
      if (inFlight.has(nextId) || failedIds.has(nextId)) continue;
      void runDownload(nextId);
    }
  };

  const enqueue = (fileId: number): void => {
    if (failedIds.has(fileId) || inFlight.has(fileId) || queue.includes(fileId)) return;
    queue.push(fileId);
    pump();
  };

  const runDownload = async (fileId: number): Promise<void> => {
    const myGeneration = generation;
    const controller = new AbortController();
    inFlight.set(fileId, controller);

    let temporaryUri: string | null = null;
    try {
      await deps.waitForLaunchClear();
      if (controller.signal.aborted || generation !== myGeneration || !hasSubscribers(fileId)) {
        return;
      }

      // Check disk cache first: if present and not evicted, reuse without hitting the server.
      const existing = await deps.previewCache.getCachedUri(fileId);
      if (controller.signal.aborted || generation !== myGeneration) return;
      if (existing !== null) {
        cachedUris.set(fileId, existing);
        notifyFile(fileId, existing);
        return;
      }

      // If it was previously cached in memory but evicted from disk, clear stale memory entry.
      cachedUris.delete(fileId);

      const transport = deps.getTransport();
      if (transport === null) return;

      const prepared = await deps.previewCache.prepareEntry(fileId);
      temporaryUri = prepared.temporaryUri;
      if (controller.signal.aborted || generation !== myGeneration) {
        await deps.previewCache.discardTemporary(temporaryUri).catch(() => undefined);
        return;
      }

      const result = await deps.downloadPreviewToFile(
        transport,
        { id: fileId },
        temporaryUri,
        controller.signal,
      );

      if (controller.signal.aborted || generation !== myGeneration) {
        await deps.previewCache.discardTemporary(temporaryUri).catch(() => undefined);
        return;
      }

      if (!result.ok) {
        await deps.previewCache.discardTemporary(temporaryUri).catch(() => undefined);
        if (result.failure.kind !== 'cancelled') {
          failedIds.add(fileId);
          notifyFile(fileId, null);
        }
        return;
      }

      const { fileUri } = await deps.previewCache.commitEntry(fileId, temporaryUri);
      temporaryUri = null;

      if (controller.signal.aborted || generation !== myGeneration) {
        return;
      }

      cachedUris.set(fileId, fileUri);
      notifyFile(fileId, fileUri);

      const keepIds = new Set<number>(subscribers.keys());
      keepIds.add(fileId);
      await deps.previewCache.evictCacheOver(maxCacheBytes, keepIds).catch((err) => {
        console.warn('files: preview-cache eviction failed', { reason: describeError(err) });
      });
    } catch (error) {
      console.warn('files: preview local I/O failed', {
        stage: temporaryUri === null ? 'commit_or_prepare' : 'download_or_commit',
        nodeId: fileId,
        reason: describeError(error),
      });
      if (temporaryUri !== null) {
        await deps.previewCache.discardTemporary(temporaryUri).catch(() => undefined);
      }
      if (!controller.signal.aborted && generation === myGeneration) {
        failedIds.add(fileId);
        notifyFile(fileId, null);
      }
    } finally {
      if (inFlight.get(fileId) === controller) {
        inFlight.delete(fileId);
      }
      if (generation === myGeneration) {
        pump();
      }
    }
  };

  const subscribe = (
    fileId: number,
    mediaType: string,
    listener: (uri: string | null) => void,
  ): (() => void) => {
    if (!isPreviewableImageMediaType(mediaType)) {
      listener(null);
      return () => undefined;
    }

    let set = subscribers.get(fileId);
    if (set === undefined) {
      set = new Set();
      subscribers.set(fileId, set);
    }
    set.add(listener);
    subscriberMediaTypes.set(fileId, mediaType);

    if (failedIds.has(fileId)) {
      listener(null);
    } else {
      const mem = cachedUris.get(fileId);
      if (mem !== undefined) {
        // Verify on disk asynchronously in case eviction removed it; if evicted, re-enqueue.
        const myGen = generation;
        void deps.previewCache.getCachedUri(fileId).then((diskUri) => {
          if (generation !== myGen || !hasSubscribers(fileId)) return;
          if (diskUri !== null) {
            cachedUris.set(fileId, diskUri);
            notifyFile(fileId, diskUri);
          } else {
            cachedUris.delete(fileId);
            notifyFile(fileId, null);
            enqueue(fileId);
          }
        });
      } else {
        enqueue(fileId);
      }
    }

    return () => {
      const current = subscribers.get(fileId);
      if (current === undefined) return;
      current.delete(listener);
      if (current.size === 0) {
        subscribers.delete(fileId);
        subscriberMediaTypes.delete(fileId);
        removeFromQueue(fileId);
      }
    };
  };

  const resetFailedPreviews = (): void => {
    if (failedIds.size === 0) return;
    failedIds.clear();
    for (const [fileId, mediaType] of subscriberMediaTypes.entries()) {
      if (isPreviewableImageMediaType(mediaType) && !cachedUris.has(fileId)) {
        enqueue(fileId);
      }
    }
  };

  const cancelAllAndReset = (): void => {
    generation += 1;
    queue.length = 0;
    for (const controller of inFlight.values()) {
      controller.abort();
    }
    inFlight.clear();
    cachedUris.clear();
    failedIds.clear();
    for (const fileId of subscribers.keys()) {
      notifyFile(fileId, null);
    }
  };

  return {
    subscribe,
    getUri: (fileId) => cachedUris.get(fileId) ?? null,
    hasFailed: (fileId) => failedIds.has(fileId),
    resetFailedPreviews,
    cancelAllAndReset,
  };
};

let previewLaunchClearWaiter: () => Promise<void> = () => Promise.resolve();

export const bindPreviewLaunchWaiter = (waiter: () => Promise<void>): void => {
  previewLaunchClearWaiter = waiter;
};

export const defaultPreviewManager = createPreviewManager({
  previewCache,
  getTransport: () => {
    const phase = useConnectionStore.getState().phase;
    return phase.kind === 'active' ? phase.session.transport : null;
  },
  downloadPreviewToFile,
  waitForLaunchClear: () => previewLaunchClearWaiter(),
});

export const resetFailedPreviews = (): void => {
  defaultPreviewManager.resetFailedPreviews();
};

export interface FilePreview {
  readonly uri: string | null;
  /** On its way, as opposed to not to be had. */
  readonly loading: boolean;
}

const NO_PREVIEW: FilePreview = { uri: null, loading: false };

const previewOf = (id: number | null, uri: string | null): FilePreview =>
  id === null ? NO_PREVIEW : { uri, loading: uri === null && !defaultPreviewManager.hasFailed(id) };

/**
 * `fileId` is null for a file the server does not have yet, which has no preview. While `wanted` is
 * false it is neither asked for nor held.
 */
export function useFilePreview(
  fileId: number | null,
  mediaType: string,
  wanted = true,
): FilePreview {
  const id = isPreviewableImageMediaType(mediaType) ? fileId : null;
  const [preview, setPreview] = useState<FilePreview>(() =>
    previewOf(id, id === null || !wanted ? null : defaultPreviewManager.getUri(id)),
  );

  useEffect(() => {
    setPreview(previewOf(id, id === null || !wanted ? null : defaultPreviewManager.getUri(id)));
    if (id === null || !wanted) return;

    return defaultPreviewManager.subscribe(id, mediaType, (uri) => {
      setPreview(previewOf(id, uri));
    });
  }, [id, mediaType, wanted]);

  return preview;
}
