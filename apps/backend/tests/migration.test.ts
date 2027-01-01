import assert from 'node:assert/strict';
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { createEmptyDocument } from '@raphael/content';
import Database from 'better-sqlite3';
import { Context, Effect, Exit, Layer } from 'effect';

import { openDatabase } from '../src/infrastructure/database/connection.ts';
import { Db, layer as databaseLayer } from '../src/infrastructure/database/layer.ts';
import {
  ForeignDatabaseError,
  MigrationFailedError,
  MigrationHistoryError,
  migrateToLatest,
  migrationsFolder,
} from '../src/infrastructure/database/migrate.ts';
import {
  EMPTY_BODY,
  count,
  insertNode,
  many,
  one,
  openMigrated,
  rejects,
  tempDatabase,
  withMigrated,
} from './support.ts';

/**
 * The node ids the index matches for one term.
 *
 * The term is wrapped in double quotes so FTS5 reads it as a literal string rather than as query
 * syntax - these tests ask what the index holds, never what the query language does with it.
 */
const matching = (db: import('better-sqlite3').Database, term: string): number[] =>
  many<{ id: number }>(
    db,
    `SELECT rowid AS id FROM nodes_fts WHERE nodes_fts MATCH '"${term}"'`,
  ).map((row) => row.id);

describe('migration assets', () => {
  test('resolve relative to the package, not the working directory', () => {
    // A compiled, installed backend is started from an arbitrary directory. If this resolution used
    // process.cwd() the server would find its migrations only when launched from the repository.
    assert.ok(existsSync(join(migrationsFolder, 'meta', '_journal.json')));
    assert.ok(migrationsFolder.endsWith(join('apps', 'backend', 'drizzle')));
  });

  test('every journal entry is applied, and nothing else', () => {
    const journal = JSON.parse(
      readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: { tag: string; when: number }[] };
    assert.deepEqual(
      journal.entries.map((entry) => entry.tag),
      [
        '0000_init',
        '0001_triggers_and_seed',
        '0002_files',
        '0003_mutation_requests',
        '0004_file_previews',
        '0005_inbox',
      ],
    );
    withMigrated('applied', ({ db }) => {
      const applied = many<{ created_at: number }>(
        db,
        'SELECT created_at FROM __drizzle_migrations ORDER BY created_at',
      );
      assert.deepEqual(
        applied.map((row) => Number(row.created_at)),
        journal.entries.map((entry) => entry.when),
      );
    });
  });
});

