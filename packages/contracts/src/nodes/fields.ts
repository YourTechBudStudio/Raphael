import { Schema } from 'effect';

import {
  JsonObjectSafe,
  codePointLength,
  describeJsonRejection,
  inspectJsonValue,
  isJsonObject,
  utf8ByteLength,
  type JsonObject,
  type JsonTraversalLimits,
} from '../shared/json.ts';
import { JSON_SAFETY_MAX_VALUES } from '../shared/limits.ts';
import { NonNegativeSafeInt, PositiveSafeInt } from '../shared/numbers.ts';
import { SLUG_MAX_CODE_POINTS, describeSlugRejection, inspectSlugInput } from './slug.ts';

/**
 * Product input limits for authored node fields. These bound what a caller may submit; they are not
 * applied when decoding a response, because a value the server already accepted and stored must not
 * become undecodable to a client whose own creation limits are older. Responses are still checked for
 * structure, invariants, and supported discriminants.
 *
 * Lengths count Unicode code points. Byte budgets count UTF-8 bytes.
 */
export const TITLE_MAX_CODE_POINTS = 200;
export const DESCRIPTION_MAX_CODE_POINTS = 4_000;
export const TAGS_MAX_COUNT = 25;
export const TAG_MIN_CODE_POINTS = 1;
export const TAG_MAX_CODE_POINTS = 50;
export const METADATA_MAX_TOP_LEVEL_KEYS = 50;
export const METADATA_MAX_DEPTH = 5;
export const METADATA_MAX_KEY_CODE_POINTS = 100;
export const METADATA_MAX_SERIALIZED_BYTES = 16_384;

/**
 * Document bounds. Depth is enforced here because it is structural and cheap. The authoritative
 * node-count limit belongs to the content package, which knows what a document node actually is;
 * counting JSON values is not the same measurement, so this release bounds transport work with its
 * own explicit ceiling and leaves `DOCUMENT_MAX_NODES` to be enforced where documents are understood.
 */
export const DOCUMENT_MAX_DEPTH = 64;
export const DOCUMENT_MAX_NODES = 10_000;
export const DOCUMENT_TRANSPORT_MAX_JSON_VALUES = 100_000;

export const LIST_SKIP_DEFAULT = 0;
export const LIST_LIMIT_DEFAULT = 50;
export const LIST_LIMIT_MIN = 1;
export const LIST_LIMIT_MAX = 500;

/**
 * The bounds a scope page and a search request are held to.
 *
 * They live here, beside the list bounds, because they are request bounds of exactly the same kind:
 * limits on what a caller may submit in one call, binding nothing that is already stored. A stored
 * hierarchy may be any shape; these only say how much of it one request may name at once, so raising
 * one is a contract change and never a migration.
 *
 * `SEARCH_QUERY_MAX_TERMS` counts *operands* - a quoted phrase counts once however many words it
 * holds - because an operand is what becomes one quoted string in the engine expression, and that is
 * the thing whose count needs bounding.
 */
export const SCOPES_MAX_COUNT = 10;
export const SEARCH_QUERIES_MAX_COUNT = 10;
export const SEARCH_QUERY_MAX_CODE_POINTS = 1_000;
export const SEARCH_QUERY_MAX_TERMS = 32;

export { SLUG_MAX_CODE_POINTS };

export const NodeId = PositiveSafeInt;
export const NodeRevision = PositiveSafeInt;

/** The node types this release's operations accept and return. */
export const NODE_TYPES = ['area', 'project', 'resource'] as const;
export type NodeType = (typeof NODE_TYPES)[number];
export const NodeTypeSchema = Schema.Literal(...NODE_TYPES);

/**
 * Built-in system roles owned by core. Identified explicitly rather than by hardcoded id or mutable
 * title/slug so clients can specialize system containers without guessing.
 */
export const SYSTEM_ROLES = ['inbox'] as const;
export type SystemRole = (typeof SYSTEM_ROLES)[number];
export const SystemRoleSchema = Schema.Literal(...SYSTEM_ROLES);

/**
 * The resource kinds core admits: notes, and files whose bytes core stores. This is deliberately not
 * an extension registry.
 *
 * A kind is not a node type. It says what a resource *is*, and it exists as its own closed vocabulary
 * so that widening one never silently widens the other: adding a kind is a content decision, while
 * adding a node type changes what may contain what.
 */
export const RESOURCE_KINDS = ['note', 'file'] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];
export const ResourceKindSchema = Schema.Literal(...RESOURCE_KINDS);

