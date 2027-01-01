import assert from 'node:assert/strict';
import test from 'node:test';

import { Either, Schema } from 'effect';

import { type DecodeFailure } from '../shared/decode.ts';
import {
  DESCRIPTION_MAX_CODE_POINTS,
  SCOPES_MAX_COUNT,
  SEARCH_QUERIES_MAX_COUNT,
  SLUG_MAX_CODE_POINTS,
  LIST_LIMIT_MAX,
  METADATA_MAX_SERIALIZED_BYTES,
  METADATA_MAX_TOP_LEVEL_KEYS,
  TAGS_MAX_COUNT,
  TAG_MAX_CODE_POINTS,
  TITLE_MAX_CODE_POINTS,
  formatUpdatedAt,
} from './fields.ts';
import { ATTACHMENTS_MAX_COUNT } from './files.ts';
import {
  FILE_ROUTES,
  decodeDownloadRequest,
  decodePreviewRequest,
  decodeFileDeleteRequest,
  decodeFileDeleteResponse,
  decodeSettleRequest,
  decodeSettleResponse,
  decodeUploadResponse,
  CreateRequest,
  CreateResponse,
  GetPathResponse,
  GetResponse,
  ListRequest,
  ListResponse,
  NODE_ROUTES,
  SearchRequest,
  UPDATE_CHANGE_FIELDS,
  UpdateRequestFields,
  decodeCreateRequest,
  decodeCreateResponse,
  decodeGetPathRequest,
  decodeGetPathResponse,
  decodeGetRequest,
  decodeGetResponse,
  decodeLifecycleRequest,
  decodeLifecycleResponse,
  decodeListRequest,
  decodeListResponse,
  decodeMoveRequest,
  decodeMoveResponse,
  decodeSearchRequest,
  decodeSearchResponse,
  decodeUpdateRequest,
  decodeUpdateResponse,
} from './operations.ts';
import { compareNodeOrder } from './ordering.ts';

const create = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'area',
  parent: { path: '/' },
  title: 'Backend',
  slug: 'backend',
  ...overrides,
});

const right = <A>(result: Either.Either<A, unknown>): A => {
  assert.equal(Either.isRight(result), true, JSON.stringify(Either.getLeft(result)));
  if (!Either.isRight(result)) throw new Error('unreachable');
  return result.right;
};

/** A note embeds its attachments, so a note fixture carries an empty list unless it names one. */
const entity = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...(overrides['kind'] === 'note' ? { attachments: [] } : {}),
  id: 42,
  type: 'project',
  kind: null,
  parentId: 7,
  slug: 'backend',
  revision: 1,
  title: 'Backend',
  description: '',
  tags: [],
  active: false,
  archived: false,
  isFavorite: false,
  updatedAt: '2026-10-19T10:42:07.123Z',
  body: { format: 'markdown', value: '' },
  metadata: {},
  archiveCauses: [],
  ...overrides,
});

/** A note summary carries `attachmentCount`, and an entity never does. */
const summaryOf = (overrides: Record<string, unknown> = {}): Record<string, unknown> => {
  const {
    body: _body,
    metadata: _metadata,
    archiveCauses: _causes,
    attachments: _a,
    ...rest
  } = entity(overrides);
  return {
    ...(overrides['kind'] === 'note' && !('attachmentCount' in overrides)
      ? { attachmentCount: 0 }
      : {}),
    ...rest,
  };
};

test('routes are the agreed POST vocabulary', () => {
  assert.deepEqual(NODE_ROUTES, {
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
  });
});

test('a selector carries exactly one of id or path', () => {
  assert.equal(Either.isRight(decodeGetRequest({ target: { id: 1 } })), true);
  assert.equal(Either.isRight(decodeGetRequest({ target: { path: '/work' } })), true);
  assert.equal(Either.isLeft(decodeGetRequest({ target: { id: 1, path: '/work' } })), true);
  assert.equal(Either.isLeft(decodeGetRequest({ target: {} })), true);
});

test('ids are positive safe integers', () => {
  for (const id of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, '1']) {
    assert.equal(Either.isLeft(decodeGetRequest({ target: { id } })), true, String(id));
  }
  assert.equal(Either.isRight(decodeGetRequest({ target: { id: Number.MAX_SAFE_INTEGER } })), true);
});

test('the root is a scope for create and list but never selects an entity', () => {
  assert.equal(Either.isRight(decodeCreateRequest(create({ parent: { path: '/' } }))), true);
  assert.equal(Either.isRight(decodeListRequest({ scopes: [{ path: '/' }] })), true);
  assert.equal(Either.isLeft(decodeGetRequest({ target: { path: '/' } })), true);
  assert.equal(Either.isLeft(decodeGetPathRequest({ target: { path: '/' } })), true);
});

test('list defaults are materialized, and an omitted filter restricts nothing', () => {
  const decoded = right(decodeListRequest({ scopes: [{ id: 1 }] }));
  assert.deepEqual(decoded, {
    scopes: [{ id: 1 }],
    recursive: false,
    skip: 0,
    limit: 50,
    includeArchived: false,
    includeAttachments: true,
    includePaths: false,
  });
  assert.equal('filter' in decoded, false);
  assert.equal(
    right(decodeListRequest({ scopes: [{ id: 1 }], includePaths: true })).includePaths,
    true,
  );
  assert.equal(
    right(decodeListRequest({ scopes: [{ id: 1 }], includeAttachments: false })).includeAttachments,
    false,
  );
  assert.equal(
    Either.isLeft(decodeListRequest({ scopes: [{ id: 1 }], includePaths: 'yes' })),
    true,
  );
  assert.equal(
    Either.isLeft(decodeListRequest({ scopes: [{ id: 1 }], includeAttachments: 'no' })),
    true,
  );
});

test('search is the same page with queries instead of an ordering', () => {
  const decoded = right(decodeSearchRequest({ scopes: [{ path: '/' }], queries: ['auth'] }));
  assert.deepEqual(decoded, {
    scopes: [{ path: '/' }],
    queries: ['auth'],
    recursive: false,
    skip: 0,
    limit: 50,
    includeArchived: false,
    includeAttachments: true,
    includePaths: false,
  });

  // Each operation refuses the other's own field, rather than accepting and ignoring it.
  assert.equal(
    Either.isLeft(
      decodeSearchRequest({
        scopes: [{ id: 1 }],
        queries: ['a'],
        orderBy: [{ field: 'slug', direction: 'asc' }],
      }),
    ),
    true,
  );
  assert.equal(Either.isLeft(decodeListRequest({ scopes: [{ id: 1 }], queries: ['a'] })), true);

  // `queries` is required: a search with nothing to search for is not a wider search.
  assert.equal(Either.isLeft(decodeSearchRequest({ scopes: [{ id: 1 }] })), true);
  assert.equal(Either.isLeft(decodeSearchRequest({ scopes: [{ id: 1 }], queries: [] })), true);
});

test('scopes are a bounded union that refuses a literal repeat', () => {
  assert.equal(Either.isLeft(decodeListRequest({ scopes: [] })), true);
  assert.equal(Either.isRight(decodeListRequest({ scopes: [{ id: 1 }, { path: '/' }] })), true);
  assert.equal(Either.isLeft(decodeListRequest({ scopes: [{ id: 1 }, { id: 1 }] })), true);
  assert.equal(
    Either.isLeft(decodeListRequest({ scopes: [{ path: '/work' }, { path: '/work' }] })),
    true,
  );
  // Two spellings of one node are accepted here; only storage can know they agree, and SQL
  // deduplication is what makes it harmless.
  assert.equal(Either.isRight(decodeListRequest({ scopes: [{ id: 1 }, { path: '/work' }] })), true);
  assert.equal(
    Either.isRight(
      decodeListRequest({
        scopes: Array.from({ length: SCOPES_MAX_COUNT }, (_, index) => ({ id: index + 1 })),
      }),
    ),
    true,
  );
  assert.equal(
    Either.isLeft(
      decodeListRequest({
        scopes: Array.from({ length: SCOPES_MAX_COUNT + 1 }, (_, index) => ({ id: index + 1 })),
      }),
    ),
    true,
  );
});

