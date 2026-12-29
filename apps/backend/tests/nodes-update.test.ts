import assert from 'node:assert/strict';
import test from 'node:test';

import {
  RevisionConflict,
  archiveNode,
  createNode as createNodeRaw,
  getNode,
  moveNode,
  restoreNode,
  toPublicError,
  updateNode,
} from '../src/modules/nodes/index.ts';
import {
  clockAt,
  EMPTY_BODY,
  expectLeft,
  expectRight,
  fieldsOf,
  one,
  runNodes,
  seedUploads,
  withDerivedSlug,
  withMigrated,
} from './support.ts';

const createNode = (request: unknown) => createNodeRaw(withDerivedSlug(request));

/**
 * The revision-guarded write.
 *
 * Two properties are asserted more insistently than the rest, because they are what "safely" means in
 * this story. A refused update leaves the row exactly as it was - not mostly, not except for the
 * timestamp - and a stale revision is refused *before* any content is looked at, so a caller whose
 * write is already lost is told that rather than being told their body was unacceptable.
 */

type Connection = Parameters<typeof runNodes>[0];

const AT = 1_700_000_000_000;

const update = (connection: Connection, request: unknown, clock = clockAt(AT)) =>
  runNodes(connection, updateNode(request), clock);

const create = (connection: Connection, request: unknown) =>
  expectRight(runNodes(connection, createNode(request))).entity;

/** Every stored column an update can touch, plus the two it must not invent. */
interface StoredRow {
  readonly title: string;
  readonly description: string;
  readonly slug: string;
  readonly revision: number;
  readonly tags: string;
  readonly active: number;
  readonly body: string;
  readonly bodyText: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

const stored = (connection: Connection, id: number): StoredRow =>
  one<StoredRow>(
    connection.db,
    `SELECT title, description, slug, revision, tags, active, body,
            body_text AS bodyText, created_at AS createdAt, updated_at AS updatedAt
     FROM nodes WHERE id = ?`,
    id,
  );

const note = (connection: Connection, title: string, extra: object = {}) =>
  create(connection, {
    type: 'resource',
    kind: 'note',
    parent: { path: '/work' },
    title,
    ...extra,
  });

test('a title-only update changes the title, the revision and the timestamp, and nothing else', () => {
  withMigrated('update-title', (connection) => {
    const created = note(connection, 'Draft', {
      description: 'A note',
      body: { value: '# Heading' },
    });
    const before = stored(connection, created.id);

    const at = 1_700_000_999_000;
    const response = expectRight(
      update(
        connection,
        { target: { id: created.id }, revision: created.revision, title: 'Renamed' },
        clockAt(at),
      ),
    );

    assert.equal(response.entity.title, 'Renamed');
    assert.equal(response.entity.revision, 2);

    const after = stored(connection, created.id);
    assert.equal(after.title, 'Renamed');
    assert.equal(after.revision, before.revision + 1);
    assert.equal(after.updatedAt, at, 'updated_at takes the instant the row was written');
    assert.equal(after.createdAt, before.createdAt, 'created_at is not touched');
    assert.equal(after.description, before.description);
    assert.equal(after.slug, before.slug, 'a title change never touches the slug');
    assert.equal(after.body, before.body);
    assert.equal(after.bodyText, before.bodyText, 'body_text is re-derived only for a new body');

    // The operation's own answer and a later read agree, which is the whole of "returns the resulting
    // entity": there is no state the response describes that a subsequent read would contradict.
    const fetched = expectRight(runNodes(connection, getNode({ target: { id: created.id } })));
    assert.deepEqual(response.entity, fetched.entity);
  });
});

test('an omitted field is left alone and a supplied empty one clears', () => {
  withMigrated('update-clear', (connection) => {
    const created = note(connection, 'Draft', { description: 'Explains the thing' });

    const response = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: created.revision,
        description: '',
      }),
    );

    assert.equal(response.entity.description, '');
    assert.equal(response.entity.title, 'Draft', 'an omitted title is unchanged');
    assert.equal(stored(connection, created.id).description, '');
  });
});

test('a slug change moves the address, and re-submitting the current one changes nothing', () => {
  withMigrated('update-slug', (connection) => {
    const created = note(connection, 'Draft');

    const moved = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: created.revision,
        slug: 'final-draft',
      }),
    );
    assert.equal(moved.entity.slug, 'final-draft');

    const fetched = expectRight(
      runNodes(connection, getNode({ target: { path: '/work/final-draft' } })),
    );
    assert.equal(fetched.entity.id, created.id);

    // A row does not conflict with its own index entry, so this needs no self-exclusion anywhere.
    const same = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: moved.entity.revision,
        slug: 'final-draft',
      }),
    );
    assert.equal(same.entity.slug, 'final-draft');
    assert.equal(same.entity.revision, 2, 'a value equal to the stored one is not a write');
    assert.equal(same.changed, false);
  });
});

