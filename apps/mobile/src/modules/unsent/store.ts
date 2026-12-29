/**
 * The outbox tables (`unsent`, `unsent_files`, `unsent_removals`) and an in-memory snapshot of them
 * for screens, the hand-over coordinator, and the runner to read synchronously.
 *
 * Every mutation runs inside one serialized SQLite transaction across whichever tables it touches,
 * so freezing a job, landing a create with its files, or discarding a draft can never leave tables
 * out of sync.
 */

import type { NodeType, ResourceKind } from '@raphael/contracts/nodes';

import { codedError } from '../../infrastructure/errors.ts';
import type {
  Migration,
  SqlConnection,
  SqlParam,
  SqlReader,
  SqlTransaction,
} from '../../infrastructure/sqlite';
import {
  isFileUnresolved,
  type FileOwner,
  type PendingFile,
  type PendingFileReason,
  type PendingFileStatus,
  type PendingRemoval,
  type ClashHolder,
} from './files.ts';
import type { CancelIntent, Destination, UnsentRow, UnsentStatus } from './row.ts';

export const DATABASE_NAME = 'raphael.db';

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    statements: [
      `CREATE TABLE unsent (
        id TEXT PRIMARY KEY NOT NULL,
        op TEXT NOT NULL CHECK (op IN ('create', 'edit')),
        node_type TEXT NOT NULL CHECK (node_type IN ('area', 'project', 'resource')),
        kind TEXT,
        node_id INTEGER,
        base_revision INTEGER,
        destination TEXT,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        slug TEXT NOT NULL,
        tags TEXT NOT NULL,
        body TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('draft', 'pending', 'refused', 'conflict')),
        error TEXT,
        version INTEGER NOT NULL,
        sent_version INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE UNIQUE INDEX unsent_edit_node ON unsent (node_id) WHERE op = 'edit'`,
    ],
  },
  {
    version: 2,
    statements: [
      `ALTER TABLE unsent ADD COLUMN request_id TEXT`,
      `ALTER TABLE unsent ADD COLUMN request_version INTEGER`,
      `ALTER TABLE unsent ADD COLUMN request_files TEXT`,
      `ALTER TABLE unsent ADD COLUMN request_sent INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE unsent ADD COLUMN closing INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE unsent ADD COLUMN job_id TEXT`,
      `ALTER TABLE unsent ADD COLUMN job_spec TEXT`,
      `ALTER TABLE unsent ADD COLUMN failed INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE unsent ADD COLUMN cancel TEXT`,
      `ALTER TABLE unsent ADD COLUMN base_slug TEXT`,
      `CREATE TABLE unsent_files (
        id TEXT PRIMARY KEY NOT NULL,
        draft_id TEXT,
        parent_id INTEGER,
        parent_type TEXT,
        staging_key TEXT NOT NULL,
        file_name TEXT NOT NULL,
        media_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        replaces INTEGER,
        upload_id INTEGER,
        status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'failed', 'refused')),
        reason TEXT CHECK (reason IN ('name_taken', 'missing_local', 'other')),
        error TEXT,
        request_id TEXT,
        request_sent INTEGER NOT NULL DEFAULT 0,
        closing INTEGER NOT NULL DEFAULT 0,
        job_id TEXT,
        job_spec TEXT,
        dropped INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        CHECK ((draft_id IS NULL) <> (parent_id IS NULL))
      )`,
      `CREATE INDEX unsent_files_draft ON unsent_files (draft_id)`,
      `CREATE INDEX unsent_files_parent ON unsent_files (parent_id)`,
      `CREATE TABLE unsent_removals (
        file_node_id INTEGER PRIMARY KEY NOT NULL,
        parent_id INTEGER NOT NULL,
        slug TEXT NOT NULL,
        error TEXT
      )`,
    ],
  },
  {
    version: 3,
    statements: [
      `ALTER TABLE unsent_files ADD COLUMN clash_id INTEGER`,
      `ALTER TABLE unsent_files ADD COLUMN clash_kind TEXT`,
    ],
  },
];