test('the query list is bounded and each member must parse', () => {
  const search = (queries: unknown): Record<string, unknown> => ({
    scopes: [{ path: '/' }],
    queries,
  });
  assert.equal(Either.isRight(decodeSearchRequest(search(['auth', '"login flow"']))), true);
  assert.equal(Either.isLeft(decodeSearchRequest(search(['auth AND']))), true);
  assert.equal(Either.isLeft(decodeSearchRequest(search([42]))), true);
  assert.equal(
    Either.isRight(
      decodeSearchRequest(search(Array.from({ length: SEARCH_QUERIES_MAX_COUNT }, () => 'auth'))),
    ),
    true,
  );
  assert.equal(
    Either.isLeft(
      decodeSearchRequest(
        search(Array.from({ length: SEARCH_QUERIES_MAX_COUNT + 1 }, () => 'auth')),
      ),
    ),
    true,
  );
});

test('a search response is hits, and a hit tolerates an unknown sibling of node', () => {
  const page = right(
    decodeSearchResponse({
      items: [{ node: entity() }],
      skip: 0,
      limit: 10,
      hasMore: true,
      archivedLeftOut: false,
    }),
  );
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0]?.node.id, 42);
  assert.equal(page.hasMore, true);

  // The wrapper is the room: a later excerpt or source field must not break an installed client.
  const widened = right(
    decodeSearchResponse({
      items: [{ node: entity(), excerpt: 'later' }],
      skip: 0,
      limit: 10,
      hasMore: false,
      archivedLeftOut: false,
    }),
  );
  assert.equal(widened.items[0]?.node.id, 42);

  // A hit is still a hit: a bare summary is not one.
  assert.equal(
    Either.isLeft(
      decodeSearchResponse({
        items: [entity()],
        skip: 0,
        limit: 10,
        hasMore: false,
        archivedLeftOut: false,
      }),
    ),
    true,
  );
});

const move = (destination: unknown): Record<string, unknown> => ({
  target: { id: 3 },
  revision: 2,
  destination,
});

test('a move destination is a path or an explicit parent, and nothing in between', () => {
  for (const destination of [
    { path: '/' },
    { path: '/work/x' },
    { parent: { id: 1 } },
    { parent: { path: '/work' } },
    { parent: { path: '/' }, slug: 'x' },
  ]) {
    assert.deepEqual(right(decodeMoveRequest(move(destination))).destination, destination);
  }
  for (const destination of [
    { path: '/work', slug: 'x' },
    { parent: { id: 1, path: '/w' } },
    { parent: { id: 1 }, slug: 'Not A Slug' },
    { parent: { id: 1 }, slug: 'a'.repeat(SLUG_MAX_CODE_POINTS + 1) },
    { parent: { id: 1 }, extra: true },
    { path: 'work' },
    {},
    { parentId: 1 },
    '/work',
  ]) {
    const decoded = decodeMoveRequest(move(destination));
    assert.equal(Either.isLeft(decoded), true, JSON.stringify(destination));
    if (Either.isLeft(decoded)) {
      assert.equal(decoded.left.issues[0]?.path[0], 'destination', JSON.stringify(destination));
    }
  }
});

test("a destination path is a plain scope path, so a stored slug past today's bound stays addressable", () => {
  // The bound is core's, applied only to a segment it is about to write as a new slug.
  const long = 'a'.repeat(SLUG_MAX_CODE_POINTS + 1);
  assert.deepEqual(right(decodeMoveRequest(move({ path: `/work/${long}` }))).destination, {
    path: `/work/${long}`,
  });
  assert.deepEqual(right(decodeMoveRequest(move({ path: '/' }))).destination, { path: '/' });
});

test('a move request requires target, revision and destination', () => {
  const complete = move({ path: '/work' });
  assert.equal(Either.isRight(decodeMoveRequest(complete)), true);
  for (const field of ['target', 'revision', 'destination']) {
    const { [field]: _omitted, ...rest } = complete;
    assert.equal(Either.isLeft(decodeMoveRequest(rest)), true, field);
  }
  assert.equal(Either.isLeft(decodeMoveRequest({ ...complete, target: { path: '/' } })), true);
  assert.equal(Either.isLeft(decodeMoveRequest({ ...complete, revision: 0 })), true);
  assert.equal(Either.isLeft(decodeMoveRequest({ ...complete, format: 'markdown' })), true);
});

test('a move response is a summary under node, and says whether it changed anything', () => {
  const { body: _body, metadata: _metadata, ...summary } = entity();
  assert.equal(right(decodeMoveResponse({ node: summary, changed: true })).node.id, 42);
  assert.equal(Either.isLeft(decodeMoveResponse({ entity: summary, changed: true })), true);
  assert.equal(Either.isLeft(decodeMoveResponse({ node: summary })), true);

  const withPaths = right(
    decodeMoveResponse({
      node: { ...summary, path: '/work/backend' },
      changed: true,
      previousPath: '/old/backend',
    }),
  );
  assert.equal(withPaths.node.path, '/work/backend');
  assert.equal(withPaths.previousPath, '/old/backend');
  assert.equal(
    Either.isLeft(decodeMoveResponse({ node: summary, changed: true, previousPath: '/' })),
    true,
  );
});

test('pagination rejects values outside the agreed range instead of clamping them', () => {
  for (const limit of [0, -1, 1.5, LIST_LIMIT_MAX + 1]) {
    assert.equal(
      Either.isLeft(decodeListRequest({ scopes: [{ id: 1 }], limit })),
      true,
      String(limit),
    );
  }
  assert.equal(
    Either.isRight(decodeListRequest({ scopes: [{ id: 1 }], limit: LIST_LIMIT_MAX })),
    true,
  );
  assert.equal(Either.isLeft(decodeListRequest({ scopes: [{ id: 1 }], skip: -1 })), true);
  assert.equal(Either.isRight(decodeListRequest({ scopes: [{ id: 1 }], skip: 0 })), true);

  // The same window applies to search, because it is the same page.
  assert.equal(
    Either.isLeft(decodeSearchRequest({ scopes: [{ id: 1 }], queries: ['a'], limit: 0 })),
    true,
  );
});

test('the filter is shared by both operations and is the same predicate in each', () => {
  const list = (filter: unknown): Record<string, unknown> => ({ scopes: [{ id: 1 }], filter });
  const search = (filter: unknown): Record<string, unknown> => ({
    scopes: [{ id: 1 }],
    queries: ['auth'],
    filter,
  });

  for (const filter of [
    { type: 'resource' },
    { type: { $in: ['area', 'project'] } },
    { kind: 'note' },
    { tags: { $in: ['backend'] } },
    { type: 'resource', kind: 'note', tags: 'auth' },
  ]) {
    assert.equal(Either.isRight(decodeListRequest(list(filter))), true, JSON.stringify(filter));
    assert.equal(Either.isRight(decodeSearchRequest(search(filter))), true, JSON.stringify(filter));
  }

  for (const filter of [
    { type: { $in: [] } },
    { type: { $in: ['area', 'area'] } },
    { type: 'folder' },
    { metadata: { x: 1 } },
    { type: { $nin: ['area'] } },
    'resource',
  ]) {
    assert.equal(Either.isLeft(decodeListRequest(list(filter))), true, JSON.stringify(filter));
    assert.equal(Either.isLeft(decodeSearchRequest(search(filter))), true, JSON.stringify(filter));
  }

  // The predicate the old `types` field spelled, in its one remaining spelling.
  assert.equal(
    Either.isLeft(decodeListRequest({ scopes: [{ id: 1 }], types: ['resource'] })),
    true,
  );
});

test('create defaults the returned body format to Markdown', () => {
  assert.equal(right(decodeCreateRequest(create()))['format'], 'markdown');
  assert.equal(right(decodeCreateRequest(create({ format: 'tiptap' })))['format'], 'tiptap');
  assert.equal(Either.isLeft(decodeCreateRequest(create({ format: undefined }))), true);
  assert.equal(Either.isLeft(decodeCreateRequest(create({ format: 'html' }))), true);
});

test('a title is mandatory and bounded by code points', () => {
  assert.equal(Either.isLeft(decodeCreateRequest(create({ title: '' }))), true);
  assert.equal(Either.isLeft(decodeCreateRequest(create({ title: '   ' }))), true);
  assert.equal(Either.isLeft(decodeCreateRequest(create({ title: undefined }))), true);
  assert.equal(
    Either.isRight(
      decodeCreateRequest(create({ title: '\u{1f525}'.repeat(TITLE_MAX_CODE_POINTS) })),
    ),
    true,
  );
  assert.equal(
    Either.isLeft(decodeCreateRequest(create({ title: 'a'.repeat(TITLE_MAX_CODE_POINTS + 1) }))),
    true,
  );
  assert.equal(
    Either.isRight(
      decodeCreateRequest(create({ title: `  ${'a'.repeat(TITLE_MAX_CODE_POINTS)}  ` })),
    ),
    true,
  );
});