describe('initialization', () => {
  test('a blank database reaches the bundled version with three root areas including Inbox', () => {
    withMigrated('init', ({ db }) => {
      const roots = db
        .prepare(
          'SELECT type, kind, slug, title, system_role, revision, body, body_text FROM nodes ORDER BY id',
        )
        .all();
      const root = { type: 'area', kind: null, revision: 1, body: EMPTY_BODY, body_text: '' };
      assert.deepEqual(roots, [
        { ...root, slug: 'work', title: 'Work', system_role: null },
        { ...root, slug: 'personal', title: 'Personal', system_role: null },
        { ...root, slug: 'inbox', title: 'Inbox', system_role: 'inbox' },
      ]);
      db.exec(`INSERT INTO nodes_fts(nodes_fts) VALUES ('integrity-check')`);
    });
  });

  test('the seeded body still equals the content package canonical empty document', () => {
    // The migration embeds this literal deliberately, so it cannot drift with a TypeScript helper.
    // When this assertion eventually fails, the answer is a new forward migration that rewrites stored
    // bodies and a comparison updated to the fully migrated result - never an edit to the applied file.
    withMigrated('drift', ({ db }) => {
      const stored = one<{ body: string }>(
        db,
        'SELECT body FROM nodes WHERE slug = ?',
        'work',
      ).body;
      assert.deepEqual(JSON.parse(stored), createEmptyDocument());
    });
  });

  test('seed rows carry sampled instants taken during migration', () => {
    const before = Date.now();
    withMigrated('clock', ({ db }) => {
      const initial = many<{ created_at: number; updated_at: number }>(
        db,
        `SELECT DISTINCT created_at, updated_at FROM nodes WHERE slug IN ('work', 'personal')`,
      );
      assert.equal(initial.length, 1, 'initial seed rows must carry the same timestamp');
      const rows = many<{ created_at: number; updated_at: number }>(
        db,
        'SELECT created_at, updated_at FROM nodes',
      );
      for (const row of rows) {
        assert.equal(row.created_at, row.updated_at);
        assert.ok(row.created_at >= before, 'timestamp must come from migration execution');
        assert.ok(row.created_at <= Date.now());
      }
    });
  });

  test('seed ids are not fixed and are never depended upon', () => {
    withMigrated('ids', ({ db }) => {
      const ids = many<{ id: number }>(db, 'SELECT id FROM nodes ORDER BY id').map((r) => r.id);
      for (const id of ids) assert.ok(Number.isSafeInteger(id) && id > 0);
    });
  });

  test('FTS5 is compiled into the SQLite build this backend runs on', () => {
    // The migration is the real guard: `CREATE VIRTUAL TABLE ... USING fts5` fails without FTS5, and
    // the transactional migrator rolls the database back, so a backend that cannot index fails to
    // start. This assertion adds nothing to that guarantee - it buys a failure that names the cause
    // at `pnpm check` time instead of a raw SQL error at first start.
    withMigrated('fts5', ({ db }) => {
      assert.equal(
        one<{ used: number }>(db, `SELECT sqlite_compileoption_used('ENABLE_FTS5') AS used`).used,
        1,
      );
    });
  });

  test('the seeded root areas are indexed by the insert trigger', () => {
    withMigrated('fts-rebuild', ({ db }) => {
      const work = one<{ id: number }>(db, `SELECT id FROM nodes WHERE slug = 'work'`).id;
      assert.deepEqual(matching(db, 'work'), [work]);
    });
  });

  test('rebuild is idempotent and leaves a sound index', () => {
    // `rebuild` is the documented recovery from a corrupt external-content index, so running it on an
    // index that is already correct must be safe, and `integrity-check` is how an operator confirms
    // it worked. It raises rather than returning a row when the index disagrees with `nodes`.
    withMigrated('fts-repair', ({ db }) => {
      db.exec(`INSERT INTO nodes_fts(nodes_fts) VALUES ('rebuild')`);
      db.exec(`INSERT INTO nodes_fts(nodes_fts) VALUES ('integrity-check')`);
      const work = one<{ id: number }>(db, `SELECT id FROM nodes WHERE slug = 'work'`).id;
      assert.deepEqual(matching(db, 'work'), [work]);
    });
  });

  test('the triggers keep the index sound across a row lifecycle', () => {
    // No operation deletes a node today, so the delete trigger ships unreachable from the application
    // - and it is the one whose failure mode is SQLITE_CORRUPT_VTAB, because an external-content table
    // trusts that a 'delete' names content it currently holds. This walks the whole lifecycle against
    // raw SQL and asks the index whether it is still sound.
    withMigrated('fts-lifecycle', ({ db }) => {
      const work = one<{ id: number }>(db, `SELECT id FROM nodes WHERE slug = 'work'`).id;
      insertNode(db, {
        type: 'project',
        parentId: work,
        parentType: 'area',
        slug: 'indexed',
        title: 'Indexed project',
      });
      const id = one<{ id: number }>(db, `SELECT id FROM nodes WHERE slug = 'indexed'`).id;

      assert.deepEqual(matching(db, 'indexed'), [id], 'the insert trigger indexed the new row');

      db.prepare('UPDATE nodes SET body_text = ? WHERE id = ?').run('quarterly planning', id);
      assert.deepEqual(matching(db, 'quarterly'), [id], 'a later projection becomes searchable');

      db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Renamed project', id);
      assert.deepEqual(matching(db, 'indexed'), [], 'the old title is gone from the index');
      assert.deepEqual(matching(db, 'renamed'), [id], 'and the new one is in it');
      assert.deepEqual(
        matching(db, 'quarterly'),
        [id],
        'a column the update did not touch is unharmed',
      );

      db.prepare('DELETE FROM nodes WHERE id = ?').run(id);
      assert.deepEqual(matching(db, 'renamed'), [], 'the delete trigger un-indexed the row');

      db.exec(`INSERT INTO nodes_fts(nodes_fts) VALUES ('integrity-check')`);
    });
  });

  test('reopening and re-migrating does not duplicate the seed', () => {
    const temp = tempDatabase('reopen');
    try {
      const first = openMigrated(temp.file);
      insertNode(first.db, { type: 'project', parentId: 1, parentType: 'area', slug: 'kept' });
      first.close();

      const second = openMigrated(temp.file);
      try {
        assert.equal(
          count(second.db, `SELECT count(*) AS c FROM nodes WHERE parent_id IS NULL`),
          3,
        );
        assert.equal(count(second.db, `SELECT count(*) AS c FROM nodes WHERE slug = 'kept'`), 1);
        assert.equal(count(second.db, 'SELECT count(*) AS c FROM __drizzle_migrations'), 6);
      } finally {
        second.close();
      }
    } finally {
      temp.cleanup();
    }
  });
});

