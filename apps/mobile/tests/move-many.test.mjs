/**
 * Moving several things, and above all what it must never do: delete a file nobody chose to.
 *
 * The server here keeps one set of names per place, refuses a taken one, and deletes what a move is
 * told to replace, so a wrong choice shows as a file that is gone.
 */

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import { installNativeStubs } from './support/native-stub-loader.mjs';

const hooks = installNativeStubs();
after(() => hooks.deregister());

const { moveAnswered, moveMany } = await import('../src/modules/capture/client/move-many.ts');

const HERE = 50;

const file = (id, slug, parentId) => ({
  id,
  kind: 'file',
  title: slug,
  slug,
  revision: 1,
  parentId,
  mediaType: 'application/pdf',
});

const offline = { kind: 'timeout', effect: 'write', delivery: 'unknown', message: 'timed out' };

/** `loses` are moves that happen, and whose answer never arrives. */
const place = (nodes, { loses = [], unreadable = false } = {}) => {
  const stored = new Map(nodes.map((entry) => [entry.id, { ...entry }]));
  const sent = [];
  let reads = 0;

  return {
    stored,
    sent,
    reads: () => reads,
    send: async (item, change) => {
      sent.push({ id: item.id, ...change });
      const node = stored.get(item.id);
      const slug = change.slug ?? node.slug;
      const holder = [...stored.values()].find(
        (entry) => entry.parentId === HERE && entry.slug === slug && entry.id !== item.id,
      );

      if (holder !== undefined && change.replaces !== holder.id) {
        return {
          kind: 'http',
          status: 409,
          code: 'slug_conflict',
          effect: 'write',
          delivery: 'answered',
          message: 'That ID is taken.',
          details: { blocking: { id: holder.id, type: 'resource', kind: holder.kind } },
        };
      }
      if (holder !== undefined) stored.delete(holder.id);
      stored.set(item.id, { ...node, parentId: HERE, slug });

      return loses.includes(item.id) ? offline : null;
    },
    readNames: async () => {
      reads += 1;
      if (unreadable) return { fresh: false, names: [] };

      return {
        fresh: true,
        names: [...stored.values()]
          .filter((entry) => entry.parentId === HERE)
          .map(({ id, slug, kind, mediaType }) => ({
            slug,
            holder: kind === 'file' ? { kind, id, archived: false, mediaType } : { kind },
          })),
      };
    },
  };
};

const run = (server, items) =>
  moveMany({ items, parentId: HERE, send: server.send, readNames: server.readNames });

describe('two chosen files with the same slug', () => {
  for (const unreadable of [false, true]) {
    const how = unreadable ? 'when the names cannot be read' : 'from different places';

    it(`both move, and neither is deleted, ${how}`, async () => {
      const items = [file(1, 'report.pdf', 10), file(2, 'report.pdf', 20)];
      const server = place(items, { unreadable });
      const result = await run(server, items);

      assert.deepEqual(result.moved, [1, 2]);
      assert.deepEqual(result.clashes, [], 'nobody is asked');
      assert.equal(server.stored.size, 2);
      assert.equal(server.stored.get(2).slug, 'report-2.pdf');
      assert.ok(server.sent.every((entry) => entry.replaces === undefined));
    });

    it(`neither is deleted when the first one’s answer is lost, ${how}`, async () => {
      const items = [file(1, 'report.pdf', 10), file(2, 'report.pdf', 20)];
      const server = place(items, { loses: [1], unreadable });
      const result = await run(server, items);

      assert.deepEqual(
        result.failed.map(({ id }) => id),
        [1],
        'this phone cannot know that it moved',
      );
      assert.deepEqual(result.moved, [2]);
      assert.deepEqual(result.clashes, []);
      assert.equal(server.stored.size, 2);
      assert.ok(server.sent.every((entry) => entry.replaces === undefined));
    });
  }

  it('neither is deleted when one was already there', async () => {
    const items = [file(1, 'report.pdf', HERE), file(2, 'report.pdf', 20)];
    const server = place(items);
    const result = await run(server, items);

    assert.deepEqual(result.moved, [1, 2], 'one already there counts as done');
    assert.deepEqual(
      server.sent.map(({ id }) => id),
      [2, 2],
    );
    assert.equal(server.stored.size, 2);
  });

  it('are both asked about when something else has the slug', async () => {
    const items = [file(1, 'report.pdf', 10), file(2, 'report.pdf', 20)];
    const server = place([...items, file(9, 'report.pdf', HERE)]);
    const result = await run(server, items);

    assert.deepEqual(
      result.clashes.map(({ item, holder }) => [item.id, holder.id]),
      [
        [1, 9],
        [2, 9],
      ],
    );
    assert.equal(server.reads(), 1);
  });
});

describe('the rest of a move', () => {
  it('goes on past a failure, and counts a note refused for its slug as one', async () => {
    const note = { ...file(1, 'plan', 10), kind: 'note' };
    const items = [note, file(2, 'b.pdf', 10)];
    const server = place([...items, { ...file(9, 'plan', HERE), kind: 'note' }]);
    const result = await run(server, items);

    assert.deepEqual(
      result.failed.map(({ id, failure }) => [id, failure.code]),
      [[1, 'slug_conflict']],
    );
    assert.deepEqual(result.moved, [2]);
    assert.equal(server.reads(), 0, 'nothing needed looking up');
  });

  it('never offers up a file from memory that the refusal did not name', async () => {
    const items = [file(1, 'report.pdf', 10)];
    const server = place([...items, file(9, 'report.pdf', HERE)]);
    const result = await moveMany({
      items,
      parentId: HERE,
      send: server.send,
      readNames: async () => ({
        fresh: false,
        names: [{ slug: 'report.pdf', holder: { kind: 'file', id: 77, archived: false } }],
      }),
    });

    assert.equal(result.clashes[0].holder.id, 9);
  });

  it('retries under its own slug when the place says it is free after all', async () => {
    const items = [file(1, 'report.pdf', 10)];
    const server = place([...items, file(9, 'report.pdf', HERE)]);
    const result = await moveMany({
      items,
      parentId: HERE,
      send: server.send,
      readNames: () => {
        server.stored.delete(9);

        return server.readNames();
      },
    });

    assert.deepEqual(result.moved, [1]);
    assert.equal(server.stored.get(1).slug, 'report.pdf');
  });

  it('carries out what was chosen, and leaves a skipped one alone', async () => {
    const items = [file(1, 'a.pdf', 10), file(2, 'b.pdf', 10), file(3, 'c.pdf', 10)];
    const server = place([...items, file(8, 'a.pdf', HERE), file(9, 'b.pdf', HERE)]);
    const result = await moveAnswered(
      [
        { item: items[0], change: { replaces: 8 } },
        { item: items[1], change: { slug: 'b-2.pdf' } },
        { item: items[2], change: null },
      ],
      server.send,
    );

    assert.deepEqual(result, { moved: [1, 2], failed: [] });
    assert.equal(server.stored.has(8), false, 'the one replaced on purpose');
    assert.ok(server.stored.has(9));
    assert.equal(server.stored.get(3).parentId, 10);
  });

  it('counts a slug taken again meanwhile as a failure, without trying others', async () => {
    const items = [file(1, 'a.pdf', 10)];
    const server = place([...items, file(8, 'a-2.pdf', HERE)]);
    const result = await moveAnswered(
      [{ item: items[0], change: { slug: 'a-2.pdf' } }],
      server.send,
    );

    assert.equal(result.failed.length, 1);
    assert.equal(server.sent.length, 1);
  });
});