test('a slug is mandatory and must already be canonical', () => {
  assert.equal(Either.isRight(decodeCreateRequest(create({ slug: 'backend' }))), true);
  assert.equal(Either.isLeft(decodeCreateRequest(create({ slug: undefined }))), true);
  assert.equal(Either.isLeft(decodeCreateRequest(create({ slug: 'Backend' }))), true);
  assert.equal(Either.isLeft(decodeCreateRequest(create({ slug: 'back end' }))), true);
});

test('a description is bounded and may be empty', () => {
  assert.equal(Either.isRight(decodeCreateRequest(create({ description: '' }))), true);
  assert.equal(
    Either.isLeft(
      decodeCreateRequest(create({ description: 'a'.repeat(DESCRIPTION_MAX_CODE_POINTS + 1) })),
    ),
    true,
  );
});

test('tags are trimmed and NFC-normalized, keep their case, and must not repeat', () => {
  const decoded = right(decodeCreateRequest(create({ tags: ['  Work ', 'étude'] })));
  assert.deepEqual(decoded['tags'], ['Work', 'étude']);

  assert.equal(Either.isRight(decodeCreateRequest(create({ tags: ['Work', 'work'] }))), true);
  assert.equal(Either.isLeft(decodeCreateRequest(create({ tags: ['work', ' work '] }))), true);
  assert.equal(Either.isLeft(decodeCreateRequest(create({ tags: [''] }))), true);
  assert.equal(
    Either.isLeft(decodeCreateRequest(create({ tags: ['a'.repeat(TAG_MAX_CODE_POINTS + 1)] }))),
    true,
  );
  assert.equal(
    Either.isLeft(
      decodeCreateRequest(
        create({ tags: Array.from({ length: TAGS_MAX_COUNT + 1 }, (_, index) => `t${index}`) }),
      ),
    ),
    true,
  );
});

test('metadata is bounded on input and otherwise preserved exactly', () => {
  const metadata = { source: 'cli', nested: { list: [1, 'two', null] } };
  assert.deepEqual(right(decodeCreateRequest(create({ metadata })))['metadata'], metadata);

  assert.equal(Either.isLeft(decodeCreateRequest(create({ metadata: [] }))), true);
  assert.equal(Either.isLeft(decodeCreateRequest(create({ metadata: { bad: Number.NaN } }))), true);
  assert.equal(
    Either.isLeft(
      decodeCreateRequest(create({ metadata: { a: { b: { c: { d: { e: { f: 1 } } } } } } })),
    ),
    true,
  );
  assert.equal(
    Either.isLeft(
      decodeCreateRequest(
        create({
          metadata: Object.fromEntries(
            Array.from({ length: METADATA_MAX_TOP_LEVEL_KEYS + 1 }, (_, index) => [`k${index}`, 1]),
          ),
        }),
      ),
    ),
    true,
  );
  assert.equal(
    Either.isLeft(
      decodeCreateRequest(create({ metadata: { big: 'a'.repeat(METADATA_MAX_SERIALIZED_BYTES) } })),
    ),
    true,
  );
});

test('body input is Markdown unless TipTap is chosen explicitly', () => {
  assert.equal(Either.isRight(decodeCreateRequest(create({ body: { value: '# Notes' } }))), true);
  assert.equal(
    Either.isRight(decodeCreateRequest(create({ body: { format: 'markdown', value: '' } }))),
    true,
  );
  assert.equal(
    Either.isRight(
      decodeCreateRequest(
        create({ body: { format: 'tiptap', value: { type: 'doc', content: [] } } }),
      ),
    ),
    true,
  );
  assert.equal(
    Either.isLeft(decodeCreateRequest(create({ body: { format: 'tiptap', value: '# Notes' } }))),
    true,
  );
  assert.equal(
    Either.isLeft(
      decodeCreateRequest(create({ body: { format: 'tiptap', value: { type: 'paragraph' } } })),
    ),
    true,
  );
  assert.equal(Either.isLeft(decodeCreateRequest(create({ body: { value: 1 } }))), true);
});

test('an unrecognized request property is refused', () => {
  assert.equal(Either.isLeft(decodeCreateRequest(create({ surprise: true }))), true);
  assert.equal(Either.isLeft(decodeListRequest({ scopes: [{ id: 1 }], sort: 'title' })), true);
});

test('an entity response is fully populated, with null for a root child', () => {
  const decoded = right(decodeCreateResponse({ entity: entity({ parentId: null }) }));
  assert.equal(decoded.entity.parentId, null);
  assert.deepEqual(decoded.entity.tags, []);
  assert.deepEqual(decoded.entity.metadata, {});
  assert.deepEqual(decoded.entity.body, { format: 'markdown', value: '' });
});

test('a response keeps stored values that current input limits would reject', () => {
  const decoded = right(
    decodeCreateResponse({
      entity: entity({
        title: 'a'.repeat(TITLE_MAX_CODE_POINTS + 50),
        description: 'b'.repeat(DESCRIPTION_MAX_CODE_POINTS + 50),
        tags: Array.from({ length: TAGS_MAX_COUNT + 5 }, (_, index) => `t${index}`),
        metadata: Object.fromEntries(
          Array.from({ length: METADATA_MAX_TOP_LEVEL_KEYS + 5 }, (_, index) => [`k${index}`, 1]),
        ),
      }),
    }),
  );
  assert.equal(decoded.entity.tags.length, TAGS_MAX_COUNT + 5);
});

test('every node response says whether it is a favorite, as a boolean', () => {
  const { isFavorite: _isFavorite, ...withoutFavorite } = entity();
  assert.equal(Either.isLeft(decodeGetResponse({ entity: withoutFavorite })), true);
  assert.equal(Either.isLeft(decodeGetResponse({ entity: entity({ isFavorite: 1 }) })), true);
  assert.equal(
    right(decodeGetResponse({ entity: entity({ isFavorite: true }) })).entity.isFavorite,
    true,
  );

  const { body: _body, metadata: _metadata, archiveCauses: _causes, ...summary } = entity();
  const { isFavorite: _summaryFavorite, ...summaryWithoutFavorite } = summary;
  const page = (item: Record<string, unknown>) => ({
    items: [item],
    skip: 0,
    limit: 50,
    hasMore: false,
    archivedLeftOut: false,
  });
  assert.equal(Either.isRight(decodeListResponse(page(summary))), true);
  assert.equal(Either.isLeft(decodeListResponse(page(summaryWithoutFavorite))), true);
  assert.equal(Either.isLeft(decodeListResponse(page({ ...summary, isFavorite: 'yes' }))), true);
});

test('a response still fails on a missing field, a bad identity, or an unsupported type', () => {
  const { parentId: _parentId, ...withoutParentId } = entity();
  assert.equal(Either.isLeft(decodeCreateResponse({ entity: withoutParentId })), true);
  assert.equal(Either.isLeft(decodeCreateResponse({ entity: entity({ id: 0 }) })), true);
  assert.equal(Either.isLeft(decodeCreateResponse({ entity: entity({ revision: 0 }) })), true);
  assert.equal(Either.isLeft(decodeCreateResponse({ entity: entity({ parentId: 0 }) })), true);
  assert.equal(Either.isLeft(decodeCreateResponse({ entity: entity({ type: 'note' }) })), true);
  assert.equal(Either.isLeft(decodeCreateResponse({ entity: entity({ slug: '' }) })), true);
  assert.equal(
    Either.isLeft(decodeCreateResponse({ entity: entity({ body: { value: 'x' } }) })),
    true,
  );
  assert.equal(
    Either.isLeft(decodeCreateResponse({ entity: entity({ metadata: Number.NaN }) })),
    true,
  );
});