describe('migration history guard', () => {
  const refused = (run: () => void): MigrationHistoryError => {
    try {
      run();
    } catch (error) {
      assert.ok(error instanceof MigrationHistoryError, `expected a refusal, got ${String(error)}`);
      return error;
    }
    throw new Error('expected the database to be refused');
  };

  test('a database migrated by a newer build is refused with a clear message', () => {
    withMigrated('newer', ({ db }) => {
      db.prepare(`INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)`).run(
        'f'.repeat(64),
        9_999_999_999_999,
      );
      const error = refused(() => migrateToLatest(db));
      assert.match(error.message, /9999999999999/);
      assert.match(error.message, /newer or different Raphael build/);
      assert.match(error.message, /Upgrade the backend, or point the database path at a new file/);
    });
  });

  test('a history this build does not know is refused, and nothing is written', () => {
    const temp = tempDatabase('foreign-history');
    const connection = openDatabase({ databasePath: temp.file });
    try {
      connection.db.exec(
        `CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric)`,
      );
      connection.db
        .prepare(`INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)`)
        .run('b'.repeat(64), 1_600_000_000_000);
      refused(() => migrateToLatest(connection.db));
      assert.equal(
        count(connection.db, `SELECT count(*) AS c FROM sqlite_master WHERE name = 'nodes'`),
        0,
      );
    } finally {
      connection.close();
      temp.cleanup();
    }
  });

  test('an older database from this build line is brought up to date', () => {
    const temp = tempDatabase('pending');
    const connection = openDatabase({ databasePath: temp.file });
    try {
      const first = join(temp.dir, 'drizzle');
      cpSync(migrationsFolder, first, { recursive: true });
      const journalPath = join(first, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
      journal.entries = journal.entries.slice(0, 1);
      writeFileSync(journalPath, JSON.stringify(journal));

      migrateToLatest(connection.db, first);
      assert.equal(count(connection.db, 'SELECT count(*) AS c FROM nodes'), 0);
      migrateToLatest(connection.db);
      assert.equal(count(connection.db, 'SELECT count(*) AS c FROM nodes'), 3);
    } finally {
      connection.close();
      temp.cleanup();
    }
  });
});

describe("another application's database", () => {
  test('is refused before anything is written, and left byte for byte as it was', () => {
    const temp = tempDatabase('foreign');
    try {
      const other = new Database(temp.file);
      other.exec(
        'CREATE TABLE invoices (id INTEGER, amount INTEGER); INSERT INTO invoices VALUES (1, 100);',
      );
      other.close();
      const before = readFileSync(temp.file);
      assert.throws(
        () => openDatabase({ databasePath: temp.file }),
        (error) =>
          error instanceof ForeignDatabaseError && /not a Raphael database/u.test(error.message),
      );
      assert.deepEqual(readFileSync(temp.file), before);
      assert.deepEqual(
        readdirSync(temp.dir),
        ['raphael.db'],
        'no journal, WAL or shared-memory file',
      );
    } finally {
      temp.cleanup();
    }
  });

  test('an empty file is still opened and migrated', () => {
    const temp = tempDatabase('empty-file');
    try {
      writeFileSync(temp.file, '');
      const connection = openMigrated(temp.file);
      try {
        assert.equal(count(connection.db, 'SELECT count(*) AS c FROM nodes'), 3);
      } finally {
        connection.close();
      }
    } finally {
      temp.cleanup();
    }
  });
});

describe('migration failure', () => {
  test('a broken later migration leaves the database exactly as it was', () => {
    const temp = tempDatabase('rollback');
    const connection = openMigrated(temp.file);
    try {
      insertNode(connection.db, { type: 'project', parentId: 1, parentType: 'area', slug: 'live' });

      const broken = join(temp.dir, 'drizzle');
      cpSync(migrationsFolder, broken, { recursive: true });
      const journalPath = join(broken, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
      journal.entries.push({
        idx: 6,
        version: '6',
        when: Date.now(),
        tag: '0006_broken',
        breakpoints: true,
      });
      writeFileSync(journalPath, JSON.stringify(journal));
      writeFileSync(
        join(broken, '0006_broken.sql'),
        'ALTER TABLE nodes ADD COLUMN experiment TEXT;\n--> statement-breakpoint\nTHIS IS NOT VALID SQL;',
      );

      rejects(() => migrateToLatest(connection.db, broken), /syntax error|not valid SQL|near/i);

      const columns = many<{ name: string }>(connection.db, 'PRAGMA table_xinfo(nodes)').map(
        (c) => c.name,
      );
      assert.ok(!columns.includes('experiment'), 'partial DDL must not survive');
      assert.equal(count(connection.db, `SELECT count(*) AS c FROM nodes WHERE slug = 'live'`), 1);
      assert.equal(count(connection.db, 'SELECT count(*) AS c FROM __drizzle_migrations'), 6);
    } finally {
      connection.close();
      temp.cleanup();
    }
  });
});

/** A migrations folder holding only the first `count` journal entries. */
const truncatedMigrations = (dir: string, entries: number): string => {
  const folder = join(dir, `drizzle-${entries}`);
  cpSync(migrationsFolder, folder, { recursive: true });
  const journalPath = join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
  journal.entries = journal.entries.slice(0, entries);
  writeFileSync(journalPath, JSON.stringify(journal));
  return folder;
};

interface Populated {
  readonly project: number;
  readonly note: number;
  /** The highest id ever handed out, including one since deleted. */
  readonly highest: number;
}

/**
 * A database at `0001`, holding a project, a note with an archive cause, a favorite, and a deleted
 * row with a higher id than any surviving one, so `AUTOINCREMENT`'s counter is above the largest id.
 */
const populateAt0001 = (
  file: string,
  dir: string,
  seed?: (db: Database.Database) => void,
): Populated => {
  const connection = openDatabase({ databasePath: file });
  try {
    const db = connection.db;
    migrateToLatest(db, truncatedMigrations(dir, 2));
    const work = one<{ id: number }>(db, `SELECT id FROM nodes WHERE slug = 'work'`).id;
    insertNode(db, { type: 'project', parentId: work, parentType: 'area', slug: 'apollo' });
    const project = one<{ id: number }>(db, `SELECT id FROM nodes WHERE slug = 'apollo'`).id;
    insertNode(db, {
      type: 'resource',
      parentId: project,
      parentType: 'project',
      slug: 'launch-plan',
      title: 'Launch plan',
      bodyText: 'countdown checklist',
    });
    const note = one<{ id: number }>(db, `SELECT id FROM nodes WHERE slug = 'launch-plan'`).id;
    db.prepare(
      `INSERT INTO archive_causes (node_id, owner, reason, created_at) VALUES (?, 'user', 'direct', 1)`,
    ).run(note);
    db.prepare('INSERT INTO favorites (node_id) VALUES (?)').run(project);
    insertNode(db, { id: 500, type: 'area', parentId: work, parentType: 'area', slug: 'gone' });
    db.prepare('DELETE FROM nodes WHERE id = 500').run();
    seed?.(db);
    return { project, note, highest: 500 };
  } finally {
    connection.close();
  }
};

/** Opens the file through the real layer with the shipped migrations, and runs `body` against it. */
const throughLayer = <T>(file: string, body: (db: Database.Database) => T): Exit.Exit<T, Error> =>
  Effect.runSyncExit(
    Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(databaseLayer({ databasePath: file }));
        return body(Context.get(context, Db).db);
      }),
    ),
  );

