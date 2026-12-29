/**
 * Ported WT-05 hand-over test harness (without Undo), wired to the real `@raphael/backend` HTTP
 * server and the real `modules/unsent/` store, hand-over, and runner.
 *
 * Uses a fake `BackgroundTransferPort` backed by its own SQLite journal (sharing nothing with
 * `raphael.db`) and an in-memory `StagingDirectoryPort`, plus a fault-injecting fetch layer and
 * crash-point injector.
 */

import { DatabaseSync } from 'node:sqlite';

import { createTransport } from '@raphael/client';
import {
  deleteFile,
  prepareFileCreate,
  prepareUpload,
  upload as uploadFile,
} from '@raphael/client/files';
import {
  archive as archiveNode,
  create as createNode,
  get as getNode,
  list as listNodes,
  prepareNoteCreate,
  readCreateAnswer,
  settleRequest,
  update as updateNode,
} from '@raphael/client/nodes';
import { createEmptyDocument } from '@raphael/content';
import { deriveSlug } from '@raphael/contracts/nodes';

import { storageKey, storageKeyId } from '../../src/infrastructure/files/mime.ts';
import { migrate } from '../../src/infrastructure/sqlite/migrate.ts';
import { createHandoff } from '../../src/modules/unsent/handoff.ts';
import { displacePendingFile } from '../../src/modules/unsent/replace-pending.ts';
import { slugFor } from '../../src/modules/unsent/row.ts';
import { createRunner } from '../../src/modules/unsent/runner.ts';
import { MIGRATIONS, openUnsentStore } from '../../src/modules/unsent/store.ts';
import { KEY, withServer } from './cross-client.mjs';
import { openNodeDatabase } from './node-sqlite.mjs';

export const LIMIT = 3;

export const doc = (text) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

export const textOf = (value) => JSON.stringify(value).match(/"text":"([^"]*)"/)?.[1] ?? '';

export const slugOf = (name) => {
  const derived = deriveSlug(name);

  if (derived._tag !== 'Right') throw new Error(`could not derive slug for ${name}`);

  return derived.right;
};

export class Violation extends Error {
  constructor(kind, detail) {
    super(`${kind}: ${detail}`);
    this.kind = kind;
  }
}

export class Crash extends Error {
  constructor(name) {
    super(`crash at ${name}`);
    this.actor = name.split(':')[0];
  }
}

export const rngOf = (seed) => {
  let a = seed >>> 0;

  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);

    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** Default rule set: all twelve hand-over rules enabled. */
export const FINAL_RULES = {
  settle: 'close',
  waitForRemoval: true,
  reissueCancel: true,
  carryClosing: true,
  markBeforeAsk: true,
  newestRead: true,
  settleBeforeOpen: true,
  freshIdPerAttempt: false,
  confirmLatest: false,
  liveEndpoint: false,
  noReenqueue: false,
  ackFirst: false,
  ignoreHandedOff: false,
};

/**
 * Fake native uploader with its own SQLite journal, implementing `BackgroundTransferPort`.
 * Speaks real HTTP to `@raphael/backend` using the frozen `PreparedRequest`s in `FrozenJob`.
 */
export class FakeNativeTransfer {
  constructor(world, db) {
    this.w = world;
    this.db = db;
    this.inFlight = new Set();
    this.listeners = new Set();
    this.credential = null;
  }

  static openJournal() {
    const db = new DatabaseSync(':memory:');

    db.exec(`CREATE TABLE jobs (
      job_id TEXT PRIMARY KEY,
      spec TEXT NOT NULL,
      uploads TEXT NOT NULL DEFAULT '{}',
      failures TEXT NOT NULL DEFAULT '{}',
      sent INTEGER NOT NULL DEFAULT 0,
      cancel INTEGER NOT NULL DEFAULT 0,
      result TEXT
    )`);

    return db;
  }

  allRows() {
    return this.db.prepare('SELECT * FROM jobs ORDER BY rowid').all();
  }

  jobRow(id) {
    return this.db.prepare('SELECT * FROM jobs WHERE job_id = ?').get(id);
  }

  async setCredential(endpoint, apiKey) {
    this.credential = { endpoint, apiKey };
  }

  async clearCredential() {
    this.credential = null;
  }

  async enqueue(job) {
    this.db
      .prepare('INSERT OR IGNORE INTO jobs (job_id, spec) VALUES (?, ?)')
      .run(job.jobId, JSON.stringify(job));
  }

  async cancel(jobId) {
    const j = this.jobRow(jobId);

    if (!j || j.result) return;
    this.db.prepare('UPDATE jobs SET cancel = 1 WHERE job_id = ?').run(jobId);
    if (!this.inFlight.has(jobId)) this.finish(jobId, { kind: 'cancelled' });
  }

  async jobs() {
    return this.allRows().map((j) => ({
      jobId: j.job_id,
      uploads: JSON.parse(j.uploads),
      finalMayHaveBeenSent: j.sent === 1,
      result: j.result ? JSON.parse(j.result) : null,
    }));
  }

  async acknowledge(jobId) {
    this.db.prepare('DELETE FROM jobs WHERE job_id = ? AND result IS NOT NULL').run(jobId);
  }

  async resume() {}

  onChange(listener) {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  }

  async beginGracePeriod() {
    return 'grace-1';
  }

  async endGracePeriod() {}

  finish(jobId, result) {
    const j = this.jobRow(jobId);

    if (!j || j.result) return;
    this.w.cp('native:journal:before-write');
    this.db
      .prepare('UPDATE jobs SET result = ? WHERE job_id = ?')
      .run(JSON.stringify(result), jobId);
    this.w.cp('native:journal:after-write');
  }

  runnable() {
    return this.allRows().filter((j) => !j.result && !this.inFlight.has(j.job_id));
  }

