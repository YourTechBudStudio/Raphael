import { Schema } from 'effect';

import { requestDecoder, responseDecoder, type DecodeResult } from '../shared/decode.ts';
import { MutationReceipt } from '../shared/errors.ts';
import { NonNegativeSafeInt, PositiveSafeInt } from '../shared/numbers.ts';
import type { RouteDescriptor } from '../shared/route.ts';
import { ArchiveCause } from './archive.ts';
import {
  BodyFormatSchema,
  BodyInput,
  BodyOutput,
  ContainerTypeSchema,
  DescriptionInput,
  LIST_LIMIT_DEFAULT,
  LIST_SKIP_DEFAULT,
  ListLimitInput,
  ListSkipInput,
  MetadataInput,
  MetadataOutput,
  NODE_ORDER_FIELDS,
  NodeId,
  NodeOrderFieldSchema,
  NodeRevision,
  NodeTypeSchema,
  OrderDirectionSchema,
  ResourceKindSchema,
  SCOPES_MAX_COUNT,
  SystemRoleSchema,
  embeddedChildrenOf,
  placementClassOf,
  type NodeType,
  type ResourceKind,
  type SystemRole,
  SlugInput,
  TagsInput,
  TitleInput,
  UpdatedAt,
} from './fields.ts';
import {
  ATTACHMENTS_MAX_COUNT,
  FileDescriptor,
  UploadId,
  describeAttachmentListRejection,
  type AttachmentListField,
} from './files.ts';
import { NodeFilter } from './filter.ts';
import { ROOT_PATH, isCanonicalPath, isEntityPath } from './path.ts';
import { SearchQueries } from './search-query.ts';
import { describeSlugRejection, isCanonicalSlugShape } from './slug.ts';

/** A path usable as a scope, including the virtual root. */
export const ScopePath = Schema.String.pipe(
  Schema.filter((value) => isCanonicalPath(value) || 'a path must be a canonical absolute path'),
);

/**
 * A path that addresses an entity. The root is a valid scope but cannot select one, and that is a
 * malformed selector rather than a missing node, so it is refused as invalid input.
 */
export const EntityPath = Schema.String.pipe(
  Schema.filter((value) => {
    if (value === ROOT_PATH) return 'the root path cannot select an entity';
    return isEntityPath(value) || 'a path must be a canonical absolute path';
  }),
);

/**
 * A selector carries exactly one of `id` or `path`. Strict request decoding is what rejects a
 * selector carrying both; selectors only ever appear in requests.
 */
export const ScopeSelector = Schema.Union(
  Schema.Struct({ id: NodeId }),
  Schema.Struct({ path: ScopePath }),
);

export const EntitySelector = Schema.Union(
  Schema.Struct({ id: NodeId }),
  Schema.Struct({ path: EntityPath }),
);

export type ScopeSelector = Schema.Schema.Type<typeof ScopeSelector>;
export type EntitySelector = Schema.Schema.Type<typeof EntitySelector>;

/**
 * How two selectors are compared for repetition: by what was *written*, not by what they resolve to.
 *
 * A contract cannot know that `{ id: 9 }` and `{ path: '/work' }` name one node - only storage can -
 * so only a literal repeat is refused here, exactly as `orderBy` and `tags` refuse literal repeats
 * today. Two spellings of one node are accepted and made harmless by deduplication in SQL, which is
 * also what makes nested scopes such as `/work` beside `/work/raphael` return each row once.
 *
 * The prefix is what keeps the two forms in one namespace: an id key can never collide with a path
 * key, so a numeric-looking path is not mistaken for an id.
 */
const selectorKey = (selector: ScopeSelector): string =>
  'id' in selector ? `id:${selector.id}` : `path:${selector.path}`;

/**
 * Where to look: one or more scopes, taken as a union.
 *
 * Required on both operations. ADR 0001 says search is always scoped, and listing has always required
 * a parent; an unscoped request is not a wider search but an unstated one. The root path is a valid
 * member alongside others, and the union makes that harmless.
 */
export const Scopes = Schema.Array(ScopeSelector).pipe(
  Schema.minItems(1),
  Schema.maxItems(SCOPES_MAX_COUNT),
  Schema.filter(
    (scopes) => new Set(scopes.map(selectorKey)).size === scopes.length || 'scopes must not repeat',
  ),
);

/**
 * Whether the answer carries each item's computed path. Off by default: a path is computed from the
 * item's current ancestors on request and never stored (ADR 0004), so a caller that does not need one
 * does not pay for the walk. With it on, every item the answer describes carries `path`, and a move
 * or an update also carries `previousPath`.
 */
export const IncludePathsField = Schema.optionalWith(Schema.Boolean, {
  default: () => false,
  exact: true,
});

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * A client-generated random UUID identifying one logical mutation. Normalized to lowercase on decode
 * so case variants cannot split one ID across create, update, and settle.
 */
export const RequestId = Schema.transform(
  Schema.String.pipe(
    Schema.filter((value) => UUID_PATTERN.test(value) || 'a request ID must be a UUID'),
  ),
  Schema.String,
  {
    strict: true,
    decode: (value) => value.toLowerCase(),
    encode: (value) => value,
  },
);

