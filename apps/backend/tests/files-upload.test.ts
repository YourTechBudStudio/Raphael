import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { PassThrough, type Readable } from 'node:stream';
import { describe, test } from 'node:test';

import { encodeContentDisposition } from '@raphael/contracts/nodes';
import { Effect, Either, type Clock } from 'effect';

import { Db, type DatabaseConnection } from '../src/infrastructure/database/index.ts';
import {
  FileStorage,
  StorageFailure,
  filesDirectoryFor,
  type FileStorageService,
} from '../src/infrastructure/file-storage/index.ts';
import { toPublicError, type NodeError } from '../src/modules/nodes/errors.ts';
import { uploadFile } from '../src/modules/nodes/upload.ts';
import { envelope, upload, withServer } from './server-support.ts';
import { clockAt, count, expectLeft, expectRight, many, withMigratedAsync } from './support.ts';

/**
 * The upload operation (`uploadFile`): what it checks before reading, how each storage failure source
 * maps, and what a failed row insert leaves behind. Storage is a recording double, except in the HTTP
 * cases at the end, which go through the real route and the disk store.
 */

const T0 = 1_700_000_000_000;

interface Recording {
  readonly service: FileStorageService;
  readonly events: string[];
}

/** A store whose `put` drains the body and answers `outcome`, and whose `remove` records the key. */
const recordingStorage = (outcome?: StorageFailure): Recording => {
  const events: string[] = [];
  const unused = (): never => {
    throw new Error('not used by upload');
  };
  return {
    events,
    service: {
      put: (key, body) =>
        Effect.promise(async () => {
          await new Promise((drained) => body.once('end', drained).resume());
          events.push(`put:${key}`);
        }).pipe(Effect.flatMap(() => (outcome === undefined ? Effect.void : Effect.fail(outcome)))),
      open: unused,
      remove: (key) =>
        Effect.sync(() => {
          events.push(`remove:${key}`);
        }),
    },
  };
};

const bodyOf = (bytes: Buffer): Readable => {
  const source = new PassThrough();
  source.end(bytes);
  return source;
};

const run = (
  connection: DatabaseConnection,
  storage: FileStorageService,
  input: {
    readonly body?: Readable;
    readonly sizeBytes?: number;
    readonly contentType?: string | undefined;
    readonly contentDisposition?: string | undefined;
  },
  clock: Clock.Clock = clockAt(T0),
): Promise<Either.Either<unknown, NodeError>> =>
  Effect.runPromise(
    Effect.either(
      uploadFile(
        {
          body: input.body ?? bodyOf(Buffer.from('abc')),
          sizeBytes: input.sizeBytes ?? 3,
          contentType: 'contentType' in input ? input.contentType : 'text/plain',
          contentDisposition:
            'contentDisposition' in input
              ? input.contentDisposition
              : encodeContentDisposition('notes.txt'),
        },
        new AbortController().signal,
      ).pipe(
        Effect.withClock(clock),
        Effect.provideService(Db, { db: connection.db, databasePath: connection.databasePath }),
        Effect.provideService(FileStorage, storage),
      ),
    ),
  );

const rows = (connection: DatabaseConnection) =>
  many<{ id: number; node_id: number | null; file_name: string; media_type: string }>(
    connection.db,
    'SELECT id, node_id, file_name, media_type FROM files ORDER BY id',
  );

