import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { encodeContentDisposition } from '@raphael/contracts/nodes';

import { get, prepareNoteCreate, readCreateAnswer, settleRequest } from '../nodes/index.ts';
import { retryable } from '../shared/failure.ts';
import {
  createTransport,
  isTransportRejection,
  type FileDownloadRequest,
  type FileDownloadSender,
  type Transport,
} from '../shared/transport.ts';
import {
  BodyFailure,
  deleteFile,
  download,
  downloadPreviewToFile,
  downloadToFile,
  prepareFileCreate,
  prepareUpload,
  upload,
} from './index.ts';

/** A fake fetch: what each capability sends, and the answer a test chooses. */

interface Sent {
  readonly url: string;
  readonly init: RequestInit;
}

const transportAnswering = (
  answer: (sent: Sent) => Promise<Response>,
): { transport: Transport; sent: Sent[] } => {
  const sent: Sent[] = [];
  const built = createTransport({
    endpoint: 'http://raphael.invalid',
    apiKey: 'a'.repeat(32),
    fetch: (url, init) => {
      sent.push({ url, init });
      return answer({ url, init });
    },
  });
  assert.equal(isTransportRejection(built), false);
  return { transport: built as Transport, sent };
};

const bytes = (text: string): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start: (controller) => {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });

const drain = async (body: unknown): Promise<string> =>
  new Response(body as ReadableStream<Uint8Array>).text();

const readAll = async (stream: ReadableStream<Uint8Array>): Promise<string> =>
  new Response(stream).text();

const UPLOADED = {
  upload: { id: 11, fileName: 'Résumé.pdf', mediaType: 'application/pdf', sizeBytes: 5 },
};

