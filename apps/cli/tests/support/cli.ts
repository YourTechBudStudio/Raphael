/**
 * Running the CLI in-process, against a stub server.
 *
 * The stub is a real transport over a fake `fetch`, so every answer goes through the client's own
 * envelope decoding and failure classification exactly as a network answer would. Only the bytes the
 * "server" sends are invented here; what the CLI makes of them is the code under test.
 */

import { createTransport, isTransportRejection, type Transport } from '@raphael/client';
import { CONNECTION_ROUTES, PROTOCOL_VERSION } from '@raphael/contracts/connection';

import { version } from '../../src/distribution.ts';
import { run } from '../../src/main.ts';
import type { Connected, ConnectionInfo } from '../../src/shared/command.ts';
import type { ByteWrite } from '../../src/shared/output.ts';

/**
 * A `Streams.bytes` that keeps every chunk, for harnesses that build their own streams. Writes
 * settle at once, as on a reader that keeps up; a case about a slow or failing reader builds its own.
 */
export const byteCollector = (): {
  readonly bytes: (chunk: Uint8Array) => Promise<ByteWrite>;
  readonly collected: () => Buffer;
} => {
  const chunks: Uint8Array[] = [];
  return {
    bytes: async (chunk) => {
      chunks.push(chunk);
      return 'written';
    },
    collected: () => Buffer.concat(chunks),
  };
};

export interface Ran {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** What `Streams.bytes` received, for `file get --output -`. Empty for every other command. */
  readonly bytes?: Buffer;
}

export interface StubRequest {
  readonly url: string;
  /** The decoded JSON body, or null for an upload, whose body is a stream of the file's bytes. */
  readonly body: unknown;
  /** An upload's headers, as sent. */
  readonly headers?: Headers;
}

export interface StubServer {
  readonly connect: () => Connected;
  /** Every request that reached the fake `fetch`, in order. */
  readonly requests: StubRequest[];
}

/** A stand-in endpoint. Nothing listens there; the fake `fetch` answers instead. */
export const STUB_ENDPOINT = 'http://raphael.invalid';

/** Where the stub's connection says it came from: a saved login at a fixed, obviously fake path. */
export const STUB_CONNECTION: ConnectionInfo = {
  endpoint: STUB_ENDPOINT,
  source: 'saved_login',
  configFile: '/stub/raphael/config.json',
};

/** Long enough to satisfy the key policy, and obviously not a real credential. */
export const STUB_KEY = 'stub-key-0123456789abcdef0123456789';

/**
 * A transport whose `fetch` answers with `respond`.
 *
 * `respond` may throw to stand for a failed exchange, or return a promise that never settles to stand
 * for a server that does not answer; `timeoutMs` then bounds the wait.
 */
export const stubServer = (
  respond: (request: StubRequest) => Response | Promise<never>,
  timeoutMs?: number,
  options: {
    /**
     * Answer verification as a compatible Raphael server would, whatever `respond` does. On by
     * default, so a stubbed failure reads as that failure from a real server rather than as a server
     * that is not Raphael at all; a case about what verification finds turns it off.
     */
    readonly answerVerify?: boolean;
  } = {},
): StubServer => {
  const requests: StubRequest[] = [];
  const answer = (request: StubRequest): Response | Promise<never> =>
    options.answerVerify !== false &&
    new URL(request.url).pathname === CONNECTION_ROUTES.verify.path
      ? new Response(
          JSON.stringify({ protocolVersion: PROTOCOL_VERSION, raphaelVersion: version() }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        )
      : respond(request);
  const connect = (): Connected => ({ transport: transport(), connection: STUB_CONNECTION });
  const transport = (): Transport => {
    const built = createTransport({
      endpoint: STUB_ENDPOINT,
      apiKey: STUB_KEY,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      fetch: async (url, init) => {
        const request: StubRequest =
          typeof init.body === 'string'
            ? { url, body: JSON.parse(init.body) as unknown }
            : {
                url,
                body: null,
                headers: new Headers(init.headers as ConstructorParameters<typeof Headers>[0]),
              };
        requests.push(request);
        if (init.signal !== null && init.signal !== undefined) {
          const { signal } = init;
          return Promise.race([
            Promise.resolve().then(() => answer(request)),
            new Promise<never>((_, reject) => {
              signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            }),
          ]);
        }
        return answer(request);
      },
    });
    if (isTransportRejection(built)) throw new Error(built.message);
    return built;
  };
  return { connect, requests };
};

/** A Raphael error envelope on the given status. */
export const errorResponse = (status: number, code: string, message: string): Response =>
  new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

/** A `connect` for cases that must never reach a server. */
export const neverConnect = (): Connected => {
  throw new Error('This case must not connect.');
};

export interface RunOptions {
  readonly connect?: () => Connected;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly platform?: string;
  /** Receives the handlers a command registers, so a case can deliver a signal to it. */
  readonly onSignal?: (signal: 'SIGINT' | 'SIGTERM', handler: () => void) => () => void;
  /** Which streams count as terminals. Neither, unless a case says otherwise, as under a harness. */
  readonly terminal?: { readonly stdin?: boolean; readonly stdout?: boolean };
  /** Where relative paths resolve, and where `file get` saves by default. */
  readonly cwd?: string;
}

/** Run the CLI's entry function with captured streams. */
export const runCli = async (argv: readonly string[], options: RunOptions = {}): Promise<Ran> => {
  let stdout = '';
  let stderr = '';
  const sink = byteCollector();
  const code = await run(argv, {
    streams: {
      out: (text) => {
        stdout += text;
      },
      err: (text) => {
        stderr += text;
      },
      bytes: sink.bytes,
    },
    environment: options.environment ?? {},
    platform: options.platform ?? process.platform,
    cwd: options.cwd ?? process.cwd(),
    // Remote commands watch for signals; none arrives unless a case delivers one.
    onSignal: options.onSignal ?? (() => () => {}),
    exit: () => {
      throw new Error('Remote commands must return their exit code');
    },
    connect: options.connect ?? neverConnect,
    terminal: {
      stdin: options.terminal?.stdin ?? false,
      stdout: options.terminal?.stdout ?? false,
    },
  });
  return { code, stdout, stderr, bytes: sink.collected() };
};