describe('upload operation', () => {
  test('a stored upload records one unlinked row and answers it', () =>
    withMigratedAsync('upload-success', async (connection) => {
      const storage = recordingStorage();
      const answer = expectRight(
        await run(connection, storage.service, {
          contentType: 'Text/Plain; charset=utf-8',
          contentDisposition: encodeContentDisposition('Café notes.txt'),
        }),
      ) as { upload: { id: number; fileName: string; mediaType: string; sizeBytes: number } };
      assert.equal(answer.upload.fileName, 'Café notes.txt'.normalize('NFC'));
      assert.equal(answer.upload.mediaType, 'text/plain; charset=utf-8');
      assert.equal(answer.upload.sizeBytes, 3);
      const stored = rows(connection);
      assert.deepEqual(
        stored.map((row) => [row.id, row.node_id]),
        [[answer.upload.id, null]],
      );
      const created = many<{ created_at: number; storage_key: string }>(
        connection.db,
        'SELECT created_at, storage_key FROM files',
      )[0];
      assert.equal(created?.created_at, T0);
      assert.match(created?.storage_key ?? '', /^[0-9a-f]{32}$/u);
      assert.deepEqual(storage.events, [`put:${created?.storage_key}`]);
    }));

  test('an absent Content-Type is application/octet-stream', () =>
    withMigratedAsync('upload-default-type', async (connection) => {
      const answer = expectRight(
        await run(connection, recordingStorage().service, { contentType: undefined }),
      ) as { upload: { mediaType: string } };
      assert.equal(answer.upload.mediaType, 'application/octet-stream');
    }));

  test('a missing or unusable name and an invalid media type are refused before anything is read', () =>
    withMigratedAsync('upload-headers', async (connection) => {
      const cases: readonly [
        Partial<{ contentType: string | undefined; contentDisposition: string | undefined }>,
        string,
      ][] = [
        [{ contentDisposition: undefined }, 'file_name_required'],
        [{ contentDisposition: 'attachment' }, 'file_name_required'],
        [{ contentDisposition: encodeContentDisposition('   ') }, 'file_name_required'],
        [{ contentDisposition: encodeContentDisposition('a\0b.pdf') }, 'file_name_unusable'],
        [{ contentDisposition: encodeContentDisposition('...') }, 'file_name_unusable'],
        [{ contentDisposition: encodeContentDisposition('x'.repeat(201)) }, 'file_name_too_long'],
        [{ contentType: 'not a type' }, 'media_type_invalid'],
      ];
      for (const [headers, reason] of cases) {
        const storage = recordingStorage();
        const body = new PassThrough();
        const error = expectLeft(await run(connection, storage.service, { body, ...headers }));
        const projected = toPublicError(error);
        assert.equal(projected.code, 'invalid_input', reason);
        assert.equal((projected.details as { reason?: string }).reason, reason);
        assert.equal((projected.details as { field?: string }).field, undefined);
        assert.deepEqual(storage.events, [], `${reason}: storage was touched`);
        assert.equal(body.readableFlowing, null, `${reason}: the body was read`);
      }
      assert.equal(count(connection.db, 'SELECT count(*) AS c FROM files'), 0);
    }));

  test('each storage failure source maps to its public outcome, and no row is recorded', () =>
    withMigratedAsync('upload-storage-sources', async (connection) => {
      const expected = {
        body: ['invalid_input', 'The request body did not finish arriving.'],
        store: [
          'file_storage_unavailable',
          'The file could not be stored. Nothing was saved; try again.',
        ],
        aborted: [
          'file_storage_unavailable',
          'The file could not be stored. Nothing was saved; try again.',
        ],
      } as const;
      for (const source of ['body', 'store', 'aborted'] as const) {
        const storage = recordingStorage(
          new StorageFailure({ operation: 'put', source, detail: 'the double failed' }),
        );
        const error = expectLeft(await run(connection, storage.service, {}));
        const projected = toPublicError(error);
        assert.deepEqual([projected.code, projected.message], expected[source], source);
        if (source === 'body') {
          assert.deepEqual(projected.details, { reason: 'incomplete_body' });
        } else {
          assert.equal(projected.details, undefined);
          assert.equal(error._tag, 'FileStorageUnavailable');
        }
        // A failed put cleaned up after itself; the operation removes nothing.
        assert.ok(storage.events.every((event) => event.startsWith('put:')));
      }
      assert.equal(count(connection.db, 'SELECT count(*) AS c FROM files'), 0);
    }));

  test('a failed row insert removes the object it just stored and is an internal failure', () =>
    withMigratedAsync('upload-insert-fails', async (connection) => {
      connection.db.exec(
        `CREATE TRIGGER refuse_files BEFORE INSERT ON files BEGIN SELECT RAISE(ABORT, 'refused'); END`,
      );
      const storage = recordingStorage();
      const error = expectLeft(await run(connection, storage.service, {}));
      assert.equal(error._tag, 'InternalFailure');
      assert.equal(toPublicError(error).code, 'internal_error');
      const [put, remove] = storage.events;
      assert.equal(storage.events.length, 2);
      assert.equal(remove, put?.replace('put:', 'remove:'));
      assert.equal(count(connection.db, 'SELECT count(*) AS c FROM files'), 0);
    }));
});

describe('upload over HTTP', () => {
  test('a percent-encoded NUL in filename* is refused before any byte is stored', () =>
    withServer('upload-nul', async (server) => {
      const answer = await upload(server, 'unused', Buffer.from('payload'), {
        'content-disposition': "attachment; filename*=UTF-8''a%00b.pdf",
      });
      assert.equal(answer.status, 400);
      const error = envelope(answer.json);
      assert.equal(error.code, 'invalid_input');
      assert.equal(
        (answer.json as { error: { details: { reason: string } } }).error.details.reason,
        'file_name_unusable',
      );
      assert.equal(answer.headers.connection, 'close');
      assert.deepEqual(readdirSync(filesDirectoryFor(server.temp.file)), []);
    }));

  test('any media type is accepted, and an absent one defaults', () =>
    withServer('upload-media', async (server) => {
      const sent = await upload(server, 'scan.heic', Buffer.from('bytes'), {
        'content-type': 'image/heic',
      });
      assert.equal(sent.status, 201);
      assert.equal((sent.json as { upload: { mediaType: string } }).upload.mediaType, 'image/heic');
      const headers = { 'content-type': '' };
      const defaulted = await upload(server, 'blob', Buffer.from('bytes'), headers);
      assert.equal(defaulted.status, 201);
      assert.equal(
        (defaulted.json as { upload: { mediaType: string } }).upload.mediaType,
        'application/octet-stream',
      );
      assert.equal(readdirSync(filesDirectoryFor(server.temp.file)).length, 2);
    }));

  test('no message echoes the file name', () =>
    withServer('upload-no-echo', async (server) => {
      const name = `secret-${'é'.repeat(300)}.txt`;
      const answer = await upload(server, name, Buffer.from('x'));
      assert.equal(answer.status, 400);
      assert.ok(!answer.body.toString('utf8').includes('secret'));
      assert.ok(!JSON.stringify(server.logger.lines).includes('secret'));
    }));
});