export type RequestId = Schema.Schema.Type<typeof RequestId>;

/**
 * Everything both members of the creation union accept, spelled once. The caller names the node: a
 * retry after a lost reply resubmits the same slug and meets its own first attempt as a slug conflict.
 */
const CreateCommon = {
  parent: ScopeSelector,
  title: TitleInput,
  slug: SlugInput,
  description: Schema.optional(DescriptionInput),
  body: Schema.optional(BodyInput),
  tags: Schema.optional(TagsInput),
  metadata: Schema.optional(MetadataInput),
  /** The format the returned body is rendered in. `body.format` describes the submitted body. */
  format: Schema.optionalWith(BodyFormatSchema, {
    default: () => 'markdown' as const,
    exact: true,
  }),
  includePaths: IncludePathsField,
  requestId: Schema.optionalWith(RequestId, { exact: true }),
};

/** A container has no kind: a kind says what a leaf is. */
export const ContainerCreateRequest = Schema.Struct({
  type: ContainerTypeSchema,
  ...CreateCommon,
});

/** One attachment list, bounded and repeat-free on its own, with the contract's sentences. */
const attachmentList = <Entry extends Schema.Schema.Any>(
  entry: Entry,
  field: AttachmentListField,
) =>
  Schema.Array(entry).pipe(
    Schema.filter(
      (entries) =>
        entries.length <= ATTACHMENTS_MAX_COUNT ||
        describeAttachmentListRejection(field, {
          reason: 'too_many',
          limit: ATTACHMENTS_MAX_COUNT,
        }),
    ),
    Schema.filter(
      (entries) =>
        new Set(entries).size === entries.length ||
        describeAttachmentListRejection(field, { reason: 'repeat' }),
    ),
  );

/** Uploads to place as files of the note, in order. */
const AttachList = attachmentList(UploadId, 'attach');
/** Files of the note to remove permanently. Bounded on its own, independent of `attach`. */
const RemoveList = attachmentList(NodeId, 'removeAttachments');

/**
 * A note. `attach` places each named upload as a file inside the new note, in order, in the same
 * step: either the note and every file exist afterwards, or nothing does and every upload stays
 * unlinked and reusable.
 */
export const NoteCreateRequest = Schema.Struct({
  type: Schema.Literal('resource'),
  kind: Schema.Literal('note'),
  ...CreateCommon,
  attach: Schema.optionalWith(AttachList, { exact: true }),
});

/**
 * A file, placed from an upload. No title, slug or body: both names come from the upload's file name,
 * and the body is the canonical empty document. Strict decoding refuses the absent fields.
 */
export const FileCreateRequest = Schema.Struct({
  type: Schema.Literal('resource'),
  kind: Schema.Literal('file'),
  parent: ScopeSelector,
  upload: UploadId,
  /** Optional existing file under the same parent to permanently delete in the same transaction. */
  replaces: Schema.optionalWith(NodeId, { exact: true }),
  description: Schema.optional(DescriptionInput),
  tags: Schema.optional(TagsInput),
  metadata: Schema.optional(MetadataInput),
  format: CreateCommon.format,
  includePaths: IncludePathsField,
  requestId: Schema.optionalWith(RequestId, { exact: true }),
});

/**
 * Creation, as a discriminated union. Strict request decoding refuses excess properties, so a
 * container cannot carry a kind and a resource cannot omit one.
 */
export const CreateRequest = Schema.Union(
  ContainerCreateRequest,
  NoteCreateRequest,
  FileCreateRequest,
);

export const GetRequest = Schema.Struct({
  target: EntitySelector,
  format: Schema.optionalWith(BodyFormatSchema, {
    default: () => 'markdown' as const,
    exact: true,
  }),
  includePaths: IncludePathsField,
});

/**
 * One ordering clause. Array order is priority order.
 *
 * Omitting `orderBy` means slug ascending then id ascending, which is what listing has always done.
 * An explicit array replaces that default rather than extending it, and core appends an id clause only
 * when none was given - so every ordering is total, and a caller that wants id descending gets it in
 * the position they asked for rather than having a second id clause bolted on behind it.
 */
export const NodeOrderClause = Schema.Struct({
  field: NodeOrderFieldSchema,
  direction: OrderDirectionSchema,
});

export const NodeOrderBy = Schema.Array(NodeOrderClause).pipe(
  Schema.minItems(1),
  Schema.maxItems(NODE_ORDER_FIELDS.length),
  Schema.filter(
    (clauses) =>
      new Set(clauses.map((clause) => clause.field)).size === clauses.length ||
      'order fields must not repeat',
  ),
);

export type NodeOrderClause = Schema.Schema.Type<typeof NodeOrderClause>;
export type NodeOrderBy = Schema.Schema.Type<typeof NodeOrderBy>;

/**
 * The page window every paged operation takes: the scope pages and the favorites list. One spelling,
 * one default, so the two cannot drift. Exported for `favorites.ts` only, and not re-exported from the
 * capability index (the `UpdateRequestFields` precedent).
 */
export const PageWindowFields = {
  skip: Schema.optionalWith(ListSkipInput, { default: () => LIST_SKIP_DEFAULT, exact: true }),
  limit: Schema.optionalWith(ListLimitInput, { default: () => LIST_LIMIT_DEFAULT, exact: true }),
};

