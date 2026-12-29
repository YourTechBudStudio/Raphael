/**
 * Sends text rows (file-less creates and edits), finishes stopped notes and dropped files, and
 * sends durable attachment removals, one request at a time.
 *
 * Delegates all request-ID settling and landing to the single settle-and-land coordinator in
 * `handoff.ts`, and notifies `onWorkReady` whenever a removal or landed note may unblock waiting
 * background file uploads.
 */

import { retryable, type ClientFailure, type ClientResult, type Transport } from '@raphael/client';
import type { MutationReceipt } from '@raphael/contracts';
import {
  ROOT_PATH,
  type CreateRequestInput,
  type FileDeleteResponse,
  type NodeEntity,
  type UpdateRequestInput,
} from '@raphael/contracts/nodes';

import { describeError } from '../../infrastructure/errors.ts';
import { isRemovalDomainRefusal, type PendingFile, type PendingRemoval } from './files.ts';
import type { LandedTarget, SettleOutcome } from './handoff.ts';
import { parentIdOf, sentKind, type UnsentRow } from './row.ts';
import type { UnsentStore } from './store.ts';
import { transition, type Answer, type Step, type SyncOutcome } from './transition.ts';

type EntityResult = Promise<ClientResult<{ readonly entity: NodeEntity }>>;

export interface RunnerSession {
  readonly activation: number;
  readonly transport: Transport;
}

export interface RunnerPorts {
  readonly store: UnsentStore;
  /** The session to send under, or null when there is none. */
  readonly session: () => RunnerSession | null;
  readonly online: () => boolean;
  readonly create: (transport: Transport, request: CreateRequestInput) => EntityResult;
  readonly update: (transport: Transport, request: UpdateRequestInput) => EntityResult;
  /** Used only for `409 revision_conflict` on edits to check whether server text already equals ours. */
  readonly get: (transport: Transport, target: { readonly id: number }) => EntityResult;
  readonly deleteFile: (
    transport: Transport,
    target: { readonly id: number },
  ) => Promise<ClientResult<FileDeleteResponse>>;
  /** Shared settle-and-close for row request IDs (from `handoff.ts`). */
  readonly settleRowRequest: (row: UnsentRow, changed: boolean) => Promise<SettleOutcome>;
  /** Shared settle-and-close for file request IDs (from `handoff.ts`). */
  readonly settleFileRequest: (file: PendingFile, changed: boolean) => Promise<SettleOutcome>;
  /** Shared landed-note handler (from `handoff.ts`). */
  readonly onNoteLanded: (rowId: string, requestId: string, landed: LandedTarget) => Promise<void>;
  /** The server holds `entity` as ours (for `409 revision_conflict` sameContent match). */
  readonly cache: (entity: NodeEntity, activation: number) => void;
  readonly patchCacheFromReceipt: (
    row: UnsentRow,
    receipt: MutationReceipt,
    activation: number,
  ) => void;
  readonly onRemovalRefused?: (removal: PendingRemoval, failure: ClientFailure) => void;
  /** Called after a removal or note save may unblock waiting hand-offs (e.g. rule 12). */
  readonly onWorkReady?: () => void;
  readonly unlinkStaging?: (stagingKey: string) => Promise<void>;
  /** Something was saved: refresh the lists that may show it. */
  readonly refresh: (activation: number) => void;
  /** Called inside the transaction that deletes a finished removal, before its row goes. */
  readonly onRemovalLanding?: (removal: PendingRemoval) => void;
  /** A stored attachment was removed or refused: refresh only `attachments` on the cached note. */
  readonly refreshNoteAttachments?: (parentId: number, activation: number) => void;
  readonly beginGracePeriod?: (name?: string) => Promise<string | null>;
  readonly endGracePeriod?: (token: string) => Promise<void>;
  readonly setTimer: (run: () => void, ms: number) => () => void;
  readonly uuid: () => string;
  readonly checkpoint?: (name: string) => void;
}

