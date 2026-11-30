import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { open as openFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { describe, test } from 'node:test';

import { Context, Effect, Either, Exit, Layer, Scope } from 'effect';

import { S3Credentials } from '../src/infrastructure/config/credential.ts';
import { FilesDirectoryUnsafe, diskLayer } from '../src/infrastructure/file-storage/disk.ts';
import {
  FileStorage,
  ObjectMissing,
  StorageFailure,
  filesDirectoryFor,
  type FileStorageService,
} from '../src/infrastructure/file-storage/index.ts';
import { s3Layer } from '../src/infrastructure/file-storage/s3.ts';
import { FakeS3, fakeS3Store } from './s3-fake.ts';

/**
 * The storage contract, run against every configured store: disk always, S3 when
 * `RAPHAEL_TEST_S3_ENDPOINT`, `_BUCKET`, `_REGION`, `_ACCESS_KEY_ID` and `_SECRET_ACCESS_KEY` are set.
 *
 * Every source here is a `PassThrough` the test writes to by hand, so a test decides exactly when bytes
 * arrive, when the source ends, and whether it ends at all.
 */

interface Store {
  readonly service: FileStorageService;
  /** Whether nothing is left behind under `key`: no object, and for disk no file at all. */
  readonly isEmpty: (key: string) => Promise<boolean>;
  /** Makes the store refuse its next writes, where the store can be made to; returns the undo. */
  readonly refuseWrites?: () => () => void;
  readonly close: () => Promise<void>;
}

const build = async (
  layer: Layer.Layer<FileStorage, Error>,
): Promise<{ service: FileStorageService; scope: Scope.CloseableScope }> => {
  const scope = Effect.runSync(Scope.make());
  const context = await Effect.runPromise(Layer.buildWithScope(layer, scope));
  return { service: Context.get(context, FileStorage), scope };
};

const absent = async (service: FileStorageService, key: string): Promise<boolean> => {
  const opened = await Effect.runPromise(
    Effect.either(service.open(key, new AbortController().signal)),
  );
  if (Either.isRight(opened)) {
    opened.right.destroy();
    return false;
  }
  return opened.left instanceof ObjectMissing;
};

const diskStore = async (): Promise<Store> => {
  const base = mkdtempSync(join(tmpdir(), 'raphael-file-storage-'));
  const root = filesDirectoryFor(join(base, 'raphael.sqlite'));
  const { service, scope } = await build(diskLayer(root));
  return {
    service,
    isEmpty: async (key) => (await absent(service, key)) && readdirSync(root).length === 0,
    close: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      rmSync(base, { recursive: true, force: true });
    },
  };
};

const S3_ENV = ['ENDPOINT', 'BUCKET', 'REGION', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY'].map(
  (name) => `RAPHAEL_TEST_S3_${name}`,
);
const s3Configured = S3_ENV.every((name) => (process.env[name] ?? '') !== '');