/**
 * The node types that may hold children.
 *
 * Published because widening `NODE_TYPES` silently widens every consumer that meant "a container".
 * Those consumers name this instead, so the widening becomes a deliberate edit at each site rather
 * than an accident that turns a container tree into one holding leaves.
 */
export const CONTAINER_TYPES = ['area', 'project'] as const;
export type ContainerType = (typeof CONTAINER_TYPES)[number];
export const ContainerTypeSchema = Schema.Literal(...CONTAINER_TYPES);

/** A node as placement sees it. A container has no kind; a resource always has one. */
export type Placeable =
  | { readonly type: ContainerType; readonly kind: null }
  | { readonly type: 'resource'; readonly kind: ResourceKind };

/** What placement tells apart: a container by its type, a resource by its kind. */
export type PlacementClass = ContainerType | `resource.${ResourceKind}`;

/**
 * What may hold what. `root` is the virtual top level, which is not a node.
 *
 * The one statement of the containment rule: the server enforces it from this table and clients
 * describe it from this table, so the rule and every sentence about it change together. It is keyed
 * by placement class rather than type, because a note holds files while no other resource holds
 * anything.
 */
export const PLACEMENT: Readonly<Record<'root' | PlacementClass, readonly PlacementClass[]>> = {
  root: ['area'],
  area: ['area', 'project', 'resource.note', 'resource.file'],
  project: ['resource.note', 'resource.file'],
  'resource.note': ['resource.file'],
  'resource.file': [],
};

/**
 * Containment restrictions that narrow `PLACEMENT` for system-owned containers. Keyed by
 * `SystemRole`, so enforcement (`canPlace`), server errors, CLI help, and mobile pickers all
 * derive from this one constant rather than restating the exception.
 */
export const SYSTEM_ROLE_EXCLUDED_PLACEMENT: Readonly<
  Record<SystemRole, readonly PlacementClass[]>
> = {
  inbox: ['area'],
};

export const placementClassOf = (node: Placeable): PlacementClass =>
  node.type === 'resource' ? `resource.${node.kind}` : node.type;

/** Whether `parent` may directly hold `child`. */
export const canPlace = (
  parent: 'root' | (Placeable & { readonly systemRole?: SystemRole | null }),
  child: Placeable,
): boolean => {
  const childClass = placementClassOf(child);
  if (parent === 'root') return PLACEMENT.root.includes(childClass);
  if (
    parent.systemRole !== undefined &&
    parent.systemRole !== null &&
    SYSTEM_ROLE_EXCLUDED_PLACEMENT[parent.systemRole].includes(childClass)
  ) {
    return false;
  }
  return PLACEMENT[placementClassOf(parent)].includes(childClass);
};

/**
 * Which children an entity of a placement class carries in `attachments`. Code, not data: it is
 * protocol. Each entry is a subset of that class's `PLACEMENT` children.
 */
export const EMBEDDED_CHILDREN = {
  'resource.note': ['resource.file'],
} as const satisfies Partial<Record<PlacementClass, readonly PlacementClass[]>>;

/** The children an entity of `node`'s class embeds, or `undefined` when it embeds none. */
export const embeddedChildrenOf = (node: Placeable): readonly PlacementClass[] | undefined =>
  (EMBEDDED_CHILDREN as Partial<Record<PlacementClass, readonly PlacementClass[]>>)[
    placementClassOf(node)
  ];

/**
 * The fields a listing may be ordered by, and the directions available.
 *
 * Closed on purpose. Ordering compiles to SQL, so an open vocabulary would be an open question about
 * what a caller can ask storage to do; these three are the ones with an index-backed or otherwise
 * bounded meaning. `updatedAt` orders by the server-owned time of the last change, and summaries and
 * entities carry the same value as `UpdatedAt`, so a caller ordering by recency can see how recent each
 * item is and check the order it was given.
 */
export const NODE_ORDER_FIELDS = ['slug', 'updatedAt', 'id'] as const;
export type NodeOrderField = (typeof NODE_ORDER_FIELDS)[number];
export const NodeOrderFieldSchema = Schema.Literal(...NODE_ORDER_FIELDS);

export const ORDER_DIRECTIONS = ['asc', 'desc'] as const;
export type OrderDirection = (typeof ORDER_DIRECTIONS)[number];
export const OrderDirectionSchema = Schema.Literal(...ORDER_DIRECTIONS);

export const BODY_FORMATS = ['markdown', 'tiptap'] as const;
export type BodyFormat = (typeof BODY_FORMATS)[number];
export const BodyFormatSchema = Schema.Literal(...BODY_FORMATS);