test('a new body is stored canonically and its plain text re-derived', () => {
  withMigrated('update-body', (connection) => {
    const created = note(connection, 'Draft', { body: { value: 'original text' } });

    const response = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: created.revision,
        body: { value: '# Replacement' },
      }),
    );

    assert.deepEqual(response.entity.body, { format: 'markdown', value: '# Replacement' });
    const after = stored(connection, created.id);
    assert.equal(after.bodyText, 'Replacement');
    assert.equal(after.body.includes('heading'), true);
  });
});

test('an explicitly empty body clears to the canonical empty document', () => {
  withMigrated('update-body-empty', (connection) => {
    const created = note(connection, 'Draft', { body: { value: 'something' } });

    const response = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: created.revision,
        body: { value: '' },
      }),
    );

    assert.deepEqual(response.entity.body, { format: 'markdown', value: '' });
    const after = stored(connection, created.id);
    assert.equal(after.body, EMPTY_BODY, 'the same document the seed migration writes');
    assert.equal(after.bodyText, '', 'read and found empty, which is not the same as underived');
  });
});

test('a TipTap body is accepted, and the response format is the one that was asked for', () => {
  withMigrated('update-body-tiptap', (connection) => {
    const created = note(connection, 'Draft');

    const response = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: created.revision,
        body: {
          format: 'tiptap',
          value: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Written' }] }],
          },
        },
        format: 'tiptap',
      }),
    );

    assert.equal(response.entity.body.format, 'tiptap');
    assert.equal(stored(connection, created.id).bodyText, 'Written');
  });
});

test('an unsupported body is refused and the entity is untouched', () => {
  withMigrated('update-body-unsupported', (connection) => {
    const created = note(connection, 'Draft');
    const before = stored(connection, created.id);

    const error = expectLeft(
      update(connection, {
        target: { id: created.id },
        revision: created.revision,
        title: 'Renamed',
        body: { format: 'tiptap', value: { type: 'doc', content: [{ type: 'unknown-block' }] } },
      }),
    );

    assert.equal(toPublicError(error).code, 'unsupported_content');
    assert.deepEqual(stored(connection, created.id), before, 'an invalid edit changes nothing');
  });
});

test('a combined update is one fact: a colliding slug leaves the title unchanged', () => {
  withMigrated('update-atomic', (connection) => {
    const alpha = note(connection, 'Alpha');
    const beta = note(connection, 'Beta');
    const before = stored(connection, beta.id);

    const error = expectLeft(
      update(connection, {
        target: { id: beta.id },
        revision: beta.revision,
        title: 'Renamed',
        slug: 'alpha',
      }),
    );

    const published = toPublicError(error);
    assert.equal(published.code, 'slug_conflict');
    assert.equal(published.message, 'That slug is already used here.');
    assert.deepEqual(published.details, {
      field: 'slug',
      reason: 'sibling',
      blocking: { id: alpha.id, type: 'resource', kind: 'note' },
    });
    assert.deepEqual(stored(connection, beta.id), before);
  });
});

test('a stale revision is reported before the body content is judged', () => {
  withMigrated('update-stale', (connection) => {
    const created = note(connection, 'Draft');
    expectRight(
      update(connection, { target: { id: created.id }, revision: created.revision, title: 'One' }),
    );
    const before = stored(connection, created.id);

    // The body is converted before the write transaction opens, but its refusal waits for the
    // revision check, so a resend after a committed update still meets `revision_conflict`.
    const error = expectLeft(
      update(connection, {
        target: { id: created.id },
        revision: created.revision,
        title: 'Two',
        body: { format: 'tiptap', value: { type: 'doc', content: [{ type: 'unknown-block' }] } },
      }),
    );

    assert.equal(error._tag, 'RevisionConflict');
    assert.deepEqual(stored(connection, created.id), before);
  });
});