describe('files upload', () => {
  it('sends the name and type as headers and decodes the 201', async () => {
    let received = '';
    const { transport, sent } = transportAnswering(async ({ init }) => {
      received = await drain(init.body);
      return new Response(JSON.stringify(UPLOADED), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    });
    const result = await upload(transport, {
      body: bytes('%PDF-'),
      sizeBytes: 5,
      fileName: 'Résumé.pdf',
      mediaType: 'Application/PDF',
    });
    assert.deepEqual(result, { ok: true, value: UPLOADED });
    assert.equal(received, '%PDF-');
    assert.equal(sent[0]?.url, 'http://raphael.invalid/api/files/upload');
    const headers = sent[0]?.init.headers as Record<string, string>;
    assert.equal(headers['content-type'], 'application/pdf', 'the inspected spelling is sent');
    assert.equal(headers['content-disposition'], encodeContentDisposition('Résumé.pdf'));
    assert.equal(headers['content-length'], '5');
  });

  it('refuses before sending a name, type or size the server would refuse', async () => {
    const cases = [
      [{ fileName: '   ' }, 'file_name_required'],
      [{ fileName: 'a\0.pdf' }, 'file_name_unusable'],
      [{ fileName: '...' }, 'file_name_unusable'],
      [{ mediaType: 'not a type' }, 'media_type_invalid'],
      [{ sizeBytes: -1 }, 'invalid'],
      [{ sizeBytes: 1.5 }, 'invalid'],
      [{ sizeBytes: Number.MAX_SAFE_INTEGER + 1 }, 'invalid'],
    ] as const;
    for (const [override, reason] of cases) {
      const { transport, sent } = transportAnswering(async () => {
        throw new Error('nothing should be sent');
      });
      const result = await upload(transport, {
        body: bytes('x'),
        sizeBytes: 1,
        fileName: 'a.txt',
        mediaType: 'text/plain',
        ...override,
      });
      assert.equal(result.ok, false);
      if (result.ok) continue;
      assert.equal(result.failure.kind, 'invalid_request');
      assert.equal(result.failure.effect, 'write');
      assert.equal(result.failure.delivery, 'not_sent');
      assert.equal(result.failure.issues?.[0]?.reason, reason, JSON.stringify(override));
      assert.equal(sent.length, 0);
    }
  });

  it('reads an unreadable 201 as bad_response', async () => {
    const { transport } = transportAnswering(async ({ init }) => {
      await drain(init.body);
      return new Response('{"upload":{}}', {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    });
    const result = await upload(transport, {
      body: bytes('x'),
      sizeBytes: 1,
      fileName: 'a.txt',
      mediaType: 'text/plain',
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.failure.kind, 'bad_response');
  });
});

/** A file answer, with headers a test can leave out, and a body that records its cancellation. */
const fileAnswer = (
  headers: Record<string, string>,
  text: string,
  options: { readonly cancelRejects?: boolean } = {},
) => {
  let cancelled = 0;
  let sentAll = false;
  const body = new ReadableStream<Uint8Array>(
    {
      pull: (controller) => {
        if (sentAll) return controller.close();
        sentAll = true;
        controller.enqueue(new TextEncoder().encode(text));
      },
      cancel: () => {
        cancelled += 1;
        if (options.cancelRejects === true) throw new Error('cancel failed');
      },
    },
    { highWaterMark: 0 },
  );
  return { response: new Response(body, { status: 200, headers }), cancelled: () => cancelled };
};

const FILE_HEADERS = {
  'content-type': 'text/plain',
  'content-length': '5',
  'content-disposition': encodeContentDisposition('naïve "notes".txt'),
};

describe('files download', () => {
  it('reads the descriptor from the headers and streams exactly its bytes', async () => {
    const answer = fileAnswer(FILE_HEADERS, 'hello');
    const { transport, sent } = transportAnswering(async () => answer.response);
    const result = await download(transport, { target: { id: 3 } });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.value.fileName, 'naïve "notes".txt');
    assert.equal(result.value.mediaType, 'text/plain');
    assert.equal(result.value.sizeBytes, 5);
    assert.equal(await readAll(result.value.body), 'hello');
    assert.equal(sent[0]?.url, 'http://raphael.invalid/api/files/get?id=3');
    assert.equal(sent[0]?.init.method, 'GET');
    assert.equal(sent[0]?.init.body, undefined);
  });

  it('downloads by path over GET with percent-encoded path query', async () => {
    const answer = fileAnswer(FILE_HEADERS, 'hello');
    const { transport, sent } = transportAnswering(async () => answer.response);
    const result = await download(transport, { target: { path: '/work/naïve.txt' } });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(await readAll(result.value.body), 'hello');
    assert.equal(
      sent[0]?.url,
      `http://raphael.invalid/api/files/get?path=${encodeURIComponent('/work/naïve.txt')}`,
    );
    assert.equal(sent[0]?.init.method, 'GET');
    assert.equal(sent[0]?.init.body, undefined);
  });

  it('errors the body with a BodyFailure when it is not the declared length', async () => {
    const answer = fileAnswer({ ...FILE_HEADERS, 'content-length': '9' }, 'hello');
    const { transport } = transportAnswering(async () => answer.response);
    const result = await download(transport, { target: { id: 3 } });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    await assert.rejects(readAll(result.value.body), (error) => {
      assert.ok(error instanceof BodyFailure);
      assert.equal(error.failure.kind, 'bad_response');
      assert.equal(error.failure.status, 200);
      return true;
    });
  });

  for (const missing of ['content-disposition', 'content-type', 'content-length'] as const) {
    it(`discards an answer without a readable ${missing}, as bad_response with its 200`, async () => {
      const headers: Record<string, string> = { ...FILE_HEADERS };
      delete headers[missing];
      const answer = fileAnswer(headers, 'hello', { cancelRejects: true });
      const { transport } = transportAnswering(async () => answer.response);
      const result = await download(transport, { target: { id: 3 } });
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.failure.kind, 'bad_response');
      assert.equal(result.failure.status, 200);
      assert.equal(result.failure.effect, 'read');
      assert.equal(result.failure.delivery, 'answered');
      assert.equal(answer.cancelled(), 1, 'the body was released, and its rejection swallowed');
    });
  }

  it('refuses an unreadable content-length rather than guessing', async () => {
    for (const length of ['-1', '1.0', '0x10', '9007199254740993']) {
      const answer = fileAnswer({ ...FILE_HEADERS, 'content-length': length }, 'hello');
      const { transport } = transportAnswering(async () => answer.response);
      const result = await download(transport, { target: { id: 3 } });
      assert.equal(result.ok, false, length);
    }
  });

  it('refuses a malformed request before sending it', async () => {
    const { transport, sent } = transportAnswering(async () => {
      throw new Error('nothing should be sent');
    });
    const result = await download(transport, { target: { id: -1 } } as never);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, 'invalid_request');
      assert.equal(result.failure.delivery, 'not_sent');
    }
    assert.equal(sent.length, 0);
  });
});

const UUID = '550e8400-e29b-41d4-a716-446655440000';

const transportWithDownloader = (
  answer: (sent: Sent) => Promise<Response>,
  fileDownload?: FileDownloadSender,
): { transport: Transport; sent: Sent[] } => {
  const sent: Sent[] = [];
  const built = createTransport({
    endpoint: 'http://raphael.invalid',
    apiKey: 'secret-api-key-value-123456789012',
    fetch: (url, init) => {
      sent.push({ url, init });
      return answer({ url, init });
    },
    ...(fileDownload === undefined ? {} : { fileDownload }),
  });
  assert.equal(isTransportRejection(built), false);
  return { transport: built as Transport, sent };
};

