/**
 * The outbox (`unsent`, `unsent_files`, `unsent_removals`), its hand-over coordinator, and its
 * runner, opened once for the app, plus the actions and hooks screens build on.
 *
 * Screens never send anything: they write rows, and the runner or background uploader sends them.
 */

import { deleteFile, prepareFileCreate, prepareUpload } from '@raphael/client/files';
import {
  create as createNode,
  get as getNode,
  prepareNoteCreate,
  readCreateAnswer,
  settleRequest,
  update,
} from '@raphael/client/nodes';
import { createEmptyDocument } from '@raphael/content';
import type { MutationReceipt } from '@raphael/contracts';
import {
  ATTACHMENTS_MAX_COUNT,
  type NodeEntity,
  type NodeType,
  type ResourceKind,
} from '@raphael/contracts/nodes';
import { notifyManager } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { useMemo } from 'react';
import { AppState } from 'react-native';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import {
  backgroundTransfer,
  type BackgroundTransferPort,
} from '../../../infrastructure/background-transfer';
import { codedError, describeError } from '../../../infrastructure/errors.ts';
import {
  stagingDirectory,
  storageKey,
  storageKeyId,
  type StagingDirectoryPort,
} from '../../../infrastructure/files';
import { invalidateActivation } from '../../../infrastructure/query/invalidate';
import { nodeKey } from '../../../infrastructure/query/keys';
import { queryClient } from '../../../infrastructure/query/query-client';
import { migrate, sqlDriver, type SqlDriver } from '../../../infrastructure/sqlite';
import { isOnline, onBackOnline, useConnectionStore } from '../../connection';
import {
  isUnfinishedFile,
  sameOwner,
  type AddFileFailure,
  type AddFilesResult,
  type FileOwner,
  type PendingFile,
  type PendingRemoval,
  type StagedFileInput,
} from '../files.ts';
import { createHandoff, type Handoff, type HandoffSession } from '../handoff.ts';
import { displacePendingFile, isDraftLockedForFileChange } from '../replace-pending.ts';
import {
  createProblem,
  hasWriting,
  isUnfinished,
  outboxWrites,
  sameContent,
  sameWriting,
  slugFor,
  titleFor,
  type CancelIntent,
  type CreateProblem,
  type Destination,
  type UnsentContent,
  type UnsentRow,
} from '../row.ts';
import { createRunner, type Runner, type Synced } from '../runner.ts';
import { announce } from '../state/notice.ts';
import {
  beginParentRead,
  forgetSettled,
  recordLanded,
  recordRemoved,
  useSettledState,
  type LandedFile,
} from '../state/settled.ts';
import { DATABASE_NAME, MIGRATIONS, openUnsentStore, type UnsentStore } from '../store.ts';

/** The database the old capture machinery kept. Nothing reads it any more. */
const OLD_DATABASE = 'raphael-capture.db';

/** Edits are sent once typing pauses for this long. */
const EDIT_DEBOUNCE_MS = 1_000;

interface UnsentState {
  readonly status: 'opening' | 'ready' | 'failed';
  readonly rows: readonly UnsentRow[];
  readonly files: readonly PendingFile[];
  readonly removals: readonly PendingRemoval[];
  readonly progressByFileId: Readonly<Record<string, number>>;
}

/** Screens read this through the hooks below; tests seed it directly. */
export const useUnsentState = create<UnsentState>(() => ({
  status: 'opening',
  rows: [],
  files: [],
  removals: [],
  progressByFileId: {},
}));

let store: UnsentStore | null = null;
let handoff: Handoff | null = null;
let runner: Runner | null = null;
let transferPort: BackgroundTransferPort = backgroundTransfer;
let stagingPort: StagingDirectoryPort = stagingDirectory;
let starting: Promise<void> | null = null;
let unsubscribeTransfer: (() => void) | null = null;
/**
 * Set by a server switch's wipe, until the next connection activates: any write in between comes
 * from a screen of the old server on its way out, and is refused rather than left for the new one.
 */
let sealed = false;
let debounce: ReturnType<typeof setTimeout> | null = null;
/** Storage IDs currently being copied in `addFiles`, protected from orphan sweep independently of rows. */
const activeCopyIds = new Set<string>();

const session = (): HandoffSession | null => {
  const { phase } = useConnectionStore.getState();

  return phase.kind === 'active' && phase.rejection === null
    ? {
        activation: phase.session.activation,
        endpoint: phase.session.connection.base,
        transport: phase.session.transport,
      }
    : null;
};

/** Rule 11: never let an older entity replace a newer cached revision. */
export const rememberCachedEntity = (entity: NodeEntity, activation: number): void => {
  queryClient.setQueryData<NodeEntity>(nodeKey(activation, entity.id), (cached) =>
    cached === undefined || cached.revision <= entity.revision ? entity : cached,
  );
};

/**
 * Patches a cached entity from a compact `MutationReceipt` when nothing was typed since (`clean`).
 * Never advances `revision` alone: text fields and revision move together so `writeEdit` never
 * bases a future edit on stale text paired with a newer revision.
 */
export const patchCachedEntityFromReceipt = (
  row: UnsentRow,
  receipt: MutationReceipt,
  activation: number,
): void => {
  queryClient.setQueryData<NodeEntity>(nodeKey(activation, receipt.id), (cached) => {
    if (cached === undefined || cached.revision > receipt.revision) return cached;

    return {
      ...cached,
      title: row.title,
      description: row.description,
      slug: receipt.slug,
      tags: [...row.tags],
      body: { format: 'tiptap', value: row.body as never },
      revision: receipt.revision,
    };
  });
};

/**
 * Serialized per-note attachment refresh with trailing re-read.
 *
 * Updates ONLY `attachments` on a cached note after a file lands or is removed, leaving `revision`
 * and text fields untouched. Running one read at a time per note with a trailing re-read guarantees
 * an older read can never overwrite a newer attachment list even though `revision` does not change.
 * On failure, marks the note for a retry when back online.
 */