test('a revision ahead of the row conflicts too', () => {
  withMigrated('update-ahead', (connection) => {
    const created = note(connection, 'Draft');

    const error = expectLeft(
      update(connection, {
        target: { id: created.id },
        revision: created.revision + 1,
        title: 'Renamed',
      }),
    );

    // Nobody can legitimately hold a revision the row has not reached. Without this precondition the
    // compare-and-set could match a row the operation never read, and the response would describe a
    // state nothing inspected.
    assert.equal(error._tag, 'RevisionConflict');
    assert.deepEqual(fieldsOf(error), { current: created.revision });
  });
});

test('what an update cannot change is refused, naming the field only when it is ours', () => {
  withMigrated('update-unpatchable', (connection) => {
    const created = note(connection, 'Draft');
    const base = { target: { id: created.id }, revision: created.revision };

    for (const [field, value, expected] of [
      ['parentId', 1, 'The request was not valid.'],
      ['id', 4, 'The request was not valid.'],
      ['parent', { path: '/personal' }, 'The parent is not valid.'],
      ['type', 'area', 'The type is not valid.'],
      ['kind', 'note', 'The kind is not valid.'],
      ['metadata', { a: 1 }, 'The metadata is not valid.'],
    ] as const) {
      const error = expectLeft(update(connection, { ...base, title: 'Renamed', [field]: value }));
      const published = toPublicError(error);
      assert.equal(published.code, 'invalid_input', field);
      assert.equal(published.message, expected, field);
      assert.deepEqual(stored(connection, created.id).title, 'Draft');
    }
  });
});

test('an envelope that changes nothing is refused as the request as a whole', () => {
  withMigrated('update-empty', (connection) => {
    const created = note(connection, 'Draft');

    const error = expectLeft(
      update(connection, { target: { id: created.id }, revision: created.revision }),
    );

    assert.deepEqual(fieldsOf(error), { reason: 'invalid' });
  });
});

test('tags replace the stored list, in submitted order, and an empty list clears it', () => {
  withMigrated('update-tags', (connection) => {
    const created = note(connection, 'Draft', { tags: ['alpha', 'beta'] });

    const replaced = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: created.revision,
        tags: ['gamma', 'alpha'],
      }),
    ).entity;
    assert.deepEqual(replaced.tags, ['gamma', 'alpha']);
    assert.deepEqual(stored(connection, created.id).tags, '["gamma","alpha"]');

    const untouched = expectRight(
      update(connection, { target: { id: created.id }, revision: replaced.revision, title: 'X' }),
    ).entity;
    assert.deepEqual(untouched.tags, ['gamma', 'alpha'], 'an omitted list keeps the stored one');

    const cleared = expectRight(
      update(connection, { target: { id: created.id }, revision: untouched.revision, tags: [] }),
    ).entity;
    assert.deepEqual(cleared.tags, []);
  });
});

test('a container and a note accept the same envelope', () => {
  withMigrated('update-container', (connection) => {
    const project = create(connection, {
      type: 'project',
      parent: { path: '/work' },
      title: 'Migration',
    });

    const response = expectRight(
      update(connection, {
        target: { id: project.id },
        revision: project.revision,
        title: 'Migration, phase two',
        tags: ['planning'],
      }),
    ).entity;

    assert.equal(response.type, 'project');
    assert.equal(response.kind, null);
    assert.equal(response.title, 'Migration, phase two');
    assert.deepEqual(response.tags, ['planning']);
  });
});

/**
 * The active selection.
 *
 * Written through this operation and no other, so everything the revision guard already provides
 * applies to it unchanged. The wire field is desired state, never a toggle: submitting the state that
 * is already stored is an ordinary successful write, which is exactly what makes the guard meaningful.
 */

const project = (connection: Connection, title: string, slug?: string) =>
  create(connection, {
    type: 'project',
    parent: { path: '/work' },
    title,
    ...(slug === undefined ? {} : { slug }),
  });

test('a project is selected and deselected through the ordinary update envelope', () => {
  withMigrated('update-active', (connection) => {
    const created = project(connection, 'Migration');
    assert.equal(created.active, false, 'a project is created inactive');

    const activated = expectRight(
      update(connection, { target: { id: created.id }, revision: created.revision, active: true }),
    ).entity;
    assert.equal(activated.active, true);
    assert.equal(activated.revision, created.revision + 1);
    assert.equal(stored(connection, created.id).active, 1);

    const deactivated = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: activated.revision,
        active: false,
      }),
    ).entity;
    assert.equal(deactivated.active, false);
    assert.equal(stored(connection, created.id).active, 0);
  });
});

