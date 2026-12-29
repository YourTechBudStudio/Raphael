/**
 * Pure state transitions for text saves (JS runner) and background upload job results.
 *
 * Covers every cell of program-design §4.1 so the entire transition matrix is unit-tested.
 */

import { retryable, type ClientFailure, type ClientResult } from '@raphael/client';
import type { MutationReceipt } from '@raphael/contracts';
import type { CreateResponse, NodeEntity } from '@raphael/contracts/nodes';

import type { TransferJob } from '../../infrastructure/background-transfer';
import {
  isFileUnresolved,
  type ClashHolder,
  type PendingFile,
  type PendingFileReason,
} from './files.ts';
import { nextSlug, sameContent, slugFor, type UnsentRow } from './row.ts';

export type Answer =
  | { readonly kind: 'saved'; readonly entity: NodeEntity }
  | { readonly kind: 'landed'; readonly receipt: MutationReceipt }
  | { readonly kind: 'failed'; readonly failure: ClientFailure }
  /** What the server holds for a `409 revision_conflict` on an edit. */
  | { readonly kind: 'found'; readonly entity: NodeEntity };

/** How a `sync(id)` caller hears about its row. */
export type SyncOutcome = 'saved' | 'waiting' | 'refused' | 'conflict';

export interface Step {
  /** The row to store, or null to delete it. */
  readonly row: UnsentRow | null;
  /** The server's full entity, when one was returned. */
  readonly entity: NodeEntity | null;
  /** The compact receipt, when landed via `request_settled` or `settle`. */
  readonly receipt: MutationReceipt | null;
  /** Null when the row goes straight back out, as after a suffix or closed ID reset. */
  readonly outcome: SyncOutcome | null;
}

export const NO_FREE_SLUG =
  'Too many things here already have this name. Change the title and try again.';

/** The person sees this field as an ID, so a clash over it is said in that word. */
export const ID_TAKEN = 'That ID is already used here.';

export const MISSING_LOCAL_MESSAGE = 'This file is no longer on this phone.';
export const UPLOAD_FAILED_MESSAGE = 'Couldn’t upload. Try again.';

const clearRequest = (row: UnsentRow): UnsentRow => ({
  ...row,
  requestId: null,
  requestVersion: null,
  requestFiles: null,
  requestSent: false,
  closing: false,
  jobId: null,
  jobSpec: null,
  failed: false,
  cancel: null,
});

const landed = (
  row: UnsentRow,
  sentVersion: number,
  target: {
    readonly id: number;
    readonly slug: string;
    readonly revision: number;
    readonly kind: UnsentRow['kind'];
  },
  entity: NodeEntity | null,
  receipt: MutationReceipt | null,
): Step => {
  const confirmed = Math.max(row.sentVersion, sentVersion);
  const clean = row.version <= confirmed;

  if (clean) return { row: null, entity, receipt, outcome: 'saved' };

  // Typing landed while the request was out. A create becomes an edit of what it created.
  return {
    row: {
      ...clearRequest(row),
      op: 'edit',
      kind: target.kind,
      nodeId: target.id,
      baseRevision: target.revision,
      destination: null,
      slug: target.slug,
      status: row.status === 'conflict' ? 'conflict' : 'pending',
      error: null,
      sentVersion: confirmed,
    },
    entity,
    receipt,
    outcome: 'saved',
  };
};

/**
 * What one server answer does to a text create or edit row.
 *
 * `sent` is the row as frozen when the request left; `row` is the row as it is now.
 */