const attachmentRefreshState = new Map<
  number,
  { inFlight: boolean; trailing: boolean; activation: number }
>();
const failedAttachmentRefreshes = new Set<number>();

const runNoteAttachmentsRefresh = async (noteId: number): Promise<void> => {
  const state = attachmentRefreshState.get(noteId);

  if (state === undefined) return;
  try {
    for (;;) {
      state.trailing = false;
      const current = session();

      if (current === null || current.activation !== state.activation) {
        failedAttachmentRefreshes.delete(noteId);

        return;
      }
      if (queryClient.getQueryData<NodeEntity>(nodeKey(state.activation, noteId)) === undefined) {
        failedAttachmentRefreshes.delete(noteId);

        return;
      }

      const read = beginParentRead(noteId);
      const result = await getNode(current.transport, {
        target: { id: noteId },
        format: 'tiptap',
      });

      if (!result.ok) {
        failedAttachmentRefreshes.add(noteId);
        if (!state.trailing) return;
        continue;
      }

      failedAttachmentRefreshes.delete(noteId);
      const fresh = result.value.entity;

      // Only apply if this is still the current activation and no newer refresh is queued behind us.
      if (session()?.activation === state.activation && !state.trailing) {
        queryClient.setQueryData<NodeEntity>(nodeKey(state.activation, noteId), (cached) => {
          if (cached === undefined || fresh.revision < cached.revision) return cached;
          if (fresh.attachments === undefined) return cached;

          return { ...cached, attachments: fresh.attachments };
        });
        // React Query tells the screens a moment after the cache changes. Behind that in the same
        // queue, so a landed file is not forgotten before the list that has it is on screen.
        notifyManager.schedule(read);
      }

      if (!state.trailing) return;
    }
  } finally {
    state.inFlight = false;
    if (state.trailing) {
      state.inFlight = true;
      void runNoteAttachmentsRefresh(noteId);
    } else {
      attachmentRefreshState.delete(noteId);
    }
  }
};

const refreshNoteAttachments = (noteId: number, activation: number): void => {
  const existing = attachmentRefreshState.get(noteId);

  if (existing !== undefined) {
    existing.activation = activation;
    existing.trailing = true;

    return;
  }
  const next = { inFlight: true, trailing: false, activation };

  attachmentRefreshState.set(noteId, next);
  void runNoteAttachmentsRefresh(noteId);
};

export interface StartUnsentOptions {
  readonly driver?: SqlDriver;
  readonly transfer?: BackgroundTransferPort;
  readonly staging?: StagingDirectoryPort;
  readonly setTimer?: (run: () => void, ms: number) => () => void;
}

/**
 * Opens the outbox tables and starts the hand-over coordinator and runner. Called once from root
 * composition; safe to repeat. Tests pass Node SQLite and fake ports.
 */
export const startUnsent = (
  driverOrOptions: SqlDriver | StartUnsentOptions = sqlDriver,
): Promise<void> => {
  const options: StartUnsentOptions =
    'open' in driverOrOptions ? { driver: driverOrOptions } : driverOrOptions;

  starting ??= open(
    options.driver ?? sqlDriver,
    options.transfer ?? backgroundTransfer,
    options.staging ?? stagingDirectory,
    options.setTimer,
  );

  return starting;
};

/** Stops timers and listeners. For tests, which must not leave timers holding the process open. */
export const stopUnsent = (): void => {
  handoff?.stop();
  runner?.stop();
  unsubscribeTransfer?.();
  unsubscribeTransfer = null;
  if (debounce !== null) {
    clearTimeout(debounce);
    debounce = null;
  }
};

const wakeAll = (): void => {
  handoff?.wake();
  runner?.kick();
  const active = session();

  if (active !== null && failedAttachmentRefreshes.size > 0) {
    for (const noteId of [...failedAttachmentRefreshes]) {
      refreshNoteAttachments(noteId, active.activation);
    }
  }
};