describe('the 0002 upgrade of a populated database', () => {
  test('rebuilds nodes with every reference, index, trigger and search entry intact', () => {
    const temp = tempDatabase('upgrade');
    try {
      const populated = populateAt0001(temp.file, temp.dir);
      const exit = throughLayer(temp.file, (db) => {
        assert.equal(one<{ foreign_keys: number }>(db, 'PRAGMA foreign_keys').foreign_keys, 1);
        assert.deepEqual(many(db, 'PRAGMA foreign_key_check'), []);
        db.exec(`INSERT INTO nodes_fts(nodes_fts, rank) VALUES ('integrity-check', 1)`);
        assert.deepEqual(matching(db, 'countdown'), [populated.note]);
        const objects = many<{ name: string }>(
          db,
          `SELECT name FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = 'nodes' ORDER BY name`,
        ).map((row) => row.name);
        assert.deepEqual(objects, [
          'nodes_fts_after_delete',
          'nodes_fts_after_insert',
          'nodes_fts_after_update',
          'nodes_id_type',
          'nodes_identity_immutable',
          'nodes_root_slug',
          'nodes_sibling_slug',
          'nodes_system_node_protected',
          'nodes_system_role',
          'nodes_system_role_immutable',
        ]);
        assert.equal(count(db, 'SELECT count(*) AS c FROM __drizzle_migrations'), 6);
        assert.equal(
          count(db, 'SELECT count(*) AS c FROM archive_causes WHERE node_id = ?', populated.note),
          1,
        );
        assert.equal(
          count(db, 'SELECT count(*) AS c FROM favorites WHERE node_id = ?', populated.project),
          1,
        );
        assert.equal(count(db, 'SELECT count(*) AS c FROM files'), 0);

        // The widened checks are live: a file may now sit inside the note.
        insertNode(db, {
          type: 'resource',
          kind: 'file',
          parentId: populated.note,
          parentType: 'resource',
          slug: 'spec.pdf',
        });
        const next = one<{ id: number }>(db, `SELECT id FROM nodes WHERE slug = 'spec.pdf'`).id;
        assert.ok(
          next > populated.highest,
          `id ${next} reuses one at or below ${populated.highest}`,
        );
        // The triggers were recreated: the identity rule holds and new rows are indexed.
        rejects(
          () => db.prepare('UPDATE nodes SET type = ? WHERE id = ?').run('area', next),
          /immutable/,
        );
        db.exec(`INSERT INTO nodes_fts(nodes_fts, rank) VALUES ('integrity-check', 1)`);
      });
      assert.ok(Exit.isSuccess(exit), String(Exit.isFailure(exit) && exit.cause));

      // A second open applies nothing.
      const again = throughLayer(temp.file, (db) =>
        count(db, 'SELECT count(*) AS c FROM __drizzle_migrations'),
      );
      assert.deepEqual(again, Exit.succeed(6));
    } finally {
      temp.cleanup();
    }
  });

  const refusedUpgrade = (tag: string, seed: (db: Database.Database) => void) => {
    const temp = tempDatabase(tag);
    try {
      populateAt0001(temp.file, temp.dir, seed);
      const connection = openDatabase({ databasePath: temp.file });
      try {
        const db = connection.db;
        assert.throws(
          () => migrateToLatest(db),
          (error) => error instanceof MigrationFailedError,
        );
        // Enforcement is restored, and the rebuild and its history row rolled back.
        assert.equal(one<{ foreign_keys: number }>(db, 'PRAGMA foreign_keys').foreign_keys, 1);
        assert.equal(count(db, 'SELECT count(*) AS c FROM __drizzle_migrations'), 2);
        assert.equal(count(db, `SELECT count(*) AS c FROM sqlite_master WHERE name = 'files'`), 0);
        assert.doesNotMatch(
          one<{ sql: string }>(db, `SELECT sql FROM sqlite_master WHERE name = 'nodes'`).sql,
          /'file'/u,
        );
        assert.equal(
          count(db, `SELECT count(*) AS c FROM sqlite_master WHERE type = 'trigger'`),
          4,
        );
      } finally {
        connection.close();
      }
      // Through the layer, the same refusal is a migration failure.
      const exit = throughLayer(temp.file, () => undefined);
      assert.ok(
        Exit.isFailure(exit) &&
          exit.cause._tag === 'Fail' &&
          exit.cause.error instanceof MigrationFailedError,
      );
    } finally {
      temp.cleanup();
    }
  };

  test('a broken reference fails the upgrade and leaves the database as it was', () => {
    refusedUpgrade('upgrade-fk', (db) => {
      db.pragma('foreign_keys = OFF');
      db.prepare(
        `INSERT INTO archive_causes (node_id, owner, reason, created_at) VALUES (9999, 'user', 'direct', 1)`,
      ).run();
      db.pragma('foreign_keys = ON');
    });
  });

  test('a stale search index fails the upgrade and leaves the database as it was', () => {
    refusedUpgrade('upgrade-fts', (db) => {
      // An index entry for content `nodes` does not hold: what a hand-issued write leaves behind.
      db.prepare(
        `INSERT INTO nodes_fts(rowid, title, description, body_text) VALUES (9999, 'ghost', '', '')`,
      ).run();
    });
  });
});