  fail(jobId, key, fileId, bytesSent) {
    const counts = JSON.parse(this.jobRow(jobId).failures);

    counts[key] = (counts[key] ?? 0) + 1;
    this.db
      .prepare('UPDATE jobs SET failures = ? WHERE job_id = ?')
      .run(JSON.stringify(counts), jobId);
    if (counts[key] >= LIMIT) {
      this.finish(jobId, { kind: 'failed', fileId, bytesSent });
    }
  }

  setUploads(jobId, change) {
    const uploads = JSON.parse(this.jobRow(jobId).uploads);

    change(uploads);
    this.db
      .prepare('UPDATE jobs SET uploads = ? WHERE job_id = ?')
      .run(JSON.stringify(uploads), jobId);
  }

  async step(jobId) {
    if (!this.w.online || this.inFlight.has(jobId)) return false;
    const j = this.jobRow(jobId);

    if (!j || j.result) return false;
    if (j.cancel) {
      this.finish(jobId, { kind: 'cancelled' });

      return true;
    }
    this.inFlight.add(jobId);
    try {
      await this.advance(j);
    } finally {
      this.inFlight.delete(jobId);
    }
    if (this.jobRow(jobId)?.cancel) this.finish(jobId, { kind: 'cancelled' });

    return true;
  }

  async advance(j) {
    const { w } = this;
    const spec = JSON.parse(j.spec);
    const id = j.job_id;
    const uploads = {
      ...Object.fromEntries(
        spec.files.filter((f) => f.uploadId !== null).map((f) => [f.id, f.uploadId]),
      ),
      ...JSON.parse(j.uploads),
    };
    const targetEndpoint = w.rules.liveEndpoint ? w.server.endpoint : spec.endpoint;
    const server = w.serverByEndpoint(targetEndpoint);
    const missing = spec.files.find((f) => !uploads[f.id]);

    if (missing) {
      const bytes = w.staging.get(missing.stagingKey);

      if (!bytes) {
        this.finish(id, { kind: 'missing_local', fileId: missing.id });

        return;
      }
      w.cp('native:upload:before-send');
      const r = await w.call('upload', async (cut) => {
        const url = targetEndpoint + new URL(missing.upload.url).pathname;

        if (cut) {
          return {
            ok: false,
            failure: { kind: 'network', effect: 'write', delivery: 'unknown', message: 'dropped' },
          };
        }
        const response = await fetch(url, {
          method: missing.upload.method,
          headers: { ...missing.upload.headers, authorization: `Bearer ${KEY}` },
          body: bytes,
        });
        const text = await response.text();

        return { ok: true, raw: { status: response.status, body: text } };
      });

      w.cp('native:upload:after-server-stored');
      if (!r.ok) {
        this.fail(id, missing.id, missing.id, r.failure.delivery !== 'not_sent');

        return;
      }
      const { status, body } = r.raw;

      if (status === 201) {
        const parsed = JSON.parse(body);

        w.recordUpload(server, missing.upload.headers['content-type'], parsed.upload.id);
        this.setUploads(id, (u) => {
          u[missing.id] = parsed.upload.id;
        });
        w.cp('native:upload:after-recorded');
      } else if (status >= 500) {
        this.fail(id, missing.id, missing.id, true);
      } else {
        this.finish(id, { kind: 'answered', fileId: missing.id, status, body });
      }

      return;
    }

    this.db.prepare('UPDATE jobs SET sent = 1 WHERE job_id = ?').run(id);
    w.cp('native:final:before-send');

    const bodyObj = JSON.parse(spec.final.body);

    const r = await w.call('final', async () => {
      const ids = spec.files.map((f) => {
        const uid = uploads[f.id];

        return w.isExpiredUpload(server, uid) ? 900_000 + uid : uid;
      });
      const finalPayload = {
        ...bodyObj,
        ...(spec.kind === 'file' ? { upload: ids[0] } : { attach: ids }),
        ...(w.rules.freshIdPerAttempt ? { requestId: w.uuid() } : {}),
      };
      const finalBody = JSON.stringify(finalPayload);
      const url = targetEndpoint + new URL(spec.final.url).pathname;
      const response = await fetch(url, {
        method: spec.final.method,
        headers: { ...spec.final.headers, authorization: `Bearer ${KEY}` },
        body: finalBody,
      });
      const text = await response.text();

      w.observeServerCreate(server, finalPayload, response.status, text);

      return { ok: true, raw: { status: response.status, body: text } };
    });

    w.cp('native:final:after-commit-before-journal');
    if (!r.ok) {
      this.fail(id, 'final', null, r.failure.delivery !== 'not_sent');

      return;
    }
    const { status, body } = r.raw;

    if (status === 201) {
      this.finish(id, { kind: 'answered', fileId: null, status, body });

      return;
    }
    const classified = readCreateAnswer({ status, body });

    if (!classified.ok && classified.failure.code === 'upload_unavailable') {
      const index = classified.failure.details?.index ?? 0;
      const expired = spec.files[index];

      if (expired) {
        this.setUploads(id, (u) => {
          u[expired.id] = null;
        });
        this.fail(id, `expired:${expired.id}`, expired.id, true);

        return;
      }
    }
    if (status >= 500) {
      this.fail(id, 'final', null, true);

      return;
    }
    this.finish(id, { kind: 'answered', fileId: null, status, body });
  }
}

/** Fake `StagingDirectoryPort` backed by a `Map<stagingKey, Uint8Array>`. */
export const createFakeStaging = (map, picking) => ({
  copyToStaging: async (sourceUri, key) => {
    const bytes = map.get(sourceUri) ?? new TextEncoder().encode(`bytes:${sourceUri}`);

    map.set(key, bytes);

    return { sizeBytes: bytes.byteLength };
  },
  resolveStagingUri: (key) => `staging://${key}`,
  existsInStaging: async (key) => map.has(key),
  removeFromStaging: async (key) => {
    map.delete(key);
  },
  listStagingIds: async () => [...new Set([...map.keys()].map((k) => storageKeyId(k)))],
  removeStagingId: async (id) => {
    for (const key of [...map.keys()]) {
      if (storageKeyId(key) === id && !picking.has(key)) map.delete(key);
    }
  },
  clearStaging: async () => {
    map.clear();
  },
});