test('selecting a project that is already selected changes nothing and keeps the revision', () => {
  withMigrated('update-active-again', (connection) => {
    const created = project(connection, 'Migration');
    const first = expectRight(
      update(
        connection,
        { target: { id: created.id }, revision: created.revision, active: true },
        clockAt(AT),
      ),
    ).entity;
    const afterFirst = stored(connection, created.id);

    // The same desired state, submitted again. Nothing differs, so nothing is written: the revision
    // and the update time stay, and a caller holding the revision it read is not handed a needless
    // conflict on its next write.
    const answer = expectRight(
      update(
        connection,
        { target: { id: created.id }, revision: first.revision, active: true },
        clockAt(AT + 1_000),
      ),
    );
    const again = answer.entity;

    const afterSecond = stored(connection, created.id);
    assert.equal(answer.changed, false);
    assert.equal(again.active, true);
    assert.deepEqual(afterSecond, afterFirst);
    assert.equal(again.revision, first.revision);
    assert.equal(again.updatedAt, first.updatedAt);

    // And what the write answered is what a later read answers, so nothing was published that the
    // row does not hold.
    const read = expectRight(runNodes(connection, getNode({ target: { id: created.id } }))).entity;
    assert.deepEqual(read, again);
  });
});

test('a stale caller is told they are stale before they are told the field does not apply', () => {
  withMigrated('update-active-stale', (connection) => {
    // An area, so both refusals are available; the ordering is what decides which one is reported.
    const area = create(connection, { type: 'area', parent: { path: '/' }, title: 'Reading' });
    const before = stored(connection, area.id);

    const error = expectLeft(
      update(connection, { target: { id: area.id }, revision: area.revision + 1, active: true }),
    );
    assert.equal(error._tag, 'RevisionConflict');
    assert.deepEqual(stored(connection, area.id), before);
  });
});

test('only a project can be marked active, and mentioning the field at all is the refusal', () => {
  withMigrated('update-active-type', (connection) => {
    const area = create(connection, { type: 'area', parent: { path: '/' }, title: 'Reading' });
    const created = note(connection, 'Draft');

    // The rule is on presence, not on value: the caller's mistake is that the field does not apply to
    // this target, so `false` is refused exactly as `true` is. The column CHECK would permit `0` here,
    // which is the point - it is a backstop against a write that never came through this operation,
    // not the thing that produces this refusal (ADR 0007).
    for (const target of [area, created]) {
      for (const active of [true, false]) {
        const before = stored(connection, target.id);
        const error = expectLeft(
          update(connection, { target: { id: target.id }, revision: target.revision, active }),
        );
        const published = toPublicError(error);
        assert.equal(published.code, 'invalid_input');
        assert.equal(published.message, 'Only a project can be marked active.');
        assert.deepEqual(stored(connection, target.id), before, 'nothing is written');
      }
    }
  });
});

test('selection travels in one atomic write with the other changes, or not at all', () => {
  withMigrated('update-active-bundled', (connection) => {
    const created = project(connection, 'Migration');

    const both = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: created.revision,
        title: 'Migration, phase two',
        active: true,
      }),
    ).entity;
    assert.equal(both.title, 'Migration, phase two');
    assert.equal(both.active, true);
    assert.equal(both.revision, created.revision + 1, 'one write, one revision');

    // And on an area the whole envelope is refused, including the title change that would have been
    // perfectly legal on its own. The rule runs before anything is converted or written.
    const area = create(connection, { type: 'area', parent: { path: '/' }, title: 'Reading' });
    const before = stored(connection, area.id);
    const error = expectLeft(
      update(connection, {
        target: { id: area.id },
        revision: area.revision,
        title: 'Reading list',
        active: true,
      }),
    );
    assert.deepEqual(fieldsOf(error), {
      field: 'active',
      reason: 'active_requires_project',
    });
    assert.deepEqual(stored(connection, area.id), before);
  });
});

test('an update that never mentions selection leaves it exactly as it was', () => {
  withMigrated('update-active-untouched', (connection) => {
    const created = project(connection, 'Migration');
    const activated = expectRight(
      update(connection, { target: { id: created.id }, revision: created.revision, active: true }),
    ).entity;

    const renamed = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: activated.revision,
        title: 'Migration, phase two',
      }),
    ).entity;
    assert.equal(renamed.active, true);
    assert.equal(stored(connection, created.id).active, 1);
  });
});

test('a malformed selection is attributed to its own field, not to the request as a whole', () => {
  withMigrated('update-active-malformed', (connection) => {
    const created = project(connection, 'Migration');
    const error = expectLeft(
      update(connection, {
        target: { id: created.id },
        revision: created.revision,
        active: 'yes',
      }),
    );
    const published = toPublicError(error);
    assert.equal(published.code, 'invalid_input');
    assert.equal(published.message, 'The active is not valid.');
  });
});