interface StoredRow {
  readonly id: string;
  readonly op: string;
  readonly node_type: string;
  readonly kind: string | null;
  readonly node_id: number | null;
  readonly base_revision: number | null;
  readonly destination: string | null;
  readonly title: string;
  readonly description: string;
  readonly slug: string;
  readonly tags: string;
  readonly body: string;
  readonly status: string;
  readonly error: string | null;
  readonly version: number;
  readonly sent_version: number;
  readonly updated_at: number;
  readonly request_id: string | null;
  readonly request_version: number | null;
  readonly request_files: string | null;
  readonly request_sent: number;
  readonly closing: number;
  readonly job_id: string | null;
  readonly job_spec: string | null;
  readonly failed: number;
  readonly cancel: string | null;
  readonly base_slug: string | null;
}

interface StoredFileRow {
  readonly id: string;
  readonly draft_id: string | null;
  readonly parent_id: number | null;
  readonly parent_type: string | null;
  readonly staging_key: string;
  readonly file_name: string;
  readonly media_type: string;
  readonly size_bytes: number;
  readonly replaces: number | null;
  readonly upload_id: number | null;
  readonly status: string;
  readonly reason: string | null;
  readonly error: string | null;
  readonly request_id: string | null;
  readonly request_sent: number;
  readonly closing: number;
  readonly job_id: string | null;
  readonly job_spec: string | null;
  readonly dropped: number;
  readonly created_at: number;
  readonly clash_id: number | null;
  readonly clash_kind: string | null;
}

interface StoredRemovalRow {
  readonly file_node_id: number;
  readonly parent_id: number;
  readonly slug: string;
  readonly error: string | null;
}

const isDestination = (value: unknown): value is Destination => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;

  return (
    candidate['root'] === true ||
    ((candidate['type'] === 'area' || candidate['type'] === 'project') &&
      typeof candidate['id'] === 'number')
  );
};

const isParentType = (value: string | null): value is 'note' | 'area' | 'project' =>
  value === 'note' || value === 'area' || value === 'project';

const isClashKind = (value: string | null): value is ClashHolder['kind'] =>
  value === 'file' || isParentType(value);

const isValidJsonObject = (raw: string | null): boolean => {
  if (raw === null) return true;
  try {
    const parsed: unknown = JSON.parse(raw);

    return typeof parsed === 'object' && parsed !== null;
  } catch {
    return false;
  }
};

const parseRequestFiles = (
  raw: string | null,
): { readonly ok: true; readonly value: readonly string[] | null } | { readonly ok: false } => {
  if (raw === null) return { ok: true, value: null };
  try {
    const parsed: unknown = JSON.parse(raw);

    if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
      return { ok: true, value: parsed as string[] };
    }

    return { ok: false };
  } catch {
    return { ok: false };
  }
};

interface DecodedRowResult {
  readonly row: UnsentRow;
  readonly repaired: boolean;
}

/** A row this build can use, or null. Unreadable frozen request fields are repaired to closing. */
const decodeRow = (stored: StoredRow): DecodedRowResult | null => {
  try {
    const tags: unknown = JSON.parse(stored.tags);
    const body: unknown = JSON.parse(stored.body);
    const destination: unknown =
      stored.destination === null ? null : JSON.parse(stored.destination);

    if (!Array.isArray(tags) || !tags.every((tag) => typeof tag === 'string')) return null;
    if (typeof body !== 'object' || body === null) return null;
    if (destination !== null && !isDestination(destination)) return null;
    if (stored.op === 'edit' && (stored.node_id === null || stored.base_revision === null)) {
      return null;
    }
    if (stored.cancel !== null && stored.cancel !== 'edit' && stored.cancel !== 'discard') {
      return null;
    }

    const parsedFiles = parseRequestFiles(stored.request_files);
    const jobSpecValid = isValidJsonObject(stored.job_spec);
    const corruptFrozen = !parsedFiles.ok || !jobSpecValid;

    return {
      repaired: corruptFrozen,
      row: {
        id: stored.id,
        op: stored.op as UnsentRow['op'],
        nodeType: stored.node_type as NodeType,
        kind: stored.kind as ResourceKind | null,
        nodeId: stored.node_id,
        baseRevision: stored.base_revision,
        destination,
        title: stored.title,
        description: stored.description,
        slug: stored.slug,
        tags: tags as string[],
        body,
        status: stored.status as UnsentStatus,
        error: stored.error,
        version: stored.version,
        sentVersion: stored.sent_version,
        updatedAt: stored.updated_at,
        requestId: stored.request_id,
        requestVersion: corruptFrozen ? null : stored.request_version,
        requestFiles: corruptFrozen ? null : parsedFiles.value,
        requestSent: corruptFrozen ? stored.request_id !== null : stored.request_sent === 1,
        closing: corruptFrozen ? stored.request_id !== null : stored.closing === 1,
        jobId: corruptFrozen ? null : stored.job_id,
        jobSpec: corruptFrozen ? null : stored.job_spec,
        failed: stored.failed === 1,
        cancel: stored.cancel as CancelIntent | null,
        baseSlug: stored.base_slug,
      },
    };
  } catch {
    return null;
  }
};

