import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createNetServer, type AddressInfo, type Socket } from 'node:net';
import { after, describe, it } from 'node:test';

import { AUTHORIZATION_SCHEME } from '@raphael/contracts/connection';

import { BodyFailure, retryable, type ClientResult } from './failure.ts';
import {
  UPLOAD_ANSWER_WAIT_MS,
  createTransport,
  isTransportRejection,
  type FetchLike,
  type Transport,
} from './transport.ts';

/** Real sockets wherever the behaviour under test is a network behaviour. */

const servers: Server[] = [];

after(async () => {
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

const listen = async (handler: Handler): Promise<string> => {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
};

const KEY = 'a'.repeat(32);

const transportFor = (endpoint: string, overrides: Record<string, unknown> = {}): Transport => {
  const built = createTransport({
    endpoint,
    apiKey: KEY,
    fetch: fetch as unknown as FetchLike,
    ...overrides,
  });
  assert.equal(isTransportRejection(built), false, 'transport should have been built');
  return built as Transport;
};

/** A decoder that accepts any object, so response-shape tests are not also schema tests. */
const anyObject = (input: unknown): ClientResult<unknown> extends never ? never : any =>
  input !== null && typeof input === 'object'
    ? { _tag: 'Right', right: input }
    : { _tag: 'Left', left: { kind: 'invalid_payload', message: 'not an object', issues: [] } };

const call = (transport: Transport, overrides: Record<string, unknown> = {}) =>
  transport.invoke({
    route: { method: 'POST', path: '/api/nodes/get' },
    effect: 'read',
    body: { target: { id: 1 } },
    decode: anyObject,
    successStatus: 200,
    ...overrides,
  });

const json = (response: ServerResponse, status: number, payload: unknown): void => {
  const body = JSON.stringify(payload);
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(body);
};

describe('transport construction', () => {
  it('builds a transport for a plain-http endpoint, anywhere', () => {
    // The owner decides whether the key travels in the clear; the transport does not veto it.
    const built = createTransport({
      endpoint: 'http://raphael.example.com',
      apiKey: KEY,
      fetch: fetch as unknown as FetchLike,
    });
    assert.equal(isTransportRejection(built), false);
  });

  it('still refuses an endpoint that cannot carry a credential at all', () => {
    // Not a transport-security rule: userinfo lands in logs and shell history whatever the scheme.
    const built = createTransport({
      endpoint: 'https://user:secret@raphael.example.com',
      apiKey: KEY,
      fetch: fetch as unknown as FetchLike,
    });
    assert.equal(isTransportRejection(built) && built.reason, 'credentials_in_url');
  });

  it('refuses an empty key rather than sending an empty credential', () => {
    const built = createTransport({
      endpoint: 'https://example.com',
      apiKey: '',
      fetch: fetch as unknown as FetchLike,
    });
    assert.equal(isTransportRejection(built) && built.reason, 'api_key_missing');
  });

  it('accepts any key the owner configured, whatever its shape', () => {
    // There is no length floor and no character set: the key is whatever started the server. A key
    // outside Latin-1 cannot in fact travel in a header and will fail at the first request as a
    // transport error - that is the accepted cost of not policing the value here.
    for (const apiKey of ['a', `${KEY} `, 'a key with spaces', 'é'.repeat(32), '🔑']) {
      const built = createTransport({
        endpoint: 'https://example.com',
        apiKey,
        fetch: fetch as unknown as FetchLike,
      });
      assert.equal(isTransportRejection(built), false, JSON.stringify(apiKey.slice(0, 4)));
    }
  });

  it('bounds the timeout override', () => {
    for (const timeoutMs of [0, 999, 120_001, 1.5, Number.NaN]) {
      const built = createTransport({
        endpoint: 'https://example.com',
        apiKey: KEY,
        fetch: fetch as unknown as FetchLike,
        timeoutMs,
      });
      assert.equal(
        isTransportRejection(built) && built.reason,
        'timeout_out_of_range',
        `${timeoutMs}`,
      );
    }
  });

  it('snapshots configuration, so mutating the options later cannot redirect a credential', async () => {
    const endpoint = await listen((request, response) =>
      json(response, 200, { seen: request.url }),
    );
    const options = {
      endpoint,
      apiKey: KEY,
      fetch: fetch as unknown as FetchLike,
    };
    const transport = createTransport(options) as Transport;
    options.endpoint = 'https://attacker.example.com';
    options.apiKey = 'different';

    const result = await call(transport);
    assert.equal(result.ok, true);
    assert.equal(transport.endpoint.origin, endpoint);
  });
});

describe('what travels', () => {
  it('sends the credential as a bearer header and nothing else carries it', async () => {
    let seen: { url?: string; auth?: string; cookie?: string; body?: string } = {};
    const endpoint = await listen((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        seen = {
          url: request.url,
          auth: request.headers.authorization,
          cookie: request.headers.cookie,
          body: Buffer.concat(chunks).toString('utf8'),
        };
        json(response, 200, { ok: true });
      });
    });

    await call(transportFor(endpoint));

    assert.equal(seen.auth, `${AUTHORIZATION_SCHEME} ${KEY}`);
    assert.equal(seen.url?.includes(KEY), false, 'the key must not appear in the path or query');
    assert.equal(seen.body?.includes(KEY), false, 'the key must not appear in the body');
    assert.equal(seen.cookie, undefined, 'no ambient cookies');
  });

  it('sends the decoded request, not the caller object, so later mutation cannot change it', async () => {
    let body = '';
    const endpoint = await listen((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        body = Buffer.concat(chunks).toString('utf8');
        json(response, 200, { ok: true });
      });
    });

    const payload: { target: { id: number } } = { target: { id: 7 } };
    const pending = call(transportFor(endpoint), { body: payload });
    // Mutate while the request is in flight. Serialization already happened.
    payload.target.id = 999;
    await pending;

    assert.equal(body, JSON.stringify({ target: { id: 7 } }));
  });
});