test('an update against a target that does not exist names the target', () => {
  withMigrated('update-missing', (connection) => {
    const error = expectLeft(
      update(connection, { target: { id: 999_999 }, revision: 1, title: 'Renamed' }),
    );

    assert.equal(toPublicError(error).code, 'node_not_found');
    assert.deepEqual(fieldsOf(error), { field: 'target' });
  });
});

test('a revision conflict publishes the revision to re-read, and nothing else', () => {
  const published = toPublicError(new RevisionConflict({ current: 4 }));
  assert.equal(published.code, 'revision_conflict');
  assert.equal(published.message, `This changed on the server. It is now at revision ${4}.`);
});

const WORK = 1;

/** A cause written straight into storage: these tests ask what update does, not how archive writes. */
const causeOn = (connection: Connection, id: number) =>
  connection.db
    .prepare(
      `INSERT INTO archive_causes (node_id, owner, reason, created_at) VALUES (?, 'user', 'direct', ?)`,
    )
    .run(id, AT);

test('something archived directly or through a container is not updated, selection included', () => {
  withMigrated('update-archived', (connection) => {
    const direct = project(connection, 'Direct');
    const container = create(connection, {
      type: 'area',
      parent: { path: '/work' },
      title: 'Shelf',
    });
    const inherited = create(connection, {
      type: 'project',
      parent: { id: container.id },
      title: 'Inherited',
    });
    const selected = expectRight(
      update(connection, {
        target: { id: inherited.id },
        revision: inherited.revision,
        active: true,
      }),
    ).entity;
    causeOn(connection, direct.id);
    causeOn(connection, container.id);

    for (const [target, revision, reason, blocking] of [
      [direct.id, direct.revision, 'direct', { id: direct.id, type: 'project', kind: null }],
      [
        inherited.id,
        selected.revision,
        'inherited',
        { id: container.id, type: 'area', kind: null },
      ],
    ] as const) {
      for (const change of [{ title: 'Renamed' }, { active: false }, { active: true }]) {
        const before = stored(connection, target);
        const error = expectLeft(
          update(connection, { target: { id: target }, revision, ...change }),
        );
        assert.equal(toPublicError(error).code, 'node_archived', JSON.stringify(change));
        assert.deepEqual(fieldsOf(error), { field: 'target', standing: reason, blocking });
        assert.deepEqual(stored(connection, target), before, 'nothing was written');
      }
    }
    // The saved selection survives, and returns to view on restore.
    assert.equal(stored(connection, inherited.id).active, 1);
  });
});

test('revision, then active_requires_project, then lifecycle', () => {
  withMigrated('update-archived-order', (connection) => {
    const shelf = create(connection, { type: 'area', parent: { path: '/work' }, title: 'Shelf' });
    causeOn(connection, shelf.id);

    const stale = toPublicError(
      expectLeft(
        update(connection, {
          target: { id: shelf.id },
          revision: shelf.revision + 1,
          active: true,
        }),
      ),
    );
    assert.equal(stale.code, 'revision_conflict');

    const notProject = toPublicError(
      expectLeft(
        update(connection, { target: { id: shelf.id }, revision: shelf.revision, active: true }),
      ),
    );
    assert.equal(notProject.code, 'invalid_input');
    assert.equal(notProject.message, 'Only a project can be marked active.');

    const archived = toPublicError(
      expectLeft(
        update(connection, { target: { id: shelf.id }, revision: shelf.revision, title: 'X' }),
      ),
    );
    assert.equal(archived.code, 'node_archived');
  });
});

test('an update succeeds again once what archived it is restored, and answers active', () => {
  withMigrated('update-after-restore', (connection) => {
    const created = note(connection, 'Draft');
    causeOn(connection, WORK);
    assert.equal(
      toPublicError(
        expectLeft(
          update(connection, {
            target: { id: created.id },
            revision: created.revision,
            title: 'X',
          }),
        ),
      ).code,
      'node_archived',
    );
    connection.db.prepare('DELETE FROM archive_causes').run();

    const updated = expectRight(
      update(connection, { target: { id: created.id }, revision: created.revision, title: 'X' }),
    ).entity;
    assert.equal(updated.archived, false);
    assert.deepEqual(updated.archiveCauses, []);
  });
});

