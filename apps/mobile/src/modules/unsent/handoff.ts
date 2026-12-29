/**
 * Hand-over and settle-and-land coordinator between `raphael.db` and the native background uploader.
 *
 * Implements all twelve hand-over rules (program-design §4.1) unconditionally: freezing immutable
 * jobs, re-enqueueing after crashes, reconciling native journal results, settling and closing
 * superseded request IDs (shared with `runner.ts`), cancelling orphan jobs after server switches,
 * and sweeping orphan staged copies safely.
 */

import type { ClientResult, PreparedRequest, Transport } from '@raphael/client';
import type { PreparedFileCreateInput, PrepareUploadInput } from '@raphael/client/files';
import type { PreparedNoteCreateInput } from '@raphael/client/nodes';
import type { MutationReceipt } from '@raphael/contracts';
import {
  ROOT_PATH,
  type CreateResponse,
  type NodeEntity,
  type SettleResponse,
} from '@raphael/contracts/nodes';

import type {
  BackgroundTransferPort,
  FrozenJob,
  TransferJob,
} from '../../infrastructure/background-transfer/port.ts';
import { codedError, describeError } from '../../infrastructure/errors.ts';
import { storageKeyId } from '../../infrastructure/files/mime.ts';
import type { StagingDirectoryPort } from '../../infrastructure/files/port.ts';
import {
  hasDroppedFileForSlug,
  hasPendingRemovalForSlug,
  isFileUnresolved,
  MAX_ATTEMPTS,
  type PendingFile,
} from './files.ts';
import { parentIdOf, type UnsentRow } from './row.ts';
import type { UnsentStore } from './store.ts';
import {
  transitionDraftJobResult,
  transitionFileJobResult,
  UPLOAD_FAILED_MESSAGE,
} from './transition.ts';

export interface HandoffSession {
  readonly activation: number;
  readonly endpoint: string;
  readonly transport: Transport;
}

export interface NoteLandedEvent {
  readonly kind: 'clean' | 'continued';
  readonly activation: number;
  readonly row: UnsentRow;
  readonly entity?: NodeEntity | undefined;
  readonly receipt: MutationReceipt;
}

export interface FileLandedEvent {
  readonly activation: number;
  readonly parent: { readonly id: number; readonly type: 'note' | 'area' | 'project' };
  readonly dropped: boolean;
}

/** A file that landed under something the server already held, as it was on this phone. */
export interface FileLandingEvent {
  readonly file: PendingFile;
  readonly parentId: number;
  readonly nodeId: number;
  readonly slug: string;
}

export interface HandoffPorts {
  readonly store: UnsentStore;
  readonly transfer: BackgroundTransferPort;
  readonly staging: StagingDirectoryPort;
  readonly session: () => HandoffSession | null;
  readonly online: () => boolean;
  readonly isSealed: () => boolean;
  /** Storage IDs currently being copied in `addFiles`, independent of `unsent_files` rows. */
  readonly activeCopyIds?: () => ReadonlySet<string>;
  readonly settle: (
    transport: Transport,
    requestId: string,
    options: { readonly close: boolean },
  ) => Promise<ClientResult<SettleResponse>>;
  readonly prepareUpload: (
    endpoint: string,
    file: PrepareUploadInput,
  ) => ClientResult<PreparedRequest>;
  readonly prepareFileCreate: (
    endpoint: string,
    request: PreparedFileCreateInput,
  ) => ClientResult<PreparedRequest & { readonly body: string }>;
  readonly prepareNoteCreate: (
    endpoint: string,
    request: PreparedNoteCreateInput,
  ) => ClientResult<PreparedRequest & { readonly body: string }>;
  readonly readCreateAnswer: (raw: {
    readonly status: number;
    readonly body: string;
  }) => ClientResult<CreateResponse>;
  readonly onNoteLanded: (event: NoteLandedEvent) => void;
  /**
   * Called inside the transaction that deletes the landed file's row, so what replaces the row on
   * screen is there before the row goes.
   */
  readonly onFileLanding?: (event: FileLandingEvent) => void;
  readonly onFileLanded: (event: FileLandedEvent) => void;
  /** Called when reconcile or a landing leaves work for the JS runner (cleared jobs, pending edits, drops, or removals). */
  readonly onRunnerWork?: () => void;
  readonly refresh: (activation: number) => void;
  readonly setTimer?: (run: () => void, ms: number) => () => void;
  readonly uuid: () => string;
  readonly now: () => number;
  readonly checkpoint?: (name: string) => void;
  readonly log?: (message: string) => void;
}

