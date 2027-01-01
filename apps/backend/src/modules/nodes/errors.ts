import { describeContentFailure, type ContentFailure } from '@raphael/content';
import type {
  ApiErrorCode,
  ApiErrorDetails,
  InvalidInputReason as ApiInvalidInputReason,
  InvalidParentReason,
  MutationReceipt,
  NodeArchivedReason,
  SettledRequestState,
  SlugConflictReason,
} from '@raphael/contracts';
import {
  PLACEMENT,
  SYSTEM_ROLE_EXCLUDED_PLACEMENT,
  asSentence,
  describeInvalidInput,
  type PlacementClass,
} from '@raphael/contracts/nodes';
import { Data } from 'effect';

import { FILE_STORAGE_MESSAGES } from '../../infrastructure/http/errors.ts';
import type { NodeType, ResourceKind } from './types.ts';

/**
 * The expected failures of the node operations, and the single place where any of them becomes
 * something a caller may see.
 *
 * Every class carries a fixed API error code, and the public projection is built field by field in
 * `toPublicError`, never by serializing an error instance, so a retained cause cannot leak. Messages
 * are shown to people as they are, so each one explains itself without repeating note content.
 */

/**
 * The reasons an operation can refuse its input for; the rest belong to the HTTP host.
 * `incomplete_body` is the upload's, for a streamed body that did not arrive whole; the host keeps it
 * for a buffered JSON body.
 */
export type InvalidInputReason = Exclude<
  ApiInvalidInputReason,
  'malformed_json' | 'invalid_utf8' | 'content_length_required'
>;

import { type RequestField } from '@raphael/contracts/nodes';

export { REQUEST_FIELDS, isRequestField, type RequestField } from '@raphael/contracts/nodes';

export class InvalidInput extends Data.TaggedError('InvalidInput')<{
  readonly field?: RequestField;
  /** The entry of a list field (`attach`, `removeAttachments`) the refusal concerns. */
  readonly index?: number;
  readonly reason: InvalidInputReason;
  /** The bound that was exceeded, when the reason is a limit. */
  readonly limit?: number;
  /** The contract's sentence for the exact rule broken, when the check knows it; never input. */
  readonly rule?: string;
}> {}

/** The request fields a selector can be named under when it does not resolve. */
export type SelectorField = 'target' | 'parent' | 'scopes' | 'destination';

/** `index` is the position of the offending entry, for a field that is a list (`scopes`). */
export class NodeNotFound extends Data.TaggedError('NodeNotFound')<{
  readonly field: SelectorField;
  readonly index?: number;
}> {}

/**
 * A parent that cannot hold this entity: the placement rule (`parentage`, where `root` is the virtual
 * root), or a move destination inside the target (`cycle`). A kind is `null` for a container or the
 * root.
 */
export class InvalidParent extends Data.TaggedError('InvalidParent')<{
  readonly field: 'parent' | 'destination';
  readonly reason: InvalidParentReason;
  readonly parentType: NodeType | 'root';
  readonly parentKind: ResourceKind | null;
  readonly childType: NodeType;
  readonly childKind: ResourceKind | null;
}> {}

/**
 * The item that stands in the way of a change: an archived container or note, or a slug's holder.
 * `kind` is its resource kind, or `null` for a container.
 */
export interface BlockingNode {
  readonly id: number;
  readonly type: NodeType;
  readonly kind: ResourceKind | null;
}

/** A blocking item on the wire: a container omits `kind`, it is never `null`. */
const blockingOf = (node: BlockingNode | undefined): ApiErrorDetails['blocking'] =>
  node === undefined
    ? undefined
    : { id: node.id, type: node.type, ...(node.kind === null ? {} : { kind: node.kind }) };

/**
 * An address that is already taken, by the slug the write would have produced.
 *
 * `parentId` is where the clash happened (`null` at the root), when the operation knows it, so the
 * holder can be looked up once the write has rolled back. `holder` is that lookup's answer, or the
 * occupant itself when the operation already had it in hand.
 */
export class SlugConflict extends Data.TaggedError('SlugConflict')<{
  /** `attach` or `upload` when the slug came from an upload's file name. */
  readonly field: 'slug' | 'destination' | 'attach' | 'upload';
  /** The entry of `attach` whose file clashed. */
  readonly index?: number;
  readonly slug: string;
  readonly scope: SlugConflictReason;
  readonly parentId?: number | null;
  readonly holder?: BlockingNode;
}> {}

/** A write that named a revision the row is not at. */
export class RevisionConflict extends Data.TaggedError('RevisionConflict')<{
  /** The revision the row holds now. */
  readonly current: number;
}> {}