test('an update whose values all equal the stored ones writes nothing and says so', () => {
  withMigrated('update-no-op', (connection) => {
    const created = note(connection, 'Draft', {
      description: 'A note',
      tags: ['b', 'a'],
      body: { value: '# Heading\n\nSome *text* here.' },
    });
    const before = stored(connection, created.id);

    // Every field at once, each equal to what is stored. The body is different Markdown that converts
    // to the stored document (another emphasis spelling, and a trailing newline), which is no change.
    const answer = expectRight(
      update(
        connection,
        {
          target: { id: created.id },
          revision: created.revision,
          title: '  Draft ',
          description: 'A note',
          slug: created.slug,
          tags: ['b', 'a'],
          body: { value: '# Heading\n\nSome _text_ here.\n' },
        },
        clockAt(AT + 5_000),
      ),
    );
    assert.equal(answer.changed, false);
    assert.deepEqual(stored(connection, created.id), before, 'nothing was written');
    assert.equal(answer.entity.revision, created.revision);
    assert.equal(answer.entity.updatedAt, created.updatedAt);
    const fetched = expectRight(runNodes(connection, getNode({ target: { id: created.id } })));
    assert.deepEqual(answer.entity, fetched.entity);

    // One real difference among equal values is a change, and only then does the revision move.
    const changed = expectRight(
      update(
        connection,
        {
          target: { id: created.id },
          revision: created.revision,
          title: 'Draft',
          tags: ['a', 'b'],
        },
        clockAt(AT + 6_000),
      ),
    );
    assert.equal(changed.changed, true);
    assert.equal(changed.entity.revision, created.revision + 1);
    assert.equal(changed.entity.updatedAt, new Date(AT + 6_000).toISOString());
  });
});

test('a no-op is still checked against the revision first', () => {
  withMigrated('update-no-op-stale', (connection) => {
    const created = note(connection, 'Draft');
    expectRight(
      update(connection, { target: { id: created.id }, revision: created.revision, title: 'X' }),
    );
    const before = stored(connection, created.id);
    const error = expectLeft(
      update(connection, { target: { id: created.id }, revision: created.revision, title: 'X' }),
    );
    assert.equal(toPublicError(error).code, 'revision_conflict');
    assert.deepEqual(stored(connection, created.id), before);
  });
});

test('an update answers the path only when asked, whether or not it changed anything', () => {
  withMigrated('update-paths', (connection) => {
    const created = note(connection, 'Draft');
    const plain = expectRight(
      update(connection, { target: { id: created.id }, revision: created.revision, slug: 'kept' }),
    );
    assert.equal('path' in plain.entity, false);

    const renamed = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: plain.entity.revision,
        slug: 'renamed',
        includePaths: true,
      }),
    );
    assert.equal(renamed.entity.path, '/work/renamed');

    const same = expectRight(
      update(connection, {
        target: { path: '/work/renamed' },
        revision: renamed.entity.revision,
        slug: 'renamed',
        includePaths: true,
      }),
    );
    assert.equal(same.changed, false);
    assert.equal(same.entity.path, '/work/renamed');
  });
});

const refusal = (connection: Connection, request: unknown) =>
  toPublicError(expectLeft(update(connection, request)));

const ownCauses = (connection: Connection, id: number): number =>
  one<{ c: number }>(
    connection.db,
    'SELECT count(*) AS c FROM archive_causes WHERE node_id = ?',
    id,
  ).c;

const read = (connection: Connection, id: number) =>
  expectRight(runNodes(connection, getNode({ target: { id } }))).entity;

test('an ordinary update of a note answers its attachments too', () => {
  withMigrated('update-note-attachments-ordinary', (connection) => {
    const [upload] = seedUploads(connection.db, 'a.pdf');
    const created = note(connection, 'Draft', { attach: [upload] });
    const answer = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: created.revision,
        title: 'Final',
      }),
    );
    assert.equal(answer.changed, true);
    assert.deepEqual(
      answer.entity.attachments?.map((file) => file.slug),
      ['a.pdf'],
    );
  });
});