export const transition = (row: UnsentRow, sent: UnsentRow, answer: Answer): Step => {
  if (answer.kind === 'saved') {
    return landed(
      row,
      sent.version,
      {
        id: answer.entity.id,
        slug: answer.entity.slug,
        revision: answer.entity.revision,
        kind: answer.entity.kind,
      },
      answer.entity,
      null,
    );
  }

  if (answer.kind === 'landed') {
    return landed(
      row,
      sent.requestVersion ?? sent.version,
      {
        id: answer.receipt.id,
        slug: answer.receipt.slug,
        revision: answer.receipt.revision,
        kind: row.kind ?? (row.nodeType === 'resource' ? 'note' : null),
      },
      null,
      answer.receipt,
    );
  }

  if (answer.kind === 'found') {
    if (sameContent(sent, answer.entity)) {
      return landed(
        row,
        sent.version,
        {
          id: answer.entity.id,
          slug: answer.entity.slug,
          revision: answer.entity.revision,
          kind: answer.entity.kind,
        },
        answer.entity,
        null,
      );
    }

    return {
      row: { ...row, status: 'conflict', error: null },
      entity: null,
      receipt: null,
      outcome: 'conflict',
    };
  }

  const { failure } = answer;

  if (failure.kind === 'http' && failure.code === 'request_settled') {
    const details = failure.details;

    if (details?.state === 'landed' && details.receipt !== undefined) {
      return landed(
        row,
        sent.requestVersion ?? sent.version,
        {
          id: details.receipt.id,
          slug: details.receipt.slug,
          revision: details.receipt.revision,
          kind: row.kind ?? (row.nodeType === 'resource' ? 'note' : null),
        },
        null,
        details.receipt,
      );
    }

    // `state === 'closed'`: this request ID can never take effect; drop it and send a fresh one.
    return {
      row: {
        ...row,
        requestId: null,
        requestVersion: null,
        requestFiles: null,
        requestSent: false,
        closing: false,
        error: null,
      },
      entity: null,
      receipt: null,
      outcome: null,
    };
  }

  if (retryable(failure) || failure.kind === 'bad_response') {
    return {
      row: { ...row, error: failure.message },
      entity: null,
      receipt: null,
      outcome: 'waiting',
    };
  }

  if (failure.kind === 'http' && failure.code === 'revision_conflict' && sent.op === 'edit') {
    return {
      row: { ...row, status: 'conflict', error: null },
      entity: null,
      receipt: null,
      outcome: 'conflict',
    };
  }

  if (failure.kind === 'http' && failure.code === 'slug_conflict' && sent.op === 'create') {
    const base = row.baseSlug ?? slugFor(row.title) ?? sent.slug;
    const slug = nextSlug(base, sent.slug);

    return slug === null
      ? {
          row: { ...row, status: 'refused', error: NO_FREE_SLUG },
          entity: null,
          receipt: null,
          outcome: 'refused',
        }
      : {
          row: { ...row, slug, closing: true, error: null },
          entity: null,
          receipt: null,
          outcome: null,
        };
  }

  return {
    row: {
      ...row,
      status: 'refused',
      error:
        failure.kind === 'http' && failure.code === 'slug_conflict' ? ID_TAKEN : failure.message,
    },
    entity: null,
    receipt: null,
    outcome: 'refused',
  };
};

/* ------------------------------------------------------------------- background job results */

export type JobTransition =
  | {
      readonly kind: 'landed_note';
      readonly entity?: NodeEntity | undefined;
      readonly receipt?: MutationReceipt | undefined;
    }
  | {
      readonly kind: 'landed_file';
      readonly entity?: NodeEntity | undefined;
      readonly receipt?: MutationReceipt | undefined;
    }
  | {
      readonly kind: 'update_draft';
      readonly row: UnsentRow;
      readonly blamedFile?:
        | {
            readonly id: string;
            readonly reason: PendingFileReason;
            readonly error: string;
          }
        | undefined;
    }
  | {
      readonly kind: 'update_file';
      readonly file: PendingFile;
    };

const reasonForFailure = (failure: ClientFailure): PendingFileReason =>
  failure.kind === 'http' && failure.code === 'slug_conflict' ? 'name_taken' : 'other';

/** The holder the server named in a `slug_conflict`, when this build knows what it is. */
const clashHolderOf = (failure: ClientFailure): ClashHolder | null => {
  if (failure.kind !== 'http' || failure.code !== 'slug_conflict') return null;

  const blocking = failure.details?.blocking;

  if (blocking === undefined) return null;

  const kind = blocking.type === 'resource' ? blocking.kind : blocking.type;

  return kind === 'file' || kind === 'note' || kind === 'area' || kind === 'project'
    ? { id: blocking.id, kind }
    : null;
};

/**
 * Applies a finished native `TransferJob` to a draft row (create with files).
 * Covers every cell of the Draft column in program-design §4.1.
 */