const open = async (
  driver: SqlDriver,
  transfer: BackgroundTransferPort,
  staging: StagingDirectoryPort,
  customSetTimer?: (run: () => void, ms: number) => () => void,
): Promise<void> => {
  const timerFn =
    customSetTimer ??
    ((run: () => void, ms: number) => {
      const timer = setTimeout(run, ms);

      return () => {
        clearTimeout(timer);
      };
    });

  try {
    transferPort = transfer;
    stagingPort = staging;
    await driver.remove(OLD_DATABASE).catch(() => undefined);

    const db = await driver.open(DATABASE_NAME);
    const migrated = await migrate(db, MIGRATIONS);

    if (migrated.kind !== 'ready') {
      const code =
        migrated.kind === 'unsupported_version'
          ? `migration_unsupported_version_v${String(migrated.found)}`
          : `migration_failed_v${String(migrated.version)}`;

      throw codedError(`unsent: migration ${migrated.kind}`, code);
    }

    const opened = await openUnsentStore(db, (message) => {
      console.warn(message);
    });

    store = opened;

    const liveHandoff = createHandoff({
      store: opened,
      transfer,
      staging,
      session,
      online: isOnline,
      isSealed: () => sealed,
      activeCopyIds: () => activeCopyIds,
      settle: (transport, requestId, options) => settleRequest(transport, requestId, options),
      prepareUpload,
      prepareFileCreate,
      prepareNoteCreate,
      readCreateAnswer,
      onNoteLanded: (event) => {
        if (event.entity !== undefined) {
          rememberCachedEntity(event.entity, event.activation);
        } else if (event.kind === 'clean') {
          patchCachedEntityFromReceipt(event.row, event.receipt, event.activation);
        }
      },
      onFileLanding: ({ file, parentId, nodeId, slug }) => {
        recordLanded({
          fileId: file.id,
          nodeId,
          parentId,
          parentType: 'parent' in file.owner ? file.owner.parent.type : 'note',
          slug,
          fileName: file.fileName,
          mediaType: file.mediaType,
          sizeBytes: file.sizeBytes,
          replaces: file.replaces,
        });
      },
      onFileLanded: (event) => {
        if (event.parent.type === 'note') {
          refreshNoteAttachments(event.parent.id, event.activation);
        }
      },
      onRunnerWork: () => {
        runner?.wake();
      },
      refresh: (activation) => {
        void invalidateActivation(queryClient, activation);
      },
      setTimer: timerFn,
      uuid: () => randomUUID(),
      now: () => Date.now(),
    });

    handoff = liveHandoff;

    const liveRunner = createRunner({
      store: opened,
      session,
      online: isOnline,
      create: (transport, request) => createNode(transport, request),
      update: (transport, request) => update(transport, request),
      get: (transport, target) => getNode(transport, { target, format: 'tiptap' }),
      deleteFile: (transport, target) => deleteFile(transport, target),
      settleRowRequest: (row, changed) => liveHandoff.settleRowRequest(row, changed),
      settleFileRequest: (file, changed) => liveHandoff.settleFileRequest(file, changed),
      onNoteLanded: (rowId, requestId, landed) =>
        liveHandoff.applyLandedNote(rowId, requestId, landed),
      cache: rememberCachedEntity,
      patchCacheFromReceipt: patchCachedEntityFromReceipt,
      onRemovalLanding: (removal) => {
        recordRemoved({ nodeId: removal.fileNodeId, parentId: removal.parentId });
      },
      onRemovalRefused: (_removal, failure) => {
        announce(failure.message);
      },
      onWorkReady: () => {
        liveHandoff.wake();
      },
      unlinkStaging: (key) => staging.removeFromStaging(key),
      refresh: (activation) => {
        void invalidateActivation(queryClient, activation);
      },
      refreshNoteAttachments,
      beginGracePeriod: (name) => transfer.beginGracePeriod(name),
      endGracePeriod: (token) => transfer.endGracePeriod(token),
      setTimer: timerFn,
      uuid: () => randomUUID(),
    });

    runner = liveRunner;

    opened.subscribe(() => {
      const nextFiles = opened.files();
      const activeIds = new Set(nextFiles.map((file) => file.id));
      const previousProgress = useUnsentState.getState().progressByFileId;
      let prunedProgress = previousProgress;

      for (const fileId of Object.keys(previousProgress)) {
        if (!activeIds.has(fileId)) {
          if (prunedProgress === previousProgress) prunedProgress = { ...previousProgress };
          delete (prunedProgress as Record<string, number>)[fileId];
        }
      }

      useUnsentState.setState({
        rows: opened.rows(),
        files: nextFiles,
        removals: opened.removals(),
        progressByFileId: prunedProgress,
      });
    });

    useUnsentState.setState({
      status: 'ready',
      rows: opened.rows(),
      files: opened.files(),
      removals: opened.removals(),
    });

    unsubscribeTransfer = transfer.onChange((event) => {
      if (event.kind === 'progress') {
        const fraction =
          event.totalBytes > 0 ? Math.min(1, Math.max(0, event.bytesSent / event.totalBytes)) : 0;

        useUnsentState.setState((state) => ({
          progressByFileId: { ...state.progressByFileId, [event.fileId]: fraction },
        }));

        return;
      }

      // `onRunnerWork` wakes `liveRunner` AFTER `reconcile` or a landing leaves work for the runner,
      // so cleared jobs, follow-up edits, and newly recorded removals are never skipped.
      liveHandoff.wake();
    });

    onBackOnline(() => {
      liveHandoff.resetZeroByteBackoff();
      wakeAll();
    });

    // A switch has already discarded the old server's rows before it activates; a key rotation on
    // the same server kept them. In both cases, unseal, resume native work, reconcile, and kick.
    useConnectionStore.subscribe((state, previous) => {
      const activation = state.phase.kind === 'active' ? state.phase.session.activation : null;
      const before = previous.phase.kind === 'active' ? previous.phase.session.activation : null;

      if (activation !== before) forgetSettled();
      if (activation !== null && activation !== before) {
        sealed = false;
        liveHandoff.resetZeroByteBackoff();
        void transfer.resume().catch((cause) => {
          console.warn('unsent: background transfer resume failed', {
            reason: describeError(cause),
          });
        });
        wakeAll();
      }
    });

    AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        void transfer.resume().catch((cause) => {
          console.warn('unsent: background transfer resume failed', {
            reason: describeError(cause),
          });
        });
        wakeAll();
      }
    });

    void transfer.resume().catch((cause) => {
      console.warn('unsent: background transfer resume failed', { reason: describeError(cause) });
    });
    wakeAll();
  } catch (cause) {
    console.warn('unsent: could not open storage', { reason: describeError(cause) });
    useUnsentState.setState({ status: 'failed' });
  }
};

/* ----------------------------------------------------------------------------------- reading */

export const useUnsentStatus = (): UnsentState['status'] => useUnsentState((state) => state.status);

export const useUnsentRow = (id: string): UnsentRow | undefined =>
  useUnsentState((state) => state.rows.find((row) => row.id === id && row.cancel !== 'discard'));

export const useNodeUnsent = (nodeId: number | null): UnsentRow | undefined =>
  useUnsentState((state) =>
    nodeId === null
      ? undefined
      : state.rows.find((row) => row.op === 'edit' && row.nodeId === nodeId),
  );

/** What Unfinished lists for notes/containers: drafts, refusals, conflicts, stopped/uploading drafts. */
export const useUnfinished = (): readonly UnsentRow[] =>
  useUnsentState(
    useShallow((state) => {
      const draftsWithFiles = new Set<string>();

      for (const file of state.files) {
        if (!file.dropped && 'draftId' in file.owner) draftsWithFiles.add(file.owner.draftId);
      }

      return state.rows.filter((row) => isUnfinished(row, draftsWithFiles.has(row.id)));
    }),
  );

/** Failed or refused files whose parent already exists, for Unfinished. */
export const useUnfinishedFiles = (): readonly PendingFile[] =>
  useUnsentState(useShallow((state) => state.files.filter(isUnfinishedFile)));

