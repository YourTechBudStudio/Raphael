/**
 * What a write is allowed to do to what is cached.
 *
 * One property, and it goes wrong silently when it goes wrong: a refresh that reaches beyond its own
 * connection talks to caches read through a transport that no longer exists.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { QueryClient } from '@tanstack/react-query';

import { scopeKey } from '../../../infrastructure/query/keys.ts';
import { invalidateResources, invalidateSessionMedia, knownTags } from './cache.ts';
import { containerDescriptor, feedDescriptor, resourceListKey } from './requests.ts';

const MEDIA_KEY = (activation) => scopeKey(activation, 'session-media');

const seeded = () => {
  const client = new QueryClient();

  client.setQueryData(resourceListKey(1, feedDescriptor(0)), { pages: [], pageParams: [] });
  client.setQueryData(resourceListKey(1, containerDescriptor(7, 0, false)), {
    pages: [],
    pageParams: [],
  });
  client.setQueryData(resourceListKey(2, feedDescriptor(0)), { pages: [], pageParams: [] });
  client.setQueryData(MEDIA_KEY(1), []);
  client.setQueryData(scopeKey(1, 'hierarchy'), { roots: [] });

  return client;
};

const staleKeys = (client) =>
  client
    .getQueryCache()
    .findAll({ stale: true })
    .map((query) => JSON.stringify(query.queryKey));

describe('invalidating the notes this connection read', () => {
  it('covers Home and every container list under that activation', async () => {
    const client = seeded();
    await invalidateResources(client, 1);
    const stale = staleKeys(client);

    assert.ok(stale.includes(JSON.stringify(resourceListKey(1, feedDescriptor(0)))));
    assert.ok(stale.includes(JSON.stringify(resourceListKey(1, containerDescriptor(7, 0, false)))));
  });

  it('leaves another connection’s notes alone', async () => {
    const client = seeded();
    await invalidateResources(client, 1);

    assert.ok(!staleKeys(client).includes(JSON.stringify(resourceListKey(2, feedDescriptor(0)))));
  });

  it('leaves this connection’s other caches alone', async () => {
    const client = seeded();
    await invalidateResources(client, 1);
    const stale = staleKeys(client);

    // Media has no server operation and the hierarchy holds no notes; a note write is not news to
    // either, and marking them stale would spend two reads to learn nothing.
    assert.ok(!stale.includes(JSON.stringify(MEDIA_KEY(1))));
    assert.ok(!stale.includes(JSON.stringify(scopeKey(1, 'hierarchy'))));
  });
});

describe('invalidating this session’s media', () => {
  it('touches the media of that activation and nothing else', async () => {
    const client = seeded();
    await invalidateSessionMedia(client, 1);
    const stale = staleKeys(client);

    assert.deepEqual(stale, [JSON.stringify(MEDIA_KEY(1))]);
  });
});

describe('the tags this connection has seen', () => {
  const page = (...notes) => ({
    pages: [{ items: notes.map((note) => ({ kind: 'note', id: note.id, note })) }],
    pageParams: [0],
  });

  it('puts the most used first, counting a note in two feeds once', () => {
    const client = new QueryClient();
    client.setQueryData(
      resourceListKey(1, feedDescriptor(0)),
      page({ id: 1, tags: ['zinc'] }, { id: 2, tags: ['wood'] }, { id: 3, tags: ['wood'] }),
    );
    client.setQueryData(
      resourceListKey(1, containerDescriptor(7, 0, false)),
      page({ id: 1, tags: ['zinc'] }, { id: 4, tags: ['alum'] }, { id: 5, tags: [] }),
    );

    assert.deepEqual(knownTags(client, 1), ['wood', 'alum', 'zinc']);
  });

  it('never offers another connection’s tags', () => {
    const client = new QueryClient();
    client.setQueryData(resourceListKey(2, feedDescriptor(0)), page({ id: 1, tags: ['theirs'] }));

    assert.deepEqual(knownTags(client, 1), []);
  });
});