test('explicit empty lists on a note change nothing, and on anything else are refused', () => {
  withMigrated('update-empty-lists', (connection) => {
    const created = note(connection, 'Draft');
    const answer = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: created.revision,
        attach: [],
        removeAttachments: [],
      }),
    );
    assert.equal(answer.changed, false);
    assert.equal(answer.entity.revision, created.revision);
    assert.deepEqual(answer.entity.attachments, []);

    const container = create(connection, {
      type: 'project',
      parent: { path: '/work' },
      title: 'P',
    });
    const attach = refusal(connection, { target: { id: container.id }, revision: 1, attach: [] });
    assert.equal(attach.code, 'invalid_input');
    assert.deepEqual(attach.details, { field: 'attach', reason: 'attachments_require_note' });
    const remove = refusal(connection, {
      target: { id: container.id },
      revision: 1,
      removeAttachments: [],
    });
    assert.deepEqual(remove.details, {
      field: 'removeAttachments',
      reason: 'attachments_require_note',
    });
  });
});

test('attaching places each file inside the note without advancing its revision', () => {
  withMigrated('update-attach', (connection) => {
    const created = note(connection, 'Draft');
    const [a, b] = seedUploads(connection.db, 'a.pdf', 'b.png');
    const answer = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: created.revision,
        attach: [a, b],
        includePaths: true,
      }),
    );
    assert.equal(answer.changed, true);
    assert.equal(answer.entity.revision, created.revision);
    assert.equal(answer.entity.updatedAt, created.updatedAt);
    assert.deepEqual(
      answer.entity.attachments?.map((file) => [file.slug, file.path, file.file?.fileName]),
      [
        ['a.pdf', '/work/draft/a.pdf', 'a.pdf'],
        ['b.png', '/work/draft/b.png', 'b.png'],
      ],
    );
  });
});

test('removing permanently deletes each file without advancing the note revision', () => {
  withMigrated('update-remove', (connection) => {
    const [a, b] = seedUploads(connection.db, 'a.pdf', 'b.pdf');
    const created = note(connection, 'Draft', { attach: [a, b] });
    const [first, second] = created.attachments ?? [];
    const answer = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: created.revision,
        removeAttachments: [second!.id, first!.id],
      }),
    );
    assert.equal(answer.changed, true);
    assert.equal(answer.entity.revision, created.revision);
    assert.equal(answer.entity.updatedAt, created.updatedAt);
    assert.deepEqual(answer.entity.attachments, []);
    // Both were permanently deleted (not archived), and removing an already-gone file refuses as not_attachment.
    for (const file of [first!, second!]) {
      const missing = runNodes(connection, getNode({ target: { id: file.id } }));
      assert.equal(missing._tag, 'Left');
    }
    const again = refusal(connection, {
      target: { id: created.id },
      revision: answer.entity.revision,
      removeAttachments: [first!.id],
    });
    assert.equal(again.code, 'invalid_input');
    assert.deepEqual(again.details, {
      field: 'removeAttachments',
      index: 0,
      reason: 'not_attachment',
    });
  });
});

test('only a file inside this note can be removed from it, named by its entry', () => {
  withMigrated('update-remove-refused', (connection) => {
    const [a, b] = seedUploads(connection.db, 'a.pdf', 'b.pdf');
    const mine = note(connection, 'Mine', { attach: [a] });
    const theirs = note(connection, 'Theirs', { attach: [b] });
    for (const stranger of [theirs.attachments![0]!.id, theirs.id, 999_999]) {
      const refused = refusal(connection, {
        target: { id: mine.id },
        revision: mine.revision,
        removeAttachments: [mine.attachments![0]!.id, stranger],
      });
      assert.equal(refused.code, 'invalid_input', String(stranger));
      assert.deepEqual(refused.details, {
        field: 'removeAttachments',
        index: 1,
        reason: 'not_attachment',
      });
      // Nothing was archived: the whole update rolled back.
      assert.equal(ownCauses(connection, mine.attachments![0]!.id), 0);
    }
  });
});

test('a file takes ordinary field updates, but its body is fixed', () => {
  withMigrated('update-file-body', (connection) => {
    const [a] = seedUploads(connection.db, 'a.pdf');
    const file = note(connection, 'Holder', { attach: [a] }).attachments![0]!;
    const refused = refusal(connection, {
      target: { id: file.id },
      revision: file.revision,
      body: { value: 'text' },
    });
    assert.deepEqual(refused.details, { field: 'body', reason: 'file_has_no_body' });
    // Content the converter refuses is still a body on a file, so the file guard answers first.
    const unsupported = refusal(connection, {
      target: { id: file.id },
      revision: file.revision,
      body: { format: 'tiptap', value: { type: 'doc', content: [{ type: 'unknown-block' }] } },
    });
    assert.deepEqual(unsupported.details, { field: 'body', reason: 'file_has_no_body' });
    const stale = refusal(connection, {
      target: { id: file.id },
      revision: file.revision + 3,
      body: { format: 'tiptap', value: { type: 'doc', content: [{ type: 'unknown-block' }] } },
    });
    assert.equal(stale.code, 'revision_conflict');
    const renamed = expectRight(
      update(connection, { target: { id: file.id }, revision: file.revision, title: 'Report' }),
    );
    assert.equal(renamed.entity.title, 'Report');
    assert.equal(renamed.entity.file?.fileName, 'a.pdf');
    assert.equal('attachments' in renamed.entity, false);
  });
});