describe('redirects', () => {
  it('refuses a redirect instead of replaying the credential at the new address', async () => {
    let hops = 0;
    const endpoint = await listen((request, response) => {
      hops += 1;
      response.writeHead(302, { location: '/elsewhere' });
      response.end();
    });

    const result = await call(transportFor(endpoint));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, 'bad_response');
      assert.equal(result.failure.status, 302);
      // A relative target resolves against the request; only its origin is kept.
      assert.equal(result.failure.redirectOrigin, new URL(endpoint).origin);
    }
    // The decisive assertion: the server was contacted exactly once. A followed redirect would be two.
    assert.equal(hops, 1);
  });

  it('refuses every redirect status, including 307 and 308', async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const endpoint = await listen((_request, response) => {
        response.writeHead(status, { location: 'https://attacker.example.com/api/nodes/get' });
        response.end();
      });
      const result = await call(transportFor(endpoint));
      assert.equal(result.ok, false, `${status}`);
      if (!result.ok) {
        assert.equal(result.failure.kind, 'bad_response', `${status}`);
        // The path and anything after it are the redirecting server's text and are never kept.
        assert.equal(result.failure.redirectOrigin, 'https://attacker.example.com', `${status}`);
      }
    }
  });

  it('keeps no origin for a target that is not an HTTP address', async () => {
    const endpoint = await listen((_request, response) => {
      response.writeHead(302, { location: 'javascript:alert(1)' });
      response.end();
    });
    const result = await call(transportFor(endpoint));
    assert.equal(!result.ok && result.failure.redirectOrigin, undefined);
  });
});

const failureOf = async (endpoint: string, overrides: Record<string, unknown> = {}) => {
  const result = await call(transportFor(endpoint), overrides);
  assert.equal(result.ok, false);
  if (result.ok) throw new Error('unreachable');
  return result.failure;
};

describe('response reading', () => {
  it('decodes a successful answer', async () => {
    const endpoint = await listen((_request, response) =>
      json(response, 200, { entity: { id: 4 } }),
    );
    const result = await call(transportFor(endpoint));
    assert.equal(result.ok, true);
    if (result.ok) assert.deepEqual(result.value, { entity: { id: 4 } });
  });

  it('requires the documented success status rather than any 2xx', async () => {
    const endpoint = await listen((_request, response) =>
      json(response, 202, { entity: { id: 4 } }),
    );
    const failure = await failureOf(endpoint);
    assert.equal(failure.kind, 'bad_response');
    assert.equal(failure.status, 202);
  });

  it('reports an unreadable success body as a bad response without quoting it', async () => {
    const secret = 'leaked-secret-value';
    for (const body of ['', `{not json, ${secret}`, '"a string"']) {
      const endpoint = await listen((_request, response) => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(body);
      });
      const failure = await failureOf(endpoint);
      assert.equal(failure.kind, 'bad_response', body);
      assert.equal(JSON.stringify(failure).includes(secret), false);
    }
  });

  it('carries the code and message of a Raphael error envelope', async () => {
    const endpoint = await listen((_request, response) =>
      json(response, 409, {
        error: { code: 'slug_conflict', message: '"idea" is already used here.' },
      }),
    );
    assert.deepEqual(await failureOf(endpoint), {
      kind: 'http',
      effect: 'read',
      delivery: 'answered',
      status: 409,
      code: 'slug_conflict',
      message: '"idea" is already used here.',
    });
  });

  it('carries the structured details of an error envelope', async () => {
    const details = {
      field: 'slug',
      reason: 'sibling',
      blocking: { id: 4, type: 'resource', kind: 'note' },
    };
    const endpoint = await listen((_request, response) =>
      json(response, 409, { error: { code: 'slug_conflict', message: 'x', details } }),
    );
    assert.deepEqual((await failureOf(endpoint)).details, details);
  });

  it('keeps an unfamiliar code as sent', async () => {
    const endpoint = await listen((_request, response) =>
      json(response, 429, { error: { code: 'quota_exhausted', message: 'Later.' } }),
    );
    const failure = await failureOf(endpoint);
    assert.equal(failure.code, 'quota_exhausted');
  });

  it('reports a page from a proxy as a bare status, never as a success', async () => {
    const endpoint = await listen((_request, response) => {
      response.writeHead(502, { 'content-type': 'text/html' });
      response.end('<html><body>Bad gateway</body></html>');
    });
    const failure = await failureOf(endpoint);
    assert.deepEqual(failure, {
      kind: 'http',
      effect: 'read',
      delivery: 'answered',
      status: 502,
      message: 'The server answered 502.',
      // Its shape, for an operator; never its content.
      diagnostic: 'status 502, text/html, 37 bytes, not JSON',
    });
    assert.equal(retryable(failure), true);
  });
});