export type TitleRejectionReason =
  /**
   * Present but not a string. Callers present this as an ordinary invalid field rather than as title
   * guidance, because "a title is required" is the wrong advice for someone who submitted a number.
   */
  | 'not_string'
  /** Absent, empty, or whitespace only. */
  | 'title_required'
  /** Longer than the limit once trimmed. */
  | 'title_too_long';

export interface TitleRejection {
  readonly reason: TitleRejectionReason;
  /** The bound that was exceeded, when the reason is a limit. */
  readonly limit?: number;
}

/**
 * Inspects a submitted title and names what is wrong with it, without repeating the value.
 *
 * This exists so the schema refinement and the server's own diagnostics apply one title policy rather
 * than two. A decoder's formatted message can carry the submitted value, so the server cannot forward
 * one; it re-inspects the field through this helper and reports only the reason and limit returned
 * here. Length is measured on the trimmed value because core trims before saving, so rejecting on the
 * untrimmed length would reject a title that is going to fit.
 */
export const inspectTitleInput = (input: unknown): TitleRejection | undefined => {
  // `undefined` means the property was absent, which JSON cannot otherwise express: a parsed payload
  // never holds an explicit `undefined`. An absent title is a missing one, so it earns the actionable
  // reason rather than being lumped in with a number or an object.
  if (input === undefined) return { reason: 'title_required' };
  if (typeof input !== 'string') return { reason: 'not_string' };
  const trimmed = input.trim();
  if (trimmed.length === 0) return { reason: 'title_required' };
  if (codePointLength(trimmed) > TITLE_MAX_CODE_POINTS) {
    return { reason: 'title_too_long', limit: TITLE_MAX_CODE_POINTS };
  }
  return undefined;
};

/**
 * One fixed sentence per reason, for every client and the server alike, so a title refused before it
 * is sent and one refused by the server read the same. Never repeats the submitted value.
 */
export const describeTitleRejection = (rejection: TitleRejection): string => {
  switch (rejection.reason) {
    case 'not_string':
      return 'a title must be text';
    case 'title_required':
      return 'a title is required';
    case 'title_too_long':
      return `a title may contain at most ${rejection.limit ?? TITLE_MAX_CODE_POINTS} characters after trimming`;
  }
};

/** Titles are mandatory. The policy itself lives in `inspectTitleInput`. */
export const TitleInput = Schema.String.pipe(
  Schema.filter((value) => {
    const rejection = inspectTitleInput(value);
    return rejection === undefined || describeTitleRejection(rejection);
  }),
);

export const SlugInput = Schema.String.pipe(
  Schema.filter((value) => {
    const rejection = inspectSlugInput(value);
    return rejection === undefined || describeSlugRejection(rejection);
  }),
);

/** Why a submitted description cannot be sent as it is. */
export interface DescriptionRejection {
  readonly reason: 'description_too_long';
  readonly limit: number;
}

/** Inspects a submitted description, for the reason `inspectTitleInput` exists. */
export const inspectDescriptionInput = (value: string): DescriptionRejection | undefined =>
  codePointLength(value) <= DESCRIPTION_MAX_CODE_POINTS
    ? undefined
    : { reason: 'description_too_long', limit: DESCRIPTION_MAX_CODE_POINTS };

/** The one sentence for a refused description, for every client and the server alike. */
export const describeDescriptionRejection = (rejection: DescriptionRejection): string =>
  `a description may be at most ${rejection.limit} characters`;

export const DescriptionInput = Schema.String.pipe(
  Schema.filter((value) => {
    const rejection = inspectDescriptionInput(value);
    return rejection === undefined || describeDescriptionRejection(rejection);
  }),
);

/**
 * The per-tag normalization every tag goes through on input. Total over strings: it neither validates
 * nor bounds nor deduplicates, because those are separate decisions `TagInput` and `TagsInput` make.
 *
 * Named and exported so that a client comparing tags it submitted against tags the server stored
 * applies this one rule rather than a second copy of it. That comparison has to keep working against
 * stored values, which are deliberately not re-validated against input limits (see the file header),
 * so a normalization that could reject would be the wrong tool for it.
 */
export const normalizeTag = (value: string): string => value.trim().normalize('NFC');

/** Why a submitted tag, or a whole submitted list, cannot be sent as it is. */
export type TagsRejectionReason = 'tag_empty' | 'tag_too_long' | 'tags_too_many' | 'tags_repeat';

export interface TagsRejection {
  readonly reason: TagsRejectionReason;
  /** The bound that was exceeded, when the reason is a limit. */
  readonly limit?: number;
}