test('a response carries the kind, and an unknown one is not quietly carried into presentation', () => {
  // Required and nullable, not optional. A response that omits it is malformed rather than a container:
  // nothing is defaulted in, because a default would hide a malformed response behind a plausible value.
  const { kind: _kind, ...withoutKind } = entity();
  assert.equal(Either.isLeft(decodeCreateResponse({ entity: withoutKind })), true);

  assert.equal(right(decodeCreateResponse({ entity: entity() }))['entity']['kind'], null);
  assert.equal(
    right(decodeCreateResponse({ entity: entity({ type: 'resource', kind: 'note' }) }))['entity'][
      'kind'
    ],
    'note',
  );

  // A closed literal union for the same reason `type` is: an unsupported discriminant is a response
  // this client cannot represent, and saying so beats carrying an unknown string into a screen.
  assert.equal(
    Either.isLeft(decodeCreateResponse({ entity: entity({ type: 'resource', kind: 'sketch' }) })),
    true,
  );
});

test('a response whose kind contradicts its type is refused, not believed', () => {
  // The backend enforces this on the way out, so these are responses our own server cannot produce.
  // The decoder is the integration boundary for the ones it does not control: a different, older or
  // faulty server on the other end. A caller treats "it decoded" as "I can trust it", and the two
  // combinations below are the ones that would be quietly believed - a kinded area read as an
  // ordinary container, and a resource with nothing saying what it is.
  assert.equal(
    Either.isLeft(decodeCreateResponse({ entity: entity({ type: 'area', kind: 'note' }) })),
    true,
    'a container may not carry a kind',
  );
  assert.equal(
    Either.isLeft(decodeCreateResponse({ entity: entity({ type: 'resource', kind: null }) })),
    true,
    'a resource must say what it is',
  );

  // Both legal pairings still decode, so the refinement rejects the relationship rather than the
  // fields.
  assert.equal(right(decodeCreateResponse({ entity: entity() }))['entity']['kind'], null);
  assert.equal(
    right(decodeCreateResponse({ entity: entity({ type: 'resource', kind: 'note' }) }))['entity'][
      'type'
    ],
    'resource',
  );

  // The same rule holds for a summary inside a page, which is where a hierarchy consumer would meet
  // it. One bad item refuses the page rather than being silently carried or dropped.
  const page = (items: unknown[]) =>
    decodeListResponse({ items, skip: 0, limit: 10, hasMore: false, archivedLeftOut: false });
  assert.equal(Either.isLeft(page([summaryOf({ type: 'area', kind: 'note' })])), true);
  assert.equal(
    Either.isLeft(page([summaryOf(), summaryOf({ type: 'resource', kind: null })])),
    true,
  );
  assert.equal(
    Either.isRight(page([summaryOf(), summaryOf({ type: 'resource', kind: 'note' })])),
    true,
  );
});

test('a response says whether the project is active, and never leaves it to be inferred', () => {
  // Required and plain, not optional and not nullable. Nothing is synthesized: a response that omits
  // the field is malformed, because a defaulted `false` would hide a truncated or older response
  // behind a plausible reading of "not being worked on".
  const { active: _active, ...withoutActive } = entity();
  assert.equal(Either.isLeft(decodeCreateResponse({ entity: withoutActive })), true);
  assert.equal(Either.isLeft(decodeCreateResponse({ entity: entity({ active: null }) })), true);
  assert.equal(Either.isLeft(decodeCreateResponse({ entity: entity({ active: 1 }) })), true);

  assert.equal(right(decodeCreateResponse({ entity: entity() }))['entity']['active'], false);
  assert.equal(
    right(decodeCreateResponse({ entity: entity({ active: true }) }))['entity']['active'],
    true,
  );
});

test('a response that marks a non-project active is refused, not believed', () => {
  // The same argument as the kind refinement: our own server enforces this on the way out, so these
  // are responses it cannot produce, and the decoder is the boundary for the ones it does not control.
  assert.equal(
    Either.isLeft(decodeCreateResponse({ entity: entity({ type: 'area', active: true }) })),
    true,
    'an area cannot be active',
  );
  assert.equal(
    Either.isLeft(
      decodeCreateResponse({
        entity: entity({ type: 'resource', kind: 'note', active: true }),
      }),
    ),
    true,
    'a resource cannot be active',
  );

  // Only `true` is refused. A decoder sees a state, not an intent, and `false` on an area is the
  // truthful reading of a row that simply is not a project.
  assert.equal(
    Either.isRight(decodeCreateResponse({ entity: entity({ type: 'area', active: false }) })),
    true,
  );
  assert.equal(
    Either.isRight(decodeCreateResponse({ entity: entity({ active: true }) })),
    true,
    'a project may be active',
  );

  // And the same rule holds for a summary inside a page, which is where Home meets it.
  const page = (items: unknown[]) =>
    decodeListResponse({ items, skip: 0, limit: 10, hasMore: false, archivedLeftOut: false });
  assert.equal(Either.isLeft(page([entity({ type: 'area', active: true })])), true);
  assert.equal(Either.isRight(page([entity({ active: true }), entity({ type: 'area' })])), true);
});

test('a system role decodes only on a root area and rejects unknown roles', () => {
  const inbox = entity({ type: 'area', parentId: null, slug: 'inbox', systemRole: 'inbox' });
  const decoded = right(decodeCreateResponse({ entity: inbox }));
  assert.equal(decoded.entity.systemRole, 'inbox');

  const page = (items: unknown[]) =>
    decodeListResponse({ items, skip: 0, limit: 10, hasMore: false, archivedLeftOut: false });
  assert.equal(Either.isRight(page([inbox])), true);
  assert.equal(
    Either.isLeft(page([entity({ type: 'area', parentId: 1, systemRole: 'inbox' })])),
    true,
  );
  assert.equal(
    Either.isLeft(page([entity({ type: 'project', parentId: 1, systemRole: 'inbox' })])),
    true,
  );
  assert.equal(
    Either.isLeft(page([entity({ type: 'area', parentId: null, systemRole: 'archive' })])),
    true,
  );
});

test('selection carries no count, ordinal, timestamp or expiry on the wire either', () => {
  // Criterion 4 of story #5 is an absence - no cap, no ordering position, no timestamp, no expiry -
  // so it is held by enumeration rather than by a behavioural test. `updatedAt` is the node's own
  // update time, not a time the selection was made, and `path` is present only on request. `apps/backend/tests/schema.test.ts`
  // pins the complete `nodes` column list for the storage half; this is the response half, and it is
  // both projections rather than one because a field added to only the entity would still reach a
  // consumer. Any future addition has to change a list here to get in.
  const summary = right(
    decodeListResponse({
      items: [entity()],
      skip: 0,
      limit: 10,
      hasMore: false,
      archivedLeftOut: false,
    }),
  ).items[0] as unknown as Record<string, unknown>;
  assert.deepEqual(Object.keys(summary).sort(), [
    'active',
    'archived',
    'description',
    'id',
    'isFavorite',
    'kind',
    'parentId',
    'revision',
    'slug',
    'tags',
    'title',
    'type',
    'updatedAt',
  ]);

  // The entity is the summary plus a body, metadata, and its archive causes, and nothing else.
  const full = right(decodeCreateResponse({ entity: entity() })).entity as unknown as Record<
    string,
    unknown
  >;
  assert.deepEqual(
    Object.keys(full).sort(),
    [...Object.keys(summary).sort(), 'archiveCauses', 'body', 'metadata'].sort(),
  );
});

test('an added response property is tolerated without becoming data we claim to understand', () => {
  const decoded = right(
    decodeCreateResponse({
      entity: { ...entity(), archivedAt: '2026-01-01T00:00:00Z' },
      warning: 'partial',
    }),
  );
  assert.equal('archivedAt' in decoded.entity, false);
});

test('a list page reports its own window and says whether more remain', () => {
  const decoded = right(
    decodeListResponse({
      items: [entity({ id: 1, slug: 'alpha' }), entity({ id: 2, slug: 'beta' })],
      skip: 0,
      limit: 50,
      hasMore: true,
      archivedLeftOut: false,
    }),
  );
  assert.equal(decoded.items.length, 2);
  assert.equal(decoded.hasMore, true);
  const first = decoded.items[0];
  assert.ok(first !== undefined);
  assert.equal('body' in first, false);
  assert.equal('metadata' in first, false);
});

test('get-path returns an absolute path for one id', () => {
  assert.equal(
    right(decodeGetPathResponse({ id: 4, path: '/work/backend' })).path,
    '/work/backend',
  );
  assert.equal(Either.isLeft(decodeGetPathResponse({ id: 4, path: 'work' })), true);
});