interface DecodedFileResult {
  readonly file: PendingFile;
  readonly repaired: boolean;
}

const decodeFile = (stored: StoredFileRow): DecodedFileResult | null => {
  let owner: FileOwner;

  if (stored.draft_id !== null && stored.parent_id === null) {
    owner = { draftId: stored.draft_id };
  } else if (
    stored.draft_id === null &&
    stored.parent_id !== null &&
    isParentType(stored.parent_type)
  ) {
    owner = { parent: { id: stored.parent_id, type: stored.parent_type } };
  } else {
    return null;
  }

  if (
    typeof stored.staging_key !== 'string' ||
    stored.staging_key.length === 0 ||
    typeof stored.file_name !== 'string' ||
    stored.file_name.length === 0 ||
    typeof stored.media_type !== 'string' ||
    typeof stored.size_bytes !== 'number' ||
    stored.size_bytes < 0
  ) {
    return null;
  }

  const jobSpecValid = isValidJsonObject(stored.job_spec);
  const corruptFrozen = !jobSpecValid;
  const jobId = corruptFrozen ? null : stored.job_id;
  const requestSent = corruptFrozen ? stored.request_id !== null : stored.request_sent === 1;
  const status = stored.status as PendingFileStatus;

  return {
    repaired: corruptFrozen,
    file: {
      id: stored.id,
      owner,
      stagingKey: stored.staging_key,
      fileName: stored.file_name,
      mediaType: stored.media_type,
      sizeBytes: stored.size_bytes,
      replaces: stored.replaces,
      uploadId: stored.upload_id,
      status,
      reason: stored.reason as PendingFileReason | null,
      error: stored.error,
      requestId: stored.request_id,
      requestSent,
      closing: corruptFrozen ? stored.request_id !== null : stored.closing === 1,
      jobId,
      jobSpec: corruptFrozen ? null : stored.job_spec,
      dropped: stored.dropped === 1,
      createdAt: stored.created_at,
      clashHolder:
        stored.clash_id !== null && isClashKind(stored.clash_kind)
          ? { id: stored.clash_id, kind: stored.clash_kind }
          : null,
      handedOff: jobId !== null,
      unresolved: isFileUnresolved(status, requestSent),
    },
  };
};

const decodeRemoval = (stored: StoredRemovalRow): PendingRemoval | null => {
  if (
    typeof stored.file_node_id !== 'number' ||
    typeof stored.parent_id !== 'number' ||
    typeof stored.slug !== 'string' ||
    stored.slug.length === 0
  ) {
    return null;
  }

  return {
    fileNodeId: stored.file_node_id,
    parentId: stored.parent_id,
    slug: stored.slug,
    error: stored.error,
  };
};

const ROW_COLUMNS = [
  'op',
  'node_type',
  'kind',
  'node_id',
  'base_revision',
  'destination',
  'title',
  'description',
  'slug',
  'tags',
  'body',
  'status',
  'error',
  'version',
  'sent_version',
  'updated_at',
  'request_id',
  'request_version',
  'request_files',
  'request_sent',
  'closing',
  'job_id',
  'job_spec',
  'failed',
  'cancel',
  'base_slug',
] as const;