/** Non-dropped pending files for one owner (draft, note, area, or project). */
export const usePendingFiles = (owner: FileOwner | null): readonly PendingFile[] =>
  useUnsentState(
    useShallow((state) =>
      owner === null
        ? []
        : state.files.filter((file) => !file.dropped && sameOwner(file.owner, owner)),
    ),
  );

/** One pending file, until it lands or is dropped. */
export const useUnsentFile = (id: string | null): PendingFile | undefined =>
  useUnsentState((state) => state.files.find((file) => file.id === id && !file.dropped));

/** Every pending file going straight to an area or project, for a list that spans them. */
export const usePendingContainerFiles = (): readonly PendingFile[] =>
  useUnsentState(
    useShallow((state) =>
      state.files.filter(
        (file) => !file.dropped && 'parent' in file.owner && file.owner.parent.type !== 'note',
      ),
    ),
  );

/** What this phone has done to one place's files, as of now. */
export interface LocalFiles {
  readonly pending: readonly PendingFile[];
  readonly landed: readonly LandedFile[];
  /** Removed, being removed, or being replaced. */
  readonly hidden: ReadonlySet<number>;
}

/** `since` is when the read this is to be laid over started (`settledClock`). */
export const localFilesIn = (parentId: number, since: number): LocalFiles => {
  const { files, removals } = useUnsentState.getState();
  const { landed, removed } = useSettledState.getState();
  const pending = files.filter(
    (file) => !file.dropped && 'parent' in file.owner && file.owner.parent.id === parentId,
  );
  const recent = landed.filter((it) => it.parentId === parentId && it.at > since);
  const pendingIds = new Set(pending.map((file) => file.id));

  return {
    pending,
    landed: recent.filter((it) => !pendingIds.has(it.fileId)),
    hidden: new Set([
      ...removed.filter((it) => it.parentId === parentId && it.at > since).map((it) => it.nodeId),
      ...removals.filter((it) => it.parentId === parentId).map((it) => it.fileNodeId),
      ...[...pending, ...recent].map((it) => it.replaces).filter((id) => id !== null),
    ]),
  };
};

/** Pending attachment removals for one parent note. */
export const usePendingRemovals = (parentId: number | null): readonly PendingRemoval[] =>
  useUnsentState(
    useShallow((state) =>
      parentId === null ? [] : state.removals.filter((removal) => removal.parentId === parentId),
    ),
  );

/**
 * Every note with something the server does not have yet: writing, files on their way to it, or files
 * being removed from it. Moving or archiving one would change it under what is still to be sent.
 */
export const useNotesWithLocalWork = (): ReadonlySet<number> => {
  // The IDs alone are compared, so upload progress does not make a new set.
  const ids = useUnsentState(
    useShallow((state) => [
      ...state.rows.flatMap((row) =>
        row.op === 'edit' && row.nodeId !== null ? [row.nodeId] : [],
      ),
      ...state.files.flatMap((file) =>
        !file.dropped && 'parent' in file.owner && file.owner.parent.type === 'note'
          ? [file.owner.parent.id]
          : [],
      ),
      ...state.removals.map((removal) => removal.parentId),
    ]),
  );

  return useMemo(() => new Set(ids), [ids]);
};

/** What this phone knows about a parent's stored files that its last read of them may not show. */
export interface StoredFileChanges {
  /** Landed, and possibly missing from the list. Leave out any whose `nodeId` the list has. */
  readonly landed: readonly LandedFile[];
  /** Removed, being removed, or being replaced: not to be shown even if the list has them. */
  readonly hidden: ReadonlySet<number>;
  /** The key a stored file's row or card keeps from when it was pending. */
  readonly rowKey: (nodeId: number) => string;
}

/** `null` is every parent, for a list that spans them. */
export const useStoredFileChanges = (parentId: number | null): StoredFileChanges => {
  const { landed, removed, rowKeys } = useSettledState();
  const files = useUnsentState((state) => state.files);
  const removals = useUnsentState((state) => state.removals);

  return useMemo(() => {
    const here = (id: number) => parentId === null || parentId === id;
    const pendingIds = new Set(files.map((file) => file.id));
    const mine = landed.filter((it) => here(it.parentId));
    const replaced = [
      ...files.flatMap((file) =>
        !file.dropped && 'parent' in file.owner && here(file.owner.parent.id)
          ? [file.replaces]
          : [],
      ),
      ...mine.map((it) => it.replaces),
    ].filter((id) => id !== null);

    return {
      // For the instant both exist, the pending row is the one shown.
      landed: mine.filter((it) => !pendingIds.has(it.fileId)),
      hidden: new Set([
        ...removed.filter((it) => here(it.parentId)).map((it) => it.nodeId),
        ...removals.filter((it) => here(it.parentId)).map((it) => it.fileNodeId),
        ...replaced,
      ]),
      rowKey: (nodeId) => rowKeys[nodeId] ?? `node-${String(nodeId)}`,
    };
  }, [files, landed, parentId, removals, removed, rowKeys]);
};

/** Live upload progress (`0..1`) keyed by `fileId`, optionally scoped to one owner. */
export const useUploadProgress = (owner?: FileOwner): Readonly<Record<string, number>> =>
  useUnsentState(
    useShallow((state) => {
      if (owner === undefined) return state.progressByFileId;

      const scoped: Record<string, number> = {};

      for (const file of state.files) {
        if (!file.dropped && sameOwner(file.owner, owner)) {
          const progress = state.progressByFileId[file.id];

          if (progress !== undefined) scoped[file.id] = progress;
        }
      }

      return scoped;
    }),
  );

/** Everything a server switch would discard (visible rows + standalone/saved-note files + removals). */
export const useUnsentCount = (): number =>
  useUnsentState((state) => {
    const activeRows = state.rows.filter((row) => row.cancel !== 'discard').length;
    const parentFiles = state.files.filter(
      (file) => !file.dropped && 'parent' in file.owner,
    ).length;

    return activeRows + parentFiles + state.removals.length;
  });

