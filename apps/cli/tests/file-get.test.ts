import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import fsPromises, { type FileHandle } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Writable } from 'node:stream';
import { after, afterEach, before, describe, it, mock } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ApiCredential,
  FileStorage,
  ObjectMissing,
  serve,
  silentLogger,
  type FileStorageService,
} from '@raphael/backend';
import { createTransport, isTransportRejection, type FetchLike } from '@raphael/client';
import { FILE_ROUTES } from '@raphael/contracts/nodes';
import { Effect, Exit, Layer, Scope } from 'effect';

import { version } from '../src/distribution.ts';
import { run } from '../src/main.ts';
import { dispatchedFetch } from '../src/modules/connection/dispatcher.ts';
import type { Connected } from '../src/shared/command.ts';
import { guardedProcessStreams, type Streams } from '../src/shared/output.ts';
import { byteCollector, type Ran } from './support/cli.ts';
import { assertErrorDocument, goldenSurface } from './support/golden.ts';

/**
 * `file get` against a real server on disk storage (AC5), and its saves on a real file system.
 *
 * The server is started here and closed in `after`. Faults the file system or a pipe does not produce
 * on demand - no hard links, a directory sync that fails, a destination that appears mid-transfer, a
 * signal in the instant before publication - are made by wrapping the one call they happen in.
 */

const here = dirname(fileURLToPath(import.meta.url));
const binary = join(resolve(here, '..'), 'src', 'main.ts');
const KEY = 'test-key-0123456789abcdef0123456789';

const goldens = goldenSurface('files');
after(() => assert.deepEqual(goldens.strays(), []));

const roots: string[] = [];
const temporary = (prefix: string): string => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(directory);
  return directory;
};