/**
 * One scope page, shared by List and Search.
 *
 * The two operations differ only in how they order what they found: List by an authored field,
 * Search by relevance. Everything before that - where to look, how deep, which nodes qualify, and
 * which slice of the answer to return - is one vocabulary spelled once, so a predicate cannot mean
 * one thing to a listing and another to a search.
 */
const ScopePageFields = {
  scopes: Scopes,
  recursive: Schema.optionalWith(Schema.Boolean, { default: () => false, exact: true }),
  filter: Schema.optional(NodeFilter),
  ...PageWindowFields,
  /**
   * Whether effectively archived nodes are part of the answer. Off by default: archive exists to hide
   * material from daily views (ADR 0001), so a caller asks to see it. With it on, each item says
   * whether it is archived.
   */
  includeArchived: Schema.optionalWith(Schema.Boolean, { default: () => false, exact: true }),
  /**
   * Whether files whose parent is a note are included in the answer. On by default; `false` leaves
   * them out in SQL before paging so page sizes, `skip`, and `archivedLeftOut` stay accurate.
   */
  includeAttachments: Schema.optionalWith(Schema.Boolean, { default: () => true, exact: true }),
  includePaths: IncludePathsField,
};

export const ListRequest = Schema.Struct({
  ...ScopePageFields,
  orderBy: Schema.optional(NodeOrderBy),
});

/**
 * Searching, as the same page with a relevance order.
 *
 * There is no `orderBy`: a search answers in relevance order, and strict decoding refuses the field
 * rather than accepting it and ignoring it. A caller that wants an authored order is asking to list.
 */
export const SearchRequest = Schema.Struct({
  ...ScopePageFields,
  queries: SearchQueries,
});

export const GetPathRequest = Schema.Struct({ target: EntitySelector });

/**
 * The fields an update may change. `format` is not one of them: it only chooses how the answer is
 * rendered, so an envelope carrying nothing else has asked for a read spelled as a write.
 *
 * Stated as an allowlist rather than derived, so that adding a non-change field to the envelope is an
 * explicit decision rather than a silent widening of what counts as a change. The drift assertion in
 * `operations.test.ts` inverts this allowlist against the envelope's own keys, so neither can move
 * without the other.
 */
export const UPDATE_CHANGE_FIELDS = [
  'title',
  'description',
  'slug',
  'body',
  'tags',
  'active',
  'attach',
  'removeAttachments',
] as const;

/**
 * Presence, not value, is the test: an update must *mention* a change field. `tags: []` therefore
 * counts, and clears the list.
 */
const hasChange = (request: Record<string, unknown>): boolean =>
  UPDATE_CHANGE_FIELDS.some((field) => Object.hasOwn(request, field));

/**
 * The update envelope's shape, before its request-scoped rule.
 *
 * Exported for the drift assertion in `operations.test.ts` and deliberately not re-exported from
 * `nodes/index.ts`: `UpdateRequest` is the envelope, and this is the same struct without the rules
 * that make it one.
 */
export const UpdateRequestFields = Schema.Struct({
  target: EntitySelector,
  revision: NodeRevision,
  title: Schema.optionalWith(TitleInput, { exact: true }),
  description: Schema.optionalWith(DescriptionInput, { exact: true }),
  slug: Schema.optionalWith(SlugInput, { exact: true }),
  body: Schema.optionalWith(BodyInput, { exact: true }),
  /** The full resulting list: it replaces what is stored. */
  tags: Schema.optionalWith(TagsInput, { exact: true }),
  /**
   * Desired state, never a toggle: `true` means "the resulting state is active". Submitting the state
   * already stored succeeds with `changed: false` and keeps the revision, which is what makes the
   * revision guard meaningful - two clients both sending `true` from revision 7 are harmless, while one
   * sending `false` from a stale revision 7 is told the project moved rather than silently undoing a
   * decision it never saw.
   *
   * Only a project may be marked active. That is not expressible here, because this envelope never
   * reads the target: core refuses it, and the response contract refuses to publish the pairing.
   */
  active: Schema.optionalWith(Schema.Boolean, { exact: true }),
  /**
   * Uploads to place as files of the note, in order. Only a note may be given either attachment list;
   * an explicit empty list counts as given.
   */
  attach: Schema.optionalWith(AttachList, { exact: true }),
  /** Files of the note to remove permanently, unlinking their stored bytes for collection. */
  removeAttachments: Schema.optionalWith(RemoveList, { exact: true }),
  /** The format the returned body is rendered in. `body.format` describes the submitted body. */
  format: Schema.optionalWith(BodyFormatSchema, {
    default: () => 'markdown' as const,
    exact: true,
  }),
  includePaths: IncludePathsField,
  requestId: Schema.optionalWith(RequestId, { exact: true }),
});

/**
 * Changing an entity, as an envelope rather than a patch document.
 *
 * What cannot be changed is expressed by what the struct does not mention. `id`, `type`, `kind`,
 * `parent`, `parentId` and `metadata` are unpatchable because strict request decoding refuses a
 * property the schema has no field for - a property of the shape, not a rule some later code has to
 * remember to apply. Every optional is `exact: true`, so "present" means "supplied" for an in-process
 * caller as well as over the wire: an omitted field stays unchanged, while `body: { value: "" }`
 * clears the body.
 */
