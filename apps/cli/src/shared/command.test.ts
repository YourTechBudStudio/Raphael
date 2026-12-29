import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { ClientFailure, ClientResult, Transport } from '@raphael/client';

import { newSession, observedTransport } from './command.ts';

/** An answer that could not be read as Raphael's: the kind that triggers one verification. */
const UNREADABLE: ClientFailure = {
  kind: 'bad_response',
  effect: 'write',
  delivery: 'answered',
  status: 200,
  message: 'unreadable',
};

const failed = <A>(failure: ClientFailure): Promise<ClientResult<A>> =>
  Promise.resolve({ ok: false, failure });

/** A transport whose every request fails unreadably, counting what was asked of it. */
const recording = () => {
  const asked = { invoke: 0, upload: 0, download: 0 };
  const transport: Transport = {
    endpoint: { base: 'http://raphael.invalid', origin: 'http://raphael.invalid' },
    timeoutMs: 15_000,
    invoke: () => {
      asked.invoke += 1;
      return failed(UNREADABLE);
    },
    upload: () => {
      asked.upload += 1;
      return failed(UNREADABLE);
    },
    download: () => {
      asked.download += 1;
      return failed({ ...UNREADABLE, effect: 'read' });
    },
    downloadToFile: () => failed({ ...UNREADABLE, effect: 'read' }),
  };
  return { transport, asked };
};

const uploadCall = {
  route: { method: 'POST' as const, path: '/api/files/upload' },
  headers: {},
  body: new ReadableStream<Uint8Array>(),
  sizeBytes: 0,
  decode: () => ({ _tag: 'Right', right: undefined }) as never,
  successStatus: 201,
};

describe('observedTransport for file transfers', () => {
  it('never marks the write as sent for an upload, which is preparatory', async () => {
    const session = newSession({ command: 'create', json: false, writes: true });
    const { transport } = recording();
    await observedTransport(session, transport).upload(uploadCall);
    assert.equal(session.writeSent, false);
  });

  it('diagnoses an unexplained upload or download answer once, through the same transport', async () => {
    const session = newSession({ command: 'create', json: false, writes: true });
    const { transport, asked } = recording();
    const observed = observedTransport(session, transport);
    await observed.upload(uploadCall);
    assert.equal(asked.invoke, 1, 'the server was asked what it is');
    assert.notEqual(session.diagnosis, undefined);
    await observed.download({ route: { method: 'GET', path: '/api/files/get' }, query: 'id=1' });
    await observed.upload(uploadCall);
    assert.equal(asked.invoke, 1, 'only once per session');
    assert.deepEqual([asked.upload, asked.download], [2, 1]);
  });

  it('diagnoses an unexplained download answer when it comes first', async () => {
    const session = newSession({ command: 'file get', json: false, writes: false });
    const { transport, asked } = recording();
    await observedTransport(session, transport).download({
      route: { method: 'GET', path: '/api/files/get' },
      query: 'id=1',
    });
    assert.equal(asked.invoke, 1);
    assert.equal(session.writeSent, false);
  });
});
