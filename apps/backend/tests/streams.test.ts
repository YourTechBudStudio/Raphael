import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { describe, test } from 'node:test';

import {
  LengthMismatch,
  exactLength,
  partReader,
} from '../src/infrastructure/file-storage/streams.ts';

/**
 * `exactLength` holds the final byte back until its source ended cleanly at the declared length, so a
 * consumer never receives every declared byte from a source that then fails. `partReader` hands out
 * exact-length parts and never lets a stop or a source failure leave a wait pending.
 */

/** Pipes `source` through `exactLength(declared)`, recording every byte that came out. */
const through = (declared: number, source: PassThrough) => {
  const received: Buffer[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      received.push(chunk);
      callback();
    },
  });
  const done = pipeline(source, exactLength(declared), sink).then(
    () => undefined,
    (error: unknown) => error,
  );
  return { done, bytes: () => Buffer.concat(received) };
};

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));

describe('exactLength', () => {
  test('passes exactly the declared bytes once the source ends', async () => {
    const source = new PassThrough();
    const run = through(5, source);
    source.write(Buffer.from('ab'));
    source.end(Buffer.from('cde'));
    assert.equal(await run.done, undefined);
    assert.equal(run.bytes().toString(), 'abcde');
  });

  test('a zero-length body passes', async () => {
    const source = new PassThrough();
    const run = through(0, source);
    source.end();
    assert.equal(await run.done, undefined);
    assert.equal(run.bytes().length, 0);
  });

  test('a source that errors at the declared length never delivers the final byte', async () => {
    const source = new PassThrough();
    const run = through(5, source);
    source.write(Buffer.from('abcde'));
    await tick();
    assert.equal(run.bytes().toString(), 'abcd', 'the final byte is held until the end');
    source.destroy(new Error('reset'));
    assert.ok((await run.done) instanceof Error);
    assert.equal(run.bytes().toString(), 'abcd');
  });

  test('a source that errors after the declared length never delivers the final byte', async () => {
    const source = new PassThrough();
    const run = through(3, source);
    source.write(Buffer.from('abc'));
    await tick();
    source.destroy(new Error('late'));
    assert.ok((await run.done) instanceof Error);
    assert.equal(run.bytes().length, 2);
  });

  test('one byte too many is a LengthMismatch, and the final byte is never sent', async () => {
    const source = new PassThrough();
    const run = through(3, source);
    source.write(Buffer.from('abc'));
    await tick();
    source.end(Buffer.from('d'));
    const error = await run.done;
    assert.ok(error instanceof LengthMismatch);
    assert.equal(error.expected, 3);
    assert.equal(error.received, 4);
    assert.equal(run.bytes().toString(), 'ab');
  });

  test('excess within a single chunk, and a short body, are LengthMismatch', async () => {
    const excess = new PassThrough();
    const long = through(3, excess);
    excess.end(Buffer.from('abcd'));
    assert.ok((await long.done) instanceof LengthMismatch);
    assert.equal(long.bytes().length, 0);

    const short = new PassThrough();
    const run = through(3, short);
    short.end(Buffer.from('ab'));
    const error = await run.done;
    assert.ok(error instanceof LengthMismatch);
    assert.equal(error.received, 2);
  });
});

describe('partReader', () => {
  const readPart = async (part: NodeJS.ReadableStream): Promise<Buffer> => {
    const chunks: Buffer[] = [];
    for await (const chunk of part) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  };

  test('splits a source into exact parts, carrying a split chunk into the next part', async () => {
    const source = new PassThrough();
    const failures: Error[] = [];
    const reader = partReader(
      source,
      (cause) => failures.push(cause),
      new AbortController().signal,
    );
    source.end(Buffer.from('abcdefghij'));
    assert.equal((await readPart(reader.next(4))).toString(), 'abcd');
    assert.equal((await readPart(reader.next(4))).toString(), 'efgh');
    assert.equal((await readPart(reader.next(2))).toString(), 'ij');
    assert.equal(await reader.finish(), true);
    reader.release();
    assert.deepEqual(failures, []);
  });

  test('excess input at the end check is a failure', async () => {
    const source = new PassThrough();
    const failures: Error[] = [];
    const reader = partReader(
      source,
      (cause) => failures.push(cause),
      new AbortController().signal,
    );
    source.end(Buffer.from('abc'));
    assert.equal((await readPart(reader.next(2))).toString(), 'ab');
    assert.equal(await reader.finish(), false);
    assert.ok(failures[0] instanceof LengthMismatch);
    reader.release();
  });

  test('a stop settles the end check while the source stays open and silent', async () => {
    const source = new PassThrough();
    const stop = new AbortController();
    const reader = partReader(source, () => {}, stop.signal);
    const finished = reader.finish();
    await tick();
    stop.abort();
    assert.equal(await finished, false);
    reader.release();
    assert.equal(source.destroyed, false, 'the reader never destroys its source');
  });

  test('a late source error after release is never unhandled', async () => {
    const source = new PassThrough();
    const reader = partReader(source, () => {}, new AbortController().signal);
    reader.release();
    source.destroy(new Error('late'));
    await tick();
  });
});