const ROW_COLUMN_LIST = ROW_COLUMNS.join(', ');
const ROW_UPDATE_SET = ROW_COLUMNS.map((column) => `${column} = ?`).join(', ');
const ROW_PLACEHOLDERS = `?${', ?'.repeat(ROW_COLUMNS.length)}`;

const rowValuesOf = (row: UnsentRow): SqlParam[] => [
  row.op,
  row.nodeType,
  row.kind,
  row.nodeId,
  row.baseRevision,
  row.destination === null ? null : JSON.stringify(row.destination),
  row.title,
  row.description,
  row.slug,
  JSON.stringify(row.tags),
  JSON.stringify(row.body),
  row.status,
  row.error,
  row.version,
  row.sentVersion,
  row.updatedAt,
  row.requestId,
  row.requestVersion,
  row.requestFiles === null ? null : JSON.stringify(row.requestFiles),
  row.requestSent ? 1 : 0,
  row.closing ? 1 : 0,
  row.jobId,
  row.jobSpec,
  row.failed ? 1 : 0,
  row.cancel,
  row.baseSlug,
];

const FILE_COLUMNS = [
  'draft_id',
  'parent_id',
  'parent_type',
  'staging_key',
  'file_name',
  'media_type',
  'size_bytes',
  'replaces',
  'upload_id',
  'status',
  'reason',
  'error',
  'request_id',
  'request_sent',
  'closing',
  'job_id',
  'job_spec',
  'dropped',
  'created_at',
  'clash_id',
  'clash_kind',
] as const;

const FILE_COLUMN_LIST = FILE_COLUMNS.join(', ');
const FILE_UPDATE_SET = FILE_COLUMNS.map((column) => `${column} = ?`).join(', ');
const FILE_PLACEHOLDERS = `?${', ?'.repeat(FILE_COLUMNS.length)}`;

const fileValuesOf = (file: PendingFile): SqlParam[] => [
  'draftId' in file.owner ? file.owner.draftId : null,
  'parent' in file.owner ? file.owner.parent.id : null,
  'parent' in file.owner ? file.owner.parent.type : null,
  file.stagingKey,
  file.fileName,
  file.mediaType,
  file.sizeBytes,
  file.replaces,
  file.uploadId,
  file.status,
  file.reason,
  file.error,
  file.requestId,
  file.requestSent ? 1 : 0,
  file.closing ? 1 : 0,
  file.jobId,
  file.jobSpec,
  file.dropped ? 1 : 0,
  file.createdAt,
  file.clashHolder?.id ?? null,
  file.clashHolder?.kind ?? null,
];

export type Select = { readonly id: string } | { readonly nodeId: number };

/**
 * Given the row as it is now (if any), what it should become: a row to store, null to delete it, or
 * undefined to leave it alone.
 */
export type Change = (row: UnsentRow | undefined) => UnsentRow | null | undefined;

export interface StoreTx {
  getRow(select: Select): Promise<UnsentRow | undefined>;
  getRowByJobId(jobId: string): Promise<UnsentRow | undefined>;
  allRows(): Promise<readonly UnsentRow[]>;
  putRow(row: UnsentRow): Promise<void>;
  deleteRow(id: string): Promise<void>;

  getFile(id: string): Promise<PendingFile | undefined>;
  getFileByJobId(jobId: string): Promise<PendingFile | undefined>;
  allFiles(): Promise<readonly PendingFile[]>;
  filesByDraft(draftId: string): Promise<readonly PendingFile[]>;
  putFile(file: PendingFile): Promise<void>;
  deleteFile(id: string): Promise<void>;
  deleteFilesByDraft(draftId: string): Promise<readonly PendingFile[]>;
  reparentDraftFiles(draftId: string, nodeId: number): Promise<void>;

  allRemovals(): Promise<readonly PendingRemoval[]>;
  putRemoval(removal: PendingRemoval): Promise<void>;
  deleteRemoval(fileNodeId: number): Promise<void>;
}