export const transitionDraftJobResult = (
  row: UnsentRow,
  job: TransferJob,
  readAnswer: (raw: {
    readonly status: number;
    readonly body: string;
  }) => ClientResult<CreateResponse>,
): JobTransition => {
  const result = job.result;
  const requestSent = row.requestSent || job.finalMayHaveBeenSent;
  const cleared: UnsentRow = {
    ...row,
    jobId: null,
    jobSpec: null,
    requestSent,
  };

  if (result === null || result.kind === 'cancelled') {
    return { kind: 'update_draft', row: cleared };
  }

  if (result.kind === 'missing_local') {
    return {
      kind: 'update_draft',
      row: { ...cleared, status: 'refused', error: MISSING_LOCAL_MESSAGE },
      blamedFile: {
        id: result.fileId,
        reason: 'missing_local',
        error: MISSING_LOCAL_MESSAGE,
      },
    };
  }

  if (result.kind === 'failed') {
    // iOS offline cutoff: zero bytes ever sent means offline, so hand off again rather than Retry.
    if (!result.bytesSent) {
      return {
        kind: 'update_draft',
        row: { ...cleared, failed: false, error: null },
      };
    }

    return {
      kind: 'update_draft',
      row: { ...cleared, failed: true, error: UPLOAD_FAILED_MESSAGE },
    };
  }

  // `result.kind === 'answered'`
  const classified = readAnswer({ status: result.status, body: result.body });

  if (result.fileId !== null) {
    const message = classified.ok ? UPLOAD_FAILED_MESSAGE : classified.failure.message;
    const reason = classified.ok ? 'other' : reasonForFailure(classified.failure);

    return {
      kind: 'update_draft',
      row: { ...cleared, status: 'refused', error: message },
      blamedFile: { id: result.fileId, reason, error: message },
    };
  }

  if (classified.ok) {
    return { kind: 'landed_note', entity: classified.value.entity };
  }

  const { failure } = classified;

  if (failure.kind === 'http' && failure.code === 'request_settled') {
    const details = failure.details;

    if (details?.state === 'landed' && details.receipt !== undefined) {
      return { kind: 'landed_note', receipt: details.receipt };
    }

    return {
      kind: 'update_draft',
      row: {
        ...cleared,
        requestId: null,
        requestVersion: null,
        requestFiles: null,
        requestSent: false,
        closing: false,
        error: null,
      },
    };
  }

  if (failure.kind === 'http' && failure.code === 'slug_conflict') {
    if (failure.details?.field === 'attach') {
      const index = failure.details.index;
      const blamedId =
        typeof index === 'number' && row.requestFiles !== null
          ? row.requestFiles[index]
          : undefined;

      return {
        kind: 'update_draft',
        row: { ...cleared, status: 'refused', error: failure.message },
        ...(blamedId === undefined
          ? {}
          : {
              blamedFile: { id: blamedId, reason: 'name_taken' as const, error: failure.message },
            }),
      };
    }

    const base = row.baseSlug ?? slugFor(row.title) ?? row.slug;
    const next = nextSlug(base, row.slug);

    return next === null
      ? {
          kind: 'update_draft',
          row: { ...cleared, status: 'refused', error: NO_FREE_SLUG },
        }
      : {
          kind: 'update_draft',
          row: {
            ...cleared,
            slug: next,
            closing: true,
            error: null,
          },
        };
  }

  return {
    kind: 'update_draft',
    row: { ...cleared, status: 'refused', error: failure.message },
  };
};

/**
 * Applies a finished native `TransferJob` to a standalone or saved-note `PendingFile`.
 * Covers every cell of the File column in program-design §4.1.
 */
export const transitionFileJobResult = (
  file: PendingFile,
  job: TransferJob,
  readAnswer: (raw: {
    readonly status: number;
    readonly body: string;
  }) => ClientResult<CreateResponse>,
): JobTransition => {
  const result = job.result;
  const requestSent = file.requestSent || job.finalMayHaveBeenSent;
  const uploadId = job.uploads[file.id] ?? file.uploadId;
  const withStatus = (
    status: PendingFile['status'],
    patch: Partial<PendingFile> = {},
  ): PendingFile => ({
    ...file,
    uploadId,
    jobId: null,
    jobSpec: null,
    requestSent,
    handedOff: false,
    clashHolder: null,
    status,
    ...patch,
    unresolved: isFileUnresolved(status, patch.requestSent ?? requestSent),
  });

  if (result === null || result.kind === 'cancelled') {
    return {
      kind: 'update_file',
      file: withStatus(file.status, { clashHolder: file.clashHolder }),
    };
  }

  if (result.kind === 'missing_local') {
    return {
      kind: 'update_file',
      file: withStatus('refused', {
        reason: 'missing_local',
        error: MISSING_LOCAL_MESSAGE,
      }),
    };
  }

  if (result.kind === 'failed') {
    // iOS offline cutoff: zero bytes sent means offline, so stay `waiting` and hand off again.
    if (!result.bytesSent) {
      return {
        kind: 'update_file',
        file: withStatus('waiting', { reason: null, error: null }),
      };
    }

    return {
      kind: 'update_file',
      file: withStatus('failed', { reason: 'other', error: UPLOAD_FAILED_MESSAGE }),
    };
  }

  // `result.kind === 'answered'`
  const classified = readAnswer({ status: result.status, body: result.body });

  if (result.fileId !== null) {
    const message = classified.ok ? UPLOAD_FAILED_MESSAGE : classified.failure.message;
    const reason = classified.ok ? 'other' : reasonForFailure(classified.failure);

    return {
      kind: 'update_file',
      file: withStatus('refused', { reason, error: message }),
    };
  }

  if (classified.ok) {
    return { kind: 'landed_file', entity: classified.value.entity };
  }

  const { failure } = classified;

  if (failure.kind === 'http' && failure.code === 'request_settled') {
    const details = failure.details;

    if (details?.state === 'landed' && details.receipt !== undefined) {
      return { kind: 'landed_file', receipt: details.receipt };
    }

    return {
      kind: 'update_file',
      file: withStatus('waiting', {
        requestId: null,
        requestSent: false,
        closing: false,
        reason: null,
        error: null,
      }),
    };
  }

  return {
    kind: 'update_file',
    file: withStatus('refused', {
      reason: reasonForFailure(failure),
      clashHolder: clashHolderOf(failure),
      error: failure.message,
    }),
  };
};