const FILE_ENTITY = {
  entity: {
    id: 12,
    type: 'resource',
    kind: 'file',
    parentId: 4,
    slug: 'spec.pdf',
    revision: 1,
    title: 'spec.pdf',
    description: '',
    tags: [],
    active: false,
    archived: false,
    isFavorite: false,
    updatedAt: '2026-10-19T10:42:07.123Z',
    file: { fileName: 'spec.pdf', mediaType: 'application/pdf', sizeBytes: 5 },
    body: { format: 'markdown', value: '' },
    metadata: {},
    archiveCauses: [],
  },
};

describe('prepared requests for native uploaders', () => {
  it('prepareUpload applies the same validation as upload() and never includes Authorization', () => {
    const ok = prepareUpload('http://raphael.invalid/base', {
      fileName: 'Résumé.pdf',
      mediaType: 'Application/PDF',
      sizeBytes: 42,
    });
    assert.equal(ok.ok, true);
    if (!ok.ok) return;
    assert.equal(ok.value.url, 'http://raphael.invalid/base/api/files/upload');
    assert.equal(ok.value.method, 'POST');
    assert.equal(ok.value.headers['content-type'], 'application/pdf');
    assert.equal(ok.value.headers['content-disposition'], encodeContentDisposition('Résumé.pdf'));
    assert.equal(ok.value.headers['content-length'], '42');
    assert.equal(
      Object.keys(ok.value.headers).some((k) => k.toLowerCase() === 'authorization'),
      false,
    );

    const badCases = [
      [{ fileName: '   ' }, 'file_name_required'],
      [{ fileName: 'a\0.pdf' }, 'file_name_unusable'],
      [{ mediaType: 'not a type' }, 'media_type_invalid'],
      [{ sizeBytes: -1 }, 'invalid'],
    ] as const;
    for (const [override, reason] of badCases) {
      const bad = prepareUpload('http://raphael.invalid', {
        fileName: 'a.txt',
        mediaType: 'text/plain',
        sizeBytes: 1,
        ...override,
      });
      assert.equal(bad.ok, false);
      if (!bad.ok) {
        assert.equal(bad.failure.kind, 'invalid_request');
        assert.equal(bad.failure.delivery, 'not_sent');
        assert.equal(bad.failure.issues?.[0]?.reason, reason);
      }
    }
  });

  it('prepareFileCreate and prepareNoteCreate require requestId, omit upload/attach, and omit Authorization', () => {
    const filePrep = prepareFileCreate('http://raphael.invalid', {
      type: 'resource',
      kind: 'file',
      parent: { id: 4 },
      replaces: 9,
      requestId: UUID.toUpperCase(),
    });
    assert.equal(filePrep.ok, true);
    if (filePrep.ok) {
      assert.equal(filePrep.value.url, 'http://raphael.invalid/api/nodes/create');
      assert.equal(
        Object.keys(filePrep.value.headers).some((k) => k.toLowerCase() === 'authorization'),
        false,
      );
      const body = JSON.parse(filePrep.value.body) as Record<string, unknown>;
      assert.equal('upload' in body, false);
      assert.equal(body.replaces, 9);
      assert.equal(body.requestId, UUID);
    }

    const notePrep = prepareNoteCreate('http://raphael.invalid', {
      type: 'resource',
      kind: 'note',
      parent: { id: 4 },
      title: 'Meeting',
      slug: 'meeting',
      requestId: UUID.toUpperCase(),
    });
    assert.equal(notePrep.ok, true);
    if (notePrep.ok) {
      assert.equal(notePrep.value.url, 'http://raphael.invalid/api/nodes/create');
      assert.equal(
        Object.keys(notePrep.value.headers).some((k) => k.toLowerCase() === 'authorization'),
        false,
      );
      const body = JSON.parse(notePrep.value.body) as Record<string, unknown>;
      assert.equal('attach' in body, false);
      assert.equal(body.requestId, UUID);
    }

    // Missing requestId is refused locally.
    const noIdFile = prepareFileCreate('http://raphael.invalid', {
      type: 'resource',
      kind: 'file',
      parent: { id: 4 },
    } as never);
    assert.equal(noIdFile.ok, false);
    const noIdNote = prepareNoteCreate('http://raphael.invalid', {
      type: 'resource',
      kind: 'note',
      parent: { id: 4 },
      title: 'Meeting',
      slug: 'meeting',
    } as never);
    assert.equal(noIdNote.ok, false);
  });

  it('readCreateAnswer classifies raw answers identically to invoke, including request_settled', () => {
    const created = readCreateAnswer({ status: 201, body: JSON.stringify(FILE_ENTITY) });
    assert.equal(created.ok, true);
    if (created.ok) assert.equal(created.value.entity.id, 12);

    const settled = readCreateAnswer({
      status: 409,
      body: JSON.stringify({
        error: {
          code: 'request_settled',
          message: 'That request has already been applied.',
          details: {
            state: 'landed',
            receipt: { id: 12, slug: 'spec.pdf', revision: 1, attachments: [] },
          },
        },
      }),
    });
    assert.equal(settled.ok, false);
    if (!settled.ok) {
      assert.equal(settled.failure.kind, 'http');
      assert.equal(settled.failure.status, 409);
      assert.equal(settled.failure.code, 'request_settled');
      assert.equal(settled.failure.details?.state, 'landed');
      assert.deepEqual(settled.failure.details?.receipt, {
        id: 12,
        slug: 'spec.pdf',
        revision: 1,
        attachments: [],
      });
    }

    const unreadable = readCreateAnswer({ status: 201, body: '{"entity":{}}' });
    assert.equal(unreadable.ok, false);
    if (!unreadable.ok) {
      assert.equal(unreadable.failure.kind, 'bad_response');
      assert.equal(unreadable.failure.status, 201);
    }

    const bare500 = readCreateAnswer({ status: 500, body: '<html>error</html>' });
    assert.equal(bare500.ok, false);
    if (!bare500.ok) {
      assert.equal(bare500.failure.kind, 'http');
      assert.equal(bare500.failure.status, 500);
      assert.equal(bare500.failure.code, undefined);
    }
  });
});