/* ----------------------------------------------------------------------------------- writing */

const now = (): number => Date.now();

/** A write that could not reach SQLite answers false; the screen says so and nothing else. */
const guarded = async (write: () => Promise<unknown>): Promise<boolean> => {
  if (sealed) return false;

  try {
    await write();

    return true;
  } catch (cause) {
    console.warn('unsent: a local write failed', { reason: describeError(cause) });

    return false;
  }
};

export interface NewItem {
  readonly nodeType: NodeType;
  readonly kind: ResourceKind | null;
  readonly destination: Destination | null;
}

const emptyRowMeta = {
  requestId: null,
  requestVersion: null,
  requestFiles: null,
  requestSent: false,
  closing: false,
  jobId: null,
  jobSpec: null,
  failed: false,
  cancel: null,
  baseSlug: null,
} as const;

/** A new draft row for a composer or sheet to write into. Null when storage is not open. */
export const startDraft = async (item: NewItem): Promise<string | null> => {
  const live = store;

  if (live === null) return null;

  const id = randomUUID();
  const written = await guarded(() =>
    live.change({ id }, () => ({
      id,
      op: 'create',
      nodeType: item.nodeType,
      kind: item.kind,
      nodeId: null,
      baseRevision: null,
      destination: item.destination,
      title: '',
      description: '',
      slug: '',
      tags: [],
      body: createEmptyDocument(),
      status: 'draft',
      error: null,
      version: 1,
      sentVersion: 0,
      updatedAt: now(),
      ...emptyRowMeta,
    })),
  );

  return written ? id : null;
};

export type CreatePatch = Partial<UnsentContent & { readonly destination: Destination | null }>;

/** A write that changes nothing is not made, so a final flush never bumps a version for nothing. */
export const writeDraft = (id: string, patch: CreatePatch): Promise<boolean> =>
  guarded(async () =>
    store?.change({ id }, (row) => {
      if (row === undefined) return undefined;

      const next = { ...row, ...patch };

      return sameWriting(next, row) &&
        JSON.stringify(next.destination) === JSON.stringify(row.destination)
        ? undefined
        : { ...next, version: row.version + 1, updatedAt: now() };
    }),
  );

/** Leaving a composer or sheet: a draft with nothing written or attached is not kept. */
export const leaveDraft = async (id: string): Promise<boolean> => {
  const live = store;

  if (live === null) return false;

  await guarded(() =>
    live.transact(async (tx) => {
      const row = await tx.getRow({ id });

      if (row === undefined || row.status !== 'draft') return;
      const draftFiles = (await tx.filesByDraft(id)).filter((file) => !file.dropped);

      if (!hasWriting(row, draftFiles.length)) {
        await tx.deleteRow(id);
      }
    }),
  );

  return live.rows().some((row) => row.id === id);
};

export type SaveResult =
  | { readonly kind: 'invalid'; readonly problem: CreateProblem }
  | { readonly kind: 'blocked' }
  | { readonly kind: 'unwritable' }
  | { readonly kind: 'handed_off' }
  | ({ readonly kind: 'sent' } & Synced);

/**
 * Save: fix the title and slug, mark the row pending. Drafts with files freeze a job and return
 * `handed_off` once stored in SQLite; file-less drafts wait for the runner's first answer.
 */
export const saveDraft = async (id: string): Promise<SaveResult> => {
  const live = store;
  const sender = runner;
  const coord = handoff;

  if (live === null || sender === null || coord === null) return { kind: 'unwritable' };

  let problem: CreateProblem | null = null;
  let hasFiles = false;
  let blockedByRefusedFile = false;
  let alreadyHandedOff = false;

  const saved = await guarded(() =>
    live.transact(async (tx) => {
      const row = await tx.getRow({ id });

      if (row === undefined || row.op !== 'create' || row.cancel !== null) {
        return;
      }
      if (row.jobId !== null) {
        alreadyHandedOff = true;

        return;
      }

      problem = createProblem(row);
      if (problem !== null) return;

      const draftFiles = await tx.filesByDraft(id);

      for (const file of draftFiles) {
        if (file.status === 'failed' || file.reason === 'other') {
          await tx.putFile({
            ...file,
            status: 'waiting',
            reason: null,
            error: null,
            clashHolder: null,
          });
        }
      }
      const updatedFiles = (await tx.filesByDraft(id)).filter((file) => !file.dropped);

      if (updatedFiles.some((file) => file.status === 'refused')) {
        blockedByRefusedFile = true;

        return;
      }

      hasFiles = updatedFiles.length > 0;
      const title = titleFor(row) ?? '';
      const derived = slugFor(title) ?? '';
      // Keep the suffixed slug only while the title's derived base slug is unchanged; retitling
      // resets both `baseSlug` and `slug` so "Change the title and try again" works.
      const keepSuffix = row.baseSlug !== null && row.baseSlug === derived;
      const baseSlug = derived;
      const slug = keepSuffix && row.slug !== '' ? row.slug : derived;

      await tx.putRow({
        ...row,
        title,
        baseSlug,
        slug,
        status: 'pending',
        failed: false,
        error: null,
        updatedAt: now(),
      });
    }),
  );

  if (problem !== null) return { kind: 'invalid', problem };
  if (blockedByRefusedFile) return { kind: 'blocked' };
  if (alreadyHandedOff) return { kind: 'handed_off' };
  if (!saved || !live.rows().some((row) => row.id === id)) return { kind: 'unwritable' };

  if (hasFiles) {
    coord.resetZeroByteBackoff(id);
    const frozen = await coord.freezeDraft(id);

    if (frozen === 'refused') {
      return { kind: 'sent', outcome: 'refused', entity: null };
    }
    if (frozen === 'missing') {
      return { kind: 'unwritable' };
    }

    // `frozen`, `already_handed_off`, `landed`, or `waiting` (safely stored as `pending` until
    // network settles): the work is kept on this phone or already saved, never `unwritable`.
    return { kind: 'handed_off' };
  }

  return { kind: 'sent', ...(await sender.sync(id)) };
};

