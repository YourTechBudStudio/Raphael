import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { encodeContentDisposition } from '@raphael/contracts/nodes';

import { createTransport, isTransportRejection, type Transport } from '../shared/transport.ts';
import { BodyFailure, download, upload } from './index.ts';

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
    assert.equal(sent[0]?.url, 'http://raphael.invalid/api/files/get');
    assert.equal(sent[0]?.init.body, JSON.stringify({ target: { id: 3 } }));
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
