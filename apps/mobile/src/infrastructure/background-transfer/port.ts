/**
 * Platform-neutral port for the native background uploader and iOS background grace period.
 *
 * No native module is imported here so pure tests, Node outbox tests, and web builds can depend
 * on these contracts without pulling in native Swift/Kotlin code.
 */

import type { PreparedRequest } from '@raphael/client';

/** One staged file inside a frozen background transfer job. */
export interface FrozenJobFile {
  readonly id: string;
  readonly stagingKey: string;
  readonly upload: PreparedRequest;
  readonly uploadId: number | null;
}

/** Immutable once stored. Contains no credential. */
export interface FrozenJob {
  readonly jobId: string;
  readonly requestId: string;
  readonly endpoint: string;
  readonly kind: 'note' | 'file';
  readonly files: readonly FrozenJobFile[];
  readonly final: PreparedRequest & { readonly body: string };
}

/**
 * Terminal outcome of a background transfer job, journaled by native code for JavaScript to apply.
 *
 * For `answered` and `failed`, `fileId` is the file's ID when an upload ended the job, or `null`
 * when the final create request did.
 */
export type TransferJobResult =
  | {
      readonly kind: 'answered';
      readonly fileId: string | null;
      readonly status: number;
      readonly body: string;
    }
  | {
      readonly kind: 'failed';
      readonly fileId: string | null;
      readonly bytesSent: boolean;
    }
  | {
      readonly kind: 'missing_local';
      readonly fileId: string;
    }
  | {
      readonly kind: 'cancelled';
    };

export interface TransferJob {
  readonly jobId: string;
  /** Upload IDs obtained so far, by file ID. */
  readonly uploads: Readonly<Record<string, number>>;
  /** Written before the final request leaves, so a crash never reports "not sent" for one that was. */
  readonly finalMayHaveBeenSent: boolean;
  readonly result: TransferJobResult | null;
}

export type TransferEvent =
  | {
      readonly kind: 'progress';
      readonly jobId: string;
      readonly fileId: string;
      readonly bytesSent: number;
      readonly totalBytes: number;
    }
  | {
      readonly kind: 'updated';
      readonly jobId: string;
    };

export interface BackgroundTransferPort {
  setCredential(endpoint: string, apiKey: string): Promise<void>;
  clearCredential(): Promise<void>;
  /** Idempotent by `jobId`, and durable before it resolves. */
  enqueue(job: FrozenJob): Promise<void>;
  /** Stops the job. The result still reports whether the final request may have been sent. */
  cancel(jobId: string): Promise<void>;
  jobs(): Promise<readonly TransferJob[]>;
  /** Deletes a finished job from the journal. */
  acknowledge(jobId: string): Promise<void>;
  /** Restarts any journaled work that is not running. Called on launch and on every return to the foreground. */
  resume(): Promise<void>;
  onChange(listener: (event: TransferEvent) => void): () => void;
  /**
   * Requests a short system grace period on iOS when the app backgrounds with text or a removal
   * still being sent. Returns a token to pass to `endGracePeriod`, or `null` on Android/web or
   * when iOS declines. iOS ends the period itself if time runs out.
   */
  beginGracePeriod(name?: string): Promise<string | null>;
  endGracePeriod(token: string): Promise<void>;
}
