/**
 * Ported WT-05 hand-over verification suite against real `@raphael/backend` and real SQLite:
 * - Every scripted case from WT-05 (minus Undo), plus Replace with `replaces`
 * - Crash-at-every-step matrix covering all 14 crash points
 * - Bounded seeded random sequences (and full long runs via `RAPHAEL_LONG_FUZZ=1`)
 */

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import { cleanupDirectories } from './support/cross-client.mjs';
import {
  Crash,
  FINAL_RULES,
  HandoffWorld,
  Violation,
  rngOf,
  serverFileCount,
  serverNoteText,
  serverUploadCount,
  withTwoServers,
} from './support/handoff-harness.mjs';

after(cleanupDirectories);

const both = async (w, n = 1) => {
  for (let i = 0; i < n; i += 1) {
    await w.pass();
    await w.check();
  }
};

const using = async (servers, rules, body, trace = false) => {
  const w = await new HandoffWorld(servers, rules, trace).start();

  try {
    return await body(w);
  } finally {
    await w.close();
  }
};

export const SCRIPTED_CASES = {
  'a pending file is replaced before anything of it was sent': async (w) => {
    const d = await w.savedNote();
    const old = await w.attach(d, 'plan.pdf');
    const fresh = await w.attach(d, 'plan.pdf', null, old);

    await both(w, 4);
    await w.finish();
    assert.equal(await serverFileCount(old), 0);
    assert.equal(await serverFileCount(fresh), 1);
    assert.equal(w.store.files().length, 0);
  },

  'a pending file is replaced while uploading, and never lands': async (w) => {
    const d = await w.savedNote();
    const old = await w.attach(d, 'plan.pdf');
    let fresh;

    w.mid = async (k, when) => {
      if (k === 'upload' && when === 'before') fresh ??= await w.attach(d, 'plan.pdf', null, old);
    };
    await both(w, 4);
    await w.finish();
    assert.equal(old.landed.length, 0);
    assert.equal(await serverFileCount(fresh), 1);
  },

  'a pending file is replaced as it lands, over a stored file it was replacing': async (w) => {
    const d = await w.savedNote();
    const stored = await w.attach(d, 'plan.pdf');

    await w.finish();
    stored.dropped = true;
    stored.deleted = true;
    const old = await w.attach(d, 'plan.pdf', stored.landed[0]);
    let fresh;

    w.mid = async (k, when) => {
      if (k === 'final' && when === 'after') {
        fresh ??= await w.attach(d, 'plan.pdf', null, old);
        const held = w.store.files().find((f) => f.id === fresh.id);

        assert.equal(held.replaces, stored.landed[0], 'it takes over what the old one replaced');
      }
    };
    await both(w, 4);
    await w.finish();
    assert.equal(old.landed.length, 1, 'the old file did reach the server');
    assert.equal(await serverFileCount(old), 0, 'and was removed again');
    assert.equal(await serverFileCount(stored), 0);
    assert.equal(await serverFileCount(fresh), 1);
    const left = w.store.files().find((f) => f.id === fresh.id);

    assert.equal(left, undefined, 'the new file was never refused for its name');
  },

  'the app restarts between a replaced file landing and the phone hearing of it': async (w) => {
    const d = await w.savedNote();
    const old = await w.attach(d, 'plan.pdf');
    let fresh;

    w.mid = async (k, when) => {
      if (k === 'final' && when === 'after') fresh ??= await w.attach(d, 'plan.pdf', null, old);
    };
    await w.pass();
    await w.pass();
    assert.ok(fresh !== undefined);
    await w.restart('app');
    const waiting = w.store.files().find((f) => f.id === fresh.id);

    assert.equal(waiting.jobId, null, 'held back until the old one is settled');
    await w.handoff.handOff();
    assert.equal(w.store.files().find((f) => f.id === fresh.id)?.jobId, null, 'still held back');
    await w.finish();
    assert.equal(await serverFileCount(old), 0);
    assert.equal(await serverFileCount(fresh), 1);
  },

  'a draft’s file is replaced before Save': async (w) => {
    const d = await w.draft();
    const old = await w.attach(d, 'plan.pdf');
    const fresh = await w.attach(d, 'plan.pdf', null, old);

    await w.save(d);
    await both(w, 4);
    await w.finish();
    assert.equal(await serverFileCount(old), 0);
    assert.equal(await serverFileCount(fresh), 1);
  },

  'typing while a saved note file uploads': async (w) => {
    const d = await w.savedNote();
    const f = await w.attach(d, 'a.pdf');

    w.mid = async (k, when) => {
      if (k === 'upload' && when === 'after') {
        await w.type(d);
        await w.run('js', () => w.runner.runOnce());
      }
    };
    await both(w);
    assert.equal(await serverNoteText(d), d.latest, 'text must not wait for the upload');
    assert.equal(await serverFileCount(f), 0);
    await w.finish();
    assert.equal(await serverFileCount(f), 1);
  },

  'typing and adding a file while a new note is being created': async (w) => {
    const d = await w.draft();
    const a = await w.attach(d, 'a.pdf');
    const b = await w.attach(d, 'b.pdf');
    let c;

    await w.save(d);
    w.mid = async (k) => {
      if (k === 'final') {
        await w.type(d);
        c ??= await w.attach(d, 'c.pdf');
      }
    };
    await both(w, 4);
    await w.finish();
    assert.deepEqual(await Promise.all([a, b, c].map(serverFileCount)), [1, 1, 1]);
    assert.equal(await serverNoteText(d), d.latest);
  },

  'removing: disabled while sending a draft, then permanent': async (w) => {
    const d = await w.draft();
    const a = await w.attach(d, 'a.pdf');

    await w.save(d);
    await both(w);
    assert.equal(
      await w.remove(a),
      false,
      'Remove must be disabled while the draft send is unresolved',
    );
    await both(w, 3);
    assert.equal(await serverFileCount(a), 1);
    await w.remove(a);
    await w.finish();
    assert.equal(await serverFileCount(a), 0);
  },

  'cancelling an upload before anything was sent': async (w) => {
    const d = await w.savedNote();
    const a = await w.attach(d, 'a.pdf');

    await w.top('js', () => w.handoff.handOff());
    await w.remove(a);
    await w.finish();
    assert.equal(a.landed.length, 0);
  },

  'cancelling a file whose final request is out, reply arrives': async (w) => {
    const d = await w.savedNote();
    const a = await w.attach(d, 'a.pdf');

    w.mid = async (k, when) => {
      if (k === 'final' && when === 'after') await w.remove(a);
    };
    await both(w, 3);
    await w.finish();
    assert.equal(await serverFileCount(a), 0);
    assert.equal(a.landed.length, 1);
  },

  'cancelling a file whose final request timed out and arrives much later': async (w) => {
    const d = await w.savedNote();
    const a = await w.attach(d, 'a.pdf');

    w.script = [{ kind: 'final', fault: 'late' }];
    await both(w, 2);
    await w.remove(a);
    await both(w, 3);
    assert.equal(
      w.store.files().find((f) => f.id === a.id),
      undefined,
    );
    await w.deliverLate();
    await w.finish();
    assert.equal(a.landed.length, 0);
  },

  'cancelling a new note after its reply was lost': async (w) => {
    const d = await w.draft();
    const a = await w.attach(d, 'a.pdf');

    await w.save(d);
    w.script = [{ kind: 'final', fault: 'lost' }];
    await both(w, 2);
    await w.stopNote(d, 'edit');
    await w.type(d);
    await w.finish();
    assert.equal(d.nodes.length, 1);
    assert.equal(await serverFileCount(a), 1);
    assert.equal(await serverNoteText(d), d.latest);
  },

  'cancelling a new note, editing it and saving again; the first request arrives last': async (
    w,
  ) => {
    const d = await w.draft();
    const a = await w.attach(d, 'a.pdf');

    await w.save(d);
    w.script = [{ kind: 'final', fault: 'late' }];
    await both(w, 2);
    await w.stopNote(d, 'edit');
    await both(w, 2);
    await w.type(d);
    await w.save(d);
    await both(w, 3);
    await w.deliverLate();
    await w.finish();
    assert.equal(d.nodes.length, 1);
    assert.equal(await serverFileCount(a), 1);
    assert.equal(await serverNoteText(d), d.latest);
  },

  'revision conflict on text while a file uploads': async (w) => {
    const d = await w.savedNote();
    const a = await w.attach(d, 'a.pdf');

    await w.otherEdit(d);
    await w.type(d);
    await both(w, 3);
    assert.equal(w.store.rows()[0].status, 'conflict');
    assert.equal(await serverFileCount(a), 1, 'the file must not wait for the conflict');
    await w.finish();
    assert.equal(await serverNoteText(d), d.latest);
  },

  'upload expires before the final request': async (w) => {
    const d = await w.draft();
    const a = await w.attach(d, 'a.pdf');
    const b = await w.attach(d, 'b.pdf');

    await w.save(d);
    await both(w, 2);
    w.expireUploads();
    await w.finish();
    assert.deepEqual(await Promise.all([a, b].map(serverFileCount)), [1, 1]);
  },

  'upload keeps expiring: three attempts, then Retry': async (w) => {
    const d = await w.savedNote();
    const a = await w.attach(d, 'a.pdf');

    w.mid = async (k, when) => {
      if (k === 'final' && when === 'before') w.expireUploads();
    };
    await both(w, 8);
    assert.equal(w.store.files().find((f) => f.id === a.id)?.status, 'failed');
    await w.finish();
    assert.equal(await serverFileCount(a), 1);
  },

  'name clash with a file another client attached': async (w) => {
    const d = await w.savedNote();

    await w.otherAttach(d, 'a.pdf');
    const a = await w.attach(d, 'a.pdf');

    await w.quiet();
    assert.equal(w.store.files().find((f) => f.id === a.id)?.reason, 'name_taken');
    await w.rename(a);
    await w.finish();
    assert.equal(await serverFileCount(a), 1);
  },

  'one-step Replace replaces an existing file atomically': async (w) => {
    const d = await w.savedNote();
    const a = await w.attach(d, 'a.pdf');

    await w.quiet();
    assert.equal(a.landed.length, 1);
    a.dropped = true;
    const b = await w.attach(d, 'a.pdf', a.landed[0]);

    await w.finish();
    assert.equal(await serverFileCount(a), 0);
    assert.equal(await serverFileCount(b), 1);
  },

  'two files with one name in a new note': async (w) => {
    const d = await w.draft();
    const a = await w.attach(d, 'a.pdf');
    const b = await w.attach(d, 'a.pdf');

    await w.save(d);
    await w.quiet();
    assert.equal(w.store.files().find((f) => f.id === b.id)?.reason, 'name_taken');
    assert.equal(d.nodes.length, 0);
    await w.rename(b);
    await w.finish();
    assert.deepEqual(await Promise.all([a, b].map(serverFileCount)), [1, 1]);
    assert.equal(d.nodes.length, 1);
  },

  'note name clash picks the next slug without uploading again': async (w) => {
    const first = await w.draft('Same');

    await w.save(first);
    await w.quiet();
    const d = await w.draft('Same');
    const a = await w.attach(d, 'a.pdf');

    await w.save(d);
    await w.finish();
    assert.equal(d.nodes.length, 1);
    assert.equal(await serverFileCount(a), 1);
    assert.equal(serverUploadCount(w, a), 1);
  },

  'remove a file and attach a new one with the same name at once': async (w) => {
    const d = await w.savedNote();
    const a = await w.attach(d, 'a.pdf');

    await w.quiet();
    await w.remove(a);
    const b = await w.attach(d, 'a.pdf');

    // Run handOff before drops so rule 12 must hold b back while removal is pending.
    await w.top('js', () => w.handoff.handOff());
    assert.equal(
      w.store.files().find((f) => f.id === b.id)?.jobId,
      null,
      'must wait for pending removal',
    );
    assert.equal(w.store.files().find((f) => f.id === b.id)?.status, 'waiting');
    await w.finish();
    assert.deepEqual(await Promise.all([a, b].map(serverFileCount)), [0, 1]);
  },

  'two lost replies in a row (file)': async (w) => {
    const d = await w.savedNote();
    const a = await w.attach(d, 'a.pdf');

    w.script = [
      { kind: 'final', fault: 'lost' },
      { kind: 'final', fault: 'lost' },
    ];
    await w.finish();
    assert.equal(a.landed.length, 1);
  },

  'two lost replies in a row (new note, with typing between)': async (w) => {
    const d = await w.draft();

    await w.attach(d, 'a.pdf');
    await w.save(d);
    w.script = [
      { kind: 'final', fault: 'lost' },
      { kind: 'final', fault: '504' },
    ];
    await both(w, 2);
    await w.type(d);
    await w.finish();
    assert.equal(d.nodes.length, 1);
    assert.equal(await serverNoteText(d), d.latest);
  },

  'two lost replies in a row (text, with typing between)': async (w) => {
    const d = await w.savedNote();

    await w.type(d);
    w.script = [
      { kind: 'text', fault: 'lost' },
      { kind: 'ask', fault: 'lost' },
    ];
    await both(w);
    await w.type(d);
    await w.finish();
    assert.equal(await serverNoteText(d), d.latest);
  },

  'three failures, app closed, then Retry': async (w) => {
    const d = await w.draft();
    const a = await w.attach(d, 'a.pdf');

    await w.save(d);
    w.script = [1, 2, 3].map(() => ({ kind: 'final', fault: 'lost' }));
    await both(w, 8);
    assert.equal(w.store.rows().find((r) => r.id === d.id)?.failed, true);
    await w.restart('app');
    await w.finish();
    assert.equal(d.nodes.length, 1);
    assert.equal(await serverFileCount(a), 1);
  },

  'connection drops half way through the bytes': async (w) => {
    const d = await w.savedNote();
    const a = await w.attach(d, 'a.pdf');

    w.script = [
      { kind: 'upload', fault: 'cut' },
      { kind: 'upload', fault: 'cut' },
    ];
    await w.finish();
    assert.equal(await serverFileCount(a), 1);
    assert.equal(serverUploadCount(w, a), 1);
  },

  'switching servers mid-job': async (w) => {
    const d = await w.savedNote();
    const a = await w.attach(d, 'a.pdf');

    await both(w);
    w.arm = { name: 'js:switch:after-wipe', skip: 0 };
    await w.top('js', () => w.switchTo('s2'));
    for (const j of w.native.runnable()) {
      await w.native.step(j.job_id);
      await w.check();
    }
    const e = await w.savedNote();
    const b = await w.attach(e, 'a.pdf');

    await w.finish();
    assert.equal(await serverFileCount(b), 1);
    assert.equal(a.landed.length, 1, 'the old job may still finish, on the old server');
  },

  'closing the old request loses its reply, then retries cleanly without reusing closed ID': async (
    w,
  ) => {
    const d = await w.draft();
    const a = await w.attach(d, 'a.pdf');
    const b = await w.attach(d, 'b.pdf');

    await w.save(d);
    w.script = [
      { kind: 'final', fault: '504' },
      { kind: 'final', fault: '504' },
      { kind: 'final', fault: '504' },
      { kind: 'ask', fault: 'lost' },
    ];
    await both(w, 8);
    assert.equal(w.store.rows().find((r) => r.id === d.id)?.failed, true);
    await w.remove(b);
    await w.save(d);
    await w.top('js', () => w.handoff.handOff());
    // Must have recorded closing=true before asking so it never resends the closed ID.
    assert.equal(w.store.rows().find((r) => r.id === d.id)?.closing, true);
    await w.finish();
    assert.equal(d.nodes.length, 1);
    assert.deepEqual(await Promise.all([a, b].map(serverFileCount)), [1, 0]);
  },

  'an older read arrives after a newer save': async (w) => {
    const d = await w.savedNote();

    await w.type(d);
    w.cache.clear();
    let once = false;

    w.mid = async (k, when) => {
      if (k === 'get' && when === 'after' && !once) {
        once = true;
        w.mid = null;
        await w.run('js', () => w.runner.runOnce());
      }
    };
    await w.type(d);
    await w.finish();
    assert.equal(await serverNoteText(d), d.latest);
  },

  'opening the new note from a list before the phone has read the result': async (w) => {
    const d = await w.draft();

    await w.attach(d, 'a.pdf');
    await w.save(d);
    await both(w, 1);
    for (const j of w.native.runnable()) await w.native.step(j.job_id);
    assert.equal(d.nodes.length, 1);
    await w.type(d);
    await w.type(d, true);
    await w.finish();
    assert.equal(d.nodes.length, 1);
    assert.equal(await serverNoteText(d), d.latest);
    assert.equal(w.store.rows().length, 0);
  },

  'retry on a two-file note skips the file that already uploaded': async (w) => {
    const d = await w.draft();
    const a = await w.attach(d, 'a.pdf');
    const b = await w.attach(d, 'b.pdf');

    await w.save(d);
    // Let the first file upload succeed, then fail the second upload until the job stops for Retry.
    w.script = [
      { kind: 'upload', fault: 'ok' },
      { kind: 'upload', fault: '504' },
      { kind: 'upload', fault: '504' },
      { kind: 'upload', fault: '504' },
    ];
    await both(w, 12);
    assert.equal(w.store.rows().find((r) => r.id === d.id)?.failed, true);
    assert.notEqual(w.store.files().find((f) => f.id === a.id)?.uploadId, null);
    assert.equal(w.store.files().find((f) => f.id === b.id)?.uploadId, null);
    assert.equal(serverUploadCount(w, a), 1);
    assert.equal(serverUploadCount(w, b), 0);

    await w.save(d);
    await w.finish();
    assert.equal(d.nodes.length, 1);
    assert.deepEqual(await Promise.all([a, b].map(serverFileCount)), [1, 1]);
    assert.equal(serverUploadCount(w, a), 1);
    assert.equal(serverUploadCount(w, b), 1);
  },
};

