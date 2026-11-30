import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingMessage, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { Transport } from '@raphael/client';

import { transportFor } from '../src/modules/connection/remote.ts';

/**
 * The CLI's HTTP stack, through the real Node transport. A fake fetch cannot show a native cutoff, so
 * these exchanges cross loopback sockets: a test-owned Raphael-shaped server whose upload answer is
 * delayed past the client's inactivity deadline, and a test-owned proxy that records what passed
 * through it. Proxy selection runs the CLI's transport in subprocesses, so Node resolves its own
 * startup options for real.
 */

const here = dirname(fileURLToPath(import.meta.url));
const remoteModule = pathToFileURL(
  resolve(here, '..', 'dist', 'modules', 'connection', 'remote.js'),
).href;

const KEY = 'a'.repeat(32);
/** The client's deadline, at its minimum, so a delay beyond it is short. */
const TIMEOUT_MS = 1_000;
/** How long the server holds an upload's answer after the whole body arrived. */
const ANSWER_DELAY_MS = 1_800;

const servers: Server[] = [];
const sockets = new Set<Socket>();
const directories: string[] = [];

after(async () => {
  for (const socket of sockets) socket.destroy();
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolveClose) => {
          server.closeAllConnections();
          server.close(() => resolveClose());
        }),
    ),
  );
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

const track = (server: Server): Server => {
  servers.push(server);
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  return server;
};

const listening = async (server: Server): Promise<number> => {
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()));
  return (server.address() as AddressInfo).port;
};

const readBody = (req: IncomingMessage): Promise<Buffer> =>
  new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', rejectBody);
  });

/**
 * A server shaped like Raphael where it matters here: an upload is answered `ANSWER_DELAY_MS` after
 * its body ends, a get is answered at once, and a hanging get never answers.
 */
const raphael = async (): Promise<{ endpoint: string; uploads: Buffer[] }> => {
  const uploads: Buffer[] = [];
  const server = track(
    createServer((req, res) => {
      void readBody(req).then((body) => {
        const answer = (status: number, payload: unknown): void => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(payload));
        };
        if (req.url === '/api/files/upload') {
          uploads.push(body);
          setTimeout(
            () =>
              answer(201, {
                upload: { id: 1, fileName: 'a.txt', mediaType: 'text/plain', sizeBytes: 5 },
              }),
            ANSWER_DELAY_MS,
          );
        } else if (req.url === '/api/nodes/get') {
          answer(200, { ok: true });
        }
        // `/api/nodes/hang` is never answered.
      });
    }),
  );
  return { endpoint: `http://127.0.0.1:${await listening(server)}`, uploads };
};

const anything = (input: unknown) => ({ _tag: 'Right', right: input }) as never;

const uploadThrough = (transport: Transport) =>
  transport.upload({
    route: { method: 'POST', path: '/api/files/upload' },
    headers: {
      'content-type': 'text/plain',
      'content-disposition': 'attachment; filename="a.txt"',
    },
    body: new ReadableStream({
      start: (controller) => {
        controller.enqueue(new TextEncoder().encode('hello'));
        controller.close();
      },
    }),
    sizeBytes: 5,
    decode: anything,
    successStatus: 201,
  });

describe('the CLI transport over real Node HTTP', () => {
  it('waits out an upload answer delayed beyond the inactivity deadline', async () => {
    const server = await raphael();
    const transport = transportFor({ endpoint: server.endpoint, apiKey: KEY }, TIMEOUT_MS);
    const result = await uploadThrough(transport);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(server.uploads[0]?.toString('utf8'), 'hello');
  });

  it('control: a native header timer shorter than the delay cuts the same exchange', async () => {
    const server = await raphael();
    const transport = transportFor(
      { endpoint: server.endpoint, apiKey: KEY },
      TIMEOUT_MS,
      ANSWER_DELAY_MS / 2,
    );
    const result = await uploadThrough(transport);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.failure.kind, 'network');
    assert.equal(result.failure.delivery, 'unknown');
    assert.match(result.failure.diagnostic ?? '', /UND_ERR_HEADERS_TIMEOUT/);
  });

  it('still ends a JSON request at its whole-exchange deadline', async () => {
    const server = await raphael();
    const transport = transportFor({ endpoint: server.endpoint, apiKey: KEY }, TIMEOUT_MS);
    const startedAt = Date.now();
    const result = await transport.invoke({
      route: { method: 'POST', path: '/api/nodes/hang' },
      effect: 'read',
      body: {},
      decode: anything,
      successStatus: 200,
    });
    const elapsed = Date.now() - startedAt;
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.failure.kind, 'timeout');
    assert.ok(elapsed >= TIMEOUT_MS - 50 && elapsed < TIMEOUT_MS + 2_000, `took ${elapsed} ms`);
  });
});

/**
 * A forward proxy on loopback that records each request it carried, by CONNECT tunnel or absolute
 * URL, and then carries it.
 */