test('a response address is one that can be used again as a selector', () => {
  for (const slug of ['Backend', 'back end', 'e\u0301tude', '-backend', '.']) {
    assert.equal(
      Either.isLeft(decodeCreateResponse({ entity: entity({ slug }) })),
      true,
      JSON.stringify(slug),
    );
  }
  // A stored slug longer than today's submission bound stays readable: that bound is request-only.
  assert.equal(
    Either.isRight(
      decodeCreateResponse({ entity: entity({ slug: 'a'.repeat(SLUG_MAX_CODE_POINTS + 50) }) }),
    ),
    true,
  );
});

test('get-path never returns an address that cannot identify the entity it describes', () => {
  for (const path of ['/', 'work', '/work/', '//work', '/work/../backend', '/Work', '']) {
    assert.equal(Either.isLeft(decodeGetPathResponse({ id: 4, path })), true, JSON.stringify(path));
  }
  assert.equal(Either.isRight(decodeGetPathResponse({ id: 4, path: '/work/backend' })), true);
});

test('a decoded request survives encoding and decoding again', () => {
  const submitted = {
    type: 'project',
    parent: { path: '/work' },
    title: '  Backend  ',
    slug: 'backend',
    description: 'Server work',
    body: { value: '# Notes' },
    tags: ['  Work ', 'e\u0301tude'],
    metadata: { source: 'cli' },
  };
  const decoded = right(decodeCreateRequest(submitted));
  const encoded = right(Schema.encodeEither(CreateRequest)(decoded));
  assert.deepEqual(right(decodeCreateRequest(encoded)), decoded);
  // Normalization survives the round trip rather than being reapplied to a different value.
  assert.deepEqual((encoded as { tags: readonly string[] }).tags, ['Work', '\u00e9tude']);

  const listDecoded = right(decodeListRequest({ scopes: [{ id: 1 }], limit: 10 }));
  const listEncoded = right(Schema.encodeEither(ListRequest)(listDecoded));
  assert.deepEqual(right(decodeListRequest(listEncoded)), listDecoded);

  // A query is a string refined by the parser, never a transform into a tree: the typed client puts
  // the decoded request on the wire, so a decoded request has to re-decode to itself.
  const searchDecoded = right(
    decodeSearchRequest({
      scopes: [{ id: 1 }],
      queries: ['auth AND tokens'],
      filter: { tags: ' Work ' },
    }),
  );
  const searchEncoded = right(Schema.encodeEither(SearchRequest)(searchDecoded));
  assert.deepEqual(right(decodeSearchRequest(searchEncoded)), searchDecoded);
  assert.deepEqual((searchEncoded as { queries: readonly string[] }).queries, ['auth AND tokens']);
});

test('a decoded response survives encoding and decoding again', () => {
  const payloads: readonly [unknown, unknown][] = [
    [{ entity: entity() }, CreateResponse],
    [
      { entity: entity({ body: { format: 'tiptap', value: { type: 'doc', content: [] } } }) },
      GetResponse,
    ],
    [
      { items: [entity()], skip: 0, limit: 50, hasMore: false, archivedLeftOut: false },
      ListResponse,
    ],
    [{ id: 4, path: '/work/backend' }, GetPathResponse],
  ];
  for (const [payload, schema] of payloads) {
    const typed = schema as Schema.Schema<unknown, unknown>;
    const decoded = right(Schema.decodeUnknownEither(typed)(payload));
    const encoded = right(Schema.encodeEither(typed)(decoded));
    assert.deepEqual(right(Schema.decodeUnknownEither(typed)(encoded)), decoded);
  }
});

test('listing order is slug ascending under binary comparison, then id', () => {
  const rows = [
    { slug: 'beta', id: 1 },
    { slug: 'alpha', id: 9 },
    { slug: 'alpha', id: 2 },
    { slug: '\u{1f525}', id: 3 },
    { slug: '\uf8ff', id: 4 },
  ];
  assert.deepEqual([...rows].sort(compareNodeOrder), [
    { slug: 'alpha', id: 2 },
    { slug: 'alpha', id: 9 },
    { slug: 'beta', id: 1 },
    { slug: '\uf8ff', id: 4 },
    { slug: '\u{1f525}', id: 3 },
  ]);
});

test('a container may not carry a kind, and a resource must', () => {
  // Enforced by the shape, not by a rule downstream of it. Strict request decoding refuses excess
  // properties, so the container member rejects `kind` outright and the resource member's type literal
  // refuses to match an area - there is no reading of this payload that any member accepts.
  assert.equal(Either.isLeft(decodeCreateRequest(create({ kind: 'note' }))), true);
  assert.equal(Either.isLeft(decodeCreateRequest(create({ type: 'project', kind: 'note' }))), true);

  // Bare `resource` creation is impossible at the contract, which is where it costs nothing: no
  // storage rule has to run to discover that nobody said what this resource is.
  assert.equal(
    Either.isLeft(
      decodeCreateRequest({ type: 'resource', parent: { id: 1 }, title: 'A', slug: 'a' }),
    ),
    true,
  );
  assert.equal(
    Either.isLeft(
      decodeCreateRequest({
        type: 'resource',
        kind: 'sketch',
        parent: { id: 1 },
        title: 'A',
        slug: 'a',
      }),
    ),
    true,
  );

  const note = right(
    decodeCreateRequest({
      type: 'resource',
      kind: 'note',
      parent: { id: 1 },
      title: 'A',
      slug: 'a',
    }),
  );
  assert.equal(note['kind'], 'note');
});

test('every type requires a title and a slug', () => {
  const note = { type: 'resource', kind: 'note', parent: { id: 1 }, title: 'A', slug: 'a' };
  for (const base of [create(), note]) {
    const { title: _title, ...withoutTitle } = base;
    const { slug: _slug, ...withoutSlug } = base;
    assert.equal(Either.isLeft(decodeCreateRequest(withoutTitle)), true);
    assert.equal(Either.isLeft(decodeCreateRequest(withoutSlug)), true);
  }
});

test('the body format default applies to both members of the creation union', () => {
  assert.equal(right(decodeCreateRequest(create()))['format'], 'markdown');
  assert.equal(
    right(
      decodeCreateRequest({
        type: 'resource',
        kind: 'note',
        parent: { id: 1 },
        title: 'A',
        slug: 'a',
      }),
    )['format'],
    'markdown',
  );
});

const listWith = (orderBy: unknown): Record<string, unknown> => ({
  scopes: [{ path: '/' }],
  orderBy,
});

test('ordering clauses are taken in the order they were given, and only from the closed vocabulary', () => {
  // Array order is priority order, so a decoder that rearranged clauses would silently answer a
  // different question than the one asked.
  const decoded = right(
    decodeListRequest(
      listWith([
        { field: 'updatedAt', direction: 'desc' },
        { field: 'slug', direction: 'asc' },
      ]),
    ),
  );
  assert.deepEqual(decoded.orderBy, [
    { field: 'updatedAt', direction: 'desc' },
    { field: 'slug', direction: 'asc' },
  ]);

  // Omitted rather than defaulted in. What the default ordering *is* belongs to the server, which is
  // the only party that can apply it.
  assert.equal(right(decodeListRequest({ scopes: [{ path: '/' }] })).orderBy, undefined);
});

test('malformed ordering is refused rather than partially honored', () => {
  for (const bad of [
    [],
    null,
    'slug:asc',
    [{ field: 'slug' }],
    [{ direction: 'asc' }],
    [{ field: 'title', direction: 'asc' }],
    [{ field: 'slug', direction: 'ascending' }],
    [{ field: 'slug', direction: 'asc', nulls: 'last' }],
    [
      { field: 'slug', direction: 'asc' },
      { field: 'slug', direction: 'desc' },
    ],
    [
      { field: 'slug', direction: 'asc' },
      { field: 'updatedAt', direction: 'asc' },
      { field: 'id', direction: 'asc' },
      { field: 'slug', direction: 'desc' },
    ],
  ]) {
    assert.equal(
      Either.isLeft(decodeListRequest(listWith(bad))),
      true,
      `must refuse ${JSON.stringify(bad)}`,
    );
  }
});

test('ordering is a List concern and is refused everywhere else', () => {
  const ordering = [{ field: 'slug', direction: 'asc' }];
  assert.equal(Either.isLeft(decodeCreateRequest(create({ orderBy: ordering }))), true);
  assert.equal(Either.isLeft(decodeGetRequest({ target: { id: 1 }, orderBy: ordering })), true);
  assert.equal(Either.isLeft(decodeGetPathRequest({ target: { id: 1 }, orderBy: ordering })), true);
});