export interface UnsentStore {
  /** Every row, oldest first. */
  rows(): readonly UnsentRow[];
  /** Every pending file, oldest first. */
  files(): readonly PendingFile[];
  /** Every pending attachment removal, ordered by file node ID. */
  removals(): readonly PendingRemoval[];
  subscribe(listener: () => void): () => void;
  /** Applies `change` to the selected row in one transaction, and returns what was stored. */
  change(select: Select, change: Change): Promise<UnsentRow | null | undefined>;
  /** Runs a multi-table operation in one SQLite transaction and refreshes the snapshot once committed. */
  transact<T>(body: (tx: StoreTx) => Promise<T>): Promise<T>;
  /** Clears all three tables in one SQLite transaction. */
  clear(): Promise<void>;
}

const readRowTx = async (tx: SqlReader, select: Select): Promise<UnsentRow | undefined> => {
  const stored =
    'id' in select
      ? await tx.get<StoredRow>('SELECT * FROM unsent WHERE id = ?', [select.id])
      : await tx.get<StoredRow>("SELECT * FROM unsent WHERE op = 'edit' AND node_id = ?", [
          select.nodeId,
        ]);

  return stored === undefined ? undefined : decodeRow(stored)?.row;
};

const readAllRowsTx = async (tx: SqlReader): Promise<readonly UnsentRow[]> => {
  const stored = await tx.all<StoredRow>('SELECT * FROM unsent ORDER BY rowid');
  const out: UnsentRow[] = [];

  for (const item of stored) {
    const decoded = decodeRow(item);

    if (decoded !== null) out.push(decoded.row);
  }

  return out;
};

const readAllFilesTx = async (tx: SqlReader): Promise<readonly PendingFile[]> => {
  const stored = await tx.all<StoredFileRow>('SELECT * FROM unsent_files ORDER BY rowid');
  const out: PendingFile[] = [];

  for (const item of stored) {
    const decoded = decodeFile(item);

    if (decoded !== null) out.push(decoded.file);
  }

  return out;
};

const readAllRemovalsTx = async (tx: SqlReader): Promise<readonly PendingRemoval[]> => {
  const stored = await tx.all<StoredRemovalRow>(
    'SELECT * FROM unsent_removals ORDER BY file_node_id',
  );
  const out: PendingRemoval[] = [];

  for (const item of stored) {
    const decoded = decodeRemoval(item);

    if (decoded !== null) out.push(decoded);
  }

  return out;
};