export interface LandedTarget {
  readonly entity?: NodeEntity | undefined;
  readonly receipt?: MutationReceipt | undefined;
}

export type SettleOutcome = 'same' | 'fresh' | 'landed' | 'wait';

export type FreezeDraftOutcome =
  | 'frozen'
  | 'already_handed_off'
  | 'landed'
  | 'waiting'
  | 'refused'
  | 'missing';

export interface Handoff {
  reconcile(): Promise<void>;
  handOff(): Promise<void>;
  /** Coalescing reconcile + handOff pass that never drops a wake-up arriving mid-pass. */
  wake(): void;
  /** Resets zero-byte retry backoff (e.g. when returning online or on manual retry). */
  resetZeroByteBackoff(itemId?: string): void;
  /** Freezes a draft with files and hands it off, returning a distinct outcome. */
  freezeDraft(draftId: string): Promise<FreezeDraftOutcome>;
  /** Rule 10: settles unanswered creates (without closing) before opening a note for editing. */
  settleBeforeOpen(): Promise<boolean>;
  /** Shared settle-and-close for row request IDs (used by both hand-over and JS runner). */
  settleRowRequest(row: UnsentRow, changed: boolean): Promise<SettleOutcome>;
  /** Shared settle-and-close for file request IDs (used by both hand-over and JS runner). */
  settleFileRequest(file: PendingFile, changed: boolean): Promise<SettleOutcome>;
  applyLandedNote(rowId: string, requestId: string, landed: LandedTarget): Promise<void>;
  applyLandedFile(fileId: string, requestId: string, landed: LandedTarget): Promise<void>;
  stop(): void;
}

const ZERO_BYTE_BACKOFF_MS = [5_000, 15_000, 60_000] as const;

const receiptFrom = (landed: LandedTarget): MutationReceipt => {
  if (landed.receipt !== undefined) return landed.receipt;
  const entity = landed.entity;

  if (entity === undefined) {
    throw codedError('unsent: landed result missing entity and receipt', 'landed_missing_receipt');
  }

  return {
    id: entity.id,
    slug: entity.slug,
    revision: entity.revision,
    attachments: (entity.attachments ?? []).map((att) => ({ id: att.id, slug: att.slug })),
  };
};