describe('timeout and cancellation', () => {
  it('bounds the whole exchange, not just the wait for headers', async () => {
    const endpoint = await listen((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"partial":');
      // Never finishes.
    });
    const result = await call(transportFor(endpoint, { timeoutMs: 1_000 }));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, 'timeout');
      // The request was out; a timeout can never say it was not.
      assert.equal(result.failure.delivery, 'unknown');
    }
  });

  it('reports a caller cancellation before or after dispatch as cancelled', async () => {
    const endpoint = await listen(() => {
      // Never answers.
    });
    const early = new AbortController();
    early.abort();
    const unsent = await failureOf(endpoint, { signal: early.signal });
    assert.equal(unsent.kind, 'cancelled');
    assert.equal(unsent.delivery, 'not_sent');

    const late = new AbortController();
    setTimeout(() => late.abort(), 50);
    const sent = await failureOf(endpoint, { signal: late.signal, effect: 'write' });
    assert.equal(sent.kind, 'cancelled');
    assert.equal(sent.delivery, 'unknown');
    assert.equal(sent.effect, 'write');
  });
});

describe('an unreachable server', () => {
  it('is a network failure', async () => {
    const endpoint = await listen(() => {});
    const server = servers.at(-1);
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    const failure = await failureOf(endpoint);
    assert.equal(failure.kind, 'network');
    // Nothing listened, so nothing was sent.
    assert.equal(failure.delivery, 'not_sent');
    assert.equal(retryable(failure), true);
  });

  it('is unknown when the connection drops after the request was read', async () => {
    const endpoint = await listen((request) => {
      request.on('data', () => {});
      request.on('end', () => request.socket.destroy());
    });
    const failure = await failureOf(endpoint, { effect: 'write' });
    assert.equal(failure.kind, 'network');
    assert.equal(failure.delivery, 'unknown');
  });

  it('is unknown when the answer started and the body never finished', async () => {
    const endpoint = await listen((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' });
      response.write('{"partial":');
      setTimeout(() => response.socket?.destroy(), 20);
    });
    const failure = await failureOf(endpoint, { effect: 'write' });
    assert.equal(failure.delivery, 'unknown');
  });

  it('classifies a failed fetch by its cause, assuming it was sent when in doubt', async () => {
    const failing = (error: unknown) =>
      transportFor('http://127.0.0.1:9', {
        fetch: (async () => {
          throw error;
        }) as FetchLike,
      });
    const withCause = (cause: unknown) => new TypeError('fetch failed', { cause });
    const cases: ReadonlyArray<readonly [unknown, string]> = [
      [withCause(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })), 'not_sent'],
      [withCause(Object.assign(new Error('dns'), { code: 'ENOTFOUND' })), 'not_sent'],
      // A host name longer than DNS allows: the lookup refuses it, so nothing was sent.
      [
        withCause(
          Object.assign(new Error('getaddrinfo EINVAL'), {
            code: 'EINVAL',
            syscall: 'getaddrinfo',
          }),
        ),
        'not_sent',
      ],
      // The same code from anything but the lookup proves nothing.
      [
        withCause(Object.assign(new Error('write EINVAL'), { code: 'EINVAL', syscall: 'write' })),
        'unknown',
      ],
      [
        withCause(
          Object.assign(new AggregateError([], 'both'), {
            errors: [{ code: 'ECONNREFUSED' }, { code: 'ECONNREFUSED' }],
          }),
        ),
        'not_sent',
      ],
      [
        withCause(Object.assign(new Error('tls'), { code: 'ERR_SSL_WRONG_VERSION_NUMBER' })),
        'not_sent',
      ],
      [withCause(Object.assign(new Error('reset'), { code: 'ECONNRESET' })), 'unknown'],
      [withCause(Object.assign(new Error('socket'), { code: 'UND_ERR_SOCKET' })), 'unknown'],
      [withCause(new Error('no code')), 'unknown'],
      // The Fetch standard's port blocklist: refused before anything is opened.
      [withCause(new Error('bad port')), 'not_sent'],
      // A bare error proves nothing about how far the request got.
      [new TypeError('Network request failed'), 'unknown'],
      ['not even an error', 'unknown'],
    ];
    for (const [error, delivery] of cases) {
      const result = await call(failing(error), { effect: 'write' });
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.failure.delivery, delivery, String(error));
    }
  });

  it('names the cause the system reported, and nothing when it did not say', async () => {
    const failing = (error: unknown) =>
      transportFor('http://127.0.0.1:9', {
        fetch: (async () => {
          throw error;
        }) as FetchLike,
      });
    const withCode = (code: string) =>
      new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });
    const cases: ReadonlyArray<readonly [unknown, string | undefined]> = [
      [withCode('ECONNREFUSED'), 'refused'],
      [withCode('ENOTFOUND'), 'dns'],
      [withCode('EAI_AGAIN'), 'dns'],
      [
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('getaddrinfo EINVAL'), {
            code: 'EINVAL',
            syscall: 'getaddrinfo',
          }),
        }),
        'dns',
      ],
      [withCode('ECONNRESET'), 'reset'],
      [withCode('UND_ERR_SOCKET'), 'reset'],
      [withCode('EHOSTUNREACH'), 'unreachable'],
      [withCode('ERR_SSL_WRONG_VERSION_NUMBER'), 'tls'],
      [withCode('ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE'), 'tls'],
      [withCode('CERT_HAS_EXPIRED'), 'certificate'],
      [withCode('DEPTH_ZERO_SELF_SIGNED_CERT'), 'certificate'],
      [withCode('UNABLE_TO_VERIFY_LEAF_SIGNATURE'), 'certificate'],
      [withCode('ERR_TLS_CERT_ALTNAME_INVALID'), 'certificate'],
      [new TypeError('fetch failed', { cause: new Error('bad port') }), 'blocked_port'],
      [
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('Response does not match the HTTP/1.1 protocol'), {
            name: 'HTTPParserError',
          }),
        }),
        'not_http',
      ],
      [
        new TypeError('fetch failed', {
          cause: Object.assign(new AggregateError([], 'both'), {
            errors: [{ code: 'ECONNREFUSED' }, { code: 'ECONNREFUSED' }],
          }),
        }),
        'refused',
      ],
      [
        new TypeError('fetch failed', {
          cause: Object.assign(new AggregateError([], 'mixed'), {
            errors: [{ code: 'ECONNREFUSED' }, { code: 'EHOSTUNREACH' }],
          }),
        }),
        undefined,
      ],
      [withCode('EWHATEVER'), undefined],
      [new TypeError('Network request failed'), undefined],
    ];
    for (const [error, cause] of cases) {
      const result = await call(failing(error));
      assert.equal(!result.ok && result.failure.cause, cause, String(error));
    }
  });

  it('reports a refused connection to a real closed port as refused and not sent', async () => {
    // Bind a port, then close it, so nothing listens there during the request.
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()));
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const result = await call(transportFor(`http://127.0.0.1:${port}`));
    assert.equal(!result.ok && result.failure.cause, 'refused');
    assert.equal(!result.ok && result.failure.delivery, 'not_sent');
  });
});