const makeTx = (tx: SqlTransaction): StoreTx => ({
  getRow: (select) => readRowTx(tx, select),

  getRowByJobId: async (jobId) => {
    const stored = await tx.get<StoredRow>('SELECT * FROM unsent WHERE job_id = ?', [jobId]);

    return stored === undefined ? undefined : decodeRow(stored)?.row;
  },

  allRows: () => readAllRowsTx(tx),

  putRow: async (row) => {
    const values = rowValuesOf(row);
    const check: StoredRow = {
      id: row.id,
      op: values[0] as string,
      node_type: values[1] as string,
      kind: values[2] as string | null,
      node_id: values[3] as number | null,
      base_revision: values[4] as number | null,
      destination: values[5] as string | null,
      title: values[6] as string,
      description: values[7] as string,
      slug: values[8] as string,
      tags: values[9] as string,
      body: values[10] as string,
      status: values[11] as string,
      error: values[12] as string | null,
      version: values[13] as number,
      sent_version: values[14] as number,
      updated_at: values[15] as number,
      request_id: values[16] as string | null,
      request_version: values[17] as number | null,
      request_files: values[18] as string | null,
      request_sent: values[19] as number,
      closing: values[20] as number,
      job_id: values[21] as string | null,
      job_spec: values[22] as string | null,
      failed: values[23] as number,
      cancel: values[24] as string | null,
      base_slug: values[25] as string | null,
    };

    if (decodeRow(check) === null) {
      throw codedError(
        'unsent: refusing to store a row it could not read back',
        'store_row_unreadable',
      );
    }

    const existing = await tx.get<{ readonly id: string }>('SELECT id FROM unsent WHERE id = ?', [
      row.id,
    ]);

    if (existing === undefined) {
      await tx.run(`INSERT INTO unsent (id, ${ROW_COLUMN_LIST}) VALUES (${ROW_PLACEHOLDERS})`, [
        row.id,
        ...values,
      ]);
    } else {
      await tx.run(`UPDATE unsent SET ${ROW_UPDATE_SET} WHERE id = ?`, [...values, row.id]);
    }
  },

  deleteRow: async (id) => {
    await tx.run('DELETE FROM unsent WHERE id = ?', [id]);
  },

  getFile: async (id) => {
    const stored = await tx.get<StoredFileRow>('SELECT * FROM unsent_files WHERE id = ?', [id]);

    return stored === undefined ? undefined : decodeFile(stored)?.file;
  },

  getFileByJobId: async (jobId) => {
    const stored = await tx.get<StoredFileRow>('SELECT * FROM unsent_files WHERE job_id = ?', [
      jobId,
    ]);

    return stored === undefined ? undefined : decodeFile(stored)?.file;
  },

  allFiles: () => readAllFilesTx(tx),

  filesByDraft: async (draftId) => {
    const stored = await tx.all<StoredFileRow>(
      'SELECT * FROM unsent_files WHERE draft_id = ? ORDER BY rowid',
      [draftId],
    );
    const out: PendingFile[] = [];

    for (const item of stored) {
      const decoded = decodeFile(item);

      if (decoded !== null) out.push(decoded.file);
    }

    return out;
  },

  putFile: async (file) => {
    const existing = await tx.get<{ readonly id: string }>(
      'SELECT id FROM unsent_files WHERE id = ?',
      [file.id],
    );

    if (existing === undefined) {
      await tx.run(
        `INSERT INTO unsent_files (id, ${FILE_COLUMN_LIST}) VALUES (${FILE_PLACEHOLDERS})`,
        [file.id, ...fileValuesOf(file)],
      );
    } else {
      await tx.run(`UPDATE unsent_files SET ${FILE_UPDATE_SET} WHERE id = ?`, [
        ...fileValuesOf(file),
        file.id,
      ]);
    }
  },

  deleteFile: async (id) => {
    await tx.run('DELETE FROM unsent_files WHERE id = ?', [id]);
  },

  deleteFilesByDraft: async (draftId) => {
    const stored = await tx.all<StoredFileRow>(
      'SELECT * FROM unsent_files WHERE draft_id = ? ORDER BY rowid',
      [draftId],
    );
    const removed: PendingFile[] = [];

    for (const item of stored) {
      const decoded = decodeFile(item);

      if (decoded !== null) removed.push(decoded.file);
    }
    await tx.run('DELETE FROM unsent_files WHERE draft_id = ?', [draftId]);

    return removed;
  },

  reparentDraftFiles: async (draftId, nodeId) => {
    await tx.run(
      `UPDATE unsent_files
       SET parent_id = ?, parent_type = 'note', draft_id = NULL, request_id = NULL, request_sent = 0, closing = 0
       WHERE draft_id = ?`,
      [nodeId, draftId],
    );
  },

  allRemovals: () => readAllRemovalsTx(tx),

  putRemoval: async (removal) => {
    await tx.run(
      `INSERT INTO unsent_removals (file_node_id, parent_id, slug, error)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(file_node_id) DO UPDATE SET parent_id = excluded.parent_id, slug = excluded.slug, error = excluded.error`,
      [removal.fileNodeId, removal.parentId, removal.slug, removal.error],
    );
  },

  deleteRemoval: async (fileNodeId) => {
    await tx.run('DELETE FROM unsent_removals WHERE file_node_id = ?', [fileNodeId]);
  },
});