let endpoint = '';
let scope: Scope.CloseableScope;
before(async () => {
  const data = temporary('raphael-file-get-db-');
  scope = Effect.runSync(Scope.make());
  const running = await Effect.runPromise(
    Scope.extend(
      serve({
        options: {
          server: { host: '127.0.0.1', port: 0 },
          database: { databasePath: join(data, 'raphael.sqlite') },
          storage: { backend: 'disk' },
        },
        credential: ApiCredential.fromKey(KEY),
        release: version(),
        logger: silentLogger,
      }),
      scope,
    ),
  );
  endpoint = `http://127.0.0.1:${running.port}`;
});
after(async () => {
  await Effect.runPromise(Scope.close(scope, Exit.void));
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

afterEach(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
});

/** Stand in for the one `node:fs/promises` call a case is about; restored after each case. */
const replace = <K extends 'link' | 'open'>(
  name: K,
  implementation: (typeof fsPromises)[K],
): void => {
  mock.method(fsPromises, name, implementation);
  syncBuiltinESMExports();
};
const realOpen = fsPromises.open;
const realLink = fsPromises.link;

interface Options {
  readonly cwd: string;
  /** Wrap the server's answer to a download before the CLI sees it. */
  readonly download?: (response: Response) => Response;
  readonly streams?: Streams;
  /** Receives the command's SIGINT handler, so a case can deliver the signal. */
  readonly onSigint?: (deliver: () => void) => void;
}

interface Recorded extends Ran {
  readonly routes: readonly string[];
}

/** Run the CLI in-process against the real server, recording each request's route. */
const fileGet = async (argv: readonly string[], options: Options): Promise<Recorded> => {
  const routes: string[] = [];
  const real = dispatchedFetch();
  const fetch: FetchLike = async (url, init) => {
    const route = new URL(url).pathname;
    routes.push(route);
    const answered = await real(url, init);
    return route === FILE_ROUTES.download.path && options.download !== undefined
      ? options.download(answered)
      : answered;
  };
  const transport = createTransport({ endpoint, apiKey: KEY, fetch });
  if (isTransportRejection(transport)) throw new Error(transport.message);
  const connected: Connected = {
    transport,
    connection: { endpoint, source: 'environment', configFile: null },
  };
  let stdout = '';
  let stderr = '';
  const sink = byteCollector();
  const code = await run(argv, {
    streams: options.streams ?? {
      out: (text) => {
        stdout += text;
      },
      err: (text) => {
        stderr += text;
      },
      bytes: sink.bytes,
    },
    environment: {},
    platform: process.platform,
    cwd: options.cwd,
    onSignal: (signal, handler) => {
      if (signal === 'SIGINT') options.onSigint?.(handler);
      return () => {};
    },
    exit: () => {
      throw new Error('a remote command returns its exit code');
    },
    terminal: { stdin: false, stdout: false },
    connect: () => connected,
  });
  return { code, stdout, stderr, bytes: sink.collected(), routes };
};

/** Place a local file in /work with `file add`, and return its id and path. */
const added = async (
  name: string,
  content: string | Buffer,
): Promise<{ readonly id: number; readonly path: string }> => {
  const directory = temporary('raphael-file-get-src-');
  const local = join(directory, name);
  writeFileSync(local, content);
  const ran = await fileGet(['file', 'add', '/work', local, '--json'], { cwd: directory });
  assert.equal(ran.code, 0, ran.stderr);
  const { entity } = JSON.parse(ran.stdout) as { entity: { id: number; path: string } };
  return entity;
};

/** Every name in a directory, so a case can say that no staging file was left behind. */
const namesIn = (directory: string): string[] => readdirSync(directory).sort();

/** The temporary directory and the server's port, as a golden prints them. */
const scrubbed = (ran: Ran, directory: string): Ran => ({
  code: ran.code,
  stdout: ran.stdout.replaceAll(directory, '<dir>').replaceAll(endpoint, '<endpoint>'),
  stderr: ran.stderr.replaceAll(directory, '<dir>').replaceAll(endpoint, '<endpoint>'),
});

const DOWNLOAD = FILE_ROUTES.download.path;

describe('file get saves', () => {
  let report: { id: number; path: string };
  let awkward: { id: number; path: string };
  const REPORT = Buffer.from('the report body\n');

  before(async () => {
    report = await added('report.pdf', REPORT);
    // A name that is valid to store but not to write as it is.
    awkward = await added('.draft:<1>?.txt', 'draft\n');
  });

  it('saves under the original name in the current directory', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    const ran = await fileGet(['file', 'get', report.path], { cwd });
    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(ran.stdout, '');
    assert.deepEqual(readFileSync(join(cwd, 'report.pdf')), REPORT);
    assert.deepEqual(namesIn(cwd), ['report.pdf']);
    goldens.expectRun('get-default', scrubbed(ran, cwd));
  });

  it('makes the original name safe to write', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    const ran = await fileGet(['file', 'get', String(awkward.id)], { cwd });
    assert.equal(ran.code, 0, ran.stderr);
    assert.deepEqual(namesIn(cwd), ['draft__1__.txt']);
  });

  it('refuses an existing --output before any request, leaving it as it was', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    writeFileSync(join(cwd, 'mine.pdf'), 'mine');
    const ran = await fileGet(['file', 'get', report.path, '--output', 'mine.pdf'], { cwd });
    assert.equal(ran.code, 2);
    assert.deepEqual(ran.routes, []);
    assert.equal(readFileSync(join(cwd, 'mine.pdf'), 'utf8'), 'mine');
    assert.deepEqual(namesIn(cwd), ['mine.pdf']);
    goldens.expectRun('output_exists-before-request', scrubbed(ran, cwd));
    const asJson = await fileGet(['file', 'get', report.path, '--output', 'mine.pdf', '--json'], {
      cwd,
    });
    assertErrorDocument(asJson, { exit: 2, code: 'output_exists', command: 'file get' });
    goldens.expectRun('output_exists-before-request-json', scrubbed(asJson, cwd));
  });

  it('refuses an existing default destination once the name is known, reading nothing', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    writeFileSync(join(cwd, 'report.pdf'), 'mine');
    const ran = await fileGet(['file', 'get', report.path], { cwd });
    assert.equal(ran.code, 2);
    assert.deepEqual(ran.routes, [DOWNLOAD]);
    assert.equal(readFileSync(join(cwd, 'report.pdf'), 'utf8'), 'mine');
    assert.deepEqual(namesIn(cwd), ['report.pdf']);
  });

  it('refuses at publish a destination that appeared during the transfer', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    const destination = join(cwd, 'report.pdf');
    const ran = await fileGet(['file', 'get', report.path], {
      cwd,
      // Someone else saves the same name while the bytes are arriving.
      download: (response) =>
        new Response(
          response.body?.pipeThrough(
            new TransformStream({
              start: () => {},
              transform: (chunk, controller) => {
                if (!existsSync(destination)) writeFileSync(destination, 'theirs');
                controller.enqueue(chunk);
              },
            }),
          ),
          { status: response.status, headers: response.headers },
        ),
    });
    assert.equal(ran.code, 2, ran.stderr);
    assert.match(ran.stderr, /already exists/);
    assert.equal(readFileSync(destination, 'utf8'), 'theirs');
    assert.deepEqual(namesIn(cwd), ['report.pdf']);
  });

  it('replaces with --force, also for a 250-byte name', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    const long = `${'x'.repeat(246)}.pdf`;
    assert.equal(Buffer.byteLength(long), 250);
    writeFileSync(join(cwd, long), 'old');
    const ran = await fileGet(['file', 'get', report.path, '--output', long, '--force'], { cwd });
    assert.equal(ran.code, 0, ran.stderr);
    assert.deepEqual(readFileSync(join(cwd, long)), REPORT);
    assert.deepEqual(namesIn(cwd), [long]);
  });

  it('succeeds with a warning when the directory sync after the rename fails', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    writeFileSync(join(cwd, 'report.pdf'), 'old');
    replace('open', (async (path: Parameters<typeof realOpen>[0], ...rest: unknown[]) => {
      const handle: FileHandle = await (realOpen as (...args: unknown[]) => Promise<FileHandle>)(
        path,
        ...rest,
      );
      if (path === cwd && rest[0] === 'r') {
        handle.sync = async () => {
          throw Object.assign(new Error('EIO'), { code: 'EIO' });
        };
      }
      return handle;
    }) as typeof realOpen);
    const ran = await fileGet(['file', 'get', report.path, '--force'], { cwd });
    assert.equal(ran.code, 0, ran.stderr);
    assert.deepEqual(readFileSync(join(cwd, 'report.pdf')), REPORT);
    assert.deepEqual(namesIn(cwd), ['report.pdf']);
    goldens.expectRun('get-durability-unconfirmed', scrubbed(ran, cwd));
  });

  it('publishes nothing on a file system without hard links', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    replace('link', (async () => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    }) as typeof realLink);
    const ran = await fileGet(['file', 'get', report.path], { cwd });
    assert.equal(ran.code, 1);
    assert.deepEqual(namesIn(cwd), []);
    goldens.expectRun('output_failed-no-hard-links', scrubbed(ran, cwd));
    const asJson = await fileGet(['file', 'get', report.path, '--json'], { cwd });
    assertErrorDocument(asJson, { exit: 1, code: 'output_failed', command: 'file get' });
    goldens.expectRun('output_failed-no-hard-links-json', scrubbed(asJson, cwd));
  });

  it('refuses a directory as the destination before any request, even with --force', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    mkdirSync(join(cwd, 'downloads'));
    for (const force of [[], ['--force']]) {
      const ran = await fileGet(['file', 'get', report.path, '--output', 'downloads', ...force], {
        cwd,
      });
      assert.equal(ran.code, 1, ran.stderr);
      assert.deepEqual(ran.routes, []);
      assert.match(ran.stderr, /^hint: That path is a directory; name a file/m);
      assert.doesNotMatch(ran.stderr, /--force/);
    }
    assert.deepEqual(namesIn(cwd), ['downloads']);
    assert.deepEqual(namesIn(join(cwd, 'downloads')), []);
  });

  it('refuses a directory holding the default name once the name is known, reading nothing', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    mkdirSync(join(cwd, 'report.pdf'));
    const ran = await fileGet(['file', 'get', report.path, '--force'], { cwd });
    assert.equal(ran.code, 1, ran.stderr);
    assert.deepEqual(ran.routes, [DOWNLOAD]);
    assert.match(ran.stderr, /That path is a directory/);
    assert.deepEqual(namesIn(cwd), ['report.pdf']);
  });

  it('saves to --output in another directory', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    mkdirSync(join(cwd, 'out'));
    const ran = await fileGet(['file', 'get', report.path, '--output', 'out/copy.pdf'], { cwd });
    assert.equal(ran.code, 0, ran.stderr);
    assert.deepEqual(readFileSync(join(cwd, 'out', 'copy.pdf')), REPORT);
    assert.deepEqual(namesIn(join(cwd, 'out')), ['copy.pdf']);
  });

  it('cannot write into a directory that does not exist, and says so', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    const ran = await fileGet(['file', 'get', report.path, '--output', 'nowhere/copy.pdf'], {
      cwd,
    });
    assert.equal(ran.code, 1);
    goldens.expectRun('output_failed-no-directory', scrubbed(ran, cwd));
  });

  it('writes the bytes to standard output with --output -, and the status to stderr', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    const ran = await fileGet(['file', 'get', report.path, '--output', '-'], { cwd });
    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(ran.stdout, '');
    assert.deepEqual(ran.bytes, REPORT);
    assert.equal(ran.stderr, `Wrote ${REPORT.length} bytes to standard output.\n`);
    assert.deepEqual(namesIn(cwd), []);
  });

  it('describes the saved file with --json', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    const ran = await fileGet(['file', 'get', '--id', String(report.id), '--json'], { cwd });
    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(ran.stderr, '');
    assert.deepEqual(JSON.parse(ran.stdout), {
      ok: true,
      command: 'file get',
      file: {
        path: join(cwd, 'report.pdf'),
        fileName: 'report.pdf',
        mediaType: 'application/pdf',
        sizeBytes: REPORT.length,
      },
    });
  });

  it('refuses --json with --output - before any request', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    const ran = await fileGet(['file', 'get', report.path, '--output', '-', '--json'], { cwd });
    assertErrorDocument(ran, { exit: 2, code: 'usage', command: 'file get' });
    assert.deepEqual(ran.routes, []);
  });

  it('removes only the staging file when the body fails, leaving the destination as it was', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    writeFileSync(join(cwd, 'report.pdf'), 'old');
    const ran = await fileGet(['file', 'get', report.path, '--force'], {
      cwd,
      // The connection breaks after the first chunk.
      download: (response) => {
        const reader = response.body?.getReader();
        let sent = false;
        return new Response(
          new ReadableStream<Uint8Array>({
            pull: async (controller) => {
              if (sent) {
                controller.error(new TypeError('terminated'));
                return;
              }
              const first = await reader?.read();
              sent = true;
              controller.enqueue((first?.value ?? new Uint8Array([1])).subarray(0, 4));
            },
          }),
          { status: response.status, headers: response.headers },
        );
      },
    });
    assert.notEqual(ran.code, 0);
    assert.equal(readFileSync(join(cwd, 'report.pdf'), 'utf8'), 'old');
    assert.deepEqual(namesIn(cwd), ['report.pdf']);
  });

  it('publishes nothing when a signal arrives after the body ended and before publication', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    let deliver: (() => void) | undefined;
    // The staging file's stream finishes after every byte was read and flushed; the signal comes
    // then, in the gap before the publish decision.
    replace('open', (async (path: Parameters<typeof realOpen>[0], ...rest: unknown[]) => {
      const handle: FileHandle = await (realOpen as (...args: unknown[]) => Promise<FileHandle>)(
        path,
        ...rest,
      );
      if (rest[0] === 'wx') {
        const create = handle.createWriteStream.bind(handle);
        handle.createWriteStream = (options) => {
          const stream = create(options);
          stream.once('finish', () => deliver?.());
          return stream;
        };
      }
      return handle;
    }) as typeof realOpen);
    const ran = await fileGet(['file', 'get', report.path], {
      cwd,
      onSigint: (handler) => {
        deliver = handler;
      },
    });
    assert.equal(ran.code, 130, ran.stderr);
    assert.match(ran.stderr, /^Interrupted by SIGINT\.$/m);
    assert.deepEqual(namesIn(cwd), []);
  });

  it('reports a late non-EPIPE failure on the last chunk as output_failed', async () => {
    const cwd = temporary('raphael-file-get-cwd-');
    let errors = '';
    // A pipe that accepts every chunk but reports the last one failed afterwards.
    const stdout = new Writable({
      write: (_chunk, _encoding, callback) => {
        setImmediate(() => callback(Object.assign(new Error('EIO'), { code: 'EIO' })));
      },
    });
    const stderr = new Writable({
      write: (chunk: Buffer, _encoding, callback) => {
        errors += chunk.toString('utf8');
        callback();
      },
    });
    const ran = await fileGet(['file', 'get', report.path, '--output', '-'], {
      cwd,
      streams: guardedProcessStreams({ stdout, stderr, stdoutIsFile: false }),
    });
    assert.equal(ran.code, 1);
    assert.match(errors, /^Could not write the output \(EIO\)\.$/m);
    assert.match(errors, /^Could not write the file to standard output\.$/m);
  });

  it('round-trips a zero-byte file through file add, --attach and file get', async () => {
    const empty = await added('empty.bin', Buffer.alloc(0));
    const cwd = temporary('raphael-file-get-cwd-');
    const ran = await fileGet(['file', 'get', String(empty.id)], { cwd });
    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(ran.stderr, `Saved ${join(cwd, 'empty.bin')} (0 bytes).\n`);
    assert.equal(readFileSync(join(cwd, 'empty.bin')).length, 0);

    const source = temporary('raphael-file-get-src-');
    writeFileSync(join(source, 'none.txt'), '');
    const note = await fileGet(
      [
        'create',
        'resource.note',
        '/work/empty-holder',
        '--attach',
        join(source, 'none.txt'),
        '--json',
      ],
      { cwd: source },
    );
    assert.equal(note.code, 0, note.stderr);
    const [file] = (JSON.parse(note.stdout) as { entity: { attachments: { id: number }[] } }).entity
      .attachments;
    const out = await fileGet(['file', 'get', String(file?.id), '--output', '-'], { cwd });
    assert.equal(out.code, 0, out.stderr);
    assert.equal(out.bytes?.length, 0);
    assert.equal(out.stderr, 'Wrote 0 bytes to standard output.\n');
  });
});

