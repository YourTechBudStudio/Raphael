/**
 * The transition table, row by row, plus the slug helpers the create rows depend on.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { readCreateAnswer } from '@raphael/client/nodes';
import { createEmptyDocument } from '@raphael/content';

import {
  MAX_SUFFIX_TRIES,
  nextSlug,
  outboxWrites,
  sameContent,
  sameWriting,
  slugFor,
  titleFor,
  withSuffix,
} from './row.ts';
import {
  MISSING_LOCAL_MESSAGE,
  transition,
  transitionDraftJobResult,
  transitionFileJobResult,
} from './transition.ts';

const body = createEmptyDocument();

const createRow = (over = {}) => ({
  id: 'r1',
  op: 'create',
  nodeType: 'resource',
  kind: 'note',
  nodeId: null,
  baseRevision: null,
  destination: { type: 'area', id: 1 },
  title: 'Field notes',
  description: '',
  slug: 'field-notes',
  tags: [],
  body,
  status: 'pending',
  error: null,
  version: 3,
  sentVersion: 0,
  updatedAt: 1,
  requestId: 'req-1',
  requestVersion: 3,
  requestFiles: null,
  requestSent: true,
  closing: false,
  jobId: null,
  jobSpec: null,
  failed: false,
  cancel: null,
  baseSlug: 'field-notes',
  ...over,
});

const editRow = (over = {}) =>
  createRow({
    op: 'edit',
    nodeId: 42,
    baseRevision: 7,
    destination: null,
    version: 5,
    sentVersion: 2,
    ...over,
  });

const entity = (over = {}) => ({
  id: 42,
  type: 'resource',
  kind: 'note',
  parentId: 1,
  slug: 'field-notes',
  revision: 8,
  title: 'Field notes',
  description: '',
  tags: [],
  active: false,
  archived: false,
  isFavorite: false,
  archiveCauses: [],
  body: { format: 'tiptap', value: createEmptyDocument() },
  metadata: {},
  ...over,
});

const failed = (failure) => ({ kind: 'failed', failure });
const network = { kind: 'network', message: 'The server could not be reached.' };
const conflict = (code) => ({ kind: 'http', status: 409, code, message: `${code} message` });

describe('a create', () => {
  it('is deleted, and its entity cached, when the server creates it', () => {
    const row = createRow();
    const step = transition(row, row, { kind: 'saved', entity: entity() });

    assert.equal(step.row, null);
    assert.equal(step.entity.id, 42);
    assert.equal(step.outcome, 'saved');
  });

  it('becomes an edit of what it created when typing landed while it was out', () => {
    const sent = createRow({ version: 3 });
    const step = transition(createRow({ version: 4 }), sent, { kind: 'saved', entity: entity() });

    assert.equal(step.row.op, 'edit');
    assert.equal(step.row.nodeId, 42);
    assert.equal(step.row.baseRevision, 8);
    assert.equal(step.row.sentVersion, 3);
    assert.equal(step.row.status, 'pending');
    assert.equal(step.outcome, 'saved');
  });

  it('stays pending with the failure’s message after a retryable failure', () => {
    const row = createRow();

    for (const failure of [
      network,
      { kind: 'timeout', message: 'slow' },
      { kind: 'http', status: 503, message: 'down' },
    ]) {
      const step = transition(row, row, failed(failure));

      assert.equal(step.row.status, 'pending');
      assert.equal(step.row.error, failure.message);
      assert.equal(step.outcome, 'waiting');
    }
  });

  it('adopts a compact receipt on 409 request_settled landed', () => {
    const row = createRow({ version: 3, requestVersion: 3 });
    const receipt = { id: 42, slug: 'field-notes', revision: 1, attachments: [] };
    const step = transition(
      row,
      row,
      failed({
        kind: 'http',
        status: 409,
        code: 'request_settled',
        message: 'Already settled.',
        details: { state: 'landed', receipt },
      }),
    );

    assert.equal(step.row, null);
    assert.deepEqual(step.receipt, receipt);
    assert.equal(step.outcome, 'saved');
  });

  it('clears requestId on 409 request_settled closed so a fresh request can be sent', () => {
    const row = createRow({ requestId: 'req-old', closing: true, requestSent: true });
    const step = transition(
      row,
      row,
      failed({
        kind: 'http',
        status: 409,
        code: 'request_settled',
        message: 'Closed.',
        details: { state: 'closed' },
      }),
    );

    assert.equal(step.row.requestId, null);
    assert.equal(step.row.closing, false);
    assert.equal(step.row.requestSent, false);
    assert.equal(step.outcome, null);
  });

  it('suffixes and marks closing on 409 slug_conflict', () => {
    const row = createRow();
    const step = transition(row, row, failed(conflict('slug_conflict')));

    assert.equal(step.row.slug, 'field-notes-2');
    assert.equal(step.row.closing, true);
    assert.equal(step.row.status, 'pending');
    assert.equal(step.outcome, null, 'sent again at once');

    const again = transition(step.row, step.row, failed(conflict('slug_conflict')));

    assert.equal(again.row.slug, 'field-notes-3');
  });

  it('is refused once the suffixes run out', () => {
    const row = createRow({ slug: withSuffix('field-notes', MAX_SUFFIX_TRIES + 1) });
    const step = transition(row, row, failed(conflict('slug_conflict')));

    assert.equal(step.row.status, 'refused');
    assert.equal(step.outcome, 'refused');
  });

  it('is refused with the server’s message for any other refusal', () => {
    const row = createRow();
    const refusal = {
      kind: 'http',
      status: 409,
      code: 'node_archived',
      message: 'The parent is inside something archived.',
    };
    const step = transition(row, row, failed(refusal));

    assert.equal(step.row.status, 'refused');
    assert.equal(step.row.error, refusal.message);
    assert.equal(step.outcome, 'refused');
  });
});

describe('an edit', () => {
  it('is deleted when the server has everything written', () => {
    const row = editRow({ version: 5 });
    const step = transition(row, row, { kind: 'saved', entity: entity() });

    assert.equal(step.row, null);
    assert.equal(step.outcome, 'saved');
  });

  it('moves its base on and stays pending when typing landed while it was out', () => {
    const sent = editRow({ version: 5 });
    const step = transition(editRow({ version: 6 }), sent, { kind: 'saved', entity: entity() });

    assert.equal(step.row.baseRevision, 8);
    assert.equal(step.row.sentVersion, 5);
    assert.equal(step.row.status, 'pending');
  });

  it('never moves sentVersion backwards', () => {
    const sent = editRow({ version: 3 });
    const step = transition(editRow({ version: 6, sentVersion: 4 }), sent, {
      kind: 'saved',
      entity: entity(),
    });

    assert.equal(step.row.sentVersion, 4);
  });

  it('marks conflict on 409 revision_conflict when no found entity is provided', () => {
    const row = editRow();
    const step = transition(row, row, failed(conflict('revision_conflict')));

    assert.equal(step.row.status, 'conflict');
    assert.equal(step.outcome, 'conflict');
  });

  it('adopts the server’s revision when the server text already equals ours', () => {
    const row = editRow({ version: 5 });
    const step = transition(row, row, { kind: 'found', entity: entity({ revision: 9 }) });

    assert.equal(step.row, null);
    assert.equal(step.entity.revision, 9);
  });

  it('is a conflict when the server holds something else', () => {
    const row = editRow();
    const step = transition(row, row, { kind: 'found', entity: entity({ title: 'Theirs' }) });

    assert.equal(step.row.status, 'conflict');
    assert.equal(step.outcome, 'conflict');
  });

  it('stays pending after a retryable failure, and is refused after any other', () => {
    const row = editRow();

    assert.equal(transition(row, row, failed(network)).row.status, 'pending');
    assert.equal(transition(row, row, failed(conflict('slug_conflict'))).row.status, 'refused');
  });
});

describe('a create saved while typing continued', () => {
  it('becomes an edit that carries the created kind, even from a row that stored none', () => {
    const sent = createRow({ kind: null });
    const row = { ...sent, version: sent.version + 1 };

    const step = transition(row, sent, { kind: 'saved', entity: entity() });

    assert.equal(step.row.op, 'edit');
    assert.equal(step.row.kind, 'note');
  });
});

describe('what the outbox can write', () => {
  it('is notes and containers, never a file', () => {
    assert.equal(outboxWrites({ type: 'resource', kind: 'note' }), true);
    assert.equal(outboxWrites({ type: 'area', kind: null }), true);
    assert.equal(outboxWrites({ type: 'project', kind: null }), true);
    assert.equal(outboxWrites({ type: 'resource', kind: 'file' }), false);
  });
});

describe('a create whose slug a file holds', () => {
  it('takes the next suffix on 409 slug_conflict', () => {
    const row = createRow({ title: 'report.pdf', slug: 'report.pdf', baseSlug: 'report.pdf' });
    const step = transition(row, row, failed(conflict('slug_conflict')));

    assert.equal(step.outcome, null);
    assert.equal(step.entity, null);
    assert.equal(step.row.slug, 'report.pdf-2');
    assert.equal(step.row.closing, true);
    assert.equal(step.row.status, 'pending');
  });
});

describe('the same-content check', () => {
  it('normalizes the way the server does', () => {
    const row = editRow({ title: ' Field notes  ', tags: [' work', 'e\u0301te\u0301'] });

    assert.equal(sameContent(row, entity({ tags: ['work', '\u00e9t\u00e9'] })), true);
    assert.equal(sameContent(row, entity({ tags: ['work'] })), false);
  });

  it('compares the parent for a create, not for an edit', () => {
    const row = createRow({ destination: { root: true } });

    assert.equal(sameContent(row, entity({ parentId: null })), true);
    assert.equal(sameContent(row, entity({ parentId: 1 })), false);
    assert.equal(sameContent(editRow(), entity({ parentId: 99 })), true);
  });

  it('requires the type and kind the row writes', () => {
    assert.equal(sameContent(createRow(), entity({ kind: 'file' })), false);
    // A row that stored no kind was sent as a note, and is compared as one.
    assert.equal(sameContent(createRow({ kind: null }), entity()), true);
    assert.equal(sameContent(createRow({ kind: null }), entity({ kind: 'file' })), false);
    assert.equal(sameContent(createRow(), entity({ type: 'project', kind: null })), false);
  });

  it('compares the body structurally', () => {
    const written = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }],
    };

    assert.equal(
      sameContent(
        editRow({ body: written }),
        entity({ body: { format: 'tiptap', value: structuredClone(written) } }),
      ),
      true,
    );
    assert.equal(sameContent(editRow({ body: written }), entity()), false);
  });
});

describe('a write that changes nothing', () => {
  it('is told apart from one that does, field for field', () => {
    const row = editRow({ tags: ['a'] });

    assert.equal(sameWriting({ ...row, tags: ['a'], body: structuredClone(row.body) }, row), true);
    assert.equal(sameWriting({ ...row, title: 'Field notes ' }, row), false, 'raw, not normalized');
    assert.equal(sameWriting({ ...row, tags: ['a', 'b'] }, row), false);
  });
});

describe('titles and slugs for a new item', () => {
  it('takes the typed title, or else the first line of writing', () => {
    assert.equal(titleFor(createRow({ title: '  Typed ' })), 'Typed');
    assert.equal(
      titleFor(createRow({ title: '', description: 'From the description' })),
      'From the description',
    );
    assert.equal(titleFor(createRow({ title: '', description: '' })), null);
  });

  it('derives a slug, cutting whole words to fit the bound', () => {
    assert.equal(slugFor('Field Notes!'), 'field-notes');
    assert.equal(slugFor('!!!'), null);

    const long = slugFor(`${'word '.repeat(40)}end`);

    assert.ok(long !== null && [...long].length <= 100);
    assert.ok(long.endsWith('word'), 'cut on a word, not inside one');
  });

  it('suffixes within the bound', () => {
    const base = 'a'.repeat(100);

    assert.ok([...withSuffix(base, 2)].length <= 100);
    assert.equal(nextSlug('notes', 'notes'), 'notes-2');
    assert.equal(nextSlug('notes', 'notes-2'), 'notes-3');
  });
});

const pendingFile = (over = {}) => ({
  id: 'file-1',
  owner: { parent: { id: 42, type: 'note' } },
  stagingKey: 'file-1/a.pdf',
  fileName: 'a.pdf',
  mediaType: 'application/pdf',
  sizeBytes: 12,
  replaces: null,
  uploadId: null,
  status: 'waiting',
  reason: null,
  error: null,
  requestId: 'req-file-1',
  requestSent: false,
  closing: false,
  jobId: 'job-1',
  jobSpec: '{}',
  dropped: false,
  createdAt: 1,
  handedOff: true,
  unresolved: false,
  ...over,
});

const jobWith = (result, over = {}) => ({
  jobId: 'job-1',
  uploads: { 'file-1': 99 },
  finalMayHaveBeenSent: true,
  result,
  ...over,
});

const createdEntityBody = (over = {}) =>
  JSON.stringify({
    entity: {
      id: 42,
      type: 'resource',
      kind: 'note',
      parentId: 1,
      slug: 'field-notes',
      revision: 1,
      title: 'Field notes',
      description: '',
      tags: [],
      active: false,
      archived: false,
      isFavorite: false,
      updatedAt: '2026-10-19T10:42:07.123Z',
      archiveCauses: [],
      body: { format: 'tiptap', value: createEmptyDocument() },
      metadata: {},
      ...over,
    },
  });

const errorBody = (code, message, details) =>
  JSON.stringify({ error: { code, message, ...(details === undefined ? {} : { details }) } });

describe('background job result table (§4.1) — Draft column', () => {
  const draft = (over = {}) =>
    createRow({
      jobId: 'job-1',
      jobSpec: '{}',
      requestFiles: ['file-1', 'file-2'],
      requestSent: false,
      ...over,
    });

  it('201 lands the draft with its entity', () => {
    const out = transitionDraftJobResult(
      draft(),
      jobWith({
        kind: 'answered',
        fileId: null,
        status: 201,
        body: createdEntityBody({ attachments: [] }),
      }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'landed_note');
    assert.equal(out.entity.id, 42);
  });

  it('409 request_settled landed lands the draft with its compact receipt', () => {
    const receipt = {
      id: 42,
      slug: 'field-notes',
      revision: 1,
      attachments: [{ id: 50, slug: 'a.pdf' }],
    };
    const out = transitionDraftJobResult(
      draft(),
      jobWith({
        kind: 'answered',
        fileId: null,
        status: 409,
        body: errorBody('request_settled', 'Already landed.', { state: 'landed', receipt }),
      }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'landed_note');
    assert.deepEqual(out.receipt, receipt);
  });

  it('409 request_settled closed clears the request ID so a fresh request can be frozen', () => {
    const out = transitionDraftJobResult(
      draft(),
      jobWith({
        kind: 'answered',
        fileId: null,
        status: 409,
        body: errorBody('request_settled', 'Closed.', { state: 'closed' }),
      }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_draft');
    assert.equal(out.row.requestId, null);
    assert.equal(out.row.jobId, null);
    assert.equal(out.row.closing, false);
  });

  it('409 slug_conflict on the note itself picks the next slug and sets closing', () => {
    const out = transitionDraftJobResult(
      draft({ slug: 'field-notes', baseSlug: 'field-notes' }),
      jobWith({
        kind: 'answered',
        fileId: null,
        status: 409,
        body: errorBody('slug_conflict', 'Taken.', { field: 'slug' }),
      }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_draft');
    assert.equal(out.row.slug, 'field-notes-2');
    assert.equal(out.row.closing, true);
    assert.equal(out.row.status, 'pending');
  });

  it('409 slug_conflict on the note itself refuses after 20 tries', () => {
    const out = transitionDraftJobResult(
      draft({ slug: withSuffix('field-notes', MAX_SUFFIX_TRIES + 1), baseSlug: 'field-notes' }),
      jobWith({
        kind: 'answered',
        fileId: null,
        status: 409,
        body: errorBody('slug_conflict', 'Taken.', { field: 'slug' }),
      }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_draft');
    assert.equal(out.row.status, 'refused');
  });

  it('409 slug_conflict on a file blames requestFiles[index] as name_taken and refuses the draft', () => {
    const out = transitionDraftJobResult(
      draft(),
      jobWith({
        kind: 'answered',
        fileId: null,
        status: 409,
        body: errorBody('slug_conflict', 'File name taken.', { field: 'attach', index: 1 }),
      }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_draft');
    assert.equal(out.row.status, 'refused');
    assert.deepEqual(out.blamedFile, {
      id: 'file-2',
      reason: 'name_taken',
      error: 'File name taken.',
    });
  });

  it('three failures (bytesSent: true) sets failed = true', () => {
    const out = transitionDraftJobResult(
      draft(),
      jobWith({ kind: 'failed', fileId: null, bytesSent: true }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_draft');
    assert.equal(out.row.failed, true);
    assert.equal(out.row.jobId, null);
  });

  it('iOS offline cutoff (bytesSent: false) keeps failed = false so it hands off again', () => {
    const out = transitionDraftJobResult(
      draft(),
      jobWith({ kind: 'failed', fileId: null, bytesSent: false }, { finalMayHaveBeenSent: false }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_draft');
    assert.equal(out.row.failed, false);
    assert.equal(out.row.jobId, null);
    assert.equal(out.row.requestSent, false);
  });

  it('missing_local blames that file with missing_local and refuses the draft', () => {
    const out = transitionDraftJobResult(
      draft(),
      jobWith({ kind: 'missing_local', fileId: 'file-1' }, { finalMayHaveBeenSent: false }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_draft');
    assert.equal(out.row.status, 'refused');
    assert.deepEqual(out.blamedFile, {
      id: 'file-1',
      reason: 'missing_local',
      error: MISSING_LOCAL_MESSAGE,
    });
  });

  it('upload-stage 4xx refusal blames that file and refuses the draft', () => {
    const out = transitionDraftJobResult(
      draft(),
      jobWith(
        {
          kind: 'answered',
          fileId: 'file-1',
          status: 413,
          body: errorBody('file_too_large', 'Too large.'),
        },
        { finalMayHaveBeenSent: false },
      ),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_draft');
    assert.equal(out.row.status, 'refused');
    assert.deepEqual(out.blamedFile, { id: 'file-1', reason: 'other', error: 'Too large.' });
  });

  it('any other create refusal marks the draft refused with the server message', () => {
    const out = transitionDraftJobResult(
      draft(),
      jobWith({
        kind: 'answered',
        fileId: null,
        status: 409,
        body: errorBody('node_archived', 'Parent is archived.'),
      }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_draft');
    assert.equal(out.row.status, 'refused');
    assert.equal(out.row.error, 'Parent is archived.');
  });

  it('cancelled clears the job and preserves finalMayHaveBeenSent in requestSent', () => {
    const out = transitionDraftJobResult(
      draft({ requestSent: false }),
      jobWith({ kind: 'cancelled' }, { finalMayHaveBeenSent: true }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_draft');
    assert.equal(out.row.jobId, null);
    assert.equal(out.row.requestSent, true);
  });
});

describe('background job result table (§4.1) — File column', () => {
  it('201 lands the file', () => {
    const out = transitionFileJobResult(
      pendingFile(),
      jobWith({
        kind: 'answered',
        fileId: null,
        status: 201,
        body: createdEntityBody({
          id: 55,
          kind: 'file',
          slug: 'a.pdf',
          file: { fileName: 'a.pdf', mediaType: 'application/pdf', sizeBytes: 12 },
        }),
      }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'landed_file');
    assert.equal(out.entity.id, 55);
  });

  it('409 request_settled landed lands the file with its receipt', () => {
    const receipt = { id: 55, slug: 'a.pdf', revision: 1, attachments: [] };
    const out = transitionFileJobResult(
      pendingFile(),
      jobWith({
        kind: 'answered',
        fileId: null,
        status: 409,
        body: errorBody('request_settled', 'Already landed.', { state: 'landed', receipt }),
      }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'landed_file');
    assert.deepEqual(out.receipt, receipt);
  });

  it('409 slug_conflict marks the file refused with reason name_taken and keeps uploadId', () => {
    const out = transitionFileJobResult(
      pendingFile(),
      jobWith({
        kind: 'answered',
        fileId: null,
        status: 409,
        body: errorBody('slug_conflict', 'Name taken.'),
      }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_file');
    assert.equal(out.file.status, 'refused');
    assert.equal(out.file.reason, 'name_taken');
    assert.equal(out.file.uploadId, 99);
  });

  it('three failures (bytesSent: true) sets status failed and keeps uploadId', () => {
    const out = transitionFileJobResult(
      pendingFile(),
      jobWith({ kind: 'failed', fileId: null, bytesSent: true }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_file');
    assert.equal(out.file.status, 'failed');
    assert.equal(out.file.uploadId, 99);
    assert.equal(out.file.handedOff, false);
  });

  it('iOS offline cutoff (bytesSent: false) keeps status waiting so it hands off again', () => {
    const out = transitionFileJobResult(
      pendingFile(),
      jobWith(
        { kind: 'failed', fileId: 'file-1', bytesSent: false },
        { finalMayHaveBeenSent: false },
      ),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_file');
    assert.equal(out.file.status, 'waiting');
    assert.equal(out.file.requestSent, false);
  });

  it('missing_local marks the file refused with reason missing_local', () => {
    const out = transitionFileJobResult(
      pendingFile(),
      jobWith({ kind: 'missing_local', fileId: 'file-1' }, { finalMayHaveBeenSent: false }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_file');
    assert.equal(out.file.status, 'refused');
    assert.equal(out.file.reason, 'missing_local');
  });

  it('any other refusal marks the file refused with reason other and the server message', () => {
    const out = transitionFileJobResult(
      pendingFile(),
      jobWith({
        kind: 'answered',
        fileId: null,
        status: 409,
        body: errorBody('node_archived', 'Note is archived.'),
      }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_file');
    assert.equal(out.file.status, 'refused');
    assert.equal(out.file.reason, 'other');
    assert.equal(out.file.error, 'Note is archived.');
  });

  it('cancelled clears the job and preserves finalMayHaveBeenSent', () => {
    const out = transitionFileJobResult(
      pendingFile({ requestSent: false }),
      jobWith({ kind: 'cancelled' }, { finalMayHaveBeenSent: true }),
      readCreateAnswer,
    );

    assert.equal(out.kind, 'update_file');
    assert.equal(out.file.jobId, null);
    assert.equal(out.file.requestSent, true);
    assert.equal(out.file.unresolved, true);
  });
});