let worldSeq = 0;

export class HandoffWorld {
  constructor(servers, rules = FINAL_RULES, trace = false) {
    this.servers = servers;
    this.rules = { ...FINAL_RULES, ...rules };
    this.trace = trace;
    this.id = ++worldSeq;
    this.online = true;
    this.depth = 0;
    this.n = 0;
    this.activation = 1;
    this.sealed = false;
    this.server = servers.s1;
    this.staging = new Map();
    this.picking = new Set();
    this.cache = new Map();
    this.docs = [];
    this.intents = new Map();
    this.late = [];
    this.seen = new Map();
    this.script = [];
    this.arm = null;
    this.hit = new Set();
    this.plan = null;
    this.mid = null;
    this.log = [];
    this.violation = null;
    this.outer = 'js';
    this.unclaimedUploads = new Map();
    this.expiredUploads = new Set();
    this.uploadCounts = new Map();
  }

  recordUpload(server, mediaType, uploadId) {
    const key = `${server.name}:${uploadId}`;

    this.unclaimedUploads.set(key, mediaType);
    this.uploadCounts.set(mediaType, (this.uploadCounts.get(mediaType) ?? 0) + 1);
  }

  isExpiredUpload(server, uploadId) {
    return this.expiredUploads.has(`${server.name}:${uploadId}`);
  }

  serverByEndpoint(endpoint) {
    return Object.values(this.servers).find((s) => s.endpoint === endpoint) ?? this.server;
  }

  uuid() {
    const hex = (++this.n).toString(16).padStart(12, '0');
    const wHex = (this.id & 0xffff).toString(16).padStart(4, '0');

    return `00000000-0000-4000-8${wHex.slice(1)}-${hex}`;
  }

  say(line) {
    this.log.push(line);
    if (this.trace) console.log(`      ${line}`);
  }

  bad(kind, detail) {
    this.violation ??= new Violation(kind, detail);
  }

  cp(name) {
    this.hit.add(name);
    if (this.arm?.name === name && this.arm.skip-- <= 0) {
      this.arm = null;
      this.say(`CRASH at ${name}`);
      throw new Crash(name);
    }
  }

  async start() {
    this.db = await openNodeDatabase();
    if ((await migrate(this.db, MIGRATIONS)).kind !== 'ready') {
      throw new Error('migration failed');
    }
    this.journal = FakeNativeTransfer.openJournal();
    this.stagingPort = createFakeStaging(this.staging, this.picking);
    this.areas = {};
    for (const s of Object.values(this.servers)) {
      const t = createTransport({ endpoint: s.endpoint, apiKey: KEY, fetch });
      const created = await createNode(t, {
        type: 'area',
        parent: { path: '/' },
        title: 'W',
        slug: `w-${this.id}`,
        format: 'tiptap',
      });

      if (!created.ok) throw new Error(`seed area failed: ${JSON.stringify(created.failure)}`);
      this.areas[s.name] = created.value.entity.id;
    }
    await this.buildActors();

    return this;
  }

  async buildActors(actor = 'app') {
    if (actor !== 'js') {
      this.native = new FakeNativeTransfer(this, this.journal);
    }
    if (actor !== 'native') {
      this.sealed = false;
      this.cache.clear();
      this.store = await openUnsentStore(this.db);
      const session = () => ({
        activation: this.activation,
        endpoint: this.server.endpoint,
        transport: this.makeTransport(this.server),
      });

      const remember = (entity) => {
        const held = this.cache.get(entity.id);

        if (!this.rules.newestRead || !held || held.revision <= entity.revision) {
          this.cache.set(entity.id, entity);
        }
      };

      const patchFromReceipt = (row, receipt) => {
        const held = this.cache.get(receipt.id);

        if (held && (!this.rules.newestRead || held.revision <= receipt.revision)) {
          this.cache.set(receipt.id, {
            ...held,
            title: row.title,
            description: row.description,
            slug: receipt.slug,
            tags: [...row.tags],
            body: { format: 'tiptap', value: row.body },
            revision: receipt.revision,
          });
        }
      };

      this.handoff = createHandoff({
        store: this.store,
        transfer: this.native,
        staging: this.stagingPort,
        session,
        online: () => this.online,
        isSealed: () => this.sealed,
        activeCopyIds: () => new Set([...this.picking].map((k) => storageKeyId(k))),
        settle: (transport, requestId, opts) =>
          this.call('ask', () => settleRequest(transport, requestId, opts)),
        prepareUpload,
        prepareFileCreate,
        prepareNoteCreate,
        readCreateAnswer,
        onNoteLanded: (event) => {
          if (event.entity) remember(event.entity);
          else if (event.kind === 'clean') patchFromReceipt(event.row, event.receipt);
        },
        onFileLanded: () => {},
        refresh: () => {},
        setTimer: () => () => {},
        uuid: () => this.uuid(),
        now: () => Date.now(),
        checkpoint: (name) => this.cp(name),
      });

      this.runner = createRunner({
        store: this.store,
        session,
        online: () => this.online,
        create: (transport, req) =>
          this.call('text', async () => {
            const res = await createNode(transport, req);

            if (res.ok) this.observeServerCreate(this.server, req, 201, JSON.stringify(res.value));

            return res;
          }),
        update: (transport, req) =>
          this.call('text', async () => {
            const before = await this.readServerBody(this.server, req.target.id);
            const res = await updateNode(transport, req);

            if (res.ok) this.observeServerUpdate(this.server, 'phone', before, res.value.entity);

            return res;
          }),
        get: (transport, target) =>
          this.call('get', () => getNode(transport, { target, format: 'tiptap' })),
        deleteFile: (transport, target) =>
          this.call('delete', async () => {
            const res = await deleteFile(transport, target);

            if (res.ok) this.observeServerDelete(this.server, target.id, res.value.deleted);

            return res;
          }),
        settleRowRequest: (row, changed) => this.handoff.settleRowRequest(row, changed),
        settleFileRequest: (file, changed) => this.handoff.settleFileRequest(file, changed),
        onNoteLanded: (rowId, requestId, landed) =>
          this.handoff.applyLandedNote(rowId, requestId, landed),
        cache: (entity) => {
          remember(entity);
        },
        patchCacheFromReceipt: (row, receipt) => {
          patchFromReceipt(row, receipt);
        },
        onRemovalRefused: () => {},
        unlinkStaging: (key) => this.stagingPort.removeFromStaging(key),
        refresh: () => {},
        refreshNoteAttachments: () => {},
        beginGracePeriod: () => this.native.beginGracePeriod('sync'),
        endGracePeriod: (token) => this.native.endGracePeriod(token),
        setTimer: () => () => {},
        uuid: () => this.uuid(),
        checkpoint: (name) => this.cp(name),
      });
    }
  }