const forwardProxy = async (): Promise<{ url: string; carried: string[] }> => {
  const carried: string[] = [];
  const server = track(
    createServer((req, res) => {
      carried.push(`forward ${req.url ?? ''}`);
      const target = new URL(req.url ?? '');
      const upstream = request(
        {
          host: target.hostname,
          port: target.port,
          path: target.pathname,
          method: req.method,
          headers: req.headers,
        },
        (answer) => {
          res.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(res);
        },
      );
      upstream.on('error', () => res.destroy());
      req.pipe(upstream);
    }),
  );
  server.on('connect', (req: IncomingMessage, client: Socket, head: Buffer) => {
    carried.push(`connect ${req.url ?? ''}`);
    const [host = '', port = ''] = (req.url ?? '').split(':');
    const upstream = connect(Number(port), host, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    sockets.add(upstream);
    upstream.on('close', () => sockets.delete(upstream));
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
  });
  return { url: `http://127.0.0.1:${await listening(server)}`, carried };
};

/** The CLI's transport in a fresh Node, doing one JSON request and one delayed upload. */
const SCRIPT = `
import { transportFor } from ${JSON.stringify(remoteModule)};
const [endpoint, key] = process.argv.slice(2);
const transport = transportFor({ endpoint, apiKey: key }, ${TIMEOUT_MS});
const anything = (input) => ({ _tag: 'Right', right: input });
const json = await transport.invoke({
  route: { method: 'POST', path: '/api/nodes/get' }, effect: 'read', body: {}, decode: anything,
  successStatus: 200,
});
const upload = await transport.upload({
  route: { method: 'POST', path: '/api/files/upload' },
  headers: { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="a.txt"' },
  body: new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode('hello')); c.close(); } }),
  sizeBytes: 5, decode: anything, successStatus: 201,
});
console.log(JSON.stringify({ json: json.ok, upload: upload.ok, failure: json.failure ?? upload.failure }));
`;

const scriptFile = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'raphael-transport-'));
  directories.push(directory);
  const file = join(directory, 'run.mjs');
  writeFileSync(file, SCRIPT);
  return file;
};

/** Every Node variable that could steer the child's proxy choice, cleared so each case sets its own. */
const PROXY_VARIABLES = [
  'NODE_USE_ENV_PROXY',
  'NODE_OPTIONS',
  'HTTP_PROXY',
  'http_proxy',
  'HTTPS_PROXY',
  'https_proxy',
  'NO_PROXY',
  'no_proxy',
];

const runChild = (
  file: string,
  args: readonly string[],
  execArgs: readonly string[],
  environment: Record<string, string>,
): Promise<{ code: number | null; stdout: string; stderr: string }> => {
  const base = { ...process.env };
  for (const name of PROXY_VARIABLES) delete base[name];
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [...execArgs, file, ...args], {
      env: { ...base, ...environment },
      timeout: 20_000,
      killSignal: 'SIGKILL',
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', rejectRun);
    child.on('close', (code) => resolveRun({ code, stdout, stderr }));
  });
};

describe('proxy selection follows Node’s own opt-in', () => {
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly proxied: boolean;
    readonly execArgs?: readonly string[];
    readonly environment: (proxy: string) => Record<string, string>;
  }> = [
    {
      name: 'no opt-in connects directly',
      proxied: false,
      environment: (p) => ({ HTTP_PROXY: p }),
    },
    {
      name: 'NODE_USE_ENV_PROXY=1 with HTTP_PROXY goes through the proxy',
      proxied: true,
      environment: (p) => ({ NODE_USE_ENV_PROXY: '1', HTTP_PROXY: p }),
    },
    {
      name: 'the endpoint in NO_PROXY connects directly',
      proxied: false,
      environment: (p) => ({ NODE_USE_ENV_PROXY: '1', HTTP_PROXY: p, NO_PROXY: '127.0.0.1' }),
    },
    {
      name: 'NODE_OPTIONS=--use-env-proxy goes through the proxy',
      proxied: true,
      environment: (p) => ({ NODE_OPTIONS: '--use-env-proxy', HTTP_PROXY: p }),
    },
    {
      name: '--no-use-env-proxy overrides NODE_USE_ENV_PROXY=1 and connects directly',
      proxied: false,
      execArgs: ['--no-use-env-proxy'],
      environment: (p) => ({ NODE_USE_ENV_PROXY: '1', HTTP_PROXY: p }),
    },
    {
      // Node's own agent reads the lowercase variable first; the CLI must route the same way.
      name: 'a lowercase no_proxy wins over an uppercase NO_PROXY, as in Node',
      proxied: true,
      environment: (p) => ({
        NODE_USE_ENV_PROXY: '1',
        HTTP_PROXY: p,
        NO_PROXY: '127.0.0.1',
        no_proxy: 'elsewhere.invalid',
      }),
    },
  ];

  for (const testCase of cases) {
    it(testCase.name, { timeout: 25_000 }, async () => {
      const server = await raphael();
      const proxy = await forwardProxy();
      const ran = await runChild(
        scriptFile(),
        [server.endpoint, KEY],
        testCase.execArgs ?? [],
        testCase.environment(proxy.url),
      );
      assert.equal(ran.code, 0, ran.stderr);
      const outcome = JSON.parse(ran.stdout.trim()) as { json: boolean; upload: boolean };
      assert.deepEqual(
        { json: outcome.json, upload: outcome.upload },
        { json: true, upload: true },
        ran.stdout,
      );
      assert.equal(server.uploads.length, 1);
      if (testCase.proxied) {
        assert.equal(proxy.carried.length >= 1, true, 'the requests went through the proxy');
      } else {
        assert.deepEqual(proxy.carried, [], 'nothing went through the proxy');
      }
    });
  }
});
