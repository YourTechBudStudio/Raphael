import assert from 'node:assert/strict';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { encodeContentDisposition } from '@raphael/contracts/nodes';
import { Effect, Either, type Layer } from 'effect';

import { S3Credentials } from '../src/infrastructure/config/credential.ts';
import { Db, type DatabaseConnection } from '../src/infrastructure/database/index.ts';
import {
  FileStorage,
  ObjectMissing,
  StorageFailure,
  filesDirectoryFor,
  type FileStorageService,
} from '../src/infrastructure/file-storage/index.ts';
import { s3Layer } from '../src/infrastructure/file-storage/s3.ts';
import type { OpenedFile } from '../src/infrastructure/http/operation.ts';
import { openFile } from '../src/modules/nodes/download.ts';
import { toPublicError, type NodeError } from '../src/modules/nodes/errors.ts';
import { FAKE_SETTINGS, FakeS3 } from './s3-fake.ts';
import { call, download, envelope, upload, withServer, type TestServer } from './server-support.ts';
import { expectLeft, makeFile, makeNote, withMigratedAsync } from './support.ts';

/**
 * The download operation (`openFile`) and the download route. The HTTP cases run once per store
 * through the same `FileStorage` tag: disk, the S3 adapter over the in-memory fake provider, and a
 * real S3 provider when `RAPHAEL_TEST_S3_*` is set.
 */

const run = (
  connection: DatabaseConnection,
  storage: FileStorageService,
  input: unknown,
): Promise<Either.Either<OpenedFile, NodeError>> =>
  Effect.runPromise(
    Effect.either(
      openFile(input, new AbortController().signal).pipe(
        Effect.provideService(Db, { db: connection.db, databasePath: connection.databasePath }),
        Effect.provideService(FileStorage, storage),
      ),
    ),
  );

const opening = (outcome: () => Effect.Effect<never, StorageFailure | ObjectMissing>) => {
  const unused = (): never => {
    throw new Error('not used by download');
  };
  return { put: unused, remove: unused, open: outcome } as FileStorageService;
};

describe('download operation', () => {
  test('a target that is not a file is not_file, and nothing is opened', () =>
    withMigratedAsync('download-not-file', async (connection) => {
      const note = makeNote(connection, { path: '/work' }, 'Spec');
      let opened = 0;
      const storage = opening(() => {
        opened += 1;
        return Effect.fail(new ObjectMissing());
      });
      for (const target of [{ id: note.id }, { path: '/work' }]) {
        const projected = toPublicError(expectLeft(await run(connection, storage, { target })));
        assert.equal(projected.code, 'invalid_input');
        assert.deepEqual(projected.details, { field: 'target', reason: 'not_file' });
        assert.equal(projected.message, 'Only a file can be downloaded.');
      }
      assert.equal(opened, 0);
    }));

  test('an object the store does not hold is file_missing; a store failure is unavailable', () =>
    withMigratedAsync('download-missing', async (connection) => {
      const file = makeFile(connection, { path: '/work' }, 'report.pdf');

      const missing = toPublicError(
        expectLeft(
          await run(
            connection,
            opening(() => Effect.fail(new ObjectMissing())),
            { target: { id: file.id } },
          ),
        ),
      );
      assert.equal(missing.code, 'file_missing');

      const failed = expectLeft(
        await run(
          connection,
          opening(() =>
            Effect.fail(new StorageFailure({ operation: 'open', source: 'store', detail: 'down' })),
          ),
          { target: { id: file.id } },
        ),
      );
      assert.equal(failed._tag, 'FileStorageUnavailable');
      assert.deepEqual(
        [toPublicError(failed).code, toPublicError(failed).message],
        [
          'file_storage_unavailable',
          "The file's stored bytes could not be read. Nothing was changed; try again.",
        ],
      );
      // Neither message nor detail names the file.
      assert.ok(!JSON.stringify({ ...failed, cause: undefined }).includes('report'));
    }));
});

interface Leg {
  readonly name: string;
  readonly skip?: string;
  /** The storage layer, and how to lose every stored object behind the server's back. */
  readonly make: () => {
    storageLayer?: Layer.Layer<FileStorage, Error>;
    lose: (server: TestServer) => void;
  };
}

const S3_ENV = ['ENDPOINT', 'BUCKET', 'REGION', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY'].map(
  (name) => `RAPHAEL_TEST_S3_${name}`,
);
const s3Configured = S3_ENV.every((name) => (process.env[name] ?? '') !== '');
const env = (name: string): string => process.env[`RAPHAEL_TEST_S3_${name}`] ?? '';