export const UpdateRequest = UpdateRequestFields.pipe(
  Schema.filter((request) => hasChange(request) || 'an update must change at least one field'),
);

/**
 * Where an entity goes. Two members, each the honest shape of one caller.
 *
 * `{ path }` is decided by core against current state: a path naming a container (or the root) is the
 * parent and the target keeps its slug; a path naming nothing is an address whose last segment is the
 * new slug; a path naming a resource is a taken address. It is a plain `ScopePath`, whose segments are
 * deliberately not length-bounded so it can still name a stored slug written under an older bound;
 * core applies the slug bound only when the last segment is about to be *written*. `{ parent, slug? }`
 * is explicit: an omitted slug means "keep mine". Strict request decoding refuses a `{ path }` carrying
 * `slug`, a selector carrying both `id` and `path`, and anything else.
 */
export const MoveDestination = Schema.Union(
  Schema.Struct({ path: ScopePath }),
  Schema.Struct({ parent: ScopeSelector, slug: Schema.optionalWith(SlugInput, { exact: true }) }),
);

/** Relocating one entity, against the revision the caller last read (ADR 0002). */
export const MoveRequest = Schema.Struct({
  target: EntitySelector,
  revision: NodeRevision,
  destination: MoveDestination,
  /** Optional existing file under the destination parent to permanently delete in the same transaction. */
  replaces: Schema.optionalWith(NodeId, { exact: true }),
  includePaths: IncludePathsField,
});

/**
 * Archiving or restoring one entity, against the revision the caller last read. One shape for both
 * directions: the two operations differ only in whether they add or remove the user's direct cause.
 */
export const LifecycleRequest = Schema.Struct({
  target: EntitySelector,
  revision: NodeRevision,
  includePaths: IncludePathsField,
});

export type ContainerCreateRequest = Schema.Schema.Type<typeof ContainerCreateRequest>;
export type NoteCreateRequest = Schema.Schema.Type<typeof NoteCreateRequest>;
export type FileCreateRequest = Schema.Schema.Type<typeof FileCreateRequest>;
export type CreateRequest = Schema.Schema.Type<typeof CreateRequest>;
export type GetRequest = Schema.Schema.Type<typeof GetRequest>;
export type ListRequest = Schema.Schema.Type<typeof ListRequest>;
export type SearchRequest = Schema.Schema.Type<typeof SearchRequest>;
export type GetPathRequest = Schema.Schema.Type<typeof GetPathRequest>;
export type UpdateRequest = Schema.Schema.Type<typeof UpdateRequest>;
export type MoveDestination = Schema.Schema.Type<typeof MoveDestination>;
export type MoveRequest = Schema.Schema.Type<typeof MoveRequest>;
export type LifecycleRequest = Schema.Schema.Type<typeof LifecycleRequest>;

/**
 * A computed path in an answer: one that can be handed straight back as a selector. Present only when
 * the request asked for paths, and then on every item the answer describes.
 */
const AnsweredPath = Schema.String.pipe(
  Schema.filter((value) => isEntityPath(value) || 'a path must be a canonical entity path'),
);

/**
 * Response projections. Every field is always present: `parentId` is a positive ID or `null` for a
 * root child, `description` is the empty string when unset, `tags` is always an array. A decoder never
 * fills a missing field in, because that would hide a malformed response behind a plausible default.
 *
 * Authored values are validated for structure and identity invariants, not against input limits, so a
 * stored value stays readable by a client whose own creation limits have since changed. A slug is still
 * checked for canonical shape, because an address that would be refused as a selector cannot honestly
 * describe the entity that was just returned; only its submission length bound is left out.
 *
 * Lifecycle is two fields. `archived` is the effective status, always computed and never stored: a node
 * is archived when it or any current ancestor carries an archive cause. `archiveCauses`, on entities
 * and lifecycle responses, explains it, nearest origin first; an empty list means active. A node's
 * `revision` does not change when an *ancestor's* causes change, so a revision says nothing about
 * whether a node is still archived - read the status, not the revision.
 */