/** One edit to a node the server holds. The first one creates the row. */
export const writeEdit = async (
  nodeId: number,
  patch: Partial<UnsentContent>,
): Promise<boolean> => {
  const live = store;

  if (live === null) return false;

  const written = await guarded(() =>
    live.change({ nodeId }, (row) => {
      if (row !== undefined) {
        if (sameWriting({ ...row, ...patch }, row)) return undefined;

        const refused = row.status === 'refused';

        return {
          ...row,
          ...patch,
          status: refused ? 'pending' : row.status,
          error: refused ? null : row.error,
          version: row.version + 1,
          updatedAt: now(),
        };
      }

      const activation = session()?.activation ?? -1;
      const base = queryClient.getQueryData<NodeEntity>(nodeKey(activation, nodeId));

      if (base === undefined) return undefined;
      if (!outboxWrites(base)) return undefined;

      const next: UnsentRow = {
        id: randomUUID(),
        op: 'edit',
        nodeType: base.type,
        kind: base.kind,
        nodeId: base.id,
        baseRevision: base.revision,
        destination: null,
        title: base.title,
        description: base.description,
        slug: base.slug,
        tags: base.tags,
        body: base.body.value,
        ...patch,
        status: 'pending',
        error: null,
        version: 1,
        sentVersion: 0,
        updatedAt: now(),
        ...emptyRowMeta,
      };

      return sameContent(next, base) ? undefined : next;
    }),
  );

  if (written) {
    if (debounce !== null) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = null;
      runner?.wake();
    }, EDIT_DEBOUNCE_MS);
  }

  return written;
};

/* ------------------------------------------------------------------------------------- files */

const COPY_FAILED_MESSAGE = 'Couldn’t copy this file onto this phone.';
const DRAFT_GONE_MESSAGE = 'This note is no longer a draft.';
const SERVER_CHANGED_MESSAGE = 'The connection changed while copying this file.';
const HOLDER_CHANGED_MESSAGE = 'The file it was going to replace was sent meanwhile. Choose again.';
const TOO_MANY_FILES_MESSAGE = `A note can have at most ${String(ATTACHMENTS_MAX_COUNT)} files.`;

/**
 * Copies picked files into durable staging, then inserts `unsent_files` rows in one transaction.
 * Protects in-progress copies from orphan sweeps by storage ID, guards against server switches
 * during copy, enforces `ATTACHMENTS_MAX_COUNT` on drafts, and handles drafts that were left or
 * landed while copying was in progress.
 *
 * A file with `replacesPending` drops that file in the same transaction and takes over what it was
 * replacing, so neither is ever missing or there twice. When that file can no longer be dropped,
 * nothing changes and the new one comes back with `holderChanged`.
 */
export const addFiles = async (
  owner: FileOwner,
  inputs: readonly StagedFileInput[],
): Promise<AddFilesResult> => {
  const live = store;
  const startActivation = session()?.activation ?? null;

  if (live === null || sealed) {
    return {
      added: [],
      failed: inputs.map((input, index) => ({
        index,
        fileName: input.fileName,
        error: COPY_FAILED_MESSAGE,
        holderChanged: false,
      })),
    };
  }

  interface CopiedEntry {
    readonly id: string;
    readonly storageId: string;
    readonly stagingKey: string;
    readonly sizeBytes: number;
    readonly input: StagedFileInput;
    readonly index: number;
  }

  const copied: CopiedEntry[] = [];
  const failed: AddFileFailure[] = [];
  const fail = (entry: Pick<CopiedEntry, 'input' | 'index'>, error: string, changed = false) => {
    failed.push({
      index: entry.index,
      fileName: entry.input.fileName,
      error,
      holderChanged: changed,
    });
  };

  for (const [index, input] of inputs.entries()) {
    const id = randomUUID();
    const key = storageKey(id, input.fileName);
    const storageId = storageKeyId(key);

    activeCopyIds.add(storageId);
    try {
      const { sizeBytes } = await stagingPort.copyToStaging(input.sourceUri, key);

      copied.push({ id, storageId, stagingKey: key, sizeBytes, input, index });
    } catch (cause) {
      console.warn(`unsent: failed to stage file (${id})`, { reason: describeError(cause) });
      fail({ input, index }, COPY_FAILED_MESSAGE);
      activeCopyIds.delete(storageId);
    }
  }

  const added: PendingFile[] = [];
  const toUnlink: string[] = [];
  let joinedPendingDraft = false;
  /** Native jobs of the files these took the place of. */
  const droppedJobs: string[] = [];
  let droppedAny = false;

  try {
    const connectionChanged = (session()?.activation ?? null) !== startActivation;

    if (copied.length > 0 && !sealed && !connectionChanged) {
      await live.transact(async (tx) => {
        let resolvedOwner: FileOwner = owner;
        let existingDraftCount = 0;

        if ('draftId' in owner) {
          const draftRow = await tx.getRow({ id: owner.draftId });

          if (draftRow === undefined || draftRow.cancel === 'discard') {
            for (const entry of copied) {
              toUnlink.push(entry.stagingKey);
              fail(entry, DRAFT_GONE_MESSAGE);
            }

            return;
          }
          if (draftRow.op === 'edit' && draftRow.nodeId !== null) {
            resolvedOwner = { parent: { id: draftRow.nodeId, type: 'note' } };
          } else {
            if (draftRow.status === 'pending' && !draftRow.failed && draftRow.cancel === null) {
              joinedPendingDraft = true;
            }
            existingDraftCount = (await tx.filesByDraft(owner.draftId)).filter(
              (f) => !f.dropped,
            ).length;
          }
        }

        let remainingDraftSlots =
          'draftId' in resolvedOwner
            ? Math.max(0, ATTACHMENTS_MAX_COUNT - existingDraftCount)
            : Number.POSITIVE_INFINITY;

        for (const entry of copied) {
          let inherited: number | null = null;

          if (entry.input.replacesPending !== undefined) {
            const old = await displacePendingFile(tx, entry.input.replacesPending, resolvedOwner);

            if (old.kind === 'changed') {
              toUnlink.push(entry.stagingKey);
              fail(entry, HOLDER_CHANGED_MESSAGE, true);
              continue;
            }
            if (old.jobId !== null) droppedJobs.push(old.jobId);
            droppedAny = true;
            inherited = old.replaces;
            remainingDraftSlots += 1;
          }
          if (remainingDraftSlots <= 0) {
            toUnlink.push(entry.stagingKey);
            fail(entry, TOO_MANY_FILES_MESSAGE);
            continue;
          }

          const file: PendingFile = {
            id: entry.id,
            owner: resolvedOwner,
            stagingKey: entry.stagingKey,
            fileName: entry.input.fileName,
            mediaType: entry.input.mediaType,
            sizeBytes: entry.sizeBytes,
            replaces: entry.input.replaces ?? inherited,
            uploadId: null,
            status: 'waiting',
            reason: null,
            error: null,
            requestId: null,
            requestSent: false,
            closing: false,
            jobId: null,
            jobSpec: null,
            dropped: false,
            createdAt: now(),
            clashHolder: null,
            handedOff: false,
            unresolved: false,
          };

          await tx.putFile(file);
          added.push(file);
          if ('draftId' in resolvedOwner) remainingDraftSlots -= 1;
        }
      });
    } else if (sealed || connectionChanged) {
      const reason = connectionChanged ? SERVER_CHANGED_MESSAGE : COPY_FAILED_MESSAGE;

      for (const entry of copied) {
        toUnlink.push(entry.stagingKey);
        fail(entry, reason);
      }
    }
  } catch (cause) {
    console.warn('unsent: failed to insert staged files', { reason: describeError(cause) });
    for (const entry of copied) {
      toUnlink.push(entry.stagingKey);
      fail(entry, COPY_FAILED_MESSAGE);
    }
    added.length = 0;
    droppedJobs.length = 0;
  } finally {
    for (const entry of copied) activeCopyIds.delete(entry.storageId);
  }

  for (const key of toUnlink) {
    await stagingPort.removeFromStaging(key).catch(() => undefined);
  }

  if (droppedAny && added.length > 0) {
    for (const jobId of droppedJobs) {
      await transferPort.cancel(jobId).catch((cause) => {
        console.warn(`unsent: cancel failed for file job (${jobId})`, {
          reason: describeError(cause),
        });
      });
    }
    runner?.wake();
  }

  if (added.some((file) => 'parent' in file.owner) || (added.length > 0 && joinedPendingDraft)) {
    handoff?.wake();
  }

  return { added, failed };
};