export const createHandoff = (ports: HandoffPorts): Handoff => {
  const { store, transfer, staging } = ports;
  const cp = ports.checkpoint ?? (() => {});
  const log = ports.log ?? ((message: string) => console.warn(message));
  const setTimer =
    ports.setTimer ??
    ((run: () => void, ms: number) => {
      const id = setTimeout(run, ms);

      return () => {
        clearTimeout(id);
      };
    });

  let wakeRunning = false;
  let wakeAgain = false;
  let stopped = false;

  /**
   * Per-item backoff for zero-byte `failed` jobs (capped at `MAX_ATTEMPTS` while online) and
   * transient `settle`/`enqueue` failures (tracked separately so enqueue failures do not eat into
   * the zero-byte limit). Per-item state ensures one item's success never cancels another item's
   * retry timer, and `isHeldBack` prevents immediate re-attempts.
   */
  const retryAttempts = new Map<string, number>();
  const zeroByteAttempts = new Map<string, number>();
  const retryHoldUntil = new Map<string, number>();
  const retryTimers = new Map<string, () => void>();

  const clearItemTimer = (itemId: string): void => {
    retryAttempts.delete(itemId);
    retryHoldUntil.delete(itemId);
    retryTimers.get(itemId)?.();
    retryTimers.delete(itemId);
  };

  const clearItemRetry = (itemId: string): void => {
    zeroByteAttempts.delete(itemId);
    clearItemTimer(itemId);
  };

  const scheduleItemRetry = (itemId: string, cap?: number): 'retry_later' | 'stop_failed' => {
    if (!ports.online()) {
      // Offline: wait for `onBackOnline` without consuming an attempt or scheduling a timer.
      return 'retry_later';
    }
    const counter = cap !== undefined ? zeroByteAttempts : retryAttempts;
    const nextCount = (counter.get(itemId) ?? 0) + 1;

    if (cap !== undefined && nextCount >= cap) {
      clearItemRetry(itemId);

      return 'stop_failed';
    }
    counter.set(itemId, nextCount);
    const delay =
      ZERO_BYTE_BACKOFF_MS[Math.min(nextCount - 1, ZERO_BYTE_BACKOFF_MS.length - 1)] ?? 5_000;

    retryHoldUntil.set(itemId, ports.now() + delay);
    retryTimers.get(itemId)?.();
    if (!stopped && ports.session() !== null) {
      retryTimers.set(
        itemId,
        setTimer(() => {
          retryTimers.delete(itemId);
          retryHoldUntil.delete(itemId);
          wake();
        }, delay),
      );
    }

    return 'retry_later';
  };

  const isHeldBack = (itemId: string): boolean => {
    const until = retryHoldUntil.get(itemId);

    return until !== undefined && ports.now() < until;
  };

  const safeStagingId = (key: string): string => key.split('/', 1)[0] || 'unknown';

  const unlinkKeys = async (keys: readonly string[]): Promise<void> => {
    for (const key of keys) {
      try {
        await staging.removeFromStaging(key);
      } catch (cause) {
        log(
          `unsent: could not remove staged file (${safeStagingId(key)}): ${describeError(cause)}`,
        );
      }
    }
  };

  const applyLandedNote = async (
    rowId: string,
    requestId: string,
    landed: LandedTarget,
  ): Promise<void> => {
    const receipt = receiptFrom(landed);
    const active = ports.session();
    const toUnlink: string[] = [];
    let event: NoteLandedEvent | null = null;
    let reparentedFiles = false;
    let createdRunnerWork = false;

    await store.transact(async (tx) => {
      const row = await tx.getRow({ id: rowId });

      if (row === undefined || row.requestId !== requestId) return;

      const sentFileIds = row.requestFiles ?? [];

      for (const [index, fileId] of sentFileIds.entries()) {
        const file = await tx.getFile(fileId);
        const createdAttachment = receipt.attachments[index];

        if (file?.dropped && createdAttachment !== undefined) {
          await tx.putRemoval({
            fileNodeId: createdAttachment.id,
            parentId: receipt.id,
            slug: createdAttachment.slug,
            error: null,
          });
          createdRunnerWork = true;
        }
        if (file !== undefined) toUnlink.push(file.stagingKey);
        await tx.deleteFile(fileId);
      }

      if (row.op === 'create') {
        if (row.cancel === 'discard') {
          const remaining = await tx.deleteFilesByDraft(rowId);

          for (const file of remaining) toUnlink.push(file.stagingKey);
        } else {
          const remaining = await tx.filesByDraft(rowId);

          if (remaining.length > 0) {
            await tx.reparentDraftFiles(rowId, receipt.id);
            reparentedFiles = true;
            if (remaining.some((file) => file.dropped)) createdRunnerWork = true;
          }
        }
      }

      const confirmed = Math.max(row.sentVersion, row.requestVersion ?? row.version);

      if (row.version <= confirmed || row.cancel === 'discard') {
        if (row.cancel !== 'discard' && active !== null) {
          event = {
            kind: 'clean',
            activation: active.activation,
            row,
            entity: landed.entity,
            receipt,
          };
        }
        await tx.deleteRow(rowId);
      } else {
        if (active !== null) {
          event = {
            kind: 'continued',
            activation: active.activation,
            row,
            entity: landed.entity,
            receipt,
          };
        }
        const nextStatus = row.status === 'conflict' ? 'conflict' : 'pending';

        if (nextStatus === 'pending') createdRunnerWork = true;
        await tx.putRow({
          ...row,
          op: 'edit',
          kind: row.kind ?? (row.nodeType === 'resource' ? 'note' : null),
          nodeId: receipt.id,
          baseRevision: receipt.revision,
          destination: null,
          slug: receipt.slug,
          status: nextStatus,
          error: null,
          failed: false,
          cancel: null,
          sentVersion: confirmed,
          requestId: null,
          requestVersion: null,
          requestFiles: null,
          requestSent: false,
          closing: false,
          jobId: null,
          jobSpec: null,
        });
      }
    });

    clearItemRetry(rowId);
    if (event !== null) ports.onNoteLanded(event);
    await unlinkKeys(toUnlink);
    if (active !== null && event !== null) ports.refresh(active.activation);
    if (reparentedFiles) wake();
    if (createdRunnerWork && !stopped) ports.onRunnerWork?.();
  };

  const applyLandedFile = async (
    fileId: string,
    requestId: string,
    landed: LandedTarget,
  ): Promise<void> => {
    const receipt = receiptFrom(landed);
    const active = ports.session();
    let stagingKeyToUnlink: string | null = null;
    let landedEvent: FileLandedEvent | null = null;
    let createdRemoval = false;

    await store.transact(async (tx) => {
      const file = await tx.getFile(fileId);

      if (file === undefined || file.requestId !== requestId) return;
      if (file.dropped && 'parent' in file.owner) {
        await tx.putRemoval({
          fileNodeId: receipt.id,
          parentId: file.owner.parent.id,
          slug: receipt.slug,
          error: null,
        });
        createdRemoval = true;
      }
      stagingKeyToUnlink = file.stagingKey;
      if ('parent' in file.owner && active !== null) {
        landedEvent = {
          activation: active.activation,
          parent: file.owner.parent,
          dropped: file.dropped,
        };
      }
      if ('parent' in file.owner && !file.dropped) {
        ports.onFileLanding?.({
          file,
          parentId: file.owner.parent.id,
          nodeId: receipt.id,
          slug: receipt.slug,
        });
      }
      await tx.deleteFile(fileId);
    });

    clearItemRetry(fileId);
    if (stagingKeyToUnlink !== null) await unlinkKeys([stagingKeyToUnlink]);
    if (landedEvent !== null) {
      ports.onFileLanded(landedEvent);
      ports.refresh((landedEvent as FileLandedEvent).activation);
    }
    if (createdRemoval && !stopped) ports.onRunnerWork?.();
  };

  const applyJobResult = async (job: TransferJob): Promise<void> => {
    const row = store.rows().find((candidate) => candidate.jobId === job.jobId);
    const file =
      row === undefined
        ? store.files().find((candidate) => candidate.jobId === job.jobId)
        : undefined;

    if (row === undefined && file === undefined) return;

    if (row !== undefined) {
      const next = transitionDraftJobResult(row, job, ports.readCreateAnswer);

      if (next.kind === 'landed_note') {
        if (row.requestId !== null) {
          await applyLandedNote(row.id, row.requestId, {
            entity: next.entity,
            receipt: next.receipt,
          });
        }

        return;
      }

      if (next.kind === 'update_draft') {
        const forceStop =
          job.result?.kind === 'failed' &&
          !job.result.bytesSent &&
          scheduleItemRetry(row.id, MAX_ATTEMPTS) === 'stop_failed';

        if (job.result?.kind !== 'failed' || job.result.bytesSent) {
          clearItemRetry(row.id);
        }

        await store.transact(async (tx) => {
          const latest = await tx.getRowByJobId(job.jobId);

          if (latest === undefined) return;
          for (const [fId, uploadId] of Object.entries(job.uploads)) {
            const currentFile = await tx.getFile(fId);

            if (currentFile !== undefined) await tx.putFile({ ...currentFile, uploadId });
          }
          const latestNext = transitionDraftJobResult(latest, job, ports.readCreateAnswer);

          if (latestNext.kind !== 'update_draft') return;
          const updatedRow = forceStop
            ? { ...latestNext.row, failed: true, error: UPLOAD_FAILED_MESSAGE }
            : latestNext.row;

          await tx.putRow(updatedRow);
          if (latestNext.blamedFile !== undefined) {
            const blamed = await tx.getFile(latestNext.blamedFile.id);

            if (blamed !== undefined) {
              await tx.putFile({
                ...blamed,
                status: 'refused',
                reason: latestNext.blamedFile.reason,
                clashHolder: null,
                error: latestNext.blamedFile.error,
                unresolved: isFileUnresolved('refused', blamed.requestSent),
              });
            }
          }
        });
      }

      return;
    }

    if (file !== undefined) {
      const next = transitionFileJobResult(file, job, ports.readCreateAnswer);

      if (next.kind === 'landed_file') {
        if (file.requestId !== null) {
          await applyLandedFile(file.id, file.requestId, {
            entity: next.entity,
            receipt: next.receipt,
          });
        }

        return;
      }

      if (next.kind === 'update_file') {
        const forceStop =
          job.result?.kind === 'failed' &&
          !job.result.bytesSent &&
          scheduleItemRetry(file.id, MAX_ATTEMPTS) === 'stop_failed';

        if (job.result?.kind !== 'failed' || job.result.bytesSent) {
          clearItemRetry(file.id);
        }

        await store.transact(async (tx) => {
          const latest = await tx.getFileByJobId(job.jobId);

          if (latest === undefined) return;
          const latestNext = transitionFileJobResult(latest, job, ports.readCreateAnswer);

          if (latestNext.kind !== 'update_file') return;
          const updatedFile = forceStop
            ? {
                ...latestNext.file,
                status: 'failed' as const,
                reason: 'other' as const,
                error: UPLOAD_FAILED_MESSAGE,
                unresolved: isFileUnresolved('failed', latestNext.file.requestSent),
              }
            : latestNext.file;

          await tx.putFile(updatedFile);
        });
      }
    }
  };

  /**
   * Rules 8 & 9: before sending something different, settle and close the old request ID.
   * Shared by both `handoff.ts` and `runner.ts`.
   */
  const settleRowRequest = async (row: UnsentRow, changed: boolean): Promise<SettleOutcome> => {
    if (row.requestId === null) return 'fresh';
    if (!changed && !row.closing) return 'same';

    if (row.requestSent) {
      const active = ports.session();

      if (active === null || !ports.online()) return 'wait';
      if (!row.closing) {
        await store.transact(async (tx) => {
          const latest = await tx.getRow({ id: row.id });

          if (latest !== undefined && latest.requestId === row.requestId) {
            await tx.putRow({ ...latest, closing: true });
          }
        });
      }
      const res = await ports.settle(active.transport, row.requestId, { close: true });

      cp('js:settle:after-answer');
      if (!res.ok) {
        scheduleItemRetry(row.id);

        return 'wait';
      }
      clearItemRetry(row.id);
      if (res.value.state === 'landed') {
        await applyLandedNote(row.id, row.requestId, { receipt: res.value.receipt });

        return 'landed';
      }
    }

    await store.transact(async (tx) => {
      const latest = await tx.getRow({ id: row.id });

      if (latest !== undefined && latest.requestId === row.requestId) {
        await tx.putRow({
          ...latest,
          requestId: null,
          requestVersion: null,
          requestFiles: null,
          requestSent: false,
          closing: false,
        });
      }
    });

    return 'fresh';
  };

  const settleFileRequest = async (file: PendingFile, changed: boolean): Promise<SettleOutcome> => {
    if (file.requestId === null) return 'fresh';
    if (!changed && !file.closing) return 'same';

    if (file.requestSent) {
      const active = ports.session();

      if (active === null || !ports.online()) return 'wait';
      if (!file.closing) {
        await store.transact(async (tx) => {
          const latest = await tx.getFile(file.id);

          if (latest !== undefined && latest.requestId === file.requestId) {
            await tx.putFile({ ...latest, closing: true });
          }
        });
      }
      const res = await ports.settle(active.transport, file.requestId, { close: true });

      cp('js:settle:after-answer');
      if (!res.ok) {
        scheduleItemRetry(file.id);

        return 'wait';
      }
      clearItemRetry(file.id);
      if (res.value.state === 'landed') {
        await applyLandedFile(file.id, file.requestId, { receipt: res.value.receipt });

        return 'landed';
      }
    }

    await store.transact(async (tx) => {
      const latest = await tx.getFile(file.id);

      if (latest !== undefined && latest.requestId === file.requestId) {
        await tx.putFile({
          ...latest,
          requestId: null,
          requestSent: false,
          closing: false,
          unresolved: false,
        });
      }
    });

    return 'fresh';
  };

  const buildFileJob = (
    endpoint: string,
    file: PendingFile,
    requestId: string,
  ): FrozenJob | { readonly refusedMessage: string } => {
    if (!('parent' in file.owner)) return { refusedMessage: 'File has no server parent.' };
    const preparedUpload = ports.prepareUpload(endpoint, {
      fileName: file.fileName,
      mediaType: file.mediaType,
      sizeBytes: file.sizeBytes,
    });

    if (!preparedUpload.ok) return { refusedMessage: preparedUpload.failure.message };

    const preparedCreate = ports.prepareFileCreate(endpoint, {
      type: 'resource',
      kind: 'file',
      parent: { id: file.owner.parent.id },
      requestId,
      ...(file.replaces === null ? {} : { replaces: file.replaces }),
    });

    if (!preparedCreate.ok) return { refusedMessage: preparedCreate.failure.message };

    return {
      jobId: ports.uuid(),
      requestId,
      endpoint,
      kind: 'file',
      files: [
        {
          id: file.id,
          stagingKey: file.stagingKey,
          upload: preparedUpload.value,
          uploadId: file.uploadId,
        },
      ],
      final: preparedCreate.value,
    };
  };

  const buildDraftJob = (
    endpoint: string,
    row: UnsentRow,
    files: readonly PendingFile[],
    requestId: string,
  ):
    | FrozenJob
    | { readonly refusedMessage: string; readonly blamedFileId?: string | undefined } => {
    const frozenFiles: FrozenJob['files'][number][] = [];

    for (const file of files) {
      const preparedUpload = ports.prepareUpload(endpoint, {
        fileName: file.fileName,
        mediaType: file.mediaType,
        sizeBytes: file.sizeBytes,
      });

      if (!preparedUpload.ok) {
        return { refusedMessage: preparedUpload.failure.message, blamedFileId: file.id };
      }
      frozenFiles.push({
        id: file.id,
        stagingKey: file.stagingKey,
        upload: preparedUpload.value,
        uploadId: file.uploadId,
      });
    }

    const parentId = parentIdOf(row.destination);
    const preparedCreate = ports.prepareNoteCreate(endpoint, {
      type: 'resource',
      kind: 'note',
      parent: parentId === null ? { path: ROOT_PATH } : { id: parentId },
      title: row.title,
      slug: row.slug,
      description: row.description,
      tags: [...row.tags],
      body: { format: 'tiptap', value: row.body as never },
      format: 'tiptap',
      requestId,
    });

    if (!preparedCreate.ok) return { refusedMessage: preparedCreate.failure.message };

    return {
      jobId: ports.uuid(),
      requestId,
      endpoint,
      kind: 'note',
      files: frozenFiles,
      final: preparedCreate.value,
    };
  };

  const enqueueBestEffort = async (itemId: string, job: FrozenJob): Promise<void> => {
    cp('js:handoff:after-mark-before-enqueue');
    try {
      await transfer.enqueue(job);
      clearItemTimer(itemId);
    } catch (cause) {
      // Rule 1: the frozen job is already durable in `raphael.db`; schedule a per-item retry.
      log(
        `unsent: enqueue failed, will retry on reconcile (${job.jobId}): ${describeError(cause)}`,
      );
      scheduleItemRetry(itemId);
    }
    cp('js:handoff:after-enqueue');
  };

  const freezeDraft = async (draftId: string): Promise<FreezeDraftOutcome> => {
    const active = ports.session();

    if (ports.isSealed() || active === null) return 'waiting';
    const row = store.rows().find((candidate) => candidate.id === draftId);

    if (row === undefined) return 'missing';
    if (row.jobId !== null) return 'already_handed_off';
    if (row.op !== 'create' || row.status !== 'pending' || row.failed || row.cancel !== null) {
      return 'waiting';
    }

    const draftFiles = store
      .files()
      .filter((f) => 'draftId' in f.owner && f.owner.draftId === row.id && !f.dropped);

    if (draftFiles.length === 0) return 'missing';

    const fileIds = draftFiles.map((f) => f.id);
    const changed =
      row.requestVersion !== row.version ||
      JSON.stringify(row.requestFiles) !== JSON.stringify(fileIds);
    const settled = await settleRowRequest(row, changed);

    if (settled === 'landed') return 'landed';
    if (settled === 'wait') return 'waiting';

    let jobToEnqueue: FrozenJob | null = null;
    let outcome: FreezeDraftOutcome = 'waiting';

    await store.transact(async (tx) => {
      const latest = await tx.getRow({ id: row.id });

      if (latest === undefined) {
        outcome = 'missing';

        return;
      }
      if (latest.jobId !== null) {
        outcome = 'already_handed_off';

        return;
      }

      const latestFiles = (await tx.filesByDraft(row.id)).filter((f) => !f.dropped);
      const latestIds = latestFiles.map((f) => f.id);

      if (
        latest.version !== row.version ||
        latest.cancel !== null ||
        latest.status !== 'pending' ||
        latest.closing ||
        JSON.stringify(latestIds) !== JSON.stringify(fileIds)
      ) {
        outcome = 'waiting';

        return;
      }

      const requestId = latest.requestId ?? ports.uuid();
      const built = buildDraftJob(active.endpoint, latest, latestFiles, requestId);

      if ('refusedMessage' in built) {
        await tx.putRow({ ...latest, status: 'refused', error: built.refusedMessage });
        if (built.blamedFileId !== undefined) {
          const blamed = await tx.getFile(built.blamedFileId);

          if (blamed !== undefined) {
            await tx.putFile({
              ...blamed,
              status: 'refused',
              reason: 'other',
              clashHolder: null,
              error: built.refusedMessage,
              unresolved: isFileUnresolved('refused', blamed.requestSent),
            });
          }
        }
        outcome = 'refused';

        return;
      }

      await tx.putRow({
        ...latest,
        jobId: built.jobId,
        jobSpec: JSON.stringify(built),
        requestId,
        requestVersion: latest.version,
        requestFiles: latestIds,
      });
      jobToEnqueue = built;
      outcome = 'frozen';
    });

    if (jobToEnqueue !== null) await enqueueBestEffort(row.id, jobToEnqueue);

    return outcome;
  };

  let lastReconcileChanged = false;

  const reconcile = async (): Promise<void> => {
    lastReconcileChanged = false;
    let jobs: readonly TransferJob[];

    try {
      jobs = await transfer.jobs();
    } catch (cause) {
      log(`unsent: could not read native transfer journal: ${describeError(cause)}`);

      return;
    }

    for (const job of jobs) {
      if (job.result === null) continue;
      cp('js:apply:before');
      try {
        await applyJobResult(job);
        lastReconcileChanged = true;
      } catch (cause) {
        log(`unsent: failed to apply job result (${job.jobId}): ${describeError(cause)}`);
        continue;
      }
      cp('js:apply:after-before-ack');
      try {
        await transfer.acknowledge(job.jobId);
      } catch (cause) {
        log(`unsent: failed to acknowledge job (${job.jobId}): ${describeError(cause)}`);
      }
      cp('js:ack:after');
    }

    let liveJobsList: readonly TransferJob[];

    try {
      liveJobsList = await transfer.jobs();
    } catch (cause) {
      log(`unsent: could not re-read native transfer journal: ${describeError(cause)}`);

      return;
    }
    const liveJobs = new Map(liveJobsList.map((j) => [j.jobId, j]));

    for (const row of store.rows()) {
      if (row.jobId === null) continue;
      const live = liveJobs.get(row.jobId);

      try {
        if (live === undefined && row.cancel !== null) {
          await applyJobResult({
            jobId: row.jobId,
            uploads: {},
            finalMayHaveBeenSent: true,
            result: { kind: 'cancelled' },
          });
          lastReconcileChanged = true;
        } else if (live === undefined && row.jobSpec !== null && !isHeldBack(row.id)) {
          const parsed = JSON.parse(row.jobSpec) as FrozenJob;

          await transfer.enqueue(parsed);
          clearItemTimer(row.id);
        } else if (live !== undefined && row.cancel !== null) {
          await transfer.cancel(row.jobId);
        }
      } catch (cause) {
        log(`unsent: reconcile failed for draft job (${row.jobId}): ${describeError(cause)}`);
        scheduleItemRetry(row.id);
      }
    }

    for (const file of store.files()) {
      if (file.jobId === null) continue;
      const live = liveJobs.get(file.jobId);

      try {
        if (live === undefined && file.dropped) {
          await applyJobResult({
            jobId: file.jobId,
            uploads: {},
            finalMayHaveBeenSent: true,
            result: { kind: 'cancelled' },
          });
          lastReconcileChanged = true;
        } else if (live === undefined && file.jobSpec !== null && !isHeldBack(file.id)) {
          const parsed = JSON.parse(file.jobSpec) as FrozenJob;

          await transfer.enqueue(parsed);
          clearItemTimer(file.id);
        } else if (live !== undefined && file.dropped) {
          await transfer.cancel(file.jobId);
        }
      } catch (cause) {
        log(`unsent: reconcile failed for file job (${file.jobId}): ${describeError(cause)}`);
        scheduleItemRetry(file.id);
      }
    }

    // Rule 2: read native jobs FIRST, then compute ownership synchronously from the store so a job
    // frozen during the await is never misclassified as an orphan.
    try {
      const nativeJobs = await transfer.jobs();
      const held = new Set<string>();

      for (const row of store.rows()) if (row.jobId !== null) held.add(row.jobId);
      for (const file of store.files()) if (file.jobId !== null) held.add(file.jobId);

      for (const job of nativeJobs) {
        if (held.has(job.jobId)) continue;
        await transfer.cancel(job.jobId);
        await transfer.acknowledge(job.jobId);
      }
    } catch (cause) {
      log(`unsent: orphan job cleanup failed: ${describeError(cause)}`);
    }

    // Sweep orphan staging directories: list disk FIRST, then read referenced rows and active copy
    // IDs so a copy in progress or a copy that finished during `listStagingIds()` is never deleted.
    try {
      const diskIds = await staging.listStagingIds();
      const referencedIds = new Set(store.files().map((f) => storageKeyId(f.stagingKey)));
      const activeIds = ports.activeCopyIds?.();

      for (const id of diskIds) {
        if (referencedIds.has(id) || activeIds?.has(id)) continue;
        await staging.removeStagingId(id);
      }
    } catch (cause) {
      log(`unsent: staging orphan sweep failed: ${describeError(cause)}`);
    }
  };

  const handOff = async (): Promise<void> => {
    if (ports.isSealed()) return;
    const active = ports.session();

    if (active === null || !ports.online()) return;

    // 1. Standalone and saved-note files: one job per file.
    for (const file of store.files()) {
      if (
        !('parent' in file.owner) ||
        file.jobId !== null ||
        file.dropped ||
        file.status !== 'waiting' ||
        isHeldBack(file.id)
      ) {
        continue;
      }
      if (hasPendingRemovalForSlug(store.removals(), file.owner.parent.id, file.fileName)) {
        continue;
      }
      if (hasDroppedFileForSlug(store.files(), file)) continue;

      const settled = await settleFileRequest(file, false);

      if (settled === 'landed' || settled === 'wait') continue;

      let jobToEnqueue: FrozenJob | null = null;

      await store.transact(async (tx) => {
        const latest = await tx.getFile(file.id);

        if (
          latest === undefined ||
          !('parent' in latest.owner) ||
          latest.jobId !== null ||
          latest.dropped ||
          latest.status !== 'waiting' ||
          latest.closing
        ) {
          return;
        }
        const requestId = latest.requestId ?? ports.uuid();
        const built = buildFileJob(active.endpoint, latest, requestId);

        if ('refusedMessage' in built) {
          await tx.putFile({
            ...latest,
            status: 'refused',
            reason: 'other',
            error: built.refusedMessage,
            unresolved: isFileUnresolved('refused', latest.requestSent),
          });

          return;
        }

        await tx.putFile({
          ...latest,
          jobId: built.jobId,
          jobSpec: JSON.stringify(built),
          requestId,
          handedOff: true,
        });
        jobToEnqueue = built;
      });

      if (jobToEnqueue !== null) await enqueueBestEffort(file.id, jobToEnqueue);
    }

    // 2. New notes with files: one job per draft.
    for (const row of store.rows()) {
      if (
        row.op !== 'create' ||
        row.status !== 'pending' ||
        row.failed ||
        row.jobId !== null ||
        row.cancel !== null ||
        isHeldBack(row.id)
      ) {
        continue;
      }
      const hasFiles = store
        .files()
        .some((f) => 'draftId' in f.owner && f.owner.draftId === row.id && !f.dropped);

      if (!hasFiles) continue;
      await freezeDraft(row.id);
    }
  };

  const runWakeLoop = async (): Promise<void> => {
    if (wakeRunning) {
      wakeAgain = true;

      return;
    }
    wakeRunning = true;

    try {
      for (;;) {
        wakeAgain = false;
        if (stopped) return;
        try {
          await reconcile();
        } catch (cause) {
          log(`unsent: reconcile pass failed: ${describeError(cause)}`);
        }
        if (stopped) return;
        try {
          await handOff();
        } catch (cause) {
          log(`unsent: hand-off pass failed: ${describeError(cause)}`);
        }
        if (!stopped && lastReconcileChanged) ports.onRunnerWork?.();
        if (!wakeAgain) return;
      }
    } finally {
      wakeRunning = false;
      if (wakeAgain && !stopped) void runWakeLoop();
    }
  };

  const wake = (): void => {
    if (stopped) return;
    void runWakeLoop();
  };

  return {
    reconcile,
    handOff,
    wake,

    resetZeroByteBackoff: (itemId) => {
      if (itemId !== undefined) {
        clearItemRetry(itemId);

        return;
      }
      for (const id of [...retryTimers.keys()]) retryTimers.get(id)?.();
      retryTimers.clear();
      retryAttempts.clear();
      zeroByteAttempts.clear();
      retryHoldUntil.clear();
    },

    freezeDraft,

    settleBeforeOpen: async () => {
      const active = ports.session();
      const pendingCreates = store
        .rows()
        .filter((row) => row.op === 'create' && row.requestId !== null);

      if (pendingCreates.length === 0) return true;
      if (active === null || !ports.online()) return false;

      for (const row of pendingCreates) {
        if (row.requestId === null) continue;
        const res = await ports.settle(active.transport, row.requestId, { close: false });

        if (!res.ok) return false;
        if (res.value.state === 'landed') {
          await applyLandedNote(row.id, row.requestId, { receipt: res.value.receipt });
        }
      }

      return true;
    },

    settleRowRequest,
    settleFileRequest,
    applyLandedNote,
    applyLandedFile,

    stop: () => {
      stopped = true;
      for (const cancel of retryTimers.values()) cancel();
      retryTimers.clear();
      retryHoldUntil.clear();
    },
  };
};