const NodeSummaryFields = {
  id: NodeId,
  type: NodeTypeSchema,
  /**
   * The resource kind, or `null` for a container. Always present, never inferred from the type.
   *
   * A closed literal union for the same reason `type` is: an unsupported discriminant is a response
   * this client cannot represent, and saying so is better than carrying an unknown string into
   * presentation.
   */
  kind: Schema.NullOr(ResourceKindSchema),
  parentId: Schema.NullOr(NodeId),
  slug: Schema.String.pipe(
    Schema.filter(
      (value) => isCanonicalSlugShape(value) || describeSlugRejection({ reason: 'not_slug' }),
    ),
  ),
  revision: NodeRevision,
  title: Schema.String,
  description: Schema.String,
  tags: Schema.Array(Schema.String),
  /**
   * Whether this project is currently being worked on. Always present and never null: `false` is the
   * truthful answer for an area or a resource, and a consumer needing "not applicable" already has
   * `type`. Named `active` rather than `isActive` because it is a stored authored field like `title`.
   */
  active: Schema.Boolean,
  /** The effective archive status, computed from this node and its current ancestors. */
  archived: Schema.Boolean,
  /**
   * Whether this node is one of the owner's favorites. Derived at read time from a separate collection:
   * never stored on the node, not part of its revision, and not patchable through update. Named `is…`
   * because it is derived, unlike the authored `active`.
   */
  isFavorite: Schema.Boolean,
  /** When the item last changed. A write that changes nothing leaves it, and the revision, alone. */
  updatedAt: UpdatedAt,
  /** The item's current path, computed on request (`includePaths`) and never stored (ADR 0004). */
  path: Schema.optionalWith(AnsweredPath, { exact: true }),
  /** Short plain-text preview derived from the body, omitted when empty. */
  excerpt: Schema.optionalWith(Schema.String, { exact: true }),
  /** What a file holds: its original name, media type and size. Present exactly on a file. */
  file: Schema.optionalWith(FileDescriptor, { exact: true }),
  /** System-owned role for built-in containers such as Inbox; omitted on ordinary nodes. */
  systemRole: Schema.optionalWith(SystemRoleSchema, { exact: true }),
};

/**
 * A resource carries a kind and a container does not.
 *
 * Checking the two fields independently would let the decoder accept combinations the contract says
 * cannot exist — `{ type: 'area', kind: 'note' }`, or a resource whose kind is `null`. That matters
 * precisely because decoding is the integration boundary: a caller treats a response that decoded as
 * one it can trust, so a malformed or incompatible server would be believed rather than caught. The
 * CLI would print `area.note`, and a consumer that recognizes containers by `type` alone would take a
 * kinded area for an ordinary one.
 *
 * It is the same argument that makes `kind` a closed literal rather than a string, applied one step
 * further: a discriminant pairing this client cannot represent is better refused than carried into
 * presentation. Our own server already enforces this on the way out, so this guards the case that
 * guarantee does not cover — a different, older, or faulty server on the other end.
 */
const kindMatchesType = (value: {
  readonly type: NodeType;
  readonly kind: ResourceKind | null;
}): true | string =>
  (value.type === 'resource') === (value.kind !== null) ||
  'a resource must carry a kind and a container must not';

/**
 * Only a project can be active.
 *
 * The same argument as `kindMatchesType`, applied to the second type-conditional field: an active area
 * is a pairing this client cannot represent, so refusing it at the integration boundary is better than
 * carrying it into presentation. Our own server enforces the rule on the way out; this guards the case
 * that guarantee does not cover - a different, older, or faulty server on the other end.
 *
 * Only `true` is refused, and that is deliberate. A decoder sees a *state*, not an intent: `active:
 * false` on an area is a truthful reading of a row that simply is not a project, not a malformed one.
 * Core's own rule is stricter - it refuses the field being *mentioned* at all for a non-project -
 * because it can see the caller's intent, which a decoder cannot.
 */
const activeMatchesType = (value: {
  readonly type: NodeType;
  readonly active: boolean;
}): true | string => !value.active || value.type === 'project' || 'only a project can be active';

/**
 * The status and its explanation are one fact. A server that says "archived" with no cause, or lists
 * causes for an active node, has contradicted itself, and that is refused at the boundary like the
 * other pairings above.
 */
/**
 * A file describes its stored content and nothing else does. The same boundary argument as
 * `kindMatchesType`: a file without a descriptor cannot be offered for download, and a descriptor on
 * a note would be a fact about bytes it does not have.
 */
const fileMatchesKind = (value: {
  readonly kind: ResourceKind | null;
  readonly file?: FileDescriptor | undefined;
}): true | string =>
  (value.kind === 'file') === (value.file !== undefined) ||
  'a file must carry its file descriptor and nothing else may';

/**
 * An entity carries `attachments` exactly when its kind embeds children (`EMBEDDED_CHILDREN`), and
 * every entry is one of those children, held by this entity.
 */
const attachmentsMatchKind = (value: {
  readonly id: number;
  readonly type: NodeType;
  readonly kind: ResourceKind | null;
  readonly attachments?:
    | readonly {
        readonly type: NodeType;
        readonly kind: ResourceKind | null;
        readonly parentId: number | null;
      }[]
    | undefined;
}): true | string => {
  const placeable =
    value.type === 'resource'
      ? value.kind === null
        ? undefined
        : ({ type: 'resource', kind: value.kind } as const)
      : ({ type: value.type, kind: null } as const);
  if (placeable === undefined) return true;
  const embeds = embeddedChildrenOf(placeable);
  if (embeds === undefined) {
    return value.attachments === undefined || 'only a note carries attachments';
  }
  if (value.attachments === undefined) return 'a note must carry its attachments';
  return (
    value.attachments.every(
      (child) =>
        child.parentId === value.id &&
        child.type === 'resource' &&
        child.kind !== null &&
        embeds.includes(placementClassOf({ type: 'resource', kind: child.kind })),
    ) || 'every attachment must be a file held by this note'
  );
};

const archivedMatchesCauses = (value: {
  readonly archived: boolean;
  readonly archiveCauses: readonly unknown[];
}): true | string =>
  value.archived === value.archiveCauses.length > 0 ||
  'archived must agree with the archive causes';