test('adding ordering left pagination and the response shapes alone', () => {
  const page = right(decodeListRequest({ scopes: [{ path: '/' }] }));
  assert.equal(page.skip, 0);
  assert.equal(page.limit, 50);
  assert.equal(
    Either.isLeft(decodeListRequest({ scopes: [{ path: '/' }], limit: LIST_LIMIT_MAX + 1 })),
    true,
  );

  // Ordering by update time is matched by that time on every item, and by no creation time.
  const decoded = right(
    decodeListResponse({
      items: [entity()],
      skip: 0,
      limit: 10,
      hasMore: false,
      archivedLeftOut: false,
    }),
  );
  const item = decoded.items[0] as unknown as Record<string, unknown>;
  assert.equal(item['updatedAt'], '2026-10-19T10:42:07.123Z');
  assert.equal('createdAt' in item, false);
  assert.equal('path' in item, false);
});

const update = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  target: { id: 42 },
  revision: 7,
  ...overrides,
});

const issuesOf = (result: Either.Either<unknown, DecodeFailure>) => {
  assert.equal(Either.isLeft(result), true, 'expected a refusal');
  if (!Either.isLeft(result)) throw new Error('unreachable');
  return result.left.issues;
};

test('an update carries only what it supplied, and supplying nothing is refused', () => {
  const decoded = right(decodeUpdateRequest(update({ title: 'Backend' })));
  assert.deepEqual(Object.keys(decoded).sort(), [
    'format',
    'includePaths',
    'revision',
    'target',
    'title',
  ]);

  // An omitted optional leaves no own property; an explicitly empty body leaves one. That difference
  // is the whole of "an omitted field stays unchanged, an empty body clears it".
  assert.equal(Object.hasOwn(decoded, 'body'), false);
  assert.equal(
    Object.hasOwn(right(decodeUpdateRequest(update({ body: { value: '' } }))), 'body'),
    true,
  );

  const combined = right(
    decodeUpdateRequest(
      update({
        title: 'Backend',
        description: '',
        slug: 'backend',
        body: { value: '# Notes' },
        tags: ['reviewed'],
        active: true,
      }),
    ),
  );
  assert.deepEqual(Object.keys(combined).sort(), [
    'active',
    'body',
    'description',
    'format',
    'includePaths',
    'revision',
    'slug',
    'tags',
    'target',
    'title',
  ]);
});

test('every field named a change is one, and every other field is not', () => {
  // The drift guard. `UPDATE_CHANGE_FIELDS` is a second statement of the envelope's shape, and a
  // missing entry fails in the worst direction: a caller who supplied a real change would be told
  // they supplied none. Inverting the allowlist makes a future non-change field an explicit decision.
  const notChanges = ['target', 'revision', 'format', 'includePaths', 'requestId'];
  assert.deepEqual(
    Object.keys(UpdateRequestFields.fields)
      .filter((field) => !notChanges.includes(field))
      .sort(),
    [...UPDATE_CHANGE_FIELDS].sort(),
  );

  for (const field of UPDATE_CHANGE_FIELDS) {
    const value =
      field === 'body'
        ? { value: '' }
        : field === 'tags'
          ? ['tag']
          : field === 'slug'
            ? 'backend'
            : field === 'active'
              ? true
              : field === 'attach' || field === 'removeAttachments'
                ? [3]
                : 'Backend';
    assert.equal(
      Either.isRight(decodeUpdateRequest(update({ [field]: value }))),
      true,
      `${field} alone must be a change`,
    );
  }
});

test('an update may carry only the active selection, and only as a boolean', () => {
  // Desired state, never a toggle: the envelope submits the state it wants to result, so the revision
  // guard is what decides whether that state was decided against something current.
  const onlyActive = right(decodeUpdateRequest(update({ active: true })));
  assert.equal(onlyActive['active'], true);
  assert.equal(right(decodeUpdateRequest(update({ active: false })))['active'], false);

  assert.equal(Either.isLeft(decodeUpdateRequest(update({ active: 'yes' }))), true);
  assert.equal(Either.isLeft(decodeUpdateRequest(update({ active: 1 }))), true);

  // Omission is not a value. Nothing is defaulted in, so an update that never mentions the field
  // leaves the stored selection alone rather than asserting it is false.
  assert.equal(
    Object.hasOwn(right(decodeUpdateRequest(update({ title: 'Backend' }))), 'active'),
    false,
  );
});

test('an update that changes nothing is refused against the request rather than a field', () => {
  for (const envelope of [update(), update({ format: 'tiptap' })]) {
    const issues = issuesOf(decodeUpdateRequest(envelope));
    assert.deepEqual(issues.length, 1);
    // Struct-level, so the path is empty: the request as a whole is wrong, and no field is at fault.
    assert.deepEqual(issues[0]?.path, []);
  }
});

test('an empty tag list is a change: it clears the tags', () => {
  assert.deepEqual(right(decodeUpdateRequest(update({ tags: [] })))['tags'], []);
});

test('identity, parentage and metadata are unpatchable because the schema never mentions them', () => {
  for (const [field, value] of [
    ['id', 42],
    ['type', 'area'],
    ['kind', 'note'],
    ['parent', { id: 1 }],
    ['parentId', 1],
    ['metadata', {}],
    ['isFavorite', true],
  ] as const) {
    const issues = issuesOf(decodeUpdateRequest(update({ title: 'Backend', [field]: value })));
    assert.deepEqual(
      issues.map((issue) => issue.path),
      [[field]],
      field,
    );
  }
});

test('exactness refuses an explicit undefined, so presence means supplied in process too', () => {
  assert.deepEqual(issuesOf(decodeUpdateRequest(update({ body: undefined })))[0]?.path, ['body']);
  assert.deepEqual(issuesOf(decodeUpdateRequest(update({ title: undefined })))[0]?.path, ['title']);
});

test('an update answers with the resulting entity and whether it changed anything', () => {
  const decoded = right(decodeUpdateResponse({ entity: entity({ revision: 8 }), changed: true }));
  assert.equal(decoded.entity.revision, 8);
  assert.equal(decoded.changed, true);
  assert.equal(
    right(decodeUpdateResponse({ entity: entity({ revision: 7 }), changed: false })).changed,
    false,
  );
  assert.equal(Either.isLeft(decodeUpdateResponse({ entity: entity() })), true);

  // With paths asked for, it also says where the item was before the update.
  const withPaths = right(
    decodeUpdateResponse({
      entity: entity({ path: '/work/renamed' }),
      changed: true,
      previousPath: '/work/backend',
    }),
  );
  assert.equal(withPaths.previousPath, '/work/backend');
  assert.equal('previousPath' in decoded, false);
  assert.equal(
    Either.isLeft(decodeUpdateResponse({ entity: entity(), changed: true, previousPath: '/' })),
    true,
  );
});

const directCause = {
  origin: { id: 42, type: 'project', title: 'Backend' },
  owner: 'user',
  reason: 'direct',
};

test('an archive cause keeps an unfamiliar owner and reason, and refuses one that is not an identifier', () => {
  const decoded = right(
    decodeGetResponse({
      entity: entity({
        archived: true,
        archiveCauses: [{ ...directCause, owner: 'ext_calendar', reason: 'expired' }],
      }),
    }),
  );
  assert.deepEqual(decoded.entity.archiveCauses[0], {
    ...directCause,
    owner: 'ext_calendar',
    reason: 'expired',
  });

  for (const owner of ['User', 'ext calendar', '', 'x'.repeat(65), '9user']) {
    assert.equal(
      Either.isLeft(
        decodeGetResponse({
          entity: entity({ archived: true, archiveCauses: [{ ...directCause, owner }] }),
        }),
      ),
      true,
      JSON.stringify(owner),
    );
  }
});

test('an entity whose archived status contradicts its causes is refused, not believed', () => {
  assert.equal(Either.isLeft(decodeGetResponse({ entity: entity({ archived: true }) })), true);
  assert.equal(
    Either.isLeft(decodeGetResponse({ entity: entity({ archiveCauses: [directCause] }) })),
    true,
  );
  assert.equal(
    Either.isRight(
      decodeGetResponse({ entity: entity({ archived: true, archiveCauses: [directCause] }) }),
    ),
    true,
  );
  // Both fields are required: a missing status is not read as "active".
  const { archived: _archived, ...withoutStatus } = entity();
  assert.equal(Either.isLeft(decodeGetResponse({ entity: withoutStatus })), true);
  const { archiveCauses: _causes, ...withoutCauses } = entity();
  assert.equal(Either.isLeft(decodeGetResponse({ entity: withoutCauses })), true);
});