/** Waits after consecutive retryable failures. Any success starts again from the first. */
export const BACKOFF_MS = [5_000, 15_000, 60_000, 300_000] as const;

export const OFFLINE_MESSAGE = 'Can’t reach your server.';

/** What `sync(id)` hears: the row's first outcome, and the entity when it was saved. */
export interface Synced {
  readonly outcome: SyncOutcome;
  readonly entity: NodeEntity | null;
}

export interface Runner {
  /** Sends whatever is pending, unless backing off after a failure. */
  wake(): void;
  /** Sends now, backoff or not: launch, foreground, reachability returning. */
  kick(): void;
  /** Sends `id` now and resolves with its first outcome. Resolves at once while offline. */
  sync(id: string): Promise<Synced>;
  /** Runs one synchronous pass of text saves, cancels, dropped files, and removals. For tests. */
  runOnce(): Promise<void>;
  stop(): void;
}

export const createRunner = (ports: RunnerPorts): Runner => {
  const { store } = ports;
  const cp = ports.checkpoint ?? (() => {});
  let running = false;
  let again = false;
  let stopped = false;
  let failures = 0;
  let backingOff: (() => void) | null = null;
  const waiters = new Map<string, Array<(synced: Synced) => void>>();

  const resolve = (id: string, synced: Synced): void => {
    const waiting = waiters.get(id) ?? [];

    waiters.delete(id);
    for (const done of waiting) done(synced);
  };

  const withGrace = async <T>(name: string, work: () => Promise<T>): Promise<T> => {
    const token = (await ports.beginGracePeriod?.(name).catch(() => null)) ?? null;

    try {
      return await work();
    } finally {
      if (token !== null) {
        await ports.endGracePeriod?.(token).catch(() => undefined);
      }
    }
  };

  const sendTextRequest = (
    transport: Transport,
    row: UnsentRow,
    requestId: string,
  ): EntityResult => {
    if (row.op === 'edit') {
      return ports.update(transport, {
        target: { id: row.nodeId ?? 0 },
        revision: row.baseRevision ?? 0,
        title: row.title,
        description: row.description,
        slug: row.slug,
        tags: [...row.tags],
        body: { format: 'tiptap', value: row.body as never },
        format: 'tiptap',
        requestId,
      });
    }

    const parentId = parentIdOf(row.destination);
    const common = {
      parent: parentId === null ? { path: ROOT_PATH } : { id: parentId },
      title: row.title,
      slug: row.slug,
      description: row.description,
      tags: [...row.tags],
      body: { format: 'tiptap' as const, value: row.body as never },
      format: 'tiptap' as const,
      requestId,
    };

    return ports.create(
      transport,
      row.nodeType === 'resource'
        ? { type: 'resource', kind: sentKind(row) ?? 'note', ...common }
        : { type: row.nodeType, ...common },
    );
  };

  const applyRowStep = async (
    session: RunnerSession,
    sent: UnsentRow,
    answer: Answer,
  ): Promise<Step | null> => {
    let step = null as Step | null;

    await store.transact(async (tx) => {
      const row = await tx.getRow({ id: sent.id });

      if (row === undefined) return;
      if (sent.requestId !== null && row.requestId !== sent.requestId) return;

      step = transition(row, sent, answer);
      if (step.entity !== null) {
        ports.cache(step.entity, session.activation);
      } else if (step.receipt !== null && step.row === null) {
        ports.patchCacheFromReceipt(row, step.receipt, session.activation);
      }

      if (step.row === null) await tx.deleteRow(row.id);
      else await tx.putRow(step.row);
    });

    if (answer.kind === 'saved' || answer.kind === 'landed' || step?.outcome === 'saved') {
      ports.refresh(session.activation);
    }

    return step;
  };

  const finishStop = async (row: UnsentRow): Promise<boolean> => {
    const state = await ports.settleRowRequest(row, true);

    if (state === 'landed') return true;
    if (state === 'wait') return false;

    cp('js:cancel:before-finish');
    const toUnlink: string[] = [];

    await store.transact(async (tx) => {
      const latest = await tx.getRow({ id: row.id });

      if (
        latest === undefined ||
        latest.cancel === null ||
        latest.jobId !== null ||
        latest.requestId !== null
      ) {
        return;
      }
      if (latest.cancel === 'edit') {
        await tx.putRow({
          ...latest,
          status: 'draft',
          cancel: null,
          failed: false,
          error: null,
        });
      } else {
        const droppedFiles = await tx.deleteFilesByDraft(latest.id);

        for (const f of droppedFiles) toUnlink.push(f.stagingKey);
        await tx.deleteRow(latest.id);
      }
    });

    for (const key of toUnlink) {
      await ports.unlinkStaging?.(key).catch(() => undefined);
    }

    return true;
  };

  const dispatchText = async (
    session: RunnerSession,
    candidate: UnsentRow,
  ): Promise<{ readonly step: Step | null; readonly wait: boolean }> => {
    if (candidate.op === 'edit' && candidate.version === candidate.sentVersion) {
      await store.transact(async (tx) => {
        const latest = await tx.getRow({ id: candidate.id });

        if (latest !== undefined && latest.version === latest.sentVersion) {
          await tx.deleteRow(latest.id);
        }
      });

      return { step: { row: null, entity: null, receipt: null, outcome: 'saved' }, wait: false };
    }

    const changed =
      candidate.requestVersion !== candidate.version || (candidate.requestFiles?.length ?? 0) > 0;
    const settled = await ports.settleRowRequest(candidate, changed);

    if (settled === 'landed') {
      return { step: { row: null, entity: null, receipt: null, outcome: 'saved' }, wait: false };
    }
    if (settled === 'wait') {
      return { step: null, wait: true };
    }

    let sent: UnsentRow | null = null;

    await store.transact(async (tx) => {
      const latest = await tx.getRow({ id: candidate.id });

      if (
        latest === undefined ||
        latest.cancel !== null ||
        latest.status !== 'pending' ||
        latest.closing ||
        latest.version !== candidate.version ||
        latest.jobId !== null
      ) {
        return;
      }
      const requestId =
        settled === 'same' && latest.requestId !== null ? latest.requestId : ports.uuid();
      const stamped: UnsentRow = {
        ...latest,
        requestId,
        requestVersion: latest.version,
        requestFiles: [],
        requestSent: true,
      };

      await tx.putRow(stamped);
      sent = stamped;
    });

    if (sent === null) return { step: null, wait: false };
    const frozenSent: UnsentRow = sent;

    cp('js:text:before-send');
    const sentResult = await withGrace('raphael-text-save', () =>
      sendTextRequest(session.transport, frozenSent, frozenSent.requestId ?? ports.uuid()),
    );

    cp('js:text:after-commit-before-apply');

    if (sentResult.ok) {
      if (frozenSent.requestId !== null) {
        await ports.onNoteLanded(frozenSent.id, frozenSent.requestId, {
          entity: sentResult.value.entity,
        });
      }
      cp('js:text:after-apply');

      return {
        step: { row: null, entity: sentResult.value.entity, receipt: null, outcome: 'saved' },
        wait: false,
      };
    }

    const { failure } = sentResult;

    if (
      failure.kind === 'http' &&
      failure.code === 'request_settled' &&
      failure.details?.state === 'landed' &&
      failure.details.receipt !== undefined &&
      frozenSent.requestId !== null
    ) {
      await ports.onNoteLanded(frozenSent.id, frozenSent.requestId, {
        receipt: failure.details.receipt,
      });

      return {
        step: { row: null, entity: null, receipt: failure.details.receipt, outcome: 'saved' },
        wait: false,
      };
    }

    // Content comparison is kept ONLY for `409 revision_conflict` on edits: if the server's text
    // already equals ours, count it as saved.
    if (
      failure.kind === 'http' &&
      failure.code === 'revision_conflict' &&
      frozenSent.op === 'edit' &&
      frozenSent.nodeId !== null
    ) {
      const found = await ports.get(session.transport, { id: frozenSent.nodeId });
      const answer: Answer = found.ok
        ? { kind: 'found', entity: found.value.entity }
        : { kind: 'failed', failure: found.failure };
      const step = await applyRowStep(session, frozenSent, answer);

      return { step, wait: false };
    }

    const step = await applyRowStep(session, frozenSent, { kind: 'failed', failure });

    return { step, wait: false };
  };

  const processDropsAndRemovals = async (session: RunnerSession): Promise<boolean> => {
    let hitRetryable = false;
    /** Something that held a name is settled, so a file waiting for the name can go (rule 12). */
    let nameFreed = false;

    for (const file of store.files()) {
      if (!file.dropped || file.jobId !== null) continue;
      if ('draftId' in file.owner) {
        const draftId = file.owner.draftId;
        const draft = store.rows().find((r) => r.id === draftId);

        if (draft !== undefined && (draft.jobId !== null || draft.requestSent)) continue;
      }

      const settled = await ports.settleFileRequest(file, true);

      if (settled === 'landed') continue;
      if (settled === 'wait') {
        hitRetryable = true;
        continue;
      }

      let unlinkKey: string | null = null;

      await store.transact(async (tx) => {
        const latest = await tx.getFile(file.id);

        if (latest !== undefined && latest.dropped && latest.jobId === null) {
          unlinkKey = latest.stagingKey;
          await tx.deleteFile(latest.id);
        }
      });
      nameFreed = true;

      if (unlinkKey !== null) {
        await ports.unlinkStaging?.(unlinkKey).catch(() => undefined);
      }
    }

    for (const removal of store.removals()) {
      const answer = await withGrace('raphael-remove-file', () =>
        ports.deleteFile(session.transport, { id: removal.fileNodeId }),
      );

      cp('js:delete:after-commit');
      if (answer.ok) {
        await store.transact(async (tx) => {
          ports.onRemovalLanding?.(removal);
          await tx.deleteRemoval(removal.fileNodeId);
        });
        nameFreed = true;
        ports.refresh(session.activation);
        ports.refreshNoteAttachments?.(removal.parentId, session.activation);
        continue;
      }

      if (isRemovalDomainRefusal(answer.failure)) {
        await store.transact(async (tx) => {
          await tx.deleteRemoval(removal.fileNodeId);
        });
        nameFreed = true;
        ports.refresh(session.activation);
        ports.refreshNoteAttachments?.(removal.parentId, session.activation);
        ports.onRemovalRefused?.(removal, answer.failure);
        continue;
      }

      await store.transact(async (tx) => {
        await tx.putRemoval({ ...removal, error: answer.failure.message });
      });
      if (retryable(answer.failure) || answer.failure.kind === 'bad_response') {
        hitRetryable = true;
      }
    }

    if (nameFreed) ports.onWorkReady?.();

    return hitRetryable;
  };

  const backOff = (): void => {
    const wait = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)] ?? 0;

    failures += 1;
    backingOff?.();
    backingOff = ports.setTimer(() => {
      backingOff = null;
      void pump();
    }, wait);
  };

  const hasDraftFiles = (draftId: string): boolean =>
    store.files().some((f) => 'draftId' in f.owner && f.owner.draftId === draftId && !f.dropped);

  const isRunnerActionable = (row: UnsentRow): boolean => {
    if (row.jobId !== null) return false;
    if (row.cancel !== null) return true;
    if (row.status !== 'pending' || row.failed) return false;
    if (row.op === 'create' && hasDraftFiles(row.id)) return false;

    return true;
  };

  const nextActionableRow = (): UnsentRow | undefined => store.rows().find(isRunnerActionable);

  const pump = async (): Promise<void> => {
    if (running) {
      again = true;

      return;
    }
    running = true;

    try {
      for (;;) {
        again = false;
        const session = ports.session();

        if (stopped || session === null || !ports.online()) return;

        const next = nextActionableRow();

        if (next === undefined) {
          try {
            const dropBackedOff = await processDropsAndRemovals(session);

            if (dropBackedOff) backOff();
          } catch (cause) {
            console.warn('unsent: drop/removal pass failed', { reason: describeError(cause) });
            backOff();
          }

          return;
        }

        if (next.cancel !== null) {
          try {
            const ok = await finishStop(next);

            if (!ok) {
              backOff();

              return;
            }
          } catch (cause) {
            console.warn('unsent: finishStop failed', { reason: describeError(cause) });
            backOff();

            return;
          }
          continue;
        }

        let dispatched: { readonly step: Step | null; readonly wait: boolean };

        try {
          dispatched = await dispatchText(session, next);
        } catch (cause) {
          console.warn('unsent: a send could not be recorded', { reason: describeError(cause) });
          resolve(next.id, { outcome: 'waiting', entity: null });
          backOff();

          return;
        }

        if (dispatched.wait) {
          resolve(next.id, { outcome: 'waiting', entity: null });
          backOff();

          return;
        }

        const { step } = dispatched;

        if (step === null) {
          resolve(next.id, { outcome: 'waiting', entity: null });
          if (store.rows().some((row) => row.id === next.id)) return;
          continue;
        }
        if (step.outcome !== null) {
          resolve(next.id, { outcome: step.outcome, entity: step.entity });
        }
        if (step.outcome === 'waiting') {
          const latest = store.rows().find((row) => row.id === next.id);

          if (latest !== undefined && latest.op === 'create' && hasDraftFiles(latest.id)) {
            ports.onWorkReady?.();
          }
          backOff();

          return;
        }
        if (step.outcome === 'saved') failures = 0;
      }
    } finally {
      running = false;
      if (again && backingOff === null && !stopped) void pump();
    }
  };

  const kick = (): void => {
    backingOff?.();
    backingOff = null;
    void pump();
  };

  return {
    wake: () => {
      if (backingOff === null) void pump();
    },

    kick,

    sync: async (id) => {
      const current = store.rows().find((row) => row.id === id);

      if (
        current === undefined ||
        current.jobId !== null ||
        current.cancel !== null ||
        current.failed ||
        current.status !== 'pending' ||
        (current.op === 'create' && hasDraftFiles(current.id))
      ) {
        return {
          outcome:
            current?.status === 'refused'
              ? 'refused'
              : current?.status === 'conflict'
                ? 'conflict'
                : 'waiting',
          entity: null,
        };
      }

      if (ports.session() === null || !ports.online()) {
        const offline: ClientFailure = {
          kind: 'network',
          effect: 'write',
          delivery: 'not_sent',
          message: OFFLINE_MESSAGE,
        };

        await store.change({ id }, (row) =>
          row === undefined
            ? undefined
            : transition(row, row, { kind: 'failed', failure: offline }).row,
        );

        return { outcome: 'waiting', entity: null };
      }

      const outcome = new Promise<Synced>((done) => {
        waiters.set(id, [...(waiters.get(id) ?? []), done]);
      });

      kick();

      return outcome;
    },

    runOnce: async () => {
      const session = ports.session();

      if (stopped || session === null || !ports.online()) return;

      for (const row of store.rows()) {
        if (row.jobId !== null) continue;
        if (row.cancel !== null) {
          await finishStop(row);
          continue;
        }
        if (row.status !== 'pending' || row.failed) continue;
        if (row.op === 'create' && hasDraftFiles(row.id)) continue;
        await dispatchText(session, row);
      }

      await processDropsAndRemovals(session);
    },

    stop: () => {
      stopped = true;
      backingOff?.();
      backingOff = null;
    },
  };
};