describe('file get to a real pipe', () => {
  let large: { id: number; path: string };
  const SIZE = 4 * 1024 * 1024;

  before(async () => {
    large = await added('large.bin', Buffer.alloc(SIZE, 7));
  });

  const spawnGet = (argv: readonly string[]) =>
    spawn(process.execPath, [binary, ...argv], {
      env: { PATH: process.env.PATH ?? '', RAPHAEL_ENDPOINT: endpoint, RAPHAEL_API_KEY: KEY },
      cwd: temporary('raphael-file-get-pipe-'),
      timeout: 20_000,
      killSignal: 'SIGKILL',
    });

  it('exits 0 without claiming a full transfer when the reader closes early', async () => {
    const child = spawnGet(['file', 'get', String(large.id), '--output', '-']);
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.stdout.once('data', () => child.stdout.destroy());
    const code = await new Promise<number | null>((resolveExit) => child.on('close', resolveExit));
    assert.equal(code, 0, stderr);
    assert.match(stderr, new RegExp(`^Standard output closed after \\d+ of ${SIZE} bytes`, 'mu'));
    assert.doesNotMatch(stderr, /Wrote/);
  });

  it('exits on a signal while standard output is backpressured, without hanging', async () => {
    const child = spawnGet(['file', 'get', String(large.id), '--output', '-']);
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    // Never read: once the pipe and this side's buffer fill, the child's writes stall.
    await new Promise((started) => child.stdout.once('readable', started));
    child.kill('SIGINT');
    const code = await new Promise<number | null>((resolveExit) => child.on('close', resolveExit));
    assert.equal(code, 130, stderr);
    assert.match(stderr, /Interrupted by SIGINT\./);
    child.stdout.destroy();
  });
});