describe('an endpoint that does not speak HTTP', () => {
  it('is reported as not HTTP, and as possibly delivered, since the request went out', async () => {
    // An SSH server's greeting where an HTTP status line should be.
    const sockets = new Set<Socket>();
    const banner = createNetServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.end('SSH-2.0-OpenSSH_9.6\r\n');
    });
    await new Promise<void>((resolve) => banner.listen(0, '127.0.0.1', () => resolve()));
    const { port } = banner.address() as AddressInfo;
    try {
      const result = await call(transportFor(`http://127.0.0.1:${port}`));
      assert.equal(!result.ok && result.failure.kind, 'network');
      assert.equal(!result.ok && result.failure.cause, 'not_http');
      assert.equal(!result.ok && result.failure.delivery, 'unknown');
    } finally {
      for (const socket of sockets) socket.destroy();
      banner.close();
    }
  });

  it('reports a port fetch refuses to use as blocked, and not sent', async () => {
    // 6000 is on the Fetch standard's port blocklist; nothing is opened, so nothing need listen.
    const result = await call(transportFor('http://127.0.0.1:6000'));
    assert.equal(!result.ok && result.failure.cause, 'blocked_port');
    assert.equal(!result.ok && result.failure.delivery, 'not_sent');
  });
});

describe('retryable', () => {
  it('is network, timeout and 5xx only', () => {
    assert.equal(retryable({ kind: 'timeout', message: '' }), true);
    assert.equal(retryable({ kind: 'http', status: 503, code: 'storage_busy', message: '' }), true);
    assert.equal(
      retryable({ kind: 'http', status: 409, code: 'slug_conflict', message: '' }),
      false,
    );
    assert.equal(retryable({ kind: 'bad_response', status: 500, message: '' }), false);
    assert.equal(retryable({ kind: 'cancelled', message: '' }), false);
    assert.equal(retryable({ kind: 'invalid_request', message: '' }), false);
  });
});

