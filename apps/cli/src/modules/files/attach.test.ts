import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { AttachmentPlan } from './attach.ts';
import { attachmentContext, preflightAttach } from './attach.ts';
import type { LocalFile } from './local.ts';

const file = (path: string): LocalFile => ({
  path,
  fileName: path,
  sizeBytes: 1,
  mediaType: 'application/octet-stream',
  stream: () => new ReadableStream(),
  close: async () => {},
});

describe('preflightAttach', () => {
  it('is absent without attachments, and keeps --attach-upload ids first', () => {
    assert.equal(preflightAttach({}), undefined);
    const plan: AttachmentPlan = { attach: { uploadIds: [41, 7], files: [file('a'), file('b')] } };
    assert.deepEqual(preflightAttach(plan), [
      41,
      7,
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER - 1,
    ]);
  });

  it('never repeats an --attach-upload id as a placeholder', () => {
    const plan: AttachmentPlan = {
      attach: { uploadIds: [Number.MAX_SAFE_INTEGER], files: [file('a')] },
    };
    assert.deepEqual(preflightAttach(plan), [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER - 1]);
  });
});

describe('attachmentContext', () => {
  it('maps each attach index to its flag, ids first, and pairs new uploads with their files', () => {
    const plan: AttachmentPlan = {
      attach: { uploadIds: [7], files: [file('a.pdf'), file('b.png')] },
    };
    assert.deepEqual(attachmentContext(plan, [41]), {
      attachments: ['--attach-upload 7', '--attach a.pdf', '--attach b.png'],
      retryUploads: [
        { id: 7, file: null },
        { id: 41, file: 'a.pdf' },
      ],
    });
  });
});