const s3Store = async (): Promise<Store> => {
  const env = (name: string): string => process.env[`RAPHAEL_TEST_S3_${name}`] ?? '';
  const { service, scope } = await build(
    s3Layer(
      {
        endpoint: env('ENDPOINT'),
        region: env('REGION'),
        bucket: env('BUCKET'),
        prefix: `raphael-contract-${randomBytes(4).toString('hex')}/`,
        forcePathStyle: true,
      },
      S3Credentials.of(env('ACCESS_KEY_ID'), env('SECRET_ACCESS_KEY')),
    ),
  );
  return {
    service,
    isEmpty: (key) => absent(service, key),
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
};

const newKey = (): string => randomBytes(16).toString('hex');

const readAll = async (stream: Readable): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

const put = (
  store: Store,
  key: string,
  body: Readable,
  sizeBytes: number,
  signal = new AbortController().signal,
) => Effect.runPromise(Effect.either(store.service.put(key, body, sizeBytes, signal)));

const failure = (result: Either.Either<void, StorageFailure>): StorageFailure => {
  assert.ok(Either.isLeft(result), 'expected the put to fail');
  return result.left;
};

/** Lets the store consume what was written before the test acts again. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50));

const contract = (name: string, open: () => Promise<Store>): void => {
  describe(`file storage contract: ${name}`, () => {
    const withStore = async (body: (store: Store) => Promise<void>): Promise<void> => {
      const store = await open();
      try {
        await body(store);
      } finally {
        await store.close();
      }
    };

    test('stores exactly the declared bytes, zero and one byte included, and opens them back', () =>
      withStore(async (store) => {
        for (const size of [0, 1, 70_000]) {
          const key = newKey();
          const bytes = randomBytes(size);
          const source = new PassThrough();
          const result = put(store, key, source, size);
          source.end(bytes);
          assert.ok(Either.isRight(await result), `a ${size}-byte put failed`);
          const opened = await Effect.runPromise(
            store.service.open(key, new AbortController().signal),
          );
          assert.deepEqual(await readAll(opened), bytes);
          await Effect.runPromise(store.service.remove(key));
        }
      }));

    test('short and excess input are body failures that leave nothing behind', () =>
      withStore(async (store) => {
        for (const [declared, sent] of [
          [10, 9],
          [10, 11],
          [0, 1],
        ] as const) {
          const key = newKey();
          const source = new PassThrough();
          const result = put(store, key, source, declared);
          source.end(randomBytes(sent));
          const error = failure(await result);
          assert.equal(error.source, 'body', `${sent} bytes for ${declared}`);
          assert.ok(await store.isEmpty(key));
        }
      }));

    test('a source error is a body failure', () =>
      withStore(async (store) => {
        const key = newKey();
        const source = new PassThrough();
        const result = put(store, key, source, 10);
        source.write(randomBytes(4));
        await settle();
        source.destroy(new Error('connection reset'));
        assert.equal(failure(await result).source, 'body');
        assert.ok(await store.isEmpty(key));
      }));

    test('an abort mid-body settles the put with its cleanup done', () =>
      withStore(async (store) => {
        const key = newKey();
        const source = new PassThrough();
        const controller = new AbortController();
        const result = put(store, key, source, 1_000, controller.signal);
        source.write(randomBytes(100));
        await settle();
        controller.abort();
        assert.equal(failure(await result).source, 'aborted');
        assert.ok(await store.isEmpty(key));
      }));

    test('an abort settles the put while the source stays open and sends nothing', () =>
      withStore(async (store) => {
        // A zero-byte put, mid-part, and at the final end check after exactly the declared bytes.
        for (const [declared, sent] of [
          [0, 0],
          [100, 40],
          [100, 100],
        ] as const) {
          const key = newKey();
          const source = new PassThrough();
          const controller = new AbortController();
          const result = put(store, key, source, declared, controller.signal);
          if (sent > 0) source.write(randomBytes(sent));
          await settle();
          controller.abort();
          assert.equal(failure(await result).source, 'aborted', `${sent} of ${declared}`);
          assert.ok(await store.isEmpty(key));
        }
      }));

    test('a source destroyed without an error is a body failure, at every stage', () =>
      withStore(async (store) => {
        const before = new PassThrough();
        before.destroy();
        const beforeKey = newKey();
        assert.equal(failure(await put(store, beforeKey, before, 10)).source, 'body');
        assert.ok(await store.isEmpty(beforeKey));

        for (const sent of [4, 10]) {
          // During a part, and during the final end check once every declared byte arrived.
          const key = newKey();
          const source = new PassThrough();
          const result = put(store, key, source, 10);
          source.write(randomBytes(sent));
          await settle();
          source.destroy();
          assert.equal(failure(await result).source, 'body', `destroyed after ${sent}`);
          assert.ok(await store.isEmpty(key));
        }
      }));

    test('a failed put never destroys its source and leaves only a no-op error listener', () =>
      withStore(async (store) => {
        const listenersLeft = (source: Readable): Record<string, number> =>
          Object.fromEntries(
            ['data', 'readable', 'end', 'close', 'error'].map((event) => [
              event,
              source.listenerCount(event),
            ]),
          );
        const leavesSourceOwned = (source: Readable, label: string): void => {
          assert.equal(source.destroyed, false, `${label}: the source was destroyed`);
          assert.equal(source.isPaused(), true, `${label}: the source was left flowing`);
          assert.deepEqual(
            listenersLeft(source),
            { data: 0, readable: 0, end: 0, close: 0, error: 1 },
            `${label}: listeners were left on the source`,
          );
          // The remaining listener swallows a late error.
          source.destroy(new Error('late'));
        };

        // The store's own refusal while the source is still open: excess bytes mid-body.
        const excess = new PassThrough();
        const excessKey = newKey();
        const excessResult = put(store, excessKey, excess, 10);
        excess.write(randomBytes(20));
        assert.equal(failure(await excessResult).source, 'body');
        leavesSourceOwned(excess, 'excess');

        // An abort mid-body.
        const aborted = new PassThrough();
        const controller = new AbortController();
        const abortedResult = put(store, newKey(), aborted, 1_000, controller.signal);
        aborted.write(randomBytes(100));
        await settle();
        controller.abort();
        assert.equal(failure(await abortedResult).source, 'aborted');
        leavesSourceOwned(aborted, 'abort');

        // A provider refusal mid-body, where the store can be made to refuse.
        if (store.refuseWrites !== undefined) {
          const undo = store.refuseWrites();
          try {
            const refused = new PassThrough();
            const refusedResult = put(store, newKey(), refused, 1_000);
            refused.write(randomBytes(100));
            assert.equal(failure(await refusedResult).source, 'store');
            leavesSourceOwned(refused, 'store refusal');
          } finally {
            undo();
          }
        }

        // A success leaves the same state behind.
        const stored = new PassThrough();
        const storedKey = newKey();
        const storedResult = put(store, storedKey, stored, 3);
        stored.end(Buffer.from('abc'));
        assert.ok(Either.isRight(await storedResult));
        assert.equal(stored.listenerCount('data') + stored.listenerCount('readable'), 0);
        await Effect.runPromise(store.service.remove(storedKey));
      }));

    test('opening a missing object is ObjectMissing', () =>
      withStore(async (store) => {
        const opened = await Effect.runPromise(
          Effect.either(store.service.open(newKey(), new AbortController().signal)),
        );
        assert.ok(Either.isLeft(opened) && opened.left instanceof ObjectMissing);
      }));

    test('remove is idempotent: a missing object is success', () =>
      withStore(async (store) => {
        const key = newKey();
        const source = new PassThrough();
        const result = put(store, key, source, 3);
        source.end(Buffer.from('abc'));
        assert.ok(Either.isRight(await result));
        await Effect.runPromise(store.service.remove(key));
        await Effect.runPromise(store.service.remove(key));
        await Effect.runPromise(store.service.remove(newKey()));
        assert.ok(await store.isEmpty(key));
      }));
  });
};

contract('disk', diskStore);

// The S3 adapter against an in-memory provider behind the real SDK, with small parts so every
// non-empty case is multipart. It proves the adapter's own ownership rules, not provider behavior.
contract('s3 adapter over a fake provider', async () => {
  const fake = new FakeS3();
  const { service, close } = await fakeS3Store(fake, 16);
  return {
    service,
    isEmpty: async (key) =>
      (await absent(service, key)) && fake.uploads.size === 0 && fake.inFlight === 0,
    refuseWrites: () => {
      fake.hook = (seen) =>
        seen.request === 'UploadPart' || seen.request === 'CreateMultipartUpload'
          ? { status: 500, code: 'InternalError' }
          : undefined;
      return () => {
        fake.hook = undefined;
      };
    },
    close,
  };
});

if (s3Configured) {
  contract('s3', s3Store);
} else {
  test(
    'file storage contract: s3',
    { skip: `set ${S3_ENV.join(', ')} to run the S3 leg` },
    () => {},
  );
}

describe('disk store specifics', () => {
  test('the directory is owner-only and each object is owner-readable only', async () => {
    const base = mkdtempSync(join(tmpdir(), 'raphael-file-storage-modes-'));
    const root = filesDirectoryFor(join(base, 'raphael.sqlite'));
    assert.equal(root, join(base, 'files'));
    const { service, scope } = await build(diskLayer(root));
    try {
      assert.equal(statSync(root).mode & 0o777, 0o700);
      const key = newKey();
      const source = new PassThrough();
      const result = Effect.runPromise(service.put(key, source, 2, new AbortController().signal));
      source.end(Buffer.from('ok'));
      await result;
      assert.equal(statSync(join(root, key)).mode & 0o777, 0o600);
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      rmSync(base, { recursive: true, force: true });
    }
  });

  test('a key that already exists is a store failure that removes nothing', async () => {
    const base = mkdtempSync(join(tmpdir(), 'raphael-file-storage-exists-'));
    const { service, scope } = await build(diskLayer(join(base, 'files')));
    try {
      const key = newKey();
      const first = new PassThrough();
      const stored = Effect.runPromise(service.put(key, first, 2, new AbortController().signal));
      first.end(Buffer.from('ok'));
      await stored;
      const second = new PassThrough();
      const again = await Effect.runPromise(
        Effect.either(service.put(key, second, 2, new AbortController().signal)),
      );
      assert.equal(Either.isLeft(again) && again.left.source, 'store');
      const opened = await Effect.runPromise(service.open(key, new AbortController().signal));
      assert.equal((await readAll(opened)).toString(), 'ok');
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      rmSync(base, { recursive: true, force: true });
    }
  });

  test('an abort during the directory sync fails the put and removes the file', async () => {
    const base = mkdtempSync(join(tmpdir(), 'raphael-file-storage-sync-abort-'));
    const root = join(base, 'files');
    const { service, scope } = await build(diskLayer(root));
    // Abort exactly while the directory is being synced: after the pipeline has finished.
    const probe = await openFile(base, 'r');
    const prototype = Object.getPrototypeOf(probe) as { sync: () => Promise<void> };
    await probe.close();
    const original = prototype.sync;
    const controller = new AbortController();
    prototype.sync = async function (this: {
      stat: () => Promise<{ isDirectory: () => boolean }>;
    }) {
      if ((await this.stat()).isDirectory()) controller.abort();
      return original.call(this);
    };
    try {
      const key = newKey();
      const source = new PassThrough();
      const result = Effect.runPromise(
        Effect.either(service.put(key, source, 3, controller.signal)),
      );
      source.end(Buffer.from('abc'));
      const outcome = await result;
      assert.ok(controller.signal.aborted, 'the abort fired during the directory sync');
      assert.ok(Either.isLeft(outcome), 'a cancelled upload must not be reported stored');
      assert.equal(outcome.left.source, 'aborted');
      assert.deepEqual(readdirSync(root), []);
    } finally {
      prototype.sync = original;
      await Effect.runPromise(Scope.close(scope, Exit.void));
      rmSync(base, { recursive: true, force: true });
    }
  });

  test('an existing files directory that is not private to this user is refused', async () => {
    const base = mkdtempSync(join(tmpdir(), 'raphael-file-storage-unsafe-'));
    try {
      const shared = join(base, 'shared');
      mkdirSync(shared);
      chmodSync(shared, 0o775);
      const target = join(base, 'target');
      mkdirSync(target, { mode: 0o700 });
      const link = join(base, 'link');
      symlinkSync(target, link);
      for (const [root, reason] of [
        [shared, 'permissive_mode'],
        [link, 'symlink'],
      ] as const) {
        const scope = Effect.runSync(Scope.make());
        const exit = await Effect.runPromiseExit(Layer.buildWithScope(diskLayer(root), scope));
        const error = Exit.isFailure(exit) ? (exit.cause as { error?: unknown }).error : undefined;
        assert.ok(error instanceof FilesDirectoryUnsafe, root);
        assert.equal(error.reason, reason);
        assert.equal(error.code, `files_directory_${reason}`);
        await Effect.runPromise(Scope.close(scope, Exit.void));
      }
      assert.equal(statSync(shared).mode & 0o777, 0o775, 'nothing is repaired');
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test('a files path that cannot be created fails acquisition with the system code', async () => {
    const base = mkdtempSync(join(tmpdir(), 'raphael-file-storage-blocked-'));
    try {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(join(base, 'files'), 'not a directory');
      const scope = Effect.runSync(Scope.make());
      const exit = await Effect.runPromiseExit(
        Layer.buildWithScope(diskLayer(join(base, 'files')), scope),
      );
      assert.ok(Exit.isFailure(exit));
      const error = Exit.isFailure(exit)
        ? (exit.cause as { error?: { code?: string } }).error
        : undefined;
      assert.equal(error?.code, 'EEXIST');
      await Effect.runPromise(Scope.close(scope, Exit.void));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