  makeTransport(server) {
    return createTransport({ endpoint: server.endpoint, apiKey: KEY, fetch });
  }

  async close() {
    this.handoff?.stop();
    this.runner?.stop();
    await this.db.close();
    this.journal.close();
  }

  async restart(actor) {
    await this.buildActors(actor);
  }

  async run(actor, body) {
    try {
      return await body();
    } catch (e) {
      if (e.code === 'ERR_SQLITE_ERROR') {
        throw new Violation('stuck', `SQLite error: ${e.message}`);
      }
      if (!(e instanceof Crash)) throw e;
      if (this.depth > 0 && (e.actor === this.outer || e.actor === 'app')) throw e;
      await this.restart(e.actor === actor ? actor : 'app');

      return 'crashed';
    }
  }

  async top(actor, body) {
    this.outer = actor;
    try {
      return await this.run(actor, body);
    } finally {
      this.depth = 0;
      this.arm = null;
    }
  }

  /* ---- network fault injection ---- */
  async call(kind, exec) {
    const gone = (delivery, message) => ({
      ok: false,
      failure: { kind: 'network', effect: 'write', delivery, message },
    });

    if (!this.online) return gone('not_sent', 'offline');
    const at = this.script.findIndex((s) => s.kind === kind);
    let fault = at >= 0 ? this.script.splice(at, 1)[0].fault : (this.plan?.(kind) ?? 'ok');

    if (fault === 'late' && (kind === 'upload' || kind === 'get')) fault = 'lost';
    if (fault !== 'ok') this.say(`network: ${kind} ${fault}`);
    if (fault === 'not_sent') return gone('not_sent', 'could not connect');
    await this.during(kind, 'before');
    let r;

    if (fault === 'late') {
      this.late.push({ kind, exec });
      r = gone('unknown', 'timed out');
    } else {
      r = await exec(fault === 'cut');
    }
    await this.during(kind, 'after');
    if (fault === 'lost') return gone('unknown', 'reply lost');
    if (fault === '504') {
      return {
        ok: false,
        failure: { kind: 'http', status: 504, delivery: 'answered', message: 'gateway timeout' },
      };
    }
    if (fault === 'garbled' && r.ok) {
      return {
        ok: false,
        failure: { kind: 'bad_response', status: 200, delivery: 'answered', message: 'unreadable' },
      };
    }

    return r;
  }

  async during(kind, when) {
    if (!this.mid || this.depth > 0) return;
    this.depth = 1;
    try {
      await this.mid(kind, when);
    } finally {
      this.depth = 0;
    }
  }

  async deliverLate(index = 0) {
    const [l] = this.late.splice(index, 1);

    if (!l) return;
    const r = await l.exec(false);

    this.say(`late ${l.kind} arrives: ${r.ok ? 'ok' : (r.failure?.code ?? 'err')}`);
  }

  /* ---- server observation & invariant checker ---- */
  saw(nodeId, token) {
    const key = `${this.server.name}:${nodeId}`;
    const set = this.seen.get(key) ?? new Set();

    set.add(token);
    this.seen.set(key, set);
  }

  docOf(server, nodeId) {
    return this.docs.find((d) => d.server === server && d.nodes.includes(nodeId));
  }

  async readServerBody(server, nodeId) {
    const r = await getNode(this.makeTransport(server), {
      target: { id: nodeId },
      format: 'tiptap',
    });

    return r.ok ? textOf(r.value.entity.body.value) : '';
  }

  observeServerCreate(server, input, status, bodyText) {
    if (status !== 201) return;
    const parsed = JSON.parse(bodyText);
    const entity = parsed.entity;

    if (!entity) return;
    const landedFile = (file, parentId) => {
      const intent = this.intents.get(file.file.mediaType);

      if (!intent) return;
      intent.landed.push(file.id);
      this.say(`server: file ${intent.tag} attached to note ${parentId}`);
      if (intent.landed.length > 1) this.bad('file attached twice', intent.tag);
      if (intent.doc.server !== server) this.bad('wrong server', `${intent.tag} on ${server.name}`);
      else if (intent.doc.nodes.length && !intent.doc.nodes.includes(parentId)) {
        this.bad('file on the wrong note', intent.tag);
      }
    };

    if (entity.kind === 'file') {
      landedFile(entity, entity.parentId);

      return;
    }
    if (entity.kind === 'note') {
      const d = this.docs.find((x) => x.marker === input.description);

      if (!d) return;
      const after = textOf(entity.body.value);

      d.nodes.push(entity.id);
      d.committed.add(after);
      this.say(
        `server: note ${d.marker} created with "${after}" and ${entity.attachments.length} file(s)`,
      );
      if (d.nodes.length > 1) this.bad('duplicate note', d.marker);
      if (d.server !== server) this.bad('wrong server', d.marker);
      for (const f of entity.attachments) landedFile(f, entity.id);
    }
  }

