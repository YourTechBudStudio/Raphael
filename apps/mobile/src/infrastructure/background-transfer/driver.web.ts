/**
 * Web stub for the native background uploader.
 *
 * Metro resolves this file on web instead of `driver.ts`, keeping `expo-modules-core` native
 * module lookups out of the web bundle. `apiKey` appears only in the `setCredential` signature.
 */

import type { BackgroundTransferPort, FrozenJob, TransferEvent, TransferJob } from './port.ts';

export const BACKGROUND_TRANSFER_SUPPORTED = false;

export const backgroundTransfer: BackgroundTransferPort = {
  setCredential: (_endpoint: string, _apiKey: string): Promise<void> => Promise.resolve(),
  clearCredential: (): Promise<void> => Promise.resolve(),
  enqueue: (_job: FrozenJob): Promise<void> =>
    Promise.reject(new Error('Background uploads are only available on Android and iOS.')),
  cancel: (_jobId: string): Promise<void> => Promise.resolve(),
  jobs: (): Promise<readonly TransferJob[]> => Promise.resolve([]),
  acknowledge: (_jobId: string): Promise<void> => Promise.resolve(),
  resume: (): Promise<void> => Promise.resolve(),
  onChange:
    (_listener: (event: TransferEvent) => void): (() => void) =>
    () => {},
  beginGracePeriod: (_name?: string): Promise<string | null> => Promise.resolve(null),
  endGracePeriod: (_token: string): Promise<void> => Promise.resolve(),
};