const CRASH_POINTS = [
  'native:journal:before-write',
  'native:journal:after-write',
  'native:upload:before-send',
  'native:upload:after-server-stored',
  'native:upload:after-recorded',
  'native:final:before-send',
  'native:final:after-commit-before-journal',
  'js:cancel:after-intent',
  'js:switch:after-wipe',
  'js:apply:before',
  'js:apply:after-before-ack',
  'js:ack:after',
  'js:settle:after-answer',
  'js:handoff:after-mark-before-enqueue',
  'js:handoff:after-enqueue',
  'js:text:before-send',
  'js:text:after-commit-before-apply',
  'js:text:after-apply',
  'js:cancel:before-finish',
  'js:delete:after-commit',
];

const NAMES = ['a.pdf', 'b.pdf', 'c.pdf'];
const FAULTS = ['lost', 'lost', 'late', 'late', 'not_sent', '504', 'garbled', 'cut'];
const OPS = [
  ['pass-js', 16],
  ['native', 18],
  ['type', 12],
  ['draft', 2],
  ['attach', 7],
  ['save', 7],
  ['stop', 2],
  ['discard', 0.5],
  ['remove', 4],
  ['rename', 2],
  ['retry', 3],
  ['resolve', 2],
  ['other-edit', 3],
  ['other-attach', 1],
  ['other-archive', 0.15],
  ['expire', 1],
  ['late', 6],
  ['offline', 2],
  ['kill', 2],
  ['switch', 0.25],
  ['list-open', 1.5],
];
const TOTAL_WEIGHT = OPS.reduce((n, [, x]) => n + x, 0);
const MID_OPS = [
  'type',
  'type',
  'attach',
  'stop',
  'remove',
  'other-edit',
  'native',
  'pass-js',
  'expire',
  'kill',
  'late',
];