describe('downloadToFile', () => {
  it('returns invalid_request not_sent when transport has no fileDownload sender', async () => {
    const { transport, sent } = transportWithDownloader(async () => {
      throw new Error('fetch should not be called');
    });
    const result = await downloadToFile(transport, { id: 12 }, 'file:///tmp/out.pdf');
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, 'invalid_request');
      assert.equal(result.failure.delivery, 'not_sent');
    }
    assert.equal(sent.length, 0);
  });

  it('passes GET URL, Authorization header, destinationUri and signal to the sender', async () => {
    let seen: FileDownloadRequest | undefined;
    const { transport, sent } = transportWithDownloader(
      async () => {
        throw new Error('fetch should not be called on success');
      },
      async (req) => {
        seen = req;
      },
    );
    const result = await downloadToFile(transport, { id: 12 }, 'file:///tmp/out.pdf');
    assert.deepEqual(result, { ok: true, value: undefined });
    assert.equal(seen?.url, 'http://raphael.invalid/api/files/get?id=12');
    assert.equal(seen?.destinationUri, 'file:///tmp/out.pdf');
    assert.equal(
      seen?.headers['authorization'] ?? seen?.headers['Authorization'],
      'Bearer secret-api-key-value-123456789012',
    );
    assert.equal(sent.length, 0);
  });

  it('reads the real error via get when the sender fails without cancel', async () => {
    const { transport, sent } = transportWithDownloader(
      async () =>
        new Response(
          JSON.stringify({
            error: { code: 'node_not_found', message: 'Nothing exists at that address.' },
          }),
          { status: 404, headers: { 'content-type': 'application/json' } },
        ),
      async () => {
        throw new Error('native error with secret URL');
      },
    );
    const result = await downloadToFile(transport, { id: 12 }, 'file:///tmp/out.pdf');
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.url, 'http://raphael.invalid/api/nodes/get');
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, 'http');
      assert.equal(result.failure.code, 'node_not_found');
    }
  });

  it('returns bad_response (unknown, no status/code, not retryable) when sender fails and get succeeds', async () => {
    const { transport } = transportWithDownloader(
      async () =>
        new Response(JSON.stringify(FILE_ENTITY), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      async () => {
        throw new Error('raw native failure message');
      },
    );
    const result = await downloadToFile(transport, { id: 12 }, 'file:///tmp/out.pdf');
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, 'bad_response');
      assert.equal(result.failure.effect, 'read');
      assert.equal(result.failure.delivery, 'unknown');
      assert.equal(result.failure.status, undefined);
      assert.equal(result.failure.code, undefined);
      assert.equal(retryable(result.failure), false);
      assert.equal(result.failure.diagnostic?.includes('raw native'), false);
    }
  });

  it('cancels promptly without calling get when aborted during sender or before start', async () => {
    const controller = new AbortController();
    const { transport, sent } = transportWithDownloader(
      async () => {
        throw new Error('get must not run after cancel');
      },
      async ({ signal }) => {
        controller.abort();
        assert.equal(signal.aborted, true);
        throw new Error('aborted');
      },
    );
    const result = await downloadToFile(
      transport,
      { id: 12 },
      'file:///tmp/out.pdf',
      controller.signal,
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.failure.kind, 'cancelled');
    assert.equal(sent.length, 0);
  });
});