/** Marks a pending file dropped, cancels its native job if handed off, and schedules cleanup. */
export const removePendingFile = async (id: string): Promise<boolean> => {
  const live = store;

  if (live === null || sealed) return false;

  let jobIdToCancel: string | null = null;
  let accepted = false;

  const written = await guarded(() =>
    live.transact(async (tx) => {
      const file = await tx.getFile(id);

      if (file === undefined || file.dropped) return;
      if ('draftId' in file.owner) {
        const draft = await tx.getRow({ id: file.owner.draftId });

        if (isDraftLockedForFileChange(draft)) return;
      } else if (file.unresolved && file.jobId === null) {
        return;
      }

      await tx.putFile({ ...file, dropped: true });
      jobIdToCancel = file.jobId;
      accepted = true;
    }),
  );

  if (!written || !accepted) return false;

  if (jobIdToCancel !== null) {
    await transferPort.cancel(jobIdToCancel).catch((cause) => {
      console.warn(`unsent: cancel failed for file job (${jobIdToCancel})`, {
        reason: describeError(cause),
      });
    });
  }
  runner?.wake();

  return true;
};

/** Retries a failed or refused file, keeping its `uploadId` and `requestId`. */
export const retryFile = async (id: string): Promise<boolean> => {
  const live = store;

  if (live === null || sealed) return false;

  let accepted = false;
  const written = await guarded(() =>
    live.transact(async (tx) => {
      const file = await tx.getFile(id);

      if (file === undefined || file.jobId !== null || file.dropped || file.status === 'waiting') {
        return;
      }
      if (file.reason === 'missing_local') return;
      if ('draftId' in file.owner) {
        const draft = await tx.getRow({ id: file.owner.draftId });

        if (isDraftLockedForFileChange(draft)) return;
      }
      await tx.putFile({
        ...file,
        status: 'waiting',
        reason: null,
        error: null,
        clashHolder: null,
      });
      accepted = true;
    }),
  );

  if (!written || !accepted) return false;
  handoff?.resetZeroByteBackoff(id);
  handoff?.wake();

  return true;
};

/**
 * Keep both after a clash: sets the new name, clears `uploadId`, closes any old request ID. Whatever
 * an earlier Replace was going to delete is kept too, since nothing on the server checks its name.
 */
export const renameFile = async (id: string, fileName: string): Promise<boolean> => {
  const live = store;

  if (live === null || sealed) return false;

  let accepted = false;
  const written = await guarded(() =>
    live.transact(async (tx) => {
      const file = await tx.getFile(id);

      if (file === undefined || file.jobId !== null || file.dropped) return;
      if ('draftId' in file.owner) {
        const draft = await tx.getRow({ id: file.owner.draftId });

        if (isDraftLockedForFileChange(draft)) return;
        if (draft !== undefined && draft.requestId !== null) {
          await tx.putRow({ ...draft, closing: true });
        }
      }
      await tx.putFile({
        ...file,
        fileName,
        replaces: null,
        uploadId: null,
        status: 'waiting',
        reason: null,
        error: null,
        clashHolder: null,
        closing: file.requestId !== null ? true : file.closing,
      });
      accepted = true;
    }),
  );

  if (!written || !accepted) return false;
  handoff?.resetZeroByteBackoff(id);
  handoff?.wake();

  return true;
};