/**
 * A note summary carries the count of attachments it currently holds, and nothing else does.
 * Entities already carry `attachments` directly, so `attachmentCount` belongs only on summaries.
 */
const attachmentCountMatchesKind = (value: {
  readonly kind: ResourceKind | null;
  readonly attachmentCount?: number | undefined;
}): true | string =>
  (value.kind === 'note') === (value.attachmentCount !== undefined) ||
  'a note summary must carry its attachment count and nothing else may';

/** A system role belongs only to a built-in root area. */
const systemRoleMatchesNode = (value: {
  readonly type: NodeType;
  readonly parentId: number | null;
  readonly systemRole?: SystemRole | undefined;
}): true | string =>
  value.systemRole === undefined ||
  (value.type === 'area' && value.parentId === null) ||
  'a system role may appear only on a root area';

export const NodeSummary = Schema.Struct({
  ...NodeSummaryFields,
  /** Number of attachments a note currently holds. Present on note summaries only. */
  attachmentCount: Schema.optionalWith(NonNegativeSafeInt, { exact: true }),
}).pipe(
  Schema.filter(kindMatchesType),
  Schema.filter(activeMatchesType),
  Schema.filter(fileMatchesKind),
  Schema.filter(attachmentCountMatchesKind),
  Schema.filter(systemRoleMatchesNode),
);

export const NodeEntity = Schema.Struct({
  ...NodeSummaryFields,
  /**
   * The current revision. A note's revision covers only its own fields, never adding or removing
   * attachments through any route: read the note again for its current files.
   */
  revision: NodeRevision,
  body: BodyOutput,
  metadata: MetadataOutput,
  archiveCauses: Schema.Array(ArchiveCause),
  /**
   * The files a note currently holds: those with no archive cause of their own, in id order, each
   * with the note's archive status. Present exactly on a note (`EMBEDDED_CHILDREN`), `[]` when it
   * holds none, and not capped.
   */
  attachments: Schema.optionalWith(Schema.Array(NodeSummary), { exact: true }),
}).pipe(
  Schema.filter(kindMatchesType),
  Schema.filter(activeMatchesType),
  Schema.filter(fileMatchesKind),
  Schema.filter(attachmentsMatchKind),
  Schema.filter(archivedMatchesCauses),
  Schema.filter(systemRoleMatchesNode),
);

export type NodeSummary = Schema.Schema.Type<typeof NodeSummary>;
export type NodeEntity = Schema.Schema.Type<typeof NodeEntity>;

export const CreateResponse = Schema.Struct({ entity: NodeEntity });
export const GetResponse = Schema.Struct({ entity: NodeEntity });
/**
 * `changed` is false when nothing was written: every submitted field equals the stored one and no
 * file was attached or removed. When only attachments changed, `changed` is true while the note's
 * `revision` and `updatedAt` stay as they were.
 */
export const UpdateResponse = Schema.Struct({
  entity: NodeEntity,
  changed: Schema.Boolean,
  /**
   * The path before the update, present exactly when `entity.path` is (`includePaths`). It differs
   * from `entity.path` only when the slug changed.
   */
  previousPath: Schema.optionalWith(AnsweredPath, { exact: true }),
});

/**
 * A move publishes a summary, not an entity: everything it changes - `parentId`, `slug`, `revision` -
 * is already in `NodeSummary`, and a body projection inside the write lock would buy nothing. Named
 * `node` rather than `entity` so the shape difference from `UpdateResponse` is visible at the call
 * site, as `SearchHit.node` is.
 */
export const MoveResponse = Schema.Struct({
  node: NodeSummary,
  /** False for a move to where the item already is: nothing is written and the revision is kept. */
  changed: Schema.Boolean,
  /** Where the item was before the move, present exactly when `node.path` is (`includePaths`). */
  previousPath: Schema.optionalWith(AnsweredPath, { exact: true }),
});

/**
 * What archive and restore answer: the target's summary and the causes that apply *after* the change,
 * so a restore that leaves the node archived through an ancestor says so truthfully. A summary rather
 * than an entity, for the same reason as a move: no body projection under the writer's lock.
 */
export const LifecycleResponse = Schema.Struct({
  node: NodeSummary,
  archiveCauses: Schema.Array(ArchiveCause),
  /** False when the user's direct cause was already there (archive) or already absent (restore). */
  changed: Schema.Boolean,
}).pipe(
  Schema.filter((value) =>
    archivedMatchesCauses({ archived: value.node.archived, archiveCauses: value.archiveCauses }),
  ),
);

/**
 * One page of summaries, for a listing and for favorites. `archivedLeftOut` means what it means on
 * `SearchResponse`: archived items were excluded and at least one of them belongs to the same answer,
 * anywhere in it, not only in this window. Always false when archived items were included.
 */
export const ListResponse = Schema.Struct({
  items: Schema.Array(NodeSummary),
  skip: NonNegativeSafeInt,
  limit: PositiveSafeInt,
  hasMore: Schema.Boolean,
  archivedLeftOut: Schema.Boolean,
});