/** A request ID that already landed or was permanently closed. */
export class RequestSettled extends Data.TaggedError('RequestSettled')<{
  readonly state: SettledRequestState;
  readonly receipt?: MutationReceipt;
}> {}

/**
 * A mutation that would change something archived, or put something under an archived container.
 * `standing` says whether it is archived itself (`direct`) or only through a container above it.
 * Archive and restore never raise it.
 */
export class NodeArchived extends Data.TaggedError('NodeArchived')<{
  readonly field: 'target' | 'parent' | 'destination';
  readonly standing: NodeArchivedReason;
  /** The nearest archived item: the node itself when `direct`, else the container it inherits from. */
  readonly blocking?: BlockingNode;
}> {}

/**
 * An upload that cannot be placed: it does not exist, is already linked to a file, or is marked for
 * collection. `index` names the entry of `attach`; a file create names its one `upload`.
 */
export class UploadUnavailable extends Data.TaggedError('UploadUnavailable')<{
  readonly field: 'attach' | 'upload';
  readonly index?: number;
}> {}

/** A file node whose bytes the configured store does not hold (D6). */
export class FileMissing extends Data.TaggedError('FileMissing')<{}> {}

/** A file for which no photo preview can be produced (unsupported type, corrupt, or oversized). */
export class PreviewUnavailable extends Data.TaggedError('PreviewUnavailable')<{}> {}

/**
 * The byte store failed, or the transfer was cancelled while storage was working. `detail` is our
 * words and is logged; it never names a key, a path or a file name.
 */
export class FileStorageUnavailable extends Data.TaggedError('FileStorageUnavailable')<{
  readonly operation: 'upload' | 'download';
  readonly detail: string;
  readonly cause?: unknown;
}> {}

/** A failure converting or validating *submitted* content. Stored content is never this error. */
export class UnsupportedContent extends Data.TaggedError('UnsupportedContent')<{
  readonly failure: ContentFailure;
}> {}

/**
 * Anything unexpected. `detail` is our own words and may be logged; `cause` can carry SQL and bound
 * parameters, so it is never published or routinely logged.
 */
export class InternalFailure extends Data.TaggedError('InternalFailure')<{
  readonly operation: string;
  readonly detail: string;
  readonly cause?: unknown;
}> {}

export type NodeError =
  | InvalidInput
  | NodeNotFound
  | InvalidParent
  | SlugConflict
  | RevisionConflict
  | RequestSettled
  | NodeArchived
  | UploadUnavailable
  | FileMissing
  | PreviewUnavailable
  | FileStorageUnavailable
  | UnsupportedContent
  | InternalFailure;

export interface PublicApiError {
  readonly code: ApiErrorCode;
  readonly message: string;
  readonly details?: ApiErrorDetails;
}

/** The same words the host uses for a buffered body that stopped arriving. */
const INCOMPLETE_BODY_MESSAGE = 'The request body did not finish arriving.';

/**
 * The contract's sentence for the rule, the same one a client words when it catches the rule before
 * sending, so the phone and the command line read the same refusal either way. Generic: it names the
 * rule and its limit, never what was sent.
 */
const invalidInputMessage = ({ field, reason, limit, rule }: InvalidInput): string =>
  reason === 'incomplete_body'
    ? INCOMPLETE_BODY_MESSAGE
    : asSentence(
        describeInvalidInput({
          reason,
          ...(field === undefined ? {} : { field }),
          ...(limit === undefined ? {} : { limit }),
          ...(rule === undefined ? {} : { rule }),
        }),
      );

const notFoundMessage = ({ field, index }: NodeNotFound): string => {
  switch (field) {
    case 'target':
      return 'Nothing exists at that address.';
    case 'parent':
      return 'The parent does not exist.';
    case 'destination':
      return 'The destination does not exist.';
    case 'scopes':
      return index === undefined
        ? 'A search location does not exist.'
        : `Search location ${index + 1} does not exist.`;
  }
};

const archivedMessage = ({ field, standing }: NodeArchived): string => {
  const subject =
    field === 'target' ? 'This' : field === 'parent' ? 'The parent' : 'The destination';
  return standing === 'direct'
    ? `${subject} is archived.`
    : `${subject} is inside something archived.`;
};

/** How a placement class reads in a sentence. A resource is named by its kind. */
const nounOf = (placement: PlacementClass): string =>
  placement.startsWith('resource.') ? placement.slice('resource.'.length) : placement;

const plural = (placement: PlacementClass): string => `${nounOf(placement)}s`;

const withArticle = (word: string): string => `${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}`;

const capitalized = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