/*
 * File transfers, with a fake fetch and mocked timers. The fake plays `fetch`'s part exactly where it
 * matters: it pulls the upload body, errors a download body when its signal aborts, and rejects the
 * way undici does. Mocked timers are what let a ten-minute finalization window be crossed in a test.
 */

const TIMEOUT_MS = 1_000;
const WINDOW_MS = UPLOAD_ANSWER_WAIT_MS;

/** Let every pending promise chain run, without advancing the mocked clock. */
const settle = async (): Promise<void> => {
  for (let index = 0; index < 20; index += 1)
    await new Promise((resolve) => queueMicrotask(() => resolve(undefined)));
};

/** A signal that counts its listeners, so a test can see one was removed. */
const countedSignal = (): { controller: AbortController; listeners: () => number } => {
  const controller = new AbortController();
  const { signal } = controller;
  let count = 0;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = ((...args: Parameters<typeof add>) => {
    count += 1;
    add(...args);
  }) as typeof add;
  signal.removeEventListener = ((...args: Parameters<typeof remove>) => {
    count -= 1;
    remove(...args);
  }) as typeof remove;
  return { controller, listeners: () => count };
};

interface Sent {
  readonly url: string;
  readonly init: RequestInit & { duplex?: string };
}

const fakeTransport = (
  answer: (sent: Sent) => Promise<Response>,
): { transport: Transport; sent: Sent[] } => {
  const sent: Sent[] = [];
  const built = createTransport({
    endpoint: 'http://raphael.invalid',
    apiKey: KEY,
    timeoutMs: TIMEOUT_MS,
    fetch: (url, init) => {
      const request = { url, init };
      sent.push(request);
      return answer(request);
    },
  });
  assert.equal(isTransportRejection(built), false);
  return { transport: built as Transport, sent };
};

/** What undici rejects with when its signal aborts, and when its socket fails. */
const abortError = (): Error => new DOMException('This operation was aborted', 'AbortError');
const socketError = (code: string): Error =>
  new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });

/** Reject as `fetch` does once its signal aborts. */
const untilAborted = (signal: AbortSignal | null | undefined): Promise<never> =>
  new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(abortError()), { once: true });
  });

/** Read a request body the way `fetch` sends one, rejecting as `fetch` would if it fails. */
const drain = async (body: unknown): Promise<Uint8Array> => {
  const reader = (body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    let next: ReadableStreamReadResult<Uint8Array>;
    try {
      next = await reader.read();
    } catch (error) {
      throw new TypeError('fetch failed', { cause: error });
    }
    if (next.done) break;
    chunks.push(next.value);
  }
  return Buffer.concat(chunks);
};

/** A controllable upload source that records whether it was cancelled. */
const source = (
  chunks: readonly string[],
  options: { readonly hold?: boolean; readonly cancelRejects?: boolean } = {},
) => {
  let cancelled = 0;
  let index = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull: (controller) => {
        if (index < chunks.length) {
          controller.enqueue(new TextEncoder().encode(chunks[index]));
          index += 1;
          return;
        }
        if (options.hold === true) return new Promise<void>(() => undefined);
        controller.close();
      },
      cancel: () => {
        cancelled += 1;
        if (options.cancelRejects === true) throw new Error('cancel failed');
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, cancelled: () => cancelled };
};

const jsonResponse = (status: number, payload: unknown): Response =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const UPLOADED = { upload: { id: 7, fileName: 'a.txt', mediaType: 'text/plain', sizeBytes: 5 } };

