/**
 * Writing and files the server does not have yet: three local tables, a background-transfer
 * hand-over coordinator, and a serial runner for text and removals.
 *
 * It depends only on infrastructure, `@raphael/*` and the connection's session and reachability.
 * `capture` and `collections` build their screens on it, never the reverse. It is the only capability
 * that opens a SQLite database.
 */

export {
  addFiles,
  discardAllUnsent,
  discardUnsent,
  keepMine,
  leaveDraft,
  removePendingFile,
  removeStoredAttachment,
  renameFile,
  replaceExisting,
  resumeUnsent,
  retryFile,
  retryNow,
  saveDraft,
  settleBeforeOpen,
  startDraft,
  startUnsent,
  stopSaving,
  useNodeUnsent,
  usePendingFiles,
  usePendingRemovals,
  useUnfinished,
  useUnfinishedFiles,
  useUnsentCount,
  useUnsentRow,
  useUnsentStatus,
  useUploadProgress,
  writeDraft,
  writeEdit,
  type CreatePatch,
  type NewItem,
  type SaveResult,
  type StartUnsentOptions,
} from './client/unsent';
export {
  MAX_ATTEMPTS,
  isUnfinishedFile,
  type AddFilesResult,
  type FileOwner,
  type PendingFile,
  type PendingFileReason,
  type PendingFileStatus,
  type PendingRemoval,
  type StagedFileInput,
} from './files.ts';
export { announce, useNotice, type Notice } from './state/notice.ts';
export {
  createProblem,
  hasWriting,
  outboxWrites,
  parentIdOf,
  titleFor,
  type CancelIntent,
  type CreateProblem,
  type Destination,
  type UnsentRow,
  type UnsentStatus,
} from './row.ts';
export type { Synced } from './runner.ts';
export type { SyncOutcome } from './transition.ts';