  observeServerUpdate(server, client, before, entity) {
    const d = this.docOf(server, entity.id);
    const after = textOf(entity.body.value);

    if (!d || before === after) return;
    this.say(`server: ${client} saves "${after}" over "${before}"`);
    if (client === 'other') {
      d.others += 1;

      return;
    }
    d.committed.add(after);
    if (before.startsWith('other') && !this.seen.get(`${server.name}:${entity.id}`)?.has(before)) {
      this.bad('overwrote another client', `"${after}" over unseen "${before}"`);
    }
    const v = (t) => (t.startsWith(`${d.marker}#`) ? Number(t.split('#')[1]) : -1);

    if (v(before) > v(after)) this.bad('text went backwards', `"${after}" over "${before}"`);
  }

  observeServerDelete(server, fileNodeId, deleted) {
    if (!deleted) return;
    for (const i of this.intents.values()) {
      if (i.doc.server === server && i.landed.includes(fileNodeId)) {
        i.deleted = true;
        this.say(`server: file ${i.tag} deleted`);
        if (!i.dropped) this.bad('file deleted without being asked', i.tag);
      }
    }
  }

  async check() {
    if (this.violation) throw this.violation;
    const rows = this.store.rows();
    const files = this.store.files();

    for (const d of this.docs) {
      if (d.discarded || d.latest === null || d.latest === d.excused || d.committed.has(d.latest)) {
        continue;
      }
      if (!rows.some((r) => textOf(r.body) === d.latest)) {
        throw new Violation('text lost', `"${d.latest}"`);
      }
    }
    for (const r of rows) {
      const d = r.nodeId !== null ? this.docOf(this.server, r.nodeId) : undefined;

      if (r.status === 'conflict' && d && d.others === 0) {
        throw new Violation('false conflict', d.marker);
      }
    }
    for (const i of this.intents.values()) {
      if (i.dropped || i.doc.discarded) continue;
      const f = files.find((x) => x.mediaType === i.tag);

      if (!f && i.landed.length === 0) throw new Violation('file silently dropped', i.tag);
      if (f && !this.staging.has(f.stagingKey)) {
        throw new Violation('local copy deleted too early', i.tag);
      }
    }
  }

  /* ---- user actions ---- */
  async openNote(nodeId) {
    if (this.rules.settleBeforeOpen) {
      const ok = await this.handoff.settleBeforeOpen();

      if (!ok) return { ok: false };
    }
    const r = await this.call('get', () =>
      getNode(this.makeTransport(this.server), { target: { id: nodeId }, format: 'tiptap' }),
    );

    if (r.ok) {
      const held = this.cache.get(r.value.entity.id);

      if (!this.rules.newestRead || !held || held.revision <= r.value.entity.revision) {
        this.cache.set(r.value.entity.id, r.value.entity);
      }

      return { ok: true, value: { entity: this.cache.get(r.value.entity.id) } };
    }

    return r;
  }

  async savedNote(title = 'Trip') {
    const d = {
      id: this.uuid(),
      marker: `note${this.id}-${++this.n}`,
      server: this.server,
      nodes: [],
      committed: new Set(),
      others: 0,
      n: 0,
      latest: null,
      discarded: false,
    };

    this.docs.push(d);
    const created = await createNode(this.makeTransport(this.server), {
      type: 'resource',
      kind: 'note',
      parent: { id: this.areas[this.server.name] },
      title,
      slug: d.marker,
      description: d.marker,
      body: { format: 'tiptap', value: doc('original') },
      format: 'tiptap',
    });

    if (!created.ok) throw new Error(`savedNote failed: ${JSON.stringify(created.failure)}`);
    d.nodes.push(created.value.entity.id);
    await this.openNote(d.nodes[0]);

    return d;
  }

  async draft(title = 'Trip') {
    const d = {
      id: this.uuid(),
      marker: `draft${this.id}-${++this.n}`,
      server: this.server,
      nodes: [],
      committed: new Set(),
      others: 0,
      n: 1,
      latest: null,
      discarded: false,
    };

    d.latest = `${d.marker}#1`;
    this.docs.push(d);
    await this.store.transact(async (tx) => {
      await tx.putRow({
        id: d.id,
        op: 'create',
        nodeType: 'resource',
        kind: 'note',
        nodeId: null,
        baseRevision: null,
        destination: { type: 'area', id: this.areas[this.server.name] },
        title,
        description: d.marker,
        slug: '',
        tags: [],
        body: doc(d.latest),
        status: 'draft',
        error: null,
        version: 1,
        sentVersion: 0,
        updatedAt: Date.now(),
        requestId: null,
        requestVersion: null,
        requestFiles: null,
        requestSent: false,
        closing: false,
        jobId: null,
        jobSpec: null,
        failed: false,
        cancel: null,
        baseSlug: null,
      });
    });
    this.say(`person: new draft ${d.marker}`);

    return d;
  }

  async type(d, viaList = false) {
    if (d.discarded || d.server !== this.server) return;
    const token = `${d.marker}#${d.n + 1}`;
    const hasDraftRow = this.store.rows().some((r) => r.id === d.id);

    if (viaList || (!hasDraftRow && d.nodes[0] && !this.cache.has(d.nodes[0]))) {
      const r = await this.openNote(d.nodes[0]);

      if (!r.ok) return;
      this.saw(d.nodes[0], textOf(r.value.entity.body.value));
    }
    const wrote = await this.store.transact(async (tx) => {
      const row =
        (!viaList ? await tx.getRow({ id: d.id }) : undefined) ??
        (d.nodes[0] ? await tx.getRow({ nodeId: d.nodes[0] }) : undefined);

      if (row) {
        const refused = row.op === 'edit' && row.status === 'refused';

        await tx.putRow({
          ...row,
          body: doc(token),
          version: row.version + 1,
          status: refused ? 'pending' : row.status,
          error: refused ? null : row.error,
          updatedAt: Date.now(),
        });

        return true;
      }
      const base = this.cache.get(d.nodes[0]);

      if (!base) return false;
      await tx.putRow({
        id: this.uuid(),
        op: 'edit',
        nodeType: base.type,
        kind: base.kind,
        nodeId: base.id,
        baseRevision: base.revision,
        destination: null,
        title: base.title,
        description: base.description,
        slug: base.slug,
        tags: [...base.tags],
        body: doc(token),
        status: 'pending',
        error: null,
        version: 1,
        sentVersion: 0,
        updatedAt: Date.now(),
        requestId: null,
        requestVersion: null,
        requestFiles: null,
        requestSent: false,
        closing: false,
        jobId: null,
        jobSpec: null,
        failed: false,
        cancel: null,
        baseSlug: null,
      });

      return true;
    });

    if (!wrote) return;
    d.n += 1;
    d.latest = token;
    this.say(`person: types "${token}"${viaList ? ' in the note opened from a list' : ''}`);
  }

