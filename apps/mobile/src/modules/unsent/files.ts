/**
 * Pending files and pending removals in the outbox, plus pure rules for them.
 *
 * Files live in their own table (`unsent_files`), never inside `UnsentRow`. A file belongs either
 * to a draft still on this phone (`draftId`) or to a note, area, or project already on the server
 * (`parent`).
 */

import type { ClientFailure } from '@raphael/client';
import { deriveSlug } from '@raphael/contracts/nodes';
import { Either } from 'effect';

export const MAX_ATTEMPTS = 3;

/**
 * Whether a file's final request may have reached the server with an unknown outcome.
 * A `refused` file has a known outcome (the server refused it) and is never unresolved, so Remove /
 * Skip always remains available.
 */
export const isFileUnresolved = (status: PendingFileStatus, requestSent: boolean): boolean =>
  status !== 'refused' && requestSent;

export type FileOwner =
  | { readonly draftId: string }
  | { readonly parent: { readonly id: number; readonly type: 'note' | 'area' | 'project' } };

export type PendingFileStatus = 'waiting' | 'failed' | 'refused';

export type PendingFileReason = 'name_taken' | 'missing_local' | 'other';

/** What holds a name the server refused. Only a file can be replaced. */
export interface ClashHolder {
  readonly id: number;
  readonly kind: 'file' | 'note' | 'area' | 'project';
}

export interface PendingFile {
  readonly id: string;
  readonly owner: FileOwner;
  readonly stagingKey: string;
  readonly fileName: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly replaces: number | null;
  readonly uploadId: number | null;
  readonly status: PendingFileStatus;
  readonly reason: PendingFileReason | null;
  /**
   * Who has the name, while `reason` is `name_taken` and the server said. Never set for a draft's
   * file: its note was rolled back, so what clashed does not exist.
   */
  readonly clashHolder: ClashHolder | null;
  readonly error: string | null;
  readonly requestId: string | null;
  readonly requestSent: boolean;
  readonly closing: boolean;
  readonly jobId: string | null;
  readonly jobSpec: string | null;
  readonly dropped: boolean;
  readonly createdAt: number;
  /** Handed off to the background uploader. */
  readonly handedOff: boolean;
  /** The final request may have reached the server and its outcome is unknown. Disables Remove. */
  readonly unresolved: boolean;
}

export interface PendingRemoval {
  readonly fileNodeId: number;
  readonly parentId: number;
  readonly slug: string;
  readonly error: string | null;
}

export interface StagedFileInput {
  readonly sourceUri: string;
  readonly fileName: string;
  readonly mediaType: string;
  readonly replaces?: number | null | undefined;
  /**
   * A pending file this one takes the place of. It is dropped in the transaction that adds this one,
   * and hands over what it was replacing itself.
   */
  readonly replacesPending?: string | undefined;
}

export interface AddFileFailure {
  /** Where it was in what was asked for. */
  readonly index: number;
  readonly fileName: string;
  readonly error: string;
  /** The pending file it was to replace was sent or locked meanwhile: ask about the name again. */
  readonly holderChanged: boolean;
}

export interface AddFilesResult {
  readonly added: readonly PendingFile[];
  readonly failed: readonly AddFileFailure[];
}

export const sameOwner = (a: FileOwner, b: FileOwner): boolean => {
  if ('draftId' in a && 'draftId' in b) return a.draftId === b.draftId;
  if ('parent' in a && 'parent' in b) {
    return a.parent.id === b.parent.id && a.parent.type === b.parent.type;
  }

  return false;
};

/** Whether a pending file is shown as its own entry in Unfinished. */
export const isUnfinishedFile = (file: PendingFile): boolean =>
  !file.dropped &&
  'parent' in file.owner &&
  (file.status === 'failed' || file.status === 'refused');

/**
 * Rule 12: whether a pending removal holds the same slug under the same parent, so a new file with
 * that name must wait for the removal to finish before handing off.
 */
export const hasPendingRemovalForSlug = (
  removals: readonly PendingRemoval[],
  parentId: number,
  fileName: string,
): boolean => {
  const derived = deriveSlug(fileName);

  if (Either.isLeft(derived)) return false;

  const slug = derived.right;

  return removals.some((removal) => removal.parentId === parentId && removal.slug === slug);
};

/**
 * Rule 12, for a pending file: whether one the person dropped still holds this name under the same
 * parent. It may be uploading and can yet land, so a new file with its name waits until it is settled.
 */
export const hasDroppedFileForSlug = (
  files: readonly PendingFile[],
  file: Pick<PendingFile, 'id' | 'owner' | 'fileName'>,
): boolean => {
  const slug = deriveSlug(file.fileName);

  if (Either.isLeft(slug)) return false;

  return files.some((other) => {
    if (!other.dropped || other.id === file.id || !sameOwner(other.owner, file.owner)) return false;

    const held = deriveSlug(other.fileName);

    return Either.isRight(held) && held.right === slug.right;
  });
};

/**
 * Domain refusals about the file or note itself that make retrying a removal pointless (so the
 * removal is dropped, attachments are refreshed, and the person is told). Auth (`401`/`403`),
 * protocol mismatches, unreadable answers, and network/5xx failures are NOT in this set and stay
 * queued for retry.
 */
const REMOVAL_DOMAIN_REFUSAL_CODES = new Set([
  'node_archived',
  'not_attachment',
  'invalid_input',
  'node_not_found',
  'invalid_target',
  'unsupported_operation',
]);

export const isRemovalDomainRefusal = (failure: ClientFailure): boolean =>
  failure.kind === 'http' &&
  failure.code !== undefined &&
  REMOVAL_DOMAIN_REFUSAL_CODES.has(failure.code);