/**
 * One result, as a wrapper around the summary rather than the summary itself.
 *
 * The wrapper *is* the room. A hit will eventually want to say something about the match - which
 * field matched, an excerpt, which source answered - and every one of those is a claim this release
 * cannot make honestly. There is one source, so a `source` field would be a constant; an excerpt
 * cannot be computed from a match that may have landed in a field the excerpt does not show. So the
 * wrapper carries nothing yet, and adding a sibling later is an additive change rather than a change
 * of the item type every client has already written code against.
 */
export const SearchHit = Schema.Struct({ node: NodeSummary });

/**
 * `hasMore` means the page sequence ended. It never claims coverage: this response has no place to
 * say "and one source did not answer", and it will not have one until a second source exists.
 *
 * `archivedLeftOut` is true when archived nodes were excluded and at least one of them matches the
 * same query, scopes, and filter - anywhere in the match set, not only in this window. It is always
 * false when `includeArchived` was set. It carries no count: it exists so a client offers "include
 * archived" only when doing so adds results.
 */
export const SearchResponse = Schema.Struct({
  items: Schema.Array(SearchHit),
  skip: NonNegativeSafeInt,
  limit: PositiveSafeInt,
  hasMore: Schema.Boolean,
  archivedLeftOut: Schema.Boolean,
});

/**
 * A computed path must be one that can be handed straight back as a selector. The root is therefore
 * refused here as well: it addresses no entity, so it cannot be the path of the entity asked about.
 */
export const GetPathResponse = Schema.Struct({ id: NodeId, path: AnsweredPath });

export type CreateResponse = Schema.Schema.Type<typeof CreateResponse>;
export type UpdateResponse = Schema.Schema.Type<typeof UpdateResponse>;
export type GetResponse = Schema.Schema.Type<typeof GetResponse>;
export type ListResponse = Schema.Schema.Type<typeof ListResponse>;
export type SearchHit = Schema.Schema.Type<typeof SearchHit>;
export type SearchResponse = Schema.Schema.Type<typeof SearchResponse>;
export type GetPathResponse = Schema.Schema.Type<typeof GetPathResponse>;
export type MoveResponse = Schema.Schema.Type<typeof MoveResponse>;
export type LifecycleResponse = Schema.Schema.Type<typeof LifecycleResponse>;

/**
 * What a caller passes in, as opposed to what a decoder hands back.
 *
 * These are the schemas' *encoded* side, and they differ from the decoded types in ways that matter to
 * anyone assembling a request: `format`, `skip`, and `limit` are optional here and always present
 * there, and a field with a transform accepts its submitted shape rather than its stored one. Typing a
 * client operation with the decoded type would demand that callers supply values the decoder exists to
 * supply for them.
 *
 * Runtime decoding is still the authority. These types make an ordinary mistake a compile error; they
 * do not make the decode step optional, because a caller in plain JavaScript has no types at all.
 */
export type CreateRequestInput = Schema.Schema.Encoded<typeof CreateRequest>;
export type NoteCreateRequestInput = Schema.Schema.Encoded<typeof NoteCreateRequest>;
export type FileCreateRequestInput = Schema.Schema.Encoded<typeof FileCreateRequest>;
export type GetRequestInput = Schema.Schema.Encoded<typeof GetRequest>;
export type ListRequestInput = Schema.Schema.Encoded<typeof ListRequest>;
export type SearchRequestInput = Schema.Schema.Encoded<typeof SearchRequest>;
export type GetPathRequestInput = Schema.Schema.Encoded<typeof GetPathRequest>;
export type UpdateRequestInput = Schema.Schema.Encoded<typeof UpdateRequest>;
export type MoveRequestInput = Schema.Schema.Encoded<typeof MoveRequest>;
export type LifecycleRequestInput = Schema.Schema.Encoded<typeof LifecycleRequest>;

const decodeContainerCreateRequest = requestDecoder(ContainerCreateRequest);
const decodeNoteCreateRequest = requestDecoder(NoteCreateRequest);
const decodeFileCreateRequest = requestDecoder(FileCreateRequest);
/**
 * An unknown type is reported against one member per type, so the type is what it names: with the
 * whole union, the two resource members would also complain about a missing kind.
 */
const decodeUnknownCreateRequest = requestDecoder(
  Schema.Union(ContainerCreateRequest, NoteCreateRequest),
);
/** An own data property, read without invoking a getter. */
const ownValue = (input: unknown, key: string): unknown => {
  const descriptor =
    typeof input === 'object' && input !== null
      ? Object.getOwnPropertyDescriptor(input, key)
      : undefined;
  return descriptor !== undefined && 'value' in descriptor ? descriptor.value : undefined;
};

/**
 * Decode the matching member so other members cannot obscure its field diagnostics. A resource
 * dispatches on its kind: `file` decodes the file member, and anything else the note member, so the
 * note's diagnostics are what an unknown kind reports.
 */
export const decodeCreateRequest = (input: unknown): DecodeResult<CreateRequest> => {
  const type = ownValue(input, 'type');
  if (type === 'resource') {
    return ownValue(input, 'kind') === 'file'
      ? decodeFileCreateRequest(input)
      : decodeNoteCreateRequest(input);
  }
  if (type === 'area' || type === 'project') return decodeContainerCreateRequest(input);
  return decodeUnknownCreateRequest(input);
};
export const decodeGetRequest = requestDecoder(GetRequest);
export const decodeListRequest = requestDecoder(ListRequest);
export const decodeSearchRequest = requestDecoder(SearchRequest);
export const decodeGetPathRequest = requestDecoder(GetPathRequest);
export const decodeUpdateRequest = requestDecoder(UpdateRequest);
export const decodeMoveRequest = requestDecoder(MoveRequest);
export const decodeLifecycleRequest = requestDecoder(LifecycleRequest);