  /** `takes` is an attached file still on the phone, which this one takes the place of. */
  async attach(d, name, replaces = null, takes = null) {
    if (d.discarded || d.server !== this.server) return null;
    const row = this.store.rows().find((r) => r.id === d.id);
    const nodeId = d.nodes[0];

    if (!row && !nodeId) return null;
    const tag = `application/x-f${this.id}-${++this.n}`;
    const id = this.uuid();
    const key = storageKey(id, name);
    const bytes = new TextEncoder().encode(`bytes of ${tag}`);
    const intent = { tag, id, doc: d, name, landed: [], dropped: false, deleted: false };

    let cancelJob = null;

    this.picking.add(key);
    this.staging.set(key, bytes);
    const inserted = await this.store.transact(async (tx) => {
      const latestRow = row ? await tx.getRow({ id: d.id }) : undefined;
      const targetNodeId = latestRow ? latestRow.nodeId : nodeId;

      if (row && !latestRow && !targetNodeId) return false;
      const owner = targetNodeId
        ? { parent: { id: targetNodeId, type: 'note' } }
        : { draftId: d.id };
      let inherited = null;

      if (takes !== null) {
        const old = await displacePendingFile(tx, takes.id, owner);

        if (old.kind === 'changed') return false;
        takes.dropped = true;
        inherited = old.replaces;
        cancelJob = old.jobId;
      }

      await tx.putFile({
        id,
        owner,
        stagingKey: key,
        fileName: name,
        mediaType: tag,
        sizeBytes: bytes.byteLength,
        replaces: replaces ?? inherited,
        uploadId: null,
        status: 'waiting',
        reason: null,
        error: null,
        requestId: null,
        requestSent: false,
        closing: false,
        jobId: null,
        jobSpec: null,
        dropped: false,
        createdAt: Date.now(),
        handedOff: false,
        unresolved: false,
      });

      return true;
    });

    this.picking.delete(key);
    if (!inserted) {
      this.staging.delete(key);

      return null;
    }
    this.intents.set(tag, intent);
    if (takes !== null) this.cp('js:cancel:after-intent');
    if (cancelJob !== null) await this.native.cancel(cancelJob);
    this.say(`person: attaches ${name} (${tag}) to ${d.marker}`);

    return intent;
  }

  async save(d) {
    if (d.discarded || d.server !== this.server) return false;
    const ok = await this.store.transact(async (tx) => {
      const row = await tx.getRow({ id: d.id });

      if (!row || row.op !== 'create' || row.jobId !== null || row.cancel !== null) return false;
      const base = row.baseSlug ?? slugFor(row.title);
      const draftFiles = await tx.filesByDraft(d.id);

      for (const f of draftFiles) {
        if (f.status === 'failed' || f.reason === 'other') {
          await tx.putFile({ ...f, status: 'waiting', reason: null, error: null });
        }
      }
      const updatedFiles = await tx.filesByDraft(d.id);

      if (updatedFiles.some((f) => f.status === 'refused' && !f.dropped)) return false;
      await tx.putRow({
        ...row,
        status: 'pending',
        failed: false,
        error: null,
        baseSlug: base,
        slug: row.slug || base || '',
      });

      return true;
    });

    if (ok) this.say(`person: saves ${d.marker}`);

    return ok;
  }

  async stopNote(d, intent) {
    const row = this.store.rows().find((r) => r.id === d.id);

    if (!row || row.op !== 'create' || row.cancel !== null || d.server !== this.server)
      return false;
    if (intent === 'edit' && row.status === 'draft') return false;
    if (intent === 'discard') d.discarded = true;
    this.say(`person: ${intent === 'edit' ? 'cancels saving' : 'discards'} ${d.marker}`);
    await this.store.transact(async (tx) => {
      const current = await tx.getRow({ id: d.id });

      if (current) await tx.putRow({ ...current, cancel: intent });
    });
    this.cp('js:cancel:after-intent');
    if (row.jobId !== null) await this.native.cancel(row.jobId);

    return true;
  }

  async remove(i) {
    if (i.dropped || i.doc.discarded || i.doc.server !== this.server) return false;
    const pending = this.store.files().find((f) => f.id === i.id);

    if (pending) {
      if (pending.dropped) return false;
      if ('draftId' in pending.owner) {
        const row = this.store.rows().find((r) => r.id === pending.owner.draftId);

        if (!row || row.jobId !== null || (row.status === 'pending' && !row.failed)) return false;
      }
      i.dropped = true;
      try {
        await this.store.transact(async (tx) => {
          const current = await tx.getFile(i.id);

          if (current) await tx.putFile({ ...current, dropped: true });
        });
        this.cp('js:cancel:after-intent');
        if (pending.jobId !== null) await this.native.cancel(pending.jobId);
      } catch (e) {
        this.say(`person: removes ${i.tag}`);
        throw e;
      }
      this.say(`person: removes ${i.tag}`);

      return true;
    }
    if (i.landed.length !== 1 || i.deleted) return false;
    i.dropped = true;
    await this.store.transact(async (tx) => {
      await tx.putRemoval({
        fileNodeId: i.landed[0],
        parentId: i.doc.nodes[0],
        slug: slugOf(i.name),
        error: null,
      });
    });
    this.say(`person: removes attached ${i.tag}`);

    return true;
  }