/**
 * Inspects one normalized tag and names what is wrong with it, without repeating the value.
 *
 * `TagInput`'s refinement is this helper, for the reason `inspectTitleInput` is: a client that has to
 * tell someone *which* bound they hit must ask the same question the decoder asks, rather than
 * carrying a second copy of the rule that can drift from it. It takes an already-normalized tag,
 * because that is what the transform hands the refinement and what `normalizeTag` gives a caller.
 */
export const inspectTagInput = (value: string): TagsRejection | undefined => {
  const length = codePointLength(value);

  if (length < TAG_MIN_CODE_POINTS) return { reason: 'tag_empty' };
  if (length > TAG_MAX_CODE_POINTS) return { reason: 'tag_too_long', limit: TAG_MAX_CODE_POINTS };

  return undefined;
};

/**
 * Inspects a whole normalized tag list, reporting the most actionable bound first.
 *
 * For a caller holding a list it is about to submit and needing to say what is wrong with it before
 * the decoder answers in a formatted message that carries the values. The per-tag half is
 * `inspectTagInput`, which is `TagInput`'s own refinement, so that rule has one home. The count and
 * the repeat are stated here a second time against the same `TAGS_MAX_COUNT` that `TagsInput` bounds
 * itself with: the array-level schema is deliberately left exactly as it is, because its decode
 * failures are what the server's own diagnostics are shaped around.
 *
 * **The order is this function's, not the decoder's**, and deliberately so: a list that is both too
 * long and holds an over-long tag is reported as too long, because that is the one a person fixes
 * first, while the decoder reaches the element failure before `maxItems` can apply. What the two must
 * agree on is per-bound - whether a given list passes - and that is what the tests pin. Nothing
 * user-facing rests on which reason comes back, since either is a true statement about the list.
 */
export const inspectTagsInput = (tags: readonly string[]): TagsRejection | undefined => {
  if (tags.length > TAGS_MAX_COUNT) return { reason: 'tags_too_many', limit: TAGS_MAX_COUNT };

  for (const tag of tags) {
    const rejection = inspectTagInput(tag);

    if (rejection !== undefined) return rejection;
  }

  return new Set(tags).size === tags.length ? undefined : { reason: 'tags_repeat' };
};

/**
 * One fixed sentence per reason, for every client and the server alike, so a tag list refused before
 * it is sent and one refused by the server read the same. Never repeats the submitted value.
 */
export const describeTagsRejection = (rejection: TagsRejection): string => {
  switch (rejection.reason) {
    case 'tag_empty':
      return 'a tag must not be empty';
    case 'tag_too_long':
      return `a tag may be at most ${rejection.limit ?? TAG_MAX_CODE_POINTS} characters`;
    case 'tags_too_many':
      return `at most ${rejection.limit ?? TAGS_MAX_COUNT} tags may be given`;
    case 'tags_repeat':
      return 'tags must not repeat';
  }
};

/**
 * Tags are trimmed and NFC-normalized on input, then compared for duplicates by exact equality of
 * that normalized form. Case and internal whitespace are preserved and significant, so `Work` and
 * `work` are two different tags. This deliberately avoids a second, case-insensitive identity that
 * storage and filtering would then have to honor; no requirement needs one yet.
 */
export const TagInput = Schema.transform(Schema.String, Schema.String, {
  strict: true,
  decode: normalizeTag,
  encode: (value) => value,
}).pipe(
  Schema.filter((value) => {
    const rejection = inspectTagInput(value);
    return rejection === undefined || describeTagsRejection(rejection);
  }),
);

export const TagsInput = Schema.Array(TagInput).pipe(
  Schema.maxItems(TAGS_MAX_COUNT),
  Schema.filter(
    (tags) =>
      new Set(tags).size === tags.length || describeTagsRejection({ reason: 'tags_repeat' }),
  ),
);

const METADATA_LIMITS: JsonTraversalLimits = {
  maxDepth: METADATA_MAX_DEPTH,
  maxValues: JSON_SAFETY_MAX_VALUES,
  maxKeyCodePoints: METADATA_MAX_KEY_CODE_POINTS,
};

export type MetadataRejectionReason = 'not_object' | 'too_many_keys' | 'too_large' | 'invalid_json';

export interface MetadataRejection {
  readonly reason: MetadataRejectionReason;
  readonly detail: string;
}

/**
 * Validates submitted metadata without altering it. Structure is checked first, so the serialized
 * size is only measured once the value is known to be bounded. Unknown keys are data, not errors:
 * metadata is the caller's own namespace and is preserved exactly.
 */