test('a lifecycle response whose summary contradicts its causes is refused', () => {
  const summary = (archived: boolean) => {
    const { body: _body, metadata: _metadata, archiveCauses: _causes, ...rest } = entity();
    return { ...rest, archived };
  };
  assert.equal(
    Either.isRight(
      decodeLifecycleResponse({ node: summary(true), archiveCauses: [directCause], changed: true }),
    ),
    true,
  );
  assert.equal(
    Either.isRight(
      decodeLifecycleResponse({ node: summary(false), archiveCauses: [], changed: false }),
    ),
    true,
  );
  assert.equal(
    Either.isLeft(
      decodeLifecycleResponse({
        node: summary(false),
        archiveCauses: [directCause],
        changed: true,
      }),
    ),
    true,
  );
  assert.equal(
    Either.isLeft(
      decodeLifecycleResponse({ node: summary(true), archiveCauses: [], changed: true }),
    ),
    true,
  );
  assert.equal(
    Either.isLeft(decodeLifecycleResponse({ node: summary(false), archiveCauses: [] })),
    true,
  );
});

test('a lifecycle request is a selector and a revision, and nothing else', () => {
  assert.deepEqual(right(decodeLifecycleRequest({ target: { id: 4 }, revision: 2 })), {
    target: { id: 4 },
    revision: 2,
    includePaths: false,
  });
  assert.equal(Either.isLeft(decodeLifecycleRequest({ target: { path: '/' }, revision: 2 })), true);
  assert.equal(Either.isLeft(decodeLifecycleRequest({ target: { id: 4 } })), true);
  assert.equal(
    Either.isLeft(decodeLifecycleRequest({ target: { id: 4 }, revision: 2, reason: 'direct' })),
    true,
  );
});

test('archived nodes are left out of a page unless it asks for them', () => {
  assert.equal(right(decodeListRequest({ scopes: [{ id: 1 }] })).includeArchived, false);
  assert.equal(
    right(decodeSearchRequest({ scopes: [{ id: 1 }], queries: ['a'] })).includeArchived,
    false,
  );
  assert.equal(
    right(decodeListRequest({ scopes: [{ id: 1 }], includeArchived: true })).includeArchived,
    true,
  );
  for (const includeArchived of ['true', 1, null]) {
    assert.equal(
      Either.isLeft(decodeListRequest({ scopes: [{ id: 1 }], includeArchived })),
      true,
      JSON.stringify(includeArchived),
    );
    assert.equal(
      Either.isLeft(decodeSearchRequest({ scopes: [{ id: 1 }], queries: ['a'], includeArchived })),
      true,
      JSON.stringify(includeArchived),
    );
  }
});

test('a search and a list both say whether archived items were left out', () => {
  const page = { items: [], skip: 0, limit: 10, hasMore: false };
  for (const decode of [decodeSearchResponse, decodeListResponse]) {
    assert.equal(right(decode({ ...page, archivedLeftOut: true })).archivedLeftOut, true);
    assert.equal(right(decode({ ...page, archivedLeftOut: false })).archivedLeftOut, false);
    assert.equal(Either.isLeft(decode(page)), true);
    assert.equal(Either.isLeft(decode({ ...page, archivedLeftOut: 'yes' })), true);
  }
});

test('an update time is one exact ISO 8601 UTC spelling', () => {
  const { body: _body, metadata: _metadata, archiveCauses: _causes, ...summary } = entity();
  const page = (updatedAt: unknown) => ({
    items: [{ ...summary, updatedAt }],
    skip: 0,
    limit: 10,
    hasMore: false,
    archivedLeftOut: false,
  });
  assert.equal(Either.isRight(decodeListResponse(page('1970-01-01T00:00:00.000Z'))), true);
  for (const value of [
    '2026-10-19T10:42:07Z',
    '2026-10-19T10:42:07.123+00:00',
    '2026-02-30T10:42:07.123Z',
    '2026-10-19 10:42:07.123Z',
    1760870527123,
    '',
  ]) {
    assert.equal(Either.isLeft(decodeListResponse(page(value))), true, String(value));
  }
  const { updatedAt: _updatedAt, ...withoutTime } = summary;
  assert.equal(Either.isLeft(decodeListResponse({ ...page(''), items: [withoutTime] })), true);
  assert.equal(formatUpdatedAt(1760870527123), '2025-10-19T10:42:07.123Z');
});

test('a path appears only as a usable entity path', () => {
  const { body: _body, metadata: _metadata, archiveCauses: _causes, ...summary } = entity();
  const page = (path: unknown) => ({
    items: [{ ...summary, path }],
    skip: 0,
    limit: 10,
    hasMore: false,
    archivedLeftOut: false,
  });
  assert.equal(right(decodeListResponse(page('/work/backend'))).items[0]?.path, '/work/backend');
  for (const path of ['/', 'work', '/Work', '/work/', null]) {
    assert.equal(Either.isLeft(decodeListResponse(page(path))), true, String(path));
  }
  assert.equal(
    right(decodeGetResponse({ entity: entity({ path: '/work/backend' }) })).entity.path,
    '/work/backend',
  );
});

const fileSummary = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 77,
  type: 'resource',
  kind: 'file',
  parentId: 42,
  slug: 'spec.pdf',
  revision: 1,
  title: 'spec.pdf',
  description: '',
  tags: [],
  active: false,
  archived: false,
  isFavorite: false,
  updatedAt: '2026-10-19T10:42:07.123Z',
  file: { fileName: 'spec.pdf', mediaType: 'application/pdf', sizeBytes: 12 },
  ...overrides,
});

test('a resource create dispatches on its kind, and an unknown kind reports as a note', () => {
  const file = right(
    decodeCreateRequest({ type: 'resource', kind: 'file', parent: { path: '/work' }, upload: 5 }),
  );
  assert.equal(file.type === 'resource' && file.kind, 'file');
  // A file has no title, slug or body of its own: strict decoding refuses each.
  for (const extra of [{ title: 'x' }, { slug: 'x' }, { body: { value: 'x' } }, { attach: [1] }]) {
    assert.equal(
      Either.isLeft(
        decodeCreateRequest({
          type: 'resource',
          kind: 'file',
          parent: { path: '/work' },
          upload: 5,
          ...extra,
        }),
      ),
      true,
      JSON.stringify(extra),
    );
  }
  assert.equal(
    Either.isLeft(decodeCreateRequest({ type: 'resource', kind: 'file', parent: { id: 1 } })),
    true,
    'a file create names its upload',
  );

  const note = right(
    decodeCreateRequest(create({ type: 'resource', kind: 'note', attach: [5, 6] })),
  );
  assert.deepEqual(note.type === 'resource' && note.kind === 'note' && note.attach, [5, 6]);

  const unknown = decodeCreateRequest(create({ type: 'resource', kind: 'sketch' }));
  assert.ok(Either.isLeft(unknown));
  assert.ok(unknown.left.issues.some((issue) => issue.path[0] === 'kind'));
  assert.equal(
    unknown.left.issues.some((issue) => issue.path[0] === 'upload'),
    false,
    'the note member, not the file member, reports',
  );
});

test('each attachment list is bounded on its own and refuses repeats', () => {
  const full = Array.from({ length: ATTACHMENTS_MAX_COUNT }, (_, index) => index + 1);
  const over = [...full, ATTACHMENTS_MAX_COUNT + 1];
  const note = (extra: Record<string, unknown>) =>
    decodeCreateRequest(create({ type: 'resource', kind: 'note', ...extra }));
  assert.equal(Either.isRight(note({ attach: full })), true);
  assert.equal(Either.isLeft(note({ attach: over })), true);
  assert.equal(Either.isLeft(note({ attach: [1, 1] })), true);
  assert.equal(Either.isRight(note({ attach: [] })), true);
  assert.equal(Either.isLeft(note({ attach: [0] })), true, 'an upload id is positive');

  const updating = (extra: Record<string, unknown>) =>
    decodeUpdateRequest({ target: { id: 1 }, revision: 1, ...extra });
  // Independent bounds: each list may hold the maximum in the same request.
  assert.equal(Either.isRight(updating({ attach: full, removeAttachments: full })), true);
  assert.equal(Either.isLeft(updating({ removeAttachments: over })), true);
  assert.equal(Either.isLeft(updating({ removeAttachments: [2, 2] })), true);
  // The same id in both lists is not a repeat: they name different things.
  assert.equal(Either.isRight(updating({ attach: [2], removeAttachments: [2] })), true);
  // An explicit empty list is a change field that was given.
  assert.equal(Either.isRight(updating({ attach: [] })), true);
  assert.equal(Either.isRight(updating({ removeAttachments: [] })), true);
});