  async rename(i) {
    const f = this.store.files().find((x) => x.id === i.id);

    if (!f || f.status !== 'refused' || f.jobId !== null || i.doc.server !== this.server) return;
    const name = `r${++this.n}-${i.name}`;

    await this.store.transact(async (tx) => {
      const current = await tx.getFile(i.id);

      if (!current || current.jobId !== null || current.status !== 'refused') return;
      await tx.putFile({
        ...current,
        fileName: name,
        uploadId: null,
        status: 'waiting',
        reason: null,
        error: null,
        closing: this.rules.carryClosing ? true : current.closing,
      });
      if ('draftId' in current.owner && this.rules.carryClosing) {
        const draft = await tx.getRow({ id: current.owner.draftId });

        if (draft) await tx.putRow({ ...draft, closing: true });
      }
    });
    i.name = name;
    this.say(`person: renames ${i.tag} to ${name}`);
  }

  async retryFile(id) {
    await this.store.transact(async (tx) => {
      const f = await tx.getFile(id);

      if (!f || f.status === 'waiting' || f.jobId !== null) return;
      await tx.putFile({ ...f, status: 'waiting', reason: null, error: null });
    });
  }

  async keepMine(id) {
    const row = this.store.rows().find((r) => r.id === id);

    if (!row || row.status !== 'conflict' || row.nodeId === null) return false;
    const r = await this.call('get', () =>
      getNode(this.makeTransport(this.server), { target: { id: row.nodeId }, format: 'tiptap' }),
    );

    if (!r.ok) return false;
    this.saw(row.nodeId, textOf(r.value.entity.body.value));
    this.cache.set(row.nodeId, r.value.entity);
    await this.store.transact(async (tx) => {
      const latest = await tx.getRow({ id });

      if (!latest || latest.status !== 'conflict') return;
      await tx.putRow({
        ...latest,
        baseRevision: r.value.entity.revision,
        status: 'pending',
        error: null,
        version: latest.version + 1,
      });
    });

    return true;
  }

  async discardEdit(id) {
    await this.store.transact(async (tx) => {
      const row = await tx.getRow({ id });

      if (row && row.op === 'edit') await tx.deleteRow(id);
    });
  }

  async otherEdit(d) {
    if (!d.nodes[0]) return;
    const t = this.makeTransport(d.server);
    const now = await getNode(t, { target: { id: d.nodes[0] }, format: 'tiptap' });

    if (!now.ok || now.value.entity.archived) return;
    const before = textOf(now.value.entity.body.value);
    const updated = await updateNode(t, {
      target: { id: d.nodes[0] },
      revision: now.value.entity.revision,
      format: 'tiptap',
      body: { format: 'tiptap', value: doc(`other${this.id}#${++this.n}`) },
    });

    if (updated.ok) this.observeServerUpdate(d.server, 'other', before, updated.value.entity);
  }

  async otherAttach(d, name) {
    if (!d.nodes[0]) return;
    const t = this.makeTransport(d.server);
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const up = await uploadFile(t, {
      fileName: name,
      mediaType: 'text/plain',
      sizeBytes: bytes.byteLength,
      body: new ReadableStream({
        start(c) {
          c.enqueue(bytes);
          c.close();
        },
      }),
    });

    if (!up.ok) return;
    await createNode(t, {
      type: 'resource',
      kind: 'file',
      parent: { id: d.nodes[0] },
      upload: up.value.upload.id,
    });
    this.say(`other client attaches ${name} to ${d.marker}`);
  }

  async otherArchive(d) {
    if (!d.nodes[0]) return;
    const t = this.makeTransport(d.server);
    const now = await getNode(t, { target: { id: d.nodes[0] }, format: 'tiptap' });

    if (!now.ok) return;
    await archiveNode(t, { target: { id: d.nodes[0] }, revision: now.value.entity.revision });
    d.others += 1;
    this.say(`other client archives ${d.marker}`);
  }

  expireUploads() {
    let count = 0;

    for (const [key] of this.unclaimedUploads) {
      if (!this.expiredUploads.has(key)) {
        this.expiredUploads.add(key);
        count += 1;
      }
    }
    this.unclaimedUploads.clear();
    if (count > 0) this.say(`server: ${count} unused upload(s) expire`);
  }

  async switchTo(name) {
    for (const d of this.docs) {
      if (d.server === this.server) d.discarded = true;
    }
    this.say(`person: switches to ${name}`);
    this.sealed = true;
    await this.store.clear();
    this.cache.clear();
    this.server = this.servers[name];
    this.activation += 1;
    this.cp('js:switch:after-wipe');
    for (const j of await this.native.jobs()) await this.native.cancel(j.jobId);
    await this.stagingPort.clearStaging();
    this.sealed = false;
  }

  /* ---- driving the system ---- */
  async js1() {
    for (const step of [
      () => this.handoff.reconcile(),
      () => this.handoff.handOff(),
      () => this.runner.runOnce(),
    ]) {
      if ((await this.run('js', step)) === 'crashed') return;
    }
  }

  async pass() {
    await this.top('js', () => this.js1());
    for (const j of this.native.runnable()) {
      await this.top('native', () => this.native.step(j.job_id));
    }
  }

  async leftovers() {
    const rows = this.store.rows();
    const files = this.store
      .files()
      .filter((f) => 'parent' in f.owner || !rows.some((r) => r.id === f.owner.draftId));

    return {
      rows,
      files,
      busy: [
        ...rows
          .filter(
            (r) => r.jobId !== null || r.cancel !== null || (r.status === 'pending' && !r.failed),
          )
          .map((r) => `row ${r.id} (${r.op}, ${r.status}, job ${r.jobId})`),
        ...files
          .filter((f) => f.jobId !== null || f.dropped || f.status === 'waiting')
          .map((f) => `file ${f.mediaType} (${f.status}, job ${f.jobId})`),
        ...this.store.removals().map((r) => `removal of ${r.fileNodeId}`),
        ...(await this.native.jobs()).map((j) => `journal ${j.jobId}`),
      ],
    };
  }