export const inspectMetadataInput = (input: unknown): MetadataRejection | undefined => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { reason: 'not_object', detail: 'metadata must be a JSON object' };
  }
  const rejection = inspectJsonValue(input, METADATA_LIMITS);
  if (rejection !== undefined) {
    return { reason: 'invalid_json', detail: describeJsonRejection(rejection) };
  }
  const keys = Object.keys(input);
  if (keys.length > METADATA_MAX_TOP_LEVEL_KEYS) {
    return {
      reason: 'too_many_keys',
      detail: `metadata may have at most ${METADATA_MAX_TOP_LEVEL_KEYS} top-level keys`,
    };
  }
  const bytes = utf8ByteLength(JSON.stringify(input));
  if (bytes > METADATA_MAX_SERIALIZED_BYTES) {
    return {
      reason: 'too_large',
      detail: `metadata may be at most ${METADATA_MAX_SERIALIZED_BYTES} bytes when serialized`,
    };
  }
  return undefined;
};

export const MetadataInput = Schema.declare(
  (input: unknown): input is JsonObject => inspectMetadataInput(input) === undefined,
  {
    identifier: 'metadata',
    message: (issue) => {
      const rejection = inspectMetadataInput(issue.actual);
      return rejection === undefined
        ? 'Expected metadata'
        : `Expected metadata: ${rejection.detail}`;
    },
  },
);

/** Metadata as stored and returned: safety-bounded, never re-validated against input limits. */
export const MetadataOutput = JsonObjectSafe;

/**
 * A TipTap document as it travels on the wire. This release validates the transport representation
 * only: a JSON-safe object with a document root and bounded structure. It is deliberately not a
 * partial node allowlist, because the supported-document schema belongs to the content package and a
 * half-specified shape here would have to be undone once that lands.
 */
export type TipTapDocumentTransport = JsonObject & { readonly type: 'doc' };

const documentLimits = (maxValues: number): JsonTraversalLimits => ({
  maxDepth: DOCUMENT_MAX_DEPTH,
  maxValues,
});

const isDocumentTransport = (
  input: unknown,
  limits: JsonTraversalLimits,
): input is TipTapDocumentTransport => {
  if (!isJsonObject(input, limits)) return false;
  if (input['type'] !== 'doc') return false;
  const content = input['content'];
  return content === undefined || Array.isArray(content);
};

const documentSchema = (identifier: string, limits: JsonTraversalLimits) =>
  Schema.declare(
    (input: unknown): input is TipTapDocumentTransport => isDocumentTransport(input, limits),
    {
      identifier,
      message: () =>
        `Expected ${identifier}: a JSON object with "type": "doc" and optional array content, nested at most ${DOCUMENT_MAX_DEPTH} levels`,
    },
  );

export const DocumentTransportInput = documentSchema(
  'a document',
  documentLimits(DOCUMENT_TRANSPORT_MAX_JSON_VALUES),
);

export const DocumentTransportOutput = documentSchema(
  'a document',
  documentLimits(JSON_SAFETY_MAX_VALUES),
);

/**
 * Body input. Markdown is the default, so an omitted `format` means Markdown; `tiptap` must be
 * chosen explicitly. Core owns conversion and canonical storage.
 */
export const BodyInput = Schema.Union(
  Schema.Struct({
    format: Schema.optionalWith(Schema.Literal('markdown'), { exact: true }),
    value: Schema.String,
  }),
  Schema.Struct({
    format: Schema.Literal('tiptap'),
    value: DocumentTransportInput,
  }),
);

/** Body output always states its format, so a client never has to infer which shape it received. */
export const BodyOutput = Schema.Union(
  Schema.Struct({ format: Schema.Literal('markdown'), value: Schema.String }),
  Schema.Struct({ format: Schema.Literal('tiptap'), value: DocumentTransportOutput }),
);

export const ListSkipInput = NonNegativeSafeInt;
export const ListLimitInput = PositiveSafeInt.pipe(Schema.between(LIST_LIMIT_MIN, LIST_LIMIT_MAX));

/**
 * When an item last changed, as the server recorded it: an ISO 8601 UTC instant with milliseconds,
 * exactly as `Date.prototype.toISOString` writes it (`2026-10-19T10:42:07.123Z`). One spelling, so a
 * client can compare two values as strings and print one without converting it.
 *
 * A write that changes nothing leaves it alone, as it leaves the revision alone. There is no creation
 * time on the wire.
 */
export const UpdatedAt = Schema.String.pipe(
  Schema.filter(
    (value) =>
      (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) &&
        !Number.isNaN(Date.parse(value)) &&
        new Date(value).toISOString() === value) ||
      'an update time is an ISO 8601 UTC instant with milliseconds',
  ),
);

/** The wire form of a stored update time, in milliseconds since the epoch. */
export const formatUpdatedAt = (epochMillis: number): string => new Date(epochMillis).toISOString();