test('a file summary carries its descriptor, and nothing else does', () => {
  const page = (items: unknown[]) =>
    decodeListResponse({ items, skip: 0, limit: 10, hasMore: false, archivedLeftOut: false });
  assert.equal(Either.isRight(page([fileSummary()])), true);
  const { file: _file, ...bare } = fileSummary();
  assert.equal(Either.isLeft(page([bare])), true, 'a file without its descriptor');
  assert.equal(
    Either.isLeft(page([fileSummary({ kind: 'note', slug: 'spec' })])),
    true,
    'a note with a descriptor',
  );
  assert.equal(
    Either.isLeft(
      page([fileSummary({ file: { fileName: 'a', mediaType: 'b/c', sizeBytes: -1 } })]),
    ),
    true,
  );
});

test('a note entity carries its attachments, and only a note does', () => {
  const note = (attachments: unknown) =>
    decodeGetResponse({
      entity: entity({
        type: 'resource',
        kind: 'note',
        ...(attachments === undefined ? {} : { attachments }),
      }),
    });
  const { attachments: _none, ...bare } = entity({ type: 'resource', kind: 'note' });
  assert.equal(Either.isLeft(decodeGetResponse({ entity: bare })), true, 'a note must carry them');
  assert.equal(Either.isRight(note([])), true);
  assert.deepEqual(
    right(note([fileSummary(), fileSummary({ id: 78, slug: 'b.png' })])).entity.attachments?.map(
      (child) => child.id,
    ),
    [77, 78],
  );
  assert.equal(Either.isLeft(note([fileSummary({ parentId: 9 })])), true, 'held by another note');
  assert.equal(
    Either.isLeft(note([{ ...fileSummary({ kind: 'note', slug: 'x' }), file: undefined }])),
    true,
    'a note inside a note',
  );

  assert.equal(Either.isLeft(decodeGetResponse({ entity: entity({ attachments: [] }) })), true);
  const file = entity({
    type: 'resource',
    kind: 'file',
    file: { fileName: 'a.pdf', mediaType: 'application/pdf', sizeBytes: 1 },
  });
  assert.equal(Either.isRight(decodeGetResponse({ entity: file })), true);
  assert.equal(
    Either.isLeft(decodeGetResponse({ entity: { ...file, attachments: [] } })),
    true,
    'a file embeds nothing',
  );
});

test('the file routes and their decoders', () => {
  assert.deepEqual(FILE_ROUTES, {
    upload: { method: 'POST', path: '/api/files/upload' },
    download: { method: 'GET', path: '/api/files/get' },
    preview: { method: 'GET', path: '/api/files/preview' },
    delete: { method: 'POST', path: '/api/files/delete' },
  });
  assert.equal(Either.isRight(decodeDownloadRequest({ target: { path: '/work/spec.pdf' } })), true);
  assert.equal(Either.isLeft(decodeDownloadRequest({ target: { id: 1 }, extra: 1 })), true);
  assert.deepEqual(right(decodePreviewRequest({ target: { id: 7 } })), { target: { id: 7 } });
  assert.equal(Either.isLeft(decodePreviewRequest({ target: { path: '/work/a.jpg' } })), true);
  assert.equal(Either.isLeft(decodePreviewRequest({ target: { id: 0 } })), true);
  const upload = { id: 4, fileName: 'a.pdf', mediaType: 'application/pdf', sizeBytes: 0 };
  assert.equal(Either.isRight(decodeUploadResponse({ upload })), true);
  assert.equal(Either.isLeft(decodeUploadResponse({ upload: { ...upload, id: 0 } })), true);

  assert.deepEqual(right(decodeFileDeleteRequest({ target: { id: 9 } })), { target: { id: 9 } });
  assert.equal(Either.isLeft(decodeFileDeleteRequest({ target: { path: '/work/a.pdf' } })), true);
  assert.deepEqual(right(decodeFileDeleteResponse({ deleted: true })), { deleted: true });
});

test('requestId normalizes to lowercase UUID across create, update, and settle', () => {
  const upper = '550E8400-E29B-41D4-A716-446655440000';
  const lower = upper.toLowerCase();

  assert.equal(right(decodeCreateRequest(create({ requestId: upper }))).requestId, lower);
  assert.equal(
    right(
      decodeCreateRequest({
        type: 'resource',
        kind: 'file',
        parent: { id: 1 },
        upload: 2,
        replaces: 3,
        requestId: upper,
      }),
    ).requestId,
    lower,
  );
  assert.equal(
    right(decodeUpdateRequest({ target: { id: 1 }, revision: 1, title: 'x', requestId: upper }))
      .requestId,
    lower,
  );
  // requestId alone is not a change field.
  assert.equal(
    Either.isLeft(decodeUpdateRequest({ target: { id: 1 }, revision: 1, requestId: upper })),
    true,
  );
  assert.deepEqual(right(decodeSettleRequest({ requestId: upper })), {
    requestId: lower,
    close: false,
  });
  assert.deepEqual(right(decodeSettleRequest({ requestId: upper, close: true })), {
    requestId: lower,
    close: true,
  });
  assert.equal(Either.isLeft(decodeSettleRequest({ requestId: 'not-a-uuid' })), true);

  assert.deepEqual(
    right(
      decodeSettleResponse({
        state: 'landed',
        receipt: { id: 1, slug: 'a', revision: 1, attachments: [] },
      }),
    ),
    { state: 'landed', receipt: { id: 1, slug: 'a', revision: 1, attachments: [] } },
  );
  assert.deepEqual(right(decodeSettleResponse({ state: 'closed' })), { state: 'closed' });
  assert.deepEqual(right(decodeSettleResponse({ state: 'absent' })), { state: 'absent' });
  assert.equal(Either.isLeft(decodeSettleResponse({ state: 'landed' })), true);
});

test('attachmentCount appears on note summaries only, and never on entities', () => {
  const page = (items: unknown[]) =>
    decodeListResponse({ items, skip: 0, limit: 10, hasMore: false, archivedLeftOut: false });
  assert.equal(
    right(page([summaryOf({ type: 'resource', kind: 'note', attachmentCount: 2 })])).items[0]
      ?.attachmentCount,
    2,
  );
  // A note summary without attachmentCount is refused.
  const { attachmentCount: _missing, ...noteWithoutCount } = summaryOf({
    type: 'resource',
    kind: 'note',
  });
  assert.equal(Either.isLeft(page([noteWithoutCount])), true);
  // Non-note summaries with attachmentCount are refused.
  assert.equal(Either.isLeft(page([summaryOf({ attachmentCount: 0 })])), true);
  assert.equal(Either.isLeft(page([fileSummary({ attachmentCount: 0 })])), true);
  // Note entities omit attachmentCount (they carry `attachments`).
  const decodedEntity = right(
    decodeGetResponse({ entity: entity({ type: 'resource', kind: 'note' }) }),
  ).entity;
  assert.equal('attachmentCount' in decodedEntity, false);
});

test('replaces is accepted on file create and move, and refused elsewhere', () => {
  assert.equal(
    right(
      decodeCreateRequest({
        type: 'resource',
        kind: 'file',
        parent: { id: 1 },
        upload: 2,
        replaces: 9,
      }),
    ).type,
    'resource',
  );
  assert.equal(
    Either.isLeft(decodeCreateRequest(create({ type: 'resource', kind: 'note', replaces: 9 }))),
    true,
  );
  assert.equal(
    right(
      decodeMoveRequest({
        target: { id: 1 },
        revision: 1,
        destination: { path: '/work' },
        replaces: 9,
      }),
    ).replaces,
    9,
  );
  assert.equal(
    Either.isLeft(
      decodeMoveRequest({
        target: { id: 1 },
        revision: 1,
        destination: { path: '/work' },
        replaces: 0,
      }),
    ),
    true,
  );
});