describe('CLI upload against a slow store sending 102 Processing heartbeats', () => {
  it('completes a real CLI file add while the server emits interim 102 responses', async () => {
    const dir = temporary('raphael-cli-102-');
    const localFile = join(dir, 'slow-upload.txt');
    writeFileSync(localFile, 'heartbeat-cli-body');

    const slowStorage: FileStorageService = {
      put: (_key, body) =>
        Effect.tryPromise({
          try: async () => {
            for await (const chunk of body) {
              void chunk;
            }
            await new Promise((done) => setTimeout(done, 150));
          },
          catch: (cause) => cause as never,
        }),
      open: () => Effect.fail(new ObjectMissing()),
      remove: () => Effect.void,
    };

    const slowScope = Effect.runSync(Scope.make());
    try {
      const running = await Effect.runPromise(
        Scope.extend(
          serve({
            options: {
              server: { host: '127.0.0.1', port: 0 },
              database: { databasePath: join(dir, 'raphael.db') },
              storage: { backend: 'disk' },
            },
            credential: ApiCredential.fromKey(KEY),
            release: version(),
            logger: silentLogger,
            heartbeatIntervalMs: 35,
            storageLayer: Layer.succeed(FileStorage, slowStorage),
          }),
          slowScope,
        ),
      );
      const slowEndpoint = `http://${running.host}:${running.port}`;
      const child = spawn(process.execPath, [binary, 'file', 'add', '/work', localFile, '--json'], {
        env: {
          PATH: process.env.PATH ?? '',
          RAPHAEL_ENDPOINT: slowEndpoint,
          RAPHAEL_API_KEY: KEY,
        },
        cwd: dir,
        timeout: 20_000,
        killSignal: 'SIGKILL',
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
      const code = await new Promise<number | null>((resolveExit) =>
        child.on('close', resolveExit),
      );
      assert.equal(code, 0, stderr);
      const parsed = JSON.parse(stdout) as { ok: boolean; entity: { slug: string } };
      assert.equal(parsed.ok, true);
      assert.equal(parsed.entity.slug, 'slow-upload.txt');
    } finally {
      await Effect.runPromise(Scope.close(slowScope, Exit.void));
    }
  });
});
