/**
 * Native background-transfer driver for iOS and Android.
 *
 * This is the ONLY file in `apps/mobile/src/` allowed to import the local `RaphaelBackgroundTransfer`
 * native module. Web resolves `driver.web.ts` instead so no native module reference enters the web
 * bundle. `apiKey` appears here solely to pass through to `setCredential`.
 */

import { requireNativeModule } from 'expo';

import { codedError } from '../errors.ts';
import type {
  BackgroundTransferPort,
  FrozenJob,
  TransferEvent,
  TransferJob,
  TransferJobResult,
} from './port.ts';

export const BACKGROUND_TRANSFER_SUPPORTED = true;

interface NativeBackgroundTransferModule {
  setCredential(endpoint: string, apiKey: string): Promise<void>;
  clearCredential(): Promise<void>;
  enqueue(jobJson: string): Promise<void>;
  cancel(jobId: string): Promise<void>;
  jobs(): Promise<string>;
  acknowledge(jobId: string): Promise<void>;
  resume(): Promise<void>;
  beginGracePeriod(name: string): Promise<string | null>;
  endGracePeriod(token: string): Promise<void>;
  addListener(eventName: 'onChange', listener: (event: unknown) => void): { remove(): void };
}

const nativeModule = requireNativeModule<NativeBackgroundTransferModule>(
  'RaphaelBackgroundTransfer',
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const parseResult = (jobId: string, raw: unknown): TransferJobResult | null => {
  if (raw === null || raw === undefined) return null;
  const kind = isRecord(raw) && typeof raw['kind'] === 'string' ? raw['kind'] : '<unknown>';
  if (isRecord(raw) && typeof raw['kind'] === 'string') {
    switch (raw['kind']) {
      case 'answered': {
        const status = raw['status'];
        const body = raw['body'];
        const fileId = raw['fileId'];
        if (
          typeof status === 'number' &&
          typeof body === 'string' &&
          (typeof fileId === 'string' || fileId === null)
        ) {
          return { kind: 'answered', fileId, status, body };
        }
        break;
      }
      case 'failed': {
        const fileId = raw['fileId'];
        const bytesSent = raw['bytesSent'];
        if ((typeof fileId === 'string' || fileId === null) && typeof bytesSent === 'boolean') {
          return { kind: 'failed', fileId, bytesSent };
        }
        break;
      }
      case 'missing_local': {
        const fileId = raw['fileId'];
        if (typeof fileId === 'string') {
          return { kind: 'missing_local', fileId };
        }
        break;
      }
      case 'cancelled':
        return { kind: 'cancelled' };
      default:
        break;
    }
  }
  console.warn(`background-transfer: malformed native result for job ${jobId} (kind=${kind})`);
  throw codedError(
    `Malformed native transfer result for job ${jobId} (kind=${kind}).`,
    'malformed_transfer_result',
  );
};

const parseJob = (raw: unknown): TransferJob | null => {
  if (!isRecord(raw) || typeof raw['jobId'] !== 'string') return null;
  const uploads: Record<string, number> = {};
  if (isRecord(raw['uploads'])) {
    for (const [key, value] of Object.entries(raw['uploads'])) {
      if (typeof value === 'number' && Number.isSafeInteger(value)) {
        uploads[key] = value;
      }
    }
  }
  return {
    jobId: raw['jobId'],
    uploads,
    finalMayHaveBeenSent: raw['finalMayHaveBeenSent'] === true,
    result: parseResult(raw['jobId'], raw['result']),
  };
};

const parseEvent = (raw: unknown): TransferEvent | null => {
  if (!isRecord(raw) || typeof raw['kind'] !== 'string' || typeof raw['jobId'] !== 'string') {
    return null;
  }
  if (raw['kind'] === 'updated') {
    return { kind: 'updated', jobId: raw['jobId'] };
  }
  if (
    raw['kind'] === 'progress' &&
    typeof raw['fileId'] === 'string' &&
    typeof raw['bytesSent'] === 'number' &&
    typeof raw['totalBytes'] === 'number'
  ) {
    return {
      kind: 'progress',
      jobId: raw['jobId'],
      fileId: raw['fileId'],
      bytesSent: raw['bytesSent'],
      totalBytes: raw['totalBytes'],
    };
  }
  return null;
};

export const backgroundTransfer: BackgroundTransferPort = {
  setCredential: (endpoint: string, apiKey: string): Promise<void> =>
    nativeModule.setCredential(endpoint, apiKey),

  clearCredential: (): Promise<void> => nativeModule.clearCredential(),

  enqueue: (job: FrozenJob): Promise<void> => nativeModule.enqueue(JSON.stringify(job)),

  cancel: (jobId: string): Promise<void> => nativeModule.cancel(jobId),

  jobs: async (): Promise<readonly TransferJob[]> => {
    const rawJson = await nativeModule.jobs();
    const parsed: unknown = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    const jobs: TransferJob[] = [];
    for (const entry of parsed) {
      const job = parseJob(entry);
      if (job !== null) jobs.push(job);
    }
    return jobs;
  },

  acknowledge: (jobId: string): Promise<void> => nativeModule.acknowledge(jobId),

  resume: (): Promise<void> => nativeModule.resume(),

  onChange: (listener: (event: TransferEvent) => void): (() => void) => {
    const subscription = nativeModule.addListener('onChange', (raw: unknown) => {
      const event = parseEvent(raw);
      if (event !== null) listener(event);
    });
    return () => {
      subscription.remove();
    };
  },

  beginGracePeriod: (name = 'raphael-sync'): Promise<string | null> =>
    nativeModule.beginGracePeriod(name),

  endGracePeriod: (token: string): Promise<void> => nativeModule.endGracePeriod(token),
};