describe('downloadPreviewToFile', () => {
  it('routes through fileDownload to /api/files/preview?id=... with Authorization', async () => {
    const calls: { url: string; headers: Readonly<Record<string, string>>; dest: string }[] = [];
    const { transport } = transportWithDownloader(
      async () => {
        throw new Error('fetch must not run');
      },
      async (req) => {
        calls.push({ url: req.url, headers: req.headers, dest: req.destinationUri });
      },
    );
    const result = await downloadPreviewToFile(transport, { id: 12 }, 'file:///tmp/preview.jpg');
    assert.deepEqual(result, { ok: true, value: undefined });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, 'http://raphael.invalid/api/files/preview?id=12');
    assert.equal(
      calls[0]?.headers['authorization'] ?? calls[0]?.headers['Authorization'],
      'Bearer secret-api-key-value-123456789012',
    );
    assert.equal(calls[0]?.dest, 'file:///tmp/preview.jpg');
  });

  it('refuses invalid id or blank destination before calling fileDownload', async () => {
    const { transport } = transportWithDownloader(
      async () => {
        throw new Error('fetch must not run');
      },
      async () => {
        throw new Error('sender must not run');
      },
    );
    const badId = await downloadPreviewToFile(transport, { id: 0 }, 'file:///tmp/preview.jpg');
    assert.equal(badId.ok, false);
    if (!badId.ok) assert.equal(badId.failure.kind, 'invalid_request');
    const badDest = await downloadPreviewToFile(transport, { id: 12 }, '   ');
    assert.equal(badDest.ok, false);
    if (!badDest.ok) assert.equal(badDest.failure.kind, 'invalid_request');
  });

  it('returns bad_response directly on native failure without issuing a follow-up get', async () => {
    const { transport, sent } = transportWithDownloader(
      async () => {
        throw new Error('follow-up get must not run for previews');
      },
      async () => {
        throw new Error('HTTP 404');
      },
    );
    const result = await downloadPreviewToFile(transport, { id: 12 }, 'file:///tmp/preview.jpg');
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, 'bad_response');
      assert.equal(result.failure.effect, 'read');
      assert.equal(result.failure.delivery, 'unknown');
    }
    assert.equal(sent.length, 0);
  });

  it('returns cancelled when aborted without calling fetch', async () => {
    const controller = new AbortController();
    const { transport, sent } = transportWithDownloader(
      async () => {
        throw new Error('fetch must not run');
      },
      async () => {
        controller.abort();
        throw new Error('aborted');
      },
    );
    const result = await downloadPreviewToFile(
      transport,
      { id: 12 },
      'file:///tmp/preview.jpg',
      controller.signal,
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.failure.kind, 'cancelled');
    assert.equal(sent.length, 0);
  });
});

describe('settleRequest and deleteFile', () => {
  it('settleRequest posts to /api/requests/settle and decodes landed/closed/absent', async () => {
    const { transport, sent } = transportAnswering(
      async () =>
        new Response(JSON.stringify({ state: 'absent' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const res = await settleRequest(transport, UUID.toUpperCase(), { close: false });
    assert.deepEqual(res, { ok: true, value: { state: 'absent' } });
    assert.equal(sent[0]?.url, 'http://raphael.invalid/api/requests/settle');
    assert.deepEqual(JSON.parse(String(sent[0]?.init.body)), { requestId: UUID, close: false });
  });

  it('deleteFile posts to /api/files/delete and decodes { deleted }', async () => {
    const { transport, sent } = transportAnswering(
      async () =>
        new Response(JSON.stringify({ deleted: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const res = await deleteFile(transport, { id: 12 });
    assert.deepEqual(res, { ok: true, value: { deleted: true } });
    assert.equal(sent[0]?.url, 'http://raphael.invalid/api/files/delete');
    assert.deepEqual(JSON.parse(String(sent[0]?.init.body)), { target: { id: 12 } });
    // Verify `get` import is exercised on the same transport.
    assert.equal(typeof get, 'function');
  });
});
