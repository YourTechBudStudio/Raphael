import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { deriveSlug } from '@raphael/contracts/nodes';
import { Clock, Effect, Either } from 'effect';

import {
  openDatabase,
  type DatabaseConnection,
} from '../src/infrastructure/database/connection.ts';
import { Db } from '../src/infrastructure/database/layer.ts';
import { migrateToLatest } from '../src/infrastructure/database/migrate.ts';
import { recordUpload } from '../src/modules/nodes/file-store.ts';
import { createNode } from '../src/modules/nodes/index.ts';
import { orm as nodeOrm } from '../src/modules/nodes/store.ts';

/** The canonical empty body, as the seed migration writes it. */
export const EMPTY_BODY = '{"type":"doc","content":[{"type":"paragraph"}]}';

export type TempDatabase = {
  readonly dir: string;
  readonly file: string;
  readonly cleanup: () => void;
};

/** A real on-disk database in a throwaway directory. Nothing here uses an in-memory database: the
 * behavior under test - file modes, WAL sidecars, exclusive ownership - does not exist in memory. */
export const tempDatabase = (tag: string): TempDatabase => {
  const dir = mkdtempSync(join(tmpdir(), `raphael-${tag}-`));
  return {
    dir,
    file: join(dir, 'raphael.db'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
};

/** Open, take ownership, and migrate. Returns the connection so tests can release it explicitly. */
export const openMigrated = (file: string): DatabaseConnection => {
  const connection = openDatabase({ databasePath: file });
  try {
    migrateToLatest(connection.db);
  } catch (error) {
    connection.close();
    throw error;
  }
  return connection;
};

/** Run a body against a fresh migrated database, always releasing ownership and removing the files. */
export const withMigrated = <T>(tag: string, body: (connection: DatabaseConnection) => T): T => {
  const temp = tempDatabase(tag);
  let connection: DatabaseConnection | undefined;
  try {
    connection = openMigrated(temp.file);
    return body(connection);
  } finally {
    connection?.close();
    temp.cleanup();
  }
};

/**
 * The same, for a body that awaits.
 *
 * A separate helper rather than making `withMigrated` generic over sync and async: its `finally`
 * releases the connection as soon as the body *returns*, so handing it an async body closes the
 * database out from under work that has not finished. That failure arrives as "the database
 * connection is not open" from whichever statement happened to be next, which points at everything
 * except the cause.
 */
export const withMigratedAsync = async <T>(
  tag: string,
  body: (connection: DatabaseConnection) => Promise<T>,
): Promise<T> => {
  const temp = tempDatabase(tag);
  let connection: DatabaseConnection | undefined;
  try {
    connection = openMigrated(temp.file);
    return await body(connection);
  } finally {
    connection?.close();
    temp.cleanup();
  }
};

/**
 * Typed query helpers. better-sqlite3 returns `unknown` rows, and the shape a test expects is part of
 * what the test asserts, so each call names it once here instead of casting inline.
 */
export const one = <T>(
  db: import('better-sqlite3').Database,
  sql: string,
  ...params: unknown[]
): T => db.prepare(sql).get(...params) as T;

export const many = <T>(
  db: import('better-sqlite3').Database,
  sql: string,
  ...params: unknown[]
): T[] => db.prepare(sql).all(...params) as T[];

export const count = (
  db: import('better-sqlite3').Database,
  sql: string,
  ...params: unknown[]
): number => one<{ c: number }>(db, sql, ...params).c;

/** Assert that a statement is rejected, and that it is rejected for the expected reason. */
export const rejects = (run: () => unknown, pattern: RegExp): string => {
  try {
    run();
  } catch (error) {
    const message = (error as Error).message;
    if (!pattern.test(message)) {
      throw new Error(
        `rejected, but not for the expected reason.\n  expected: ${pattern}\n  actual:   ${message}`,
        {
          cause: error,
        },
      );
    }
    return message;
  }
  throw new Error(`expected rejection matching ${pattern}, but the statement was accepted.`);
};

/** Insert a node directly, bypassing core validation. Test setup only. */
export const insertNode = (
  db: import('better-sqlite3').Database,
  values: {
    type: string;
    /**
     * Defaulted from the type, because storage now requires the two to agree: a resource must carry a
     * kind and a container must not. A fixture that had to spell it out every time would be a fixture
     * most callers got wrong, and the constraint would read as a test bug rather than as the rule.
     * Pass it explicitly only to build a row that is deliberately wrong.
     */
    kind?: string | null;
    parentId?: number | null;
    parentType?: string | null;
    slug: string;
    title?: string;
    body?: string;
    bodyText?: string;
    id?: number;
    revision?: number;
    /**
     * The raw stored integer. Left to the column default, because a row that predates any selection is
     * what almost every fixture wants; pass `1` on a project to build a selected one, or on anything
     * else to build a row the constraint must refuse.
     */
    active?: number;
    createdAt?: number;
    updatedAt?: number;
  },
): void => {
  const columns = [
    'type',
    'kind',
    'parent_id',
    'parent_type',
    'slug',
    'title',
    'body',
    'body_text',
    'revision',
    'active',
    'created_at',
    'updated_at',
  ];
  const params: unknown[] = [
    values.type,
    values.kind === undefined ? (values.type === 'resource' ? 'note' : null) : values.kind,
    values.parentId ?? null,
    values.parentType ?? null,
    values.slug,
    values.title ?? 'Title',
    values.body ?? EMPTY_BODY,
    values.bodyText ?? '',
    values.revision ?? 1,
    values.active ?? 0,
    values.createdAt ?? 1_700_000_000_000,
    values.updatedAt ?? 1_700_000_000_000,
  ];
  if (values.id !== undefined) {
    columns.unshift('id');
    params.unshift(values.id);
  }
  db.prepare(
    `INSERT INTO nodes (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
  ).run(...params);
};

/**
 * A clock the test controls.
 *
 * `next` is called for every sample, so a test can use a sample as a deliberate seam - which is how the
 * request-detachment tests reach the instant between preparation and storage.
 */
export const controlledClock = (next: () => number): Clock.Clock => ({
  [Clock.ClockTypeId]: Clock.ClockTypeId,
  currentTimeMillis: Effect.sync(next),
  currentTimeNanos: Effect.sync(() => BigInt(next()) * 1_000_000n),
  unsafeCurrentTimeMillis: next,
  unsafeCurrentTimeNanos: () => BigInt(next()) * 1_000_000n,
  sleep: () => Effect.void,
});

/** A clock frozen at one instant. */
export const clockAt = (millis: number): Clock.Clock => controlledClock(() => millis);

/**
 * Runs a node operation against a real connection, returning the failure rather than throwing it.
 *
 * Operations declare only `Db`, so the clock comes from Effect's default services and a test replaces it
 * with `withClock` rather than building a layer. Nothing here is asynchronous: the operations are
 * synchronous all the way down, and `runSync` is what proves it.
 */
export const runNodes = <A, E>(
  connection: DatabaseConnection,
  effect: Effect.Effect<A, E, Db>,
  clock: Clock.Clock = clockAt(1_700_000_000_000),
): Either.Either<A, E> =>
  Effect.runSync(
    Effect.either(
      Effect.provideService(Effect.withClock(effect, clock), Db, {
        db: connection.db,
        databasePath: connection.databasePath,
      }),
    ),
  );

/** The successful value, or a failed assertion naming the error that arrived instead. */
export const expectRight = <A, E>(result: Either.Either<A, E>): A => {
  if (Either.isLeft(result)) {
    throw new Error(`expected success, got ${JSON.stringify(publicOrTag(result.left))}`);
  }
  return result.right;
};

/** The failure, or a failed assertion saying the operation unexpectedly succeeded. */
export const expectLeft = <A, E>(result: Either.Either<A, E>): E => {
  if (Either.isRight(result)) {
    throw new Error('expected a failure, but the operation succeeded');
  }
  return result.left;
};

const publicOrTag = (error: unknown): unknown => {
  const tag = (error as { _tag?: unknown })._tag;
  return typeof tag === 'string' ? { _tag: tag, ...(error as object) } : error;
};

/** A tagged failure's own fields, without its tag. */
export const fieldsOf = (error: object): Record<string, unknown> => {
  const { _tag: _ignored, ...fields } = { ...error } as Record<string, unknown>;
  return fields;
};

/** A creation request as a first-party client sends it: a missing slug is derived from the title. */
export const withDerivedSlug = (request: unknown): unknown => {
  if (typeof request !== 'object' || request === null || 'slug' in request) return request;
  const title = (request as { title?: unknown }).title;
  if (typeof title !== 'string') return request;
  return { ...request, slug: Either.getOrElse(deriveSlug(title), () => 'unnamed') };
};

/**
 * Records an unlinked upload through `file-store.ts`, as the upload operation does, and returns its
 * upload ID, with no bytes stored. Tests that are not about transfer make uploads to attach this way.
 *
 * `skip` first records and claims nothing for that many filler rows, so a test can make the upload IDs
 * it uses differ from every node ID: a descriptor that bound to the wrong row could not then pass.
 */
export const seedUpload = (
  db: import('better-sqlite3').Database,
  values: {
    fileName: string;
    mediaType?: string;
    sizeBytes?: number;
    createdAt?: number;
  },
  skip = 0,
): number => {
  const handle = nodeOrm(db);
  for (let filler = 0; filler < skip; filler += 1) {
    recordUpload(handle, {
      storageKey: randomBytes(16).toString('hex'),
      fileName: 'filler.bin',
      mediaType: 'application/octet-stream',
      sizeBytes: 0,
      createdAt: 1_700_000_000_000,
    });
  }
  return recordUpload(handle, {
    storageKey: randomBytes(16).toString('hex'),
    fileName: values.fileName,
    mediaType: values.mediaType ?? 'application/octet-stream',
    sizeBytes: values.sizeBytes ?? 0,
    createdAt: values.createdAt ?? 1_700_000_000_000,
  });
};

/** Uploads whose IDs start well above any node ID a test makes, so the two never coincide. */
export const seedUploads = (
  db: import('better-sqlite3').Database,
  ...names: readonly string[]
): number[] => {
  const highestNode = one<{ id: number | null }>(db, 'SELECT max(id) AS id FROM nodes').id ?? 0;
  const highestUpload = one<{ id: number | null }>(db, 'SELECT max(id) AS id FROM files').id ?? 0;
  const skip = Math.max(0, highestNode + 1000 - highestUpload);
  return names.map((fileName, index) => seedUpload(db, { fileName }, index === 0 ? skip : 0));
};

/** A note under `parent`, holding one file per name, created through the real operation. */
export const makeNote = (
  connection: DatabaseConnection,
  parent: object,
  title: string,
  fileNames: readonly string[] = [],
  extra: Record<string, unknown> = {},
) =>
  expectRight(
    runNodes(
      connection,
      createNode(
        withDerivedSlug({
          type: 'resource',
          kind: 'note',
          parent,
          title,
          attach: seedUploads(connection.db, ...fileNames),
          ...extra,
        }),
      ),
    ),
  ).entity;

/** A file under `parent`, from a fresh upload of `fileName`, created through the real operation. */
export const makeFile = (connection: DatabaseConnection, parent: object, fileName: string) =>
  expectRight(
    runNodes(
      connection,
      createNode({
        type: 'resource',
        kind: 'file',
        parent,
        upload: seedUploads(connection.db, fileName)[0],
      }),
    ),
  ).entity;