export const decodeCreateResponse = responseDecoder(CreateResponse);
export const decodeGetResponse = responseDecoder(GetResponse);
export const decodeListResponse = responseDecoder(ListResponse);
export const decodeSearchResponse = responseDecoder(SearchResponse);
export const decodeGetPathResponse = responseDecoder(GetPathResponse);
export const decodeUpdateResponse = responseDecoder(UpdateResponse);
export const decodeMoveResponse = responseDecoder(MoveResponse);
export const decodeLifecycleResponse = responseDecoder(LifecycleResponse);

export const NODE_ROUTES = {
  create: { method: 'POST', path: '/api/nodes/create' },
  get: { method: 'POST', path: '/api/nodes/get' },
  list: { method: 'POST', path: '/api/nodes/list' },
  search: { method: 'POST', path: '/api/nodes/search' },
  getPath: { method: 'POST', path: '/api/nodes/get-path' },
  update: { method: 'POST', path: '/api/nodes/update' },
  move: { method: 'POST', path: '/api/nodes/move' },
  archive: { method: 'POST', path: '/api/nodes/archive' },
  restore: { method: 'POST', path: '/api/nodes/restore' },
  addFavorite: { method: 'POST', path: '/api/favorites/add' },
  removeFavorite: { method: 'POST', path: '/api/favorites/remove' },
  listFavorites: { method: 'POST', path: '/api/favorites/list' },
  settle: { method: 'POST', path: '/api/requests/settle' },
} as const satisfies Record<string, RouteDescriptor>;

/**
 * File routes. Upload streams bytes in the request body, download and preview serve bytes over GET,
 * and delete permanently removes one attachment.
 */
export const FILE_ROUTES = {
  upload: { method: 'POST', path: '/api/files/upload' },
  download: { method: 'GET', path: '/api/files/get' },
  preview: { method: 'GET', path: '/api/files/preview' },
  delete: { method: 'POST', path: '/api/files/delete' },
} as const satisfies Record<string, RouteDescriptor>;

/** Which file to download. */
export const DownloadRequest = Schema.Struct({ target: EntitySelector });

/** Which file's photo preview to fetch (by node ID only). */
export const PreviewRequest = Schema.Struct({ target: Schema.Struct({ id: NodeId }) });

/** Permanently delete one attachment by node ID. */
export const FileDeleteRequest = Schema.Struct({ target: Schema.Struct({ id: NodeId }) });
export const FileDeleteResponse = Schema.Struct({ deleted: Schema.Boolean });

/** Ask whether a request ID landed, optionally closing it permanently if it has not. */
export const SettleRequest = Schema.Struct({
  requestId: RequestId,
  close: Schema.optionalWith(Schema.Boolean, { default: () => false, exact: true }),
});

export const SettleResponse = Schema.Union(
  Schema.Struct({ state: Schema.Literal('landed'), receipt: MutationReceipt }),
  Schema.Struct({ state: Schema.Literal('closed') }),
  Schema.Struct({ state: Schema.Literal('absent') }),
);

/** What an upload answers: the upload to attach, and what was stored. */
export const UploadResponse = Schema.Struct({
  upload: Schema.Struct({ id: UploadId, ...FileDescriptor.fields }),
});

export type DownloadRequest = Schema.Schema.Type<typeof DownloadRequest>;
export type DownloadRequestInput = Schema.Schema.Encoded<typeof DownloadRequest>;
export type PreviewRequest = Schema.Schema.Type<typeof PreviewRequest>;
export type PreviewRequestInput = Schema.Schema.Encoded<typeof PreviewRequest>;
export type FileDeleteRequest = Schema.Schema.Type<typeof FileDeleteRequest>;
export type FileDeleteRequestInput = Schema.Schema.Encoded<typeof FileDeleteRequest>;
export type FileDeleteResponse = Schema.Schema.Type<typeof FileDeleteResponse>;
export type SettleRequest = Schema.Schema.Type<typeof SettleRequest>;
export type SettleRequestInput = Schema.Schema.Encoded<typeof SettleRequest>;
export type SettleResponse = Schema.Schema.Type<typeof SettleResponse>;
export type UploadResponse = Schema.Schema.Type<typeof UploadResponse>;
export type UploadResponseInput = Schema.Schema.Encoded<typeof UploadResponse>;

export const decodeDownloadRequest = requestDecoder(DownloadRequest);
export const decodePreviewRequest = requestDecoder(PreviewRequest);
export const decodeFileDeleteRequest = requestDecoder(FileDeleteRequest);
export const decodeFileDeleteResponse = responseDecoder(FileDeleteResponse);
export const decodeSettleRequest = requestDecoder(SettleRequest);
export const decodeSettleResponse = responseDecoder(SettleResponse);
export const decodeUploadResponse = responseDecoder(UploadResponse);