test('refusals come in order: revision, archive, guards, removals, attachments, then the slug', () => {
  withMigrated('update-precedence', (connection) => {
    note(connection, 'Taken');
    const [kept, clash] = seedUploads(connection.db, 'a.pdf', 'a.pdf');
    const created = note(connection, 'Draft', { attach: [kept] });
    const missing = clash! + 50;

    // A stale revision is reported before anything about the lists.
    const stale = refusal(connection, {
      target: { id: created.id },
      revision: created.revision + 5,
      attach: [missing],
    });
    assert.equal(stale.code, 'revision_conflict');

    // A rename into a sibling's slug and an unavailable upload: the upload is reported, because the
    // note's own field write comes last.
    const both = refusal(connection, {
      target: { id: created.id },
      revision: created.revision,
      slug: 'taken',
      attach: [missing],
    });
    assert.equal(both.code, 'upload_unavailable');
    assert.deepEqual(both.details, { field: 'attach', index: 0 });

    // A removal is checked before an attachment.
    const removalFirst = refusal(connection, {
      target: { id: created.id },
      revision: created.revision,
      removeAttachments: [999_999],
      attach: [missing],
    });
    assert.equal(removalFirst.details?.reason, 'not_attachment');

    // With the lists fine, the slug clash is what remains.
    const slug = refusal(connection, {
      target: { id: created.id },
      revision: created.revision,
      slug: 'taken',
    });
    assert.equal(slug.code, 'slug_conflict');

    // Removing a.pdf and attaching another a.pdf in the same update succeeds: permanent deletion
    // frees the slug before the new attachment is inserted.
    const replaced = expectRight(
      update(connection, {
        target: { id: created.id },
        revision: created.revision,
        removeAttachments: [created.attachments![0]!.id],
        attach: [clash],
      }),
    );
    assert.equal(replaced.changed, true);
    assert.equal(replaced.entity.revision, created.revision);
    assert.equal(replaced.entity.attachments?.length, 1);
    assert.notEqual(replaced.entity.attachments![0]!.id, created.attachments![0]!.id);

    // An archived note refuses attachments as it refuses any change.
    const [extra] = seedUploads(connection.db, 'extra.pdf');
    expectRight(
      runNodes(connection, archiveNode({ target: { id: created.id }, revision: created.revision })),
    );
    const archived = refusal(connection, {
      target: { id: created.id },
      revision: created.revision + 1,
      attach: [extra],
    });
    assert.equal(archived.code, 'node_archived');
  });
});

test("a direct change to a note's file leaves the note's revision, and shows on the next read", () => {
  withMigrated('update-file-direct', (connection) => {
    const [a, b] = seedUploads(connection.db, 'a.pdf', 'b.pdf');
    const created = note(connection, 'Draft', { attach: [a, b] });
    const [first, second] = created.attachments!;
    expectRight(
      update(connection, {
        target: { id: first!.id },
        revision: first!.revision,
        title: 'Renamed',
      }),
    );
    expectRight(
      runNodes(connection, archiveNode({ target: { id: second!.id }, revision: second!.revision })),
    );
    let current = read(connection, created.id);
    assert.equal(current.revision, created.revision);
    assert.deepEqual(
      current.attachments?.map((file) => file.title),
      ['Renamed'],
    );

    expectRight(
      runNodes(
        connection,
        restoreNode({ target: { id: second!.id }, revision: second!.revision + 1 }),
      ),
    );
    current = read(connection, created.id);
    assert.equal(current.revision, created.revision);
    assert.deepEqual(
      current.attachments?.map((file) => file.id),
      [first!.id, second!.id],
    );

    // A file moved out of the note leaves its attachments too.
    expectRight(
      runNodes(
        connection,
        moveNode({
          target: { id: first!.id },
          revision: first!.revision + 1,
          destination: { path: '/work/moved.pdf' },
        }),
      ),
    );
    assert.deepEqual(
      read(connection, created.id).attachments?.map((file) => file.id),
      [second!.id],
    );
  });
});