const pickOp = (r) => {
  let x = r * TOTAL_WEIGHT;

  for (const [op, n] of OPS) {
    if ((x -= n) < 0) return op;
  }

  return 'pass-js';
};

const actionsOf = (seed) => {
  const r = rngOf(seed);

  return Array.from({ length: 25 + Math.floor(r() * 35) }, () => [
    pickOp(r()),
    Math.floor(r() * 2 ** 32),
  ]);
};

const act = async (w, op, r, nested) => {
  const one = (list) => list[Math.floor(r() * list.length)];
  const docs = w.docs.filter((d) => d.server === w.server && !d.discarded);
  const d = one(docs);
  const i = one(
    [...w.intents.values()].filter((x) => x.doc.server === w.server && !x.doc.discarded),
  );

  if (!nested) {
    const flaky = r() < 0.5 ? 0.35 : 0;

    w.plan = () => (r() < flaky ? one(FAULTS) : 'ok');
    w.mid =
      r() < 0.4
        ? async () => {
            if (r() < 0.6) await act(w, one(MID_OPS), r, true);
          }
        : null;
    if (r() < 0.25) w.arm = { name: one(CRASH_POINTS), skip: r() < 0.8 ? 0 : 1 };
  }

  const js = (body) => (nested ? w.run('js', body) : w.top('js', body));
  const nat = (body) => (nested ? w.run('native', body) : w.top('native', body));

  switch (op) {
    case 'pass-js':
      return js(async () => {
        for (const fn of [
          () => w.handoff.reconcile(),
          () => w.handoff.handOff(),
          () => w.runner.runOnce(),
        ]) {
          if (r() < 0.8) await fn();
        }
      });
    case 'native': {
      const j = one(w.native.runnable());

      return j && nat(() => w.native.step(j.job_id));
    }
    case 'type':
      return d && js(() => w.type(d));
    case 'list-open': {
      if (!d?.nodes[0]) return;
      const row = w.store.rows().find((x) => x.id === d.id);

      return row?.op === 'create' && js(() => w.type(d, true));
    }
    case 'draft':
      return w.draft('Trip');
    case 'attach':
      return d && w.attach(d, one(NAMES));
    case 'save':
      return d && w.save(d);
    case 'stop':
      return d && js(() => w.stopNote(d, 'edit'));
    case 'discard':
      return d && js(() => w.stopNote(d, 'discard'));
    case 'remove':
      return i && js(() => w.remove(i));
    case 'rename':
      return i && w.rename(i);
    case 'retry':
      return i && w.retryFile(i.id);
    case 'resolve': {
      const row = one(w.store.rows().filter((x) => x.status === 'conflict'));

      return row && js(() => w.keepMine(row.id));
    }
    case 'other-edit':
      return d && w.otherEdit(d);
    case 'other-attach':
      return d && w.otherAttach(d, one(NAMES));
    case 'other-archive':
      return d && w.otherArchive(d);
    case 'expire':
      return w.expireUploads();
    case 'late':
      return w.deliverLate(Math.floor(r() * w.late.length));
    case 'offline':
      w.online = !w.online;
      w.say(w.online ? 'online' : 'offline');

      return;
    case 'kill':
      w.say('app killed');
      if (nested) throw Object.assign(new Crash('app'), { actor: 'app' });

      return w.restart('app');
    case 'switch':
      return js(() => w.switchTo(w.server.name === 's1' ? 's2' : 's1'));
    default:
      return;
  }
};