/** Loads all three tables, repairing corrupt frozen requests and dropping unreadable rows alone. */
export const openUnsentStore = async (
  db: SqlConnection,
  log: (message: string) => void = () => {},
): Promise<UnsentStore> => {
  let rows: readonly UnsentRow[] = [];
  let files: readonly PendingFile[] = [];
  let removals: readonly PendingRemoval[] = [];
  const listeners = new Set<() => void>();

  const publish = (
    nextRows: readonly UnsentRow[],
    nextFiles: readonly PendingFile[],
    nextRemovals: readonly PendingRemoval[],
  ): void => {
    rows = nextRows;
    files = nextFiles;
    removals = nextRemovals;
    for (const listener of listeners) listener();
  };

  const storedRows = await db.all<StoredRow>('SELECT * FROM unsent ORDER BY rowid');
  const loadedRows: UnsentRow[] = [];

  for (const candidate of storedRows) {
    const decoded = decodeRow(candidate);

    if (decoded === null) {
      log(`unsent: deleting a row this build cannot read (${candidate.id})`);
      await db.run('DELETE FROM unsent_files WHERE draft_id = ?', [candidate.id]);
      await db.run('DELETE FROM unsent WHERE id = ?', [candidate.id]);
      continue;
    }
    if (decoded.repaired) {
      log(`unsent: closing corrupt frozen request on row (${candidate.id})`);
      await db.run(`UPDATE unsent SET ${ROW_UPDATE_SET} WHERE id = ?`, [
        ...rowValuesOf(decoded.row),
        decoded.row.id,
      ]);
    }
    loadedRows.push(decoded.row);
  }

  const storedFiles = await db.all<StoredFileRow>('SELECT * FROM unsent_files ORDER BY rowid');
  const loadedFiles: PendingFile[] = [];

  for (const candidate of storedFiles) {
    const decoded = decodeFile(candidate);

    if (decoded === null) {
      log(`unsent: deleting an unreadable file row (${candidate.id})`);
      await db.run('DELETE FROM unsent_files WHERE id = ?', [candidate.id]);
      continue;
    }
    if (decoded.repaired) {
      log(`unsent: closing corrupt frozen job on file row (${candidate.id})`);
      await db.run(`UPDATE unsent_files SET ${FILE_UPDATE_SET} WHERE id = ?`, [
        ...fileValuesOf(decoded.file),
        decoded.file.id,
      ]);
    }
    loadedFiles.push(decoded.file);
  }

  const storedRemovals = await db.all<StoredRemovalRow>(
    'SELECT * FROM unsent_removals ORDER BY file_node_id',
  );
  const loadedRemovals: PendingRemoval[] = [];

  for (const candidate of storedRemovals) {
    const decoded = decodeRemoval(candidate);

    if (decoded === null) {
      log(`unsent: deleting an unreadable removal row (${String(candidate.file_node_id)})`);
      await db.run('DELETE FROM unsent_removals WHERE file_node_id = ?', [candidate.file_node_id]);
      continue;
    }
    loadedRemovals.push(decoded);
  }

  rows = loadedRows;
  files = loadedFiles;
  removals = loadedRemovals;

  const transact = async <T>(body: (tx: StoreTx) => Promise<T>): Promise<T> => {
    const outcome = await db.transaction(async (sqlTx) => {
      const storeTx = makeTx(sqlTx);
      const value = await body(storeTx);
      const [nextRows, nextFiles, nextRemovals] = await Promise.all([
        readAllRowsTx(sqlTx),
        readAllFilesTx(sqlTx),
        readAllRemovalsTx(sqlTx),
      ]);

      return { value, nextRows, nextFiles, nextRemovals };
    });

    publish(outcome.nextRows, outcome.nextFiles, outcome.nextRemovals);

    return outcome.value;
  };

  return {
    rows: () => rows,
    files: () => files,
    removals: () => removals,

    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    change: async (select, change) => {
      let returned: UnsentRow | null | undefined;

      await transact(async (tx) => {
        const before = await tx.getRow(select);
        const after = change(before);

        if (after === undefined) {
          returned = before;

          return;
        }
        if (after === null) {
          if (before !== undefined) await tx.deleteRow(before.id);
          returned = null;

          return;
        }
        await tx.putRow(after);
        returned = after;
      });

      return returned;
    },

    transact,

    clear: async () => {
      await db.transaction(async (tx) => {
        await tx.run('DELETE FROM unsent');
        await tx.run('DELETE FROM unsent_files');
        await tx.run('DELETE FROM unsent_removals');
      });
      publish([], [], []);
    },
  };
};