const classOf = (type: NodeType, kind: ResourceKind | null): PlacementClass =>
  type === 'resource' && kind !== null ? `resource.${kind}` : (type as PlacementClass);

/** The containment refusal, stated from `PLACEMENT` so it changes with the rule it describes. */
const parentMessage = ({
  reason,
  parentType,
  parentKind,
  childType,
  childKind,
}: InvalidParent): string => {
  if (reason === 'cycle') return 'Something cannot be moved inside itself.';
  if (reason === 'inbox_rejects_area') {
    return `Inbox cannot contain ${SYSTEM_ROLE_EXCLUDED_PLACEMENT.inbox.map(plural).join(' or ')}.`;
  }
  if (parentType === 'root') {
    return `Only ${PLACEMENT.root.map(plural).join(' and ')} can exist at the root.`;
  }
  const parentClass = classOf(parentType, parentKind);
  const allowed = PLACEMENT[parentClass];
  const parent = capitalized(withArticle(nounOf(parentClass)));
  if (allowed.length === 0) return `${parent} holds nothing, so it cannot be a parent.`;
  if (allowed.length === 1) return `${parent} can contain only ${allowed.map(plural).join('')}.`;
  return `${parent} cannot contain ${withArticle(nounOf(classOf(childType, childKind)))}.`;
};

/** Drops absent members, so a projection never carries `undefined` onto the wire. */
const detailsOf = (details: ApiErrorDetails): ApiErrorDetails =>
  Object.fromEntries(
    Object.entries(details).filter(([, value]) => value !== undefined),
  ) as ApiErrorDetails;

/** The complete public projection. Every field is chosen here; nothing is spread from an error. */
export const toPublicError = (error: NodeError): PublicApiError => {
  switch (error._tag) {
    case 'InvalidInput':
      return {
        code: 'invalid_input',
        message: invalidInputMessage(error),
        details: detailsOf({
          field: error.field,
          index: error.index,
          reason: error.reason,
          limit: error.limit,
        }),
      };
    case 'NodeNotFound':
      return {
        code: 'node_not_found',
        message: notFoundMessage(error),
        details: detailsOf({ field: error.field, index: error.index }),
      };
    case 'InvalidParent':
      return {
        code: 'invalid_parent',
        message: parentMessage(error),
        // A side with no kind omits its key; it is never `null` on the wire.
        details: detailsOf({
          field: error.field,
          reason: error.reason,
          parentType: error.parentType,
          parentKind: error.parentKind ?? undefined,
          childType: error.childType,
          childKind: error.childKind ?? undefined,
        }),
      };
    case 'SlugConflict':
      return {
        code: 'slug_conflict',
        message: 'That slug is already used here.',
        details: detailsOf({
          field: error.field,
          index: error.index,
          reason: error.scope,
          blocking: blockingOf(error.holder),
        }),
      };
    case 'RevisionConflict':
      return {
        code: 'revision_conflict',
        message: `This changed on the server. It is now at revision ${error.current}.`,
        details: { currentRevision: error.current },
      };
    case 'RequestSettled':
      return {
        code: 'request_settled',
        message:
          error.state === 'landed'
            ? 'That request has already been applied.'
            : 'That request was closed and cannot be applied.',
        details: detailsOf({
          state: error.state,
          receipt: error.receipt,
        }),
      };
    case 'NodeArchived':
      return {
        code: 'node_archived',
        message: archivedMessage(error),
        details: detailsOf({
          field: error.field,
          reason: error.standing,
          blocking: blockingOf(error.blocking),
        }),
      };
    case 'UploadUnavailable':
      return {
        code: 'upload_unavailable',
        message:
          'That upload is not available: it does not exist, is already attached, or has expired. Upload the file again.',
        details: detailsOf({ field: error.field, index: error.index }),
      };
    case 'FileMissing':
      return {
        code: 'file_missing',
        message: "This file's stored bytes are missing from the server's file store.",
      };
    case 'PreviewUnavailable':
      return {
        code: 'preview_unavailable',
        message: 'A preview is not available for this file.',
      };
    case 'FileStorageUnavailable':
      return { code: 'file_storage_unavailable', message: FILE_STORAGE_MESSAGES[error.operation] };
    case 'UnsupportedContent':
      return {
        code: 'unsupported_content',
        message: `The body is not supported: ${describeContentFailure(error.failure)}.`,
        details: detailsOf({
          field: 'body',
          reason: error.failure.reason,
          location: [...error.failure.path],
          element: error.failure.element,
          limit: error.failure.limit,
        }),
      };
    case 'InternalFailure':
      // Neither `detail` nor `cause` is published; the operator reads those in the log.
      return { code: 'internal_error', message: 'The server could not complete the request.' };
  }
};