  async quiet() {
    this.online = true;
    this.plan = null;
    this.mid = null;
    this.script = [];
    this.handoff.resetZeroByteBackoff();
    let left;

    for (let i = 0; i < 60; i += 1) {
      await this.pass();
      await this.check();
      left = await this.leftovers();
      if (left.busy.length === 0) return left;
    }
    throw new Violation('stuck', left.busy.join('; '));
  }

  async finish(pick = () => 0) {
    let left;

    for (let round = 0; round < 25; round += 1) {
      left = await this.quiet();
      while (this.late.length > 0) await this.deliverLate(0);
      await this.check();
      const open = left.rows.filter((r) => r.status !== 'draft');
      const drafts = left.rows.filter((r) => r.status === 'draft' && pick(4) > 1);

      if (open.length === 0 && left.files.length === 0 && drafts.length === 0) {
        return this.finalCheck();
      }
      for (const x of drafts) {
        const d = this.docs.find((docItem) => docItem.id === x.id);

        if (d) await this.save(d);
      }
      for (const f of this.store.files()) {
        const i = this.intents.get(f.mediaType);

        if (!i) continue;
        if (f.status === 'refused' && f.reason === 'name_taken') {
          await (pick(3) ? this.rename(i) : this.remove(i));
        } else if (f.status === 'refused') {
          await ('draftId' in f.owner && pick(2) ? this.retryFile(f.id) : this.remove(i));
        } else if (f.status === 'failed') {
          this.say(`person: retries ${i.tag}`);
          await this.retryFile(f.id);
        }
      }
      await this.top('js', () => this.runner.runOnce());
      for (const r of open) {
        const d = this.docs.find((x) =>
          r.op === 'create'
            ? x.id === r.id
            : x.server === this.server && x.nodes.includes(r.nodeId),
        );

        if (!d) continue;
        if (r.op === 'create') {
          await this.save(d);
        } else if (r.status === 'conflict' && pick(2) === 0) {
          this.say(`person: keeps mine on ${d.marker}`);
          await this.keepMine(r.id);
        } else {
          this.say(`person: gives up the edit of ${d.marker}`);
          d.excused = d.latest;
          await this.discardEdit(r.id);
        }
      }
    }
    throw new Violation(
      'stuck',
      `the person's actions do not help: ${JSON.stringify(left.rows.map((r) => [r.op, r.status, r.error]))} ${JSON.stringify(left.files.map((f) => [f.status, f.reason, f.error]))}`,
    );
  }

  async finalCheck() {
    await this.top('js', () => this.handoff.reconcile());
    await this.check();
    // Query the live server over HTTP (authoritative, no cross-connection WAL lag).
    const noteCache = new Map();
    const fetchNote = async (server, nodeId) => {
      const key = `${server.name}:${nodeId}`;

      if (!noteCache.has(key)) {
        const res = await getNode(this.makeTransport(server), {
          target: { id: nodeId },
          format: 'tiptap',
        });

        noteCache.set(key, res.ok ? res.value.entity : null);
      }

      return noteCache.get(key);
    };

    for (const i of this.intents.values()) {
      const nodeId = i.doc.nodes[0];
      const entity = nodeId ? await fetchNote(i.doc.server, nodeId) : null;
      const alive = (entity?.attachments ?? []).filter((att) => att.file.mediaType === i.tag);

      if (i.dropped) {
        if (alive.length > 0 && !i.doc.discarded && !entity?.archived) {
          throw new Violation('removed file still on server', i.tag);
        }
      } else if (!i.doc.discarded && i.doc.nodes.length > 0) {
        const stillOnPhone = this.store.files().some((f) => f.mediaType === i.tag);

        if (!stillOnPhone && alive.length !== 1) {
          throw new Violation('file count mismatch', `${i.tag}: ${alive.length}`);
        }
      }
    }
    const referenced = new Set(this.store.files().map((f) => f.stagingKey));

    for (const key of this.staging.keys()) {
      if (!referenced.has(key)) throw new Violation('orphan staging file', key);
    }
  }
}

export const withTwoServers = (body) =>
  withServer((s1) =>
    withServer((s2) => body({ s1: { ...s1, name: 's1' }, s2: { ...s2, name: 's2' } })),
  );

export const serverNoteText = async (d) => {
  if (!d.nodes[0]) return undefined;
  const res = await getNode(createTransport({ endpoint: d.server.endpoint, apiKey: KEY, fetch }), {
    target: { id: d.nodes[0] },
    format: 'tiptap',
  });

  return res.ok ? textOf(res.value.entity.body.value) : undefined;
};

export const serverFileCount = async (i) => {
  if (!i.doc.nodes[0]) return 0;
  const res = await getNode(
    createTransport({ endpoint: i.doc.server.endpoint, apiKey: KEY, fetch }),
    {
      target: { id: i.doc.nodes[0] },
      format: 'tiptap',
    },
  );

  if (!res.ok) return 0;

  return (res.value.entity.attachments ?? []).filter((att) => att.file.mediaType === i.tag).length;
};

export const serverUploadCount = (w, i) => w.uploadCounts.get(i.tag) ?? 0;

export const serverAreaFiles = async (server, areaId) => {
  const t = createTransport({ endpoint: server.endpoint, apiKey: KEY, fetch });
  const page = await listNodes(t, { scopes: [{ id: areaId }], limit: 200, includeArchived: true });

  if (!page.ok) throw new Error(`listNodes failed: ${JSON.stringify(page.failure)}`);

  return page.value.items;
};

export { createEmptyDocument };