const LEGS: readonly Leg[] = [
  {
    name: 'disk',
    make: () => ({
      lose: (server) => {
        const root = filesDirectoryFor(server.temp.file);
        for (const entry of readdirSync(root)) rmSync(join(root, entry));
      },
    }),
  },
  {
    name: 's3 adapter over a fake provider',
    make: () => {
      const fake = new FakeS3();
      return {
        storageLayer: s3Layer(FAKE_SETTINGS, S3Credentials.of('fake-access', 'fake-secret'), {
          requestHandler: fake.handler as never,
          minimumPartSize: 16,
        }),
        lose: () => fake.objects.clear(),
      };
    },
  },
  {
    name: 's3',
    ...(s3Configured ? {} : { skip: `set ${S3_ENV.join(', ')} to run the S3 leg` }),
    make: () => ({
      storageLayer: s3Layer(
        {
          endpoint: env('ENDPOINT'),
          region: env('REGION'),
          bucket: env('BUCKET'),
          prefix: `raphael-http-${Date.now().toString(36)}/`,
          forcePathStyle: true,
        },
        S3Credentials.of(env('ACCESS_KEY_ID'), env('SECRET_ACCESS_KEY')),
      ),
      lose: () => {
        throw new Error('a real provider leg does not lose objects');
      },
    }),
  },
];

/** Uploads `bytes` as `fileName` and links it as a file in `/work`, through the HTTP API. */
const storeFile = async (server: TestServer, fileName: string, bytes: Buffer): Promise<number> => {
  const uploaded = await upload(server, fileName, bytes);
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.json));
  const created = await call(server, '/api/nodes/create', {
    body: JSON.stringify({
      type: 'resource',
      kind: 'file',
      parent: { path: '/work' },
      upload: (uploaded.json as { upload: { id: number } }).upload.id,
    }),
  });
  assert.equal(created.status, 201, created.text);
  return (created.json as { entity: { id: number } }).entity.id;
};

const revisionOf = async (server: TestServer, id: number): Promise<number> => {
  const got = await call(server, '/api/nodes/get', { body: JSON.stringify({ target: { id } }) });
  return (got.json as { entity: { revision: number } }).entity.revision;
};

for (const leg of LEGS) {
  describe(
    `download over HTTP: ${leg.name}`,
    { ...(leg.skip === undefined ? {} : { skip: leg.skip }) },
    () => {
      const withLeg = (
        tag: string,
        body: (server: TestServer, lose: () => void) => Promise<void>,
      ) => {
        const made = leg.make();
        return withServer(
          tag,
          // The seeded `/work` area holds the files.
          async (server) => {
            await body(server, () => made.lose(server));
          },
          made.storageLayer === undefined ? {} : { serve: { storageLayer: made.storageLayer } },
        );
      };

      test('answers the bytes with the file headers', () =>
        withLeg('download-headers', async (server) => {
          const fileName = 'Résumé "final"; v2.pdf';
          for (const bytes of [
            Buffer.from('%PDF-1.7 hello'),
            Buffer.alloc(0),
            Buffer.alloc(70_000, 7),
          ]) {
            const id = await storeFile(server, `${bytes.length}-${fileName}`, bytes);
            const answer = await download(server, { id });
            assert.equal(answer.status, 200);
            assert.deepEqual(answer.body, bytes);
            assert.equal(answer.headers['content-type'], 'application/octet-stream');
            assert.equal(answer.headers['content-length'], String(bytes.length));
            assert.equal(
              answer.headers['content-disposition'],
              encodeContentDisposition(`${bytes.length}-${fileName}`.normalize('NFC')),
            );
            assert.equal(answer.headers['x-content-type-options'], 'nosniff');
            assert.equal(answer.headers['cache-control'], 'no-store');
          }
        }));

      test('an archived file still downloads', () =>
        withLeg('download-archived', async (server) => {
          const id = await storeFile(server, 'old.txt', Buffer.from('kept'));
          const archived = await call(server, '/api/nodes/archive', {
            body: JSON.stringify({ target: { id }, revision: await revisionOf(server, id) }),
          });
          assert.equal(archived.status, 200, archived.text);
          const answer = await download(server, { id });
          assert.equal(answer.status, 200);
          assert.equal(answer.body.toString(), 'kept');
        }));

      test('a file whose object is absent is file_missing, and not_file for anything else', () =>
        withLeg('download-missing', async (server, lose) => {
          const id = await storeFile(server, 'gone.txt', Buffer.from('soon gone'));
          if (leg.name !== 's3') {
            lose();
            const missing = await download(server, { id });
            assert.equal(missing.status, 404);
            assert.equal(envelope(missing.json).code, 'file_missing');
          }
          const notFile = await download(server, { path: '/work' });
          assert.equal(notFile.status, 400);
          assert.equal(envelope(notFile.json).code, 'invalid_input');
        }));
    },
  );
}
