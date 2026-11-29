import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Either } from 'effect';

import { INVALID_INPUT_REASONS } from '../shared/errors.ts';
import { describeInvalidInput, invalidRequestIssueFrom } from './diagnostics.ts';
import { TITLE_MAX_CODE_POINTS } from './fields.ts';
import { ATTACHMENTS_MAX_COUNT } from './files.ts';
import { decodeCreateRequest, decodeUpdateRequest } from './operations.ts';

test('create diagnostics decode the matching type and never quote submitted data', () => {
  for (const type of ['area', 'project', 'resource']) {
    const input = {
      type,
      ...(type === 'resource' ? { kind: 'note' } : {}),
      parent: { path: '/' },
      slug: 'work',
      title: 's'.repeat(TITLE_MAX_CODE_POINTS + 1),
    };
    const decoded = decodeCreateRequest(input);
    assert.ok(Either.isLeft(decoded));
    assert.equal(
      decoded.left.issues.some((issue) => issue.path[0] === 'type'),
      false,
    );
    assert.deepEqual(invalidRequestIssueFrom(decoded.left, input), {
      field: 'title',
      reason: 'title_too_long',
      limit: TITLE_MAX_CODE_POINTS,
    });
  }
});

test('safe diagnostics do not invoke input getters', () => {
  const input = Object.defineProperty({}, 'title', {
    get() {
      throw new Error('must not invoke');
    },
  });
  assert.deepEqual(
    invalidRequestIssueFrom(
      {
        kind: 'invalid_payload',
        message: 'secret',
        issues: [{ path: ['title'], message: 'secret' }],
      },
      input,
    ),
    { field: 'title', reason: 'invalid' },
  );
});

test('every operation reason has its own generic sentence', () => {
  const hostOnly = ['malformed_json', 'invalid_utf8', 'incomplete_body', 'content_length_required'];
  const sentences = new Map<string, string>();
  for (const reason of INVALID_INPUT_REASONS) {
    if (hostOnly.includes(reason)) continue;
    const sentence = describeInvalidInput({
      reason: reason as Parameters<typeof describeInvalidInput>[0]['reason'],
      field: 'attach',
      limit: 9,
    });
    assert.equal(typeof sentence, 'string', reason);
    assert.ok(sentence.length > 0, reason);
    sentences.set(reason, sentence);
  }
  assert.equal(sentences.get('attachments_require_note'), 'only a note can have attachments');
  assert.equal(
    sentences.get('not_attachment'),
    'only a file inside this note can be removed from it',
  );
  assert.equal(sentences.get('file_has_no_body'), 'a file has no body to change');
  assert.equal(sentences.get('not_file'), 'only a file can be downloaded');
  assert.match(sentences.get('file_name_too_long') ?? '', /9/u);
});

test('an attachment list refusal names its own bound with the contract sentence', () => {
  const over = Array.from({ length: ATTACHMENTS_MAX_COUNT + 1 }, (_, index) => index + 1);
  for (const field of ['attach', 'removeAttachments'] as const) {
    for (const [value, pattern] of [
      [over, new RegExp(`at most ${ATTACHMENTS_MAX_COUNT}`, 'u')],
      [[4, 4], /twice/u],
    ] as const) {
      const input = { target: { id: 1 }, revision: 1, [field]: value };
      const decoded = decodeUpdateRequest(input);
      assert.ok(Either.isLeft(decoded));
      const issue = invalidRequestIssueFrom(decoded.left, input);
      assert.equal(issue.field, field);
      assert.equal(issue.reason, 'invalid');
      assert.match(issue.rule ?? '', pattern, `${field} ${String(pattern)}`);
    }
  }
  const input = { type: 'resource', kind: 'file', parent: { id: 1 }, upload: 'x' };
  const decoded = decodeCreateRequest(input);
  assert.ok(Either.isLeft(decoded));
  assert.equal(invalidRequestIssueFrom(decoded.left, input).field, 'upload');
});