const uploadCall = (body: ReadableStream<Uint8Array>, sizeBytes: number, signal?: AbortSignal) => ({
  route: { method: 'POST' as const, path: '/api/files/upload' },
  headers: { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="a.txt"' },
  body,
  sizeBytes,
  decode: anyObject,
  successStatus: 201,
  ...(signal === undefined ? {} : { signal }),
});

/** A byte stream fed by the test, one pull at a time: a download's body, or an upload's source. */
const upstream = (options: { readonly cancelRejects?: boolean } = {}) => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = 0;
  const pulls: Array<() => void> = [];
  const stream = new ReadableStream<Uint8Array>(
    {
      start: (c) => {
        controller = c;
      },
      pull: () => new Promise<void>((resolve) => pulls.push(resolve)),
      cancel: () => {
        cancelled += 1;
        if (options.cancelRejects === true) throw new Error('cancel failed');
      },
    },
    { highWaterMark: 0 },
  );
  return {
    stream,
    send: (text: string) => {
      controller.enqueue(new TextEncoder().encode(text));
      pulls.shift()?.();
    },
    end: () => controller.close(),
    error: (error: unknown) => controller.error(error),
    cancelled: () => cancelled,
  };
};

describe('transport upload', () => {
  it('streams the body with its exact length, the file headers and the credential', async () => {
    const file = source(['hel', 'lo']);
    let received = '';
    const { transport, sent } = fakeTransport(async ({ init }) => {
      received = new TextDecoder().decode(await drain(init.body));
      return jsonResponse(201, UPLOADED);
    });
    const result = await transport.upload(uploadCall(file.stream, 5));
    assert.deepEqual(result, { ok: true, value: UPLOADED });
    assert.equal(received, 'hello');
    const headers = sent[0]?.init.headers as Record<string, string>;
    assert.equal(headers['content-length'], '5');
    assert.equal(headers['content-type'], 'text/plain');
    assert.equal(headers['content-disposition'], 'attachment; filename="a.txt"');
    assert.equal(headers.authorization, `${AUTHORIZATION_SCHEME} ${KEY}`);
    assert.equal(sent[0]?.init.duplex, 'half');
    assert.equal(sent[0]?.init.redirect, 'manual');
    assert.equal(sent[0]?.init.credentials, 'omit');
    assert.equal(file.cancelled(), 0, 'a body read to its end is not cancelled');
  });

  it('fails a body shorter or longer than declared, as a failed exchange', async () => {
    for (const [chunks, declared] of [
      [['hel'], 5],
      [['hello', '!'], 5],
    ] as const) {
      const file = source(chunks);
      const { transport } = fakeTransport(async ({ init }) => {
        await drain(init.body);
        return jsonResponse(201, UPLOADED);
      });
      const result = await transport.upload(uploadCall(file.stream, declared));
      assert.equal(result.ok, false);
      if (result.ok) continue;
      assert.equal(result.failure.kind, 'network');
      assert.equal(result.failure.effect, 'write');
      assert.equal(result.failure.delivery, 'unknown');
      assert.match(result.failure.diagnostic ?? '', /UploadLengthMismatch/);
    }
  });

  it('restarts its deadline on every chunk and times out on a stalled body', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    // A source whose chunks arrive when the test says, so time can pass between them.
    const file = upstream();
    const { transport } = fakeTransport(({ init }) =>
      Promise.race([
        drain(init.body).then(() => jsonResponse(201, UPLOADED)),
        untilAborted(init.signal),
      ]),
    );
    const pending = transport.upload(uploadCall(file.stream, 5));
    let finished = false;
    void pending.then(() => (finished = true));
    for (const chunk of ['a', 'b', 'c']) {
      await settle();
      t.mock.timers.tick(TIMEOUT_MS - 1);
      await settle();
      file.send(chunk);
    }
    await settle();
    assert.equal(finished, false, 'three chunks each just inside the deadline keep it alive');
    t.mock.timers.tick(TIMEOUT_MS);
    const result = await pending;
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, 'timeout');
      assert.equal(result.failure.delivery, 'unknown');
    }
    assert.equal(file.cancelled(), 1, 'the stalled source is released once');
  });

  it('waits out a slow finalization within the window, and gives up beyond it', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const answers: Array<(response: Response) => void> = [];
    const { transport } = fakeTransport(async ({ init }) => {
      await drain(init.body);
      return Promise.race([
        new Promise<Response>((resolve) => answers.push(resolve)),
        untilAborted(init.signal),
      ]);
    });

    const within = transport.upload(uploadCall(source(['hello']).stream, 5));
    await settle();
    t.mock.timers.tick(TIMEOUT_MS * 10);
    await settle();
    answers[0]?.(jsonResponse(201, UPLOADED));
    assert.deepEqual(await within, { ok: true, value: UPLOADED });

    const beyond = transport.upload(uploadCall(source(['hello']).stream, 5));
    await settle();
    t.mock.timers.tick(WINDOW_MS - 1);
    await settle();
    t.mock.timers.tick(1);
    const result = await beyond;
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, 'timeout');
      assert.equal(result.failure.delivery, 'unknown');
    }
  });

  it('classifies a lost answer as unknown and a refused connection as not sent', async () => {
    const lost = fakeTransport(async ({ init }) => {
      await drain(init.body);
      throw socketError('ECONNRESET');
    });
    const reset = await lost.transport.upload(uploadCall(source(['hello']).stream, 5));
    assert.equal(reset.ok, false);
    if (!reset.ok) {
      assert.equal(reset.failure.kind, 'network');
      assert.equal(reset.failure.delivery, 'unknown');
      assert.equal(reset.failure.cause, 'reset');
    }

    const file = source(['hello']);
    const refused = fakeTransport(async () => {
      throw socketError('ECONNREFUSED');
    });
    const notSent = await refused.transport.upload(uploadCall(file.stream, 5));
    assert.equal(notSent.ok, false);
    if (!notSent.ok) assert.equal(notSent.failure.delivery, 'not_sent');
    assert.equal(file.cancelled(), 1, 'an unread source is released');
  });

  it('takes an answer that arrives before the body ends, and releases everything', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { controller, listeners } = countedSignal();
    const file = source(['a'], { hold: true, cancelRejects: true });
    let fetchSignal: AbortSignal | null | undefined;
    const { transport } = fakeTransport(async ({ init }) => {
      fetchSignal = init.signal;
      const reader = (init.body as ReadableStream<Uint8Array>).getReader();
      await reader.read();
      return jsonResponse(413, {
        error: { code: 'payload_too_large', message: 'The upload is too large.' },
      });
    });
    const result = await transport.upload(uploadCall(file.stream, 5, controller.signal));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, 'http');
      assert.equal(result.failure.status, 413);
      assert.equal(result.failure.code, 'payload_too_large');
      assert.equal(result.failure.delivery, 'answered');
    }
    assert.equal(file.cancelled(), 1, 'the rest of the body is released once');
    assert.equal(listeners(), 0, 'the abort listener is removed');
    t.mock.timers.tick(WINDOW_MS * 2);
    assert.equal(fetchSignal?.aborted, false, 'the deadline was cleared');
  });

  it('reports a cancellation mid-body as unknown, and one before sending as not sent', async () => {
    const { controller, listeners } = countedSignal();
    const file = source(['a'], { hold: true });
    const { transport } = fakeTransport(({ init }) =>
      Promise.race([
        drain(init.body).then(() => jsonResponse(201, UPLOADED)),
        untilAborted(init.signal),
      ]),
    );
    const pending = transport.upload(uploadCall(file.stream, 5, controller.signal));
    await settle();
    controller.abort();
    const result = await pending;
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, 'cancelled');
      assert.equal(result.failure.delivery, 'unknown');
    }
    assert.equal(file.cancelled(), 1);
    assert.equal(listeners(), 0);

    const early = source(['hello']);
    const before = await transport.upload(uploadCall(early.stream, 5, AbortSignal.abort()));
    assert.equal(before.ok, false);
    if (!before.ok) assert.equal(before.failure.delivery, 'not_sent');
    assert.equal(early.cancelled(), 1);
  });
});