export const runSeed = (servers, rules, seed) =>
  using(servers, rules, async (w) => {
    try {
      await w.savedNote();
      for (const [op, a] of actionsOf(seed)) {
        await act(w, op, rngOf(a), false);
        w.arm = null;
        await w.check();
      }
      const r = rngOf(seed ^ 0x5bd1e995);

      await w.finish((n) => Math.floor(r() * n));

      return { ok: true };
    } catch (e) {
      if (!(e instanceof Violation)) throw e;

      return { ok: false, kind: e.kind, message: e.message, log: w.log };
    }
  });

describe('WT-05 hand-over harness against real backend', () => {
  it('passes every scripted hand-over case', async () => {
    await withTwoServers(async (servers) => {
      for (const [name, body] of Object.entries(SCRIPTED_CASES)) {
        await using(servers, FINAL_RULES, async (w) => {
          try {
            await body(w);
          } catch (e) {
            throw new Error(
              `scripted case "${name}" failed: ${e.message}\n${w.log.map((l) => `  ${l}`).join('\n')}`,
              { cause: e },
            );
          }
        });
      }
    });
  });

  it('recovers from one crash at every crash point', async () => {
    const FLOWS = {
      'file on a saved note': async (w) => {
        const d = await w.savedNote();

        await w.type(d);

        return [d, [await w.attach(d, 'a.pdf')]];
      },
      'new note, two files': async (w) => {
        const d = await w.draft();
        const fs = [await w.attach(d, 'a.pdf'), await w.attach(d, 'b.pdf')];

        await w.save(d);

        return [d, fs];
      },
      'cancel after a lost reply': async (w) => {
        const d = await w.savedNote();
        const f = await w.attach(d, 'a.pdf');

        w.script = [{ kind: 'final', fault: 'lost' }];
        await both(w, 2);

        return [d, [f], () => w.remove(f)];
      },
      'cancel a new note': async (w) => {
        const d = await w.draft();
        const f = await w.attach(d, 'a.pdf');

        await w.save(d);
        w.script = [{ kind: 'final', fault: 'lost' }];
        await both(w, 2);

        return [d, [f], () => w.stopNote(d, 'edit')];
      },
      'cancel a new note before it is sent': async (w) => {
        const d = await w.draft();
        const f = await w.attach(d, 'a.pdf');

        await w.save(d);
        await both(w);

        return [d, [f], () => w.stopNote(d, 'edit')];
      },
      'remove an attached file': async (w) => {
        const d = await w.savedNote();
        const f = await w.attach(d, 'a.pdf');

        await w.quiet();

        return [d, [f], () => w.remove(f)];
      },
      'switch servers mid-upload': async (w) => {
        const d = await w.savedNote();
        const f = await w.attach(d, 'a.pdf');

        await both(w);

        return [d, [f], () => w.switchTo('s2')];
      },
    };

    await withTwoServers(async (servers) => {
      const reached = new Set();

      for (const point of CRASH_POINTS) {
        for (const [flowName, make] of Object.entries(FLOWS)) {
          if (reached.has(point)) break;
          await using(servers, FINAL_RULES, async (w) => {
            const [d, files, action] = await make(w);
            let crashed = false;

            for (let i = 0; i < 12; i += 1) {
              w.arm = { name: point, skip: 0 };
              const before = w.log.length;

              if (i === 0 && action) await w.top('js', action);
              else if (i % 2) await w.top('js', () => w.js1());
              else {
                const j = w.native.runnable()[0];

                if (j) await w.top('native', () => w.native.step(j.job_id));
              }
              await w.check();
              if (w.log.slice(before).some((l) => l.startsWith('CRASH'))) {
                crashed = true;
                break;
              }
            }
            if (!crashed) return;
            reached.add(point);
            await w.finish();
            for (const f of files) {
              if (!f.dropped && !d.discarded) {
                const onPhone = w.store.files().some((x) => x.id === f.id);

                assert.equal(onPhone ? 1 : await serverFileCount(f), 1, `${flowName} / ${point}`);
              }
            }
          });
        }
      }

      const missed = CRASH_POINTS.filter((p) => !reached.has(p));

      assert.deepEqual(missed, [], `crash points never reached: ${missed.join(', ')}`);
    });
  });

  it('holds invariants across seeded random sequences', async () => {
    const count =
      process.env['RAPHAEL_LONG_FUZZ'] === '1'
        ? Number(process.env['RAPHAEL_FUZZ_COUNT'] ?? '200')
        : 20;
    const firstSeed = Number(process.env['RAPHAEL_FUZZ_SEED'] ?? '1');

    await withTwoServers(async (servers) => {
      for (let seed = firstSeed; seed < firstSeed + count; seed += 1) {
        const result = await runSeed(servers, FINAL_RULES, seed);

        assert.equal(
          result.ok,
          true,
          result.ok
            ? ''
            : `seed ${String(seed)} violated ${result.kind}: ${result.message}\n${result.log.map((l) => `  ${l}`).join('\n')}`,
        );
      }
    });
  });

  it('redacts filenames and raw messages in hand-over logs while preserving error codes and never throwing on malformed keys', async () => {
    const { createHandoff } = await import('../src/modules/unsent/handoff.ts');
    const { codedError } = await import('../src/infrastructure/errors.ts');
    const { MIGRATIONS, openUnsentStore } = await import('../src/modules/unsent/store.ts');
    const { migrate } = await import('../src/infrastructure/sqlite/migrate.ts');
    const { openNodeDatabase } = await import('./support/node-sqlite.mjs');

    const db = await openNodeDatabase(':memory:');
    await migrate(db, MIGRATIONS);
    const store = await openUnsentStore(db);
    const logs = [];
    const malformedKey = '../bad/secret-medical-record.pdf';

    // Insert a pending file with a malformed staging key and hand it off with a landed result.
    await store.transact(async (tx) => {
      await tx.putFile({
        id: 'file-redact-1',
        owner: { parent: { id: 10, type: 'project' } },
        stagingKey: malformedKey,
        fileName: 'secret-medical-record.pdf',
        mediaType: 'application/pdf',
        sizeBytes: 12,
        replaces: null,
        uploadId: 1,
        status: 'waiting',
        reason: null,
        error: null,
        clashHolder: null,
        requestId: 'req-redact-1',
        requestSent: true,
        closing: false,
        jobId: 'job-redact-1',
        jobSpec: null,
        dropped: false,
        createdAt: 1,
      });
    });

    let acknowledged = false;
    const handoff = createHandoff({
      store,
      staging: {
        copyToStaging: async () => ({ sizeBytes: 12 }),
        resolveStagingUri: (k) => `file:///staging/${k}`,
        existsInStaging: async () => true,
        removeFromStaging: async () => {
          throw codedError(
            'Could not remove /var/mobile/raphael-staging/secret-medical-record.pdf',
            'ERR_FS_REMOVE',
          );
        },
        listStagingIds: async () => [],
        removeStagingId: async () => undefined,
        clearStaging: async () => undefined,
      },
      transfer: {
        setCredential: async () => undefined,
        clearCredential: async () => undefined,
        enqueue: async () => {
          throw codedError('Native enqueue failed for secret-medical-record.pdf', 'ERR_BG_ENQUEUE');
        },
        cancel: async () => undefined,
        jobs: async () => [
          {
            jobId: 'job-redact-1',
            uploads: { 'file-redact-1': 1 },
            finalMayHaveBeenSent: true,
            result: {
              kind: 'answered',
              fileId: null,
              status: 201,
              body: JSON.stringify({
                entity: {
                  id: 99,
                  type: 'resource',
                  kind: 'file',
                  parentId: 10,
                  slug: 'secret-medical-record.pdf',
                  title: 'secret-medical-record.pdf',
                  description: '',
                  tags: [],
                  revision: 1,
                  archived: false,
                  createdAt: '2026-01-01T00:00:00.000Z',
                  updatedAt: '2026-01-01T00:00:00.000Z',
                  file: {
                    fileName: 'secret-medical-record.pdf',
                    mediaType: 'application/pdf',
                    sizeBytes: 12,
                  },
                },
              }),
            },
          },
        ],
        acknowledge: async () => {
          acknowledged = true;
        },
        resume: async () => undefined,
        onChange: () => () => undefined,
      },
      session: () => ({ activation: 1, endpoint: 'http://127.0.0.1:9', transport: {} }),
      online: () => true,
      isSealed: () => false,
      now: () => 1000,
      uuid: () => 'new-id',
      prepareUpload: () => ({ ok: true, value: { url: '', method: 'POST', headers: {} } }),
      prepareFileCreate: () => ({
        ok: true,
        value: { url: '', method: 'POST', headers: {}, body: '{}' },
      }),
      prepareNoteCreate: () => ({
        ok: true,
        value: { url: '', method: 'POST', headers: {}, body: '{}' },
      }),
      readCreateAnswer: (raw) => ({ ok: true, value: JSON.parse(raw.body) }),
      settle: async () => ({ ok: true, value: { state: 'absent' } }),
      onNoteLanded: () => undefined,
      onFileLanded: () => undefined,
      refresh: () => undefined,
      log: (msg) => logs.push(msg),
    });

    await handoff.reconcile();
    assert.equal(acknowledged, true, 'unlink error on malformed key must not abort acknowledge');
    assert.ok(logs.length > 0, 'expected unlink failure warning');
    for (const line of logs) {
      assert.ok(!line.includes('secret-medical-record.pdf'), `filename leaked: ${line}`);
      assert.ok(!line.includes('/var/mobile'), `path leaked: ${line}`);
      assert.ok(line.includes('ERR_FS_REMOVE'), `expected safe error code in: ${line}`);
    }
    await db.close();
  });
});