/** Replace after a clash: sets `replaces`, closes any old request ID, keeps `uploadId`. */
export const replaceExisting = async (id: string, fileNodeId: number): Promise<boolean> => {
  const live = store;

  if (live === null || sealed) return false;

  let accepted = false;
  const written = await guarded(() =>
    live.transact(async (tx) => {
      const file = await tx.getFile(id);

      if (file === undefined || file.jobId !== null || file.dropped) return;
      if ('draftId' in file.owner) {
        const draft = await tx.getRow({ id: file.owner.draftId });

        if (isDraftLockedForFileChange(draft)) return;
      }
      await tx.putFile({
        ...file,
        replaces: fileNodeId,
        status: 'waiting',
        reason: null,
        error: null,
        clashHolder: null,
        closing: file.requestId !== null ? true : file.closing,
      });
      accepted = true;
    }),
  );

  if (!written || !accepted) return false;
  handoff?.resetZeroByteBackoff(id);
  handoff?.wake();

  return true;
};

/** Persists a permanent attachment removal and wakes the runner to send `deleteFile`. */
export const removeStoredAttachment = async (
  fileNodeId: number,
  parentId: number,
  slug: string,
): Promise<boolean> => {
  const live = store;

  if (live === null) return false;

  const written = await guarded(() =>
    live.transact(async (tx) => {
      await tx.putRemoval({ fileNodeId, parentId, slug, error: null });
    }),
  );

  if (written) runner?.kick();

  return written;
};

/** Stops saving a new note (`edit` returns it to a draft; `discard` drops it and its files). */
export const stopSaving = async (draftId: string, intent: CancelIntent): Promise<boolean> => {
  const live = store;

  if (live === null || sealed) return false;

  let jobIdToCancel: string | null = null;
  let accepted = false;

  const written = await guarded(() =>
    live.transact(async (tx) => {
      const row = await tx.getRow({ id: draftId });

      if (row === undefined || row.op !== 'create') return;
      await tx.putRow({ ...row, cancel: intent });
      jobIdToCancel = row.jobId;
      accepted = true;
    }),
  );

  if (!written || !accepted) return false;

  if (jobIdToCancel !== null) {
    await transferPort.cancel(jobIdToCancel).catch((cause) => {
      console.warn(`unsent: cancel failed for draft job (${jobIdToCancel})`, {
        reason: describeError(cause),
      });
    });
  }
  runner?.kick();

  return true;
};

/** Rule 10: settles unanswered creates without closing before opening a note for editing. */
export const settleBeforeOpen = async (): Promise<boolean> => {
  if (handoff === null) return true;

  return handoff.settleBeforeOpen();
};

/**
 * Drops a row. For an edit, deletes only the text row (pending files stay).
 * A create that was definitively refused with no active job is deleted immediately; one with an
 * in-flight or uncertain request is routed through `stopSaving('discard')` and hidden immediately.
 */
export const discardUnsent = async (id: string): Promise<boolean> => {
  const live = store;

  if (live === null || sealed) return false;

  const row = live.rows().find((candidate) => candidate.id === id);

  if (row === undefined) return true;
  if (
    row.op === 'create' &&
    (row.jobId !== null || (row.requestSent && row.status !== 'refused'))
  ) {
    return stopSaving(id, 'discard');
  }

  const toUnlink: string[] = [];
  const written = await guarded(() =>
    live.transact(async (tx) => {
      const current = await tx.getRow({ id });

      if (current === undefined) return;
      if (current.op === 'create') {
        const draftFiles = await tx.deleteFilesByDraft(id);

        for (const file of draftFiles) toUnlink.push(file.stagingKey);
      }
      await tx.deleteRow(id);
    }),
  );

  for (const key of toUnlink) {
    await stagingPort.removeFromStaging(key).catch(() => undefined);
  }

  return written;
};

/** "Keep mine": send this writing again at whatever revision the server holds now. */
export const keepMine = async (id: string): Promise<boolean> => {
  const row = store?.rows().find((candidate) => candidate.id === id);
  const current = session();

  if (row === undefined || row.nodeId === null || current === null) return false;

  const read = await getNode(current.transport, { target: { id: row.nodeId }, format: 'tiptap' });

  if (!read.ok) return false;

  const written = await guarded(async () =>
    store?.change({ id }, (latest) =>
      latest === undefined
        ? undefined
        : {
            ...latest,
            baseRevision: read.value.entity.revision,
            status: 'pending',
            error: null,
            version: latest.version + 1,
          },
    ),
  );

  runner?.kick();

  return written;
};

/** "Try now" on a row waiting to sync. */
export const retryNow = (id: string): Promise<Synced> =>
  runner === null ? Promise.resolve({ outcome: 'waiting', entity: null }) : runner.sync(id);

/**
 * Switching servers or disconnecting discards everything unsent.
 *
 * Order: seal writes/hand-overs -> clear all three tables in one transaction (returning false with
 * uploads untouched if that fails) -> cancel all native jobs -> clear staging. Never touches the
 * uploader credential (owned by `modules/connection/`).
 */
export const discardAllUnsent = async (): Promise<boolean> => {
  const live = store;

  if (live === null) return false;

  sealed = true;

  try {
    await live.clear();
    forgetSettled();
  } catch (cause) {
    console.warn('unsent: could not discard for a server switch', {
      reason: describeError(cause),
    });
    sealed = false;

    return false;
  }

  try {
    const nativeJobs = await transferPort.jobs();

    for (const job of nativeJobs) {
      await transferPort.cancel(job.jobId).catch(() => undefined);
    }
  } catch (cause) {
    console.warn('unsent: could not cancel native jobs after discard', {
      reason: describeError(cause),
    });
  }

  await stagingPort.clearStaging().catch((cause) => {
    console.warn('unsent: could not clear staging after discard', {
      reason: describeError(cause),
    });
  });

  return true;
};

/** A switch that did not happen after all: this server's screens and hand-overs may run again. */
export const resumeUnsent = (): void => {
  sealed = false;
  wakeAll();
};