const downloadCall = (signal?: AbortSignal) => ({
  route: { method: 'GET' as const, path: '/api/files/get' },
  query: 'id=3',
  ...(signal === undefined ? {} : { signal }),
});

/** A download fake whose body errors when its signal aborts, as `fetch`'s does. */
const downloading = (body: ReturnType<typeof upstream>) => {
  let fetchSignal: AbortSignal | null | undefined;
  const fake = fakeTransport(async ({ init }) => {
    fetchSignal = init.signal;
    init.signal?.addEventListener('abort', () => body.error(abortError()), { once: true });
    return new Response(body.stream, { status: 200 });
  });
  return { ...fake, fetchSignal: () => fetchSignal };
};

const opened = async (transport: Transport, signal?: AbortSignal) => {
  const result = await transport.download(downloadCall(signal));
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('expected an answer');
  return result.value;
};

const readAll = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
  const reader = stream.getReader();
  let text = '';
  for (;;) {
    const next = await reader.read();
    if (next.done) return text;
    text += new TextDecoder().decode(next.value);
  }
};

const bodyFailureOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof BodyFailure, `expected a BodyFailure, got ${String(error)}`);
    return error.failure;
  }
  assert.fail('expected the body to fail');
};

describe('transport download', () => {
  it('sends the request as GET with query and returns an unread 200', async () => {
    const body = upstream();
    const { transport, sent } = downloading(body);
    const answer = await opened(transport);
    assert.equal(sent[0]?.url, 'http://raphael.invalid/api/files/get?id=3');
    assert.equal(sent[0]?.init.method, 'GET');
    assert.equal(sent[0]?.init.body, undefined);
    assert.equal(sent[0]?.init.redirect, 'manual');
    assert.equal(sent[0]?.init.credentials, 'omit');
    const reading = readAll(answer.body(5));
    body.send('hel');
    await settle();
    body.send('lo');
    await settle();
    body.end();
    assert.equal(await reading, 'hello');
    assert.equal(body.cancelled(), 0, 'a body that ended cleanly is not cancelled');
  });

  it('reads a non-200 answer as the error it carries', async () => {
    const { transport } = fakeTransport(async () =>
      jsonResponse(404, { error: { code: 'not_found', message: 'No such item.' } }),
    );
    const result = await transport.download(downloadCall());
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, 'http');
      assert.equal(result.failure.code, 'not_found');
      assert.equal(result.failure.effect, 'read');
    }
  });

  it('times out waiting for headers', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { transport } = fakeTransport(({ init }) => untilAborted(init.signal));
    const pending = transport.download(downloadCall());
    await settle();
    t.mock.timers.tick(TIMEOUT_MS);
    const result = await pending;
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.failure.kind, 'timeout');
  });

  it('fails a short or long body as bad_response with its 200', async () => {
    for (const [chunks, declared, cancels] of [
      [['hel'], 5, 0],
      [['hello!'], 5, 1],
    ] as const) {
      const body = upstream();
      const { transport } = downloading(body);
      const answer = await opened(transport);
      const reading = readAll(answer.body(declared));
      for (const chunk of chunks) {
        body.send(chunk);
        await settle();
      }
      if (cancels === 0) body.end();
      const failure = await bodyFailureOf(reading);
      assert.equal(failure.kind, 'bad_response');
      assert.equal(failure.status, 200);
      assert.equal(failure.effect, 'read');
      assert.equal(failure.delivery, 'answered');
      assert.equal(body.cancelled(), cancels, 'only a body that did not end is cancelled');
    }
  });

  it('times out only while a read is pending, never while the consumer holds back', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const body = upstream();
    const { transport, fetchSignal } = downloading(body);
    const answer = await opened(transport);
    const reader = answer.body(4).getReader();

    const first = reader.read();
    await settle();
    body.send('ab');
    assert.equal(new TextDecoder().decode((await first).value), 'ab');
    // The consumer is slow: no read is pending, so no deadline runs.
    t.mock.timers.tick(TIMEOUT_MS * 100);
    await settle();
    assert.equal(fetchSignal()?.aborted, false);

    const second = reader.read();
    await settle();
    t.mock.timers.tick(TIMEOUT_MS);
    const failure = await bodyFailureOf(second);
    assert.equal(failure.kind, 'timeout');
    assert.equal(failure.status, 200);
  });

  it('turns an upstream read error into a network BodyFailure', async () => {
    const body = upstream();
    const { transport } = downloading(body);
    const answer = await opened(transport);
    const reading = readAll(answer.body(5));
    await settle();
    body.error(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
    const failure = await bodyFailureOf(reading);
    assert.equal(failure.kind, 'network');
    assert.equal(failure.delivery, 'answered');
    assert.equal(failure.status, 200);
  });

  it('reports a caller abort during a read as cancelled, and releases', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { controller, listeners } = countedSignal();
    const body = upstream();
    const { transport, fetchSignal } = downloading(body);
    const answer = await opened(transport, controller.signal);
    const reading = readAll(answer.body(5));
    await settle();
    controller.abort();
    const failure = await bodyFailureOf(reading);
    assert.equal(failure.kind, 'cancelled');
    assert.equal(listeners(), 0);
    assert.equal(fetchSignal()?.aborted, true);
  });

  for (const ending of ['end', 'failure', 'cancel', 'discard'] as const) {
    it(`releases once on ${ending}: timer cleared, listener removed, outcome kept`, async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const { controller, listeners } = countedSignal();
      const body = upstream({ cancelRejects: true });
      const { transport, fetchSignal } = downloading(body);
      const answer = await opened(transport, controller.signal);
      if (ending === 'discard') {
        await answer.discard();
        await answer.discard();
        assert.equal(body.cancelled(), 1, 'a rejecting cancel is swallowed, and runs once');
      } else {
        const stream = answer.body(2);
        const reader = stream.getReader();
        const read = reader.read();
        await settle();
        if (ending === 'end') {
          body.send('ok');
          await read;
          const last = reader.read();
          await settle();
          body.end();
          assert.equal((await last).done, true);
          assert.equal(body.cancelled(), 0);
        } else if (ending === 'failure') {
          body.send('too long');
          const failure = await bodyFailureOf(read);
          assert.equal(failure.kind, 'bad_response', 'the rejecting cancel did not replace it');
          assert.equal(body.cancelled(), 1);
        } else {
          await reader.cancel('stop');
          assert.equal(body.cancelled(), 1);
        }
      }
      assert.equal(listeners(), 0, 'the abort listener is removed');
      t.mock.timers.tick(WINDOW_MS);
      assert.equal(fetchSignal()?.aborted, false, 'the deadline was cleared');
    });
  }
});
