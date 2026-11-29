import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { describe, test } from 'node:test';

import { S3Client } from '@aws-sdk/client-s3';
import { Effect, Either, Fiber } from 'effect';

import { S3Credentials } from '../src/infrastructure/config/credential.ts';
import {
  StorageFailure,
  type FileStorageService,
} from '../src/infrastructure/file-storage/index.ts';
import {
  MAX_PARTS,
  MIN_PART_SIZE,
  clientConfig,
  partSizeFor,
} from '../src/infrastructure/file-storage/s3.ts';
import { FAKE_SETTINGS, FakeS3, fakeS3Store } from './s3-fake.ts';

/**
 * The S3 adapter against the installed SDK, with only the network replaced (`s3-fake.ts`). These pin
 * the SDK behavior the design relies on - which requests retry - and the adapter's ownership rules.
 */

const newKey = (): string => randomBytes(16).toString('hex');

const withFake = async (
  body: (fake: FakeS3, service: FileStorageService) => Promise<void>,
  minimumPartSize = 16,
): Promise<void> => {
  const fake = new FakeS3();
  const { service, close } = await fakeS3Store(fake, minimumPartSize);
  try {
    await body(fake, service);
  } finally {
    await close();
  }
};

const putBytes = (
  service: FileStorageService,
  key: string,
  bytes: Buffer,
  signal = new AbortController().signal,
) => {
  const source = new PassThrough();
  const result = Effect.runPromise(Effect.either(service.put(key, source, bytes.length, signal)));
  source.end(bytes);
  return result;
};

describe('retries against the installed SDK', () => {
  test('a retryable UploadPart error is sent once: a streamed body is never replayed', () =>
    withFake(async (fake, service) => {
      fake.hook = (seen) =>
        seen.request === 'UploadPart' ? { status: 503, code: 'SlowDown' } : undefined;
      const result = await putBytes(service, newKey(), randomBytes(10));
      assert.ok(Either.isLeft(result));
      assert.equal(result.left.source, 'store');
      assert.equal(fake.count('UploadPart'), 1);
      // Cleanup still ran.
      assert.equal(fake.count('AbortMultipartUpload'), 1);
      assert.equal(fake.count('DeleteObject'), 1);
    }));

  test('the same error on DeleteObject is retried', () =>
    withFake(async (fake, service) => {
      fake.hook = (seen, attempt) =>
        seen.request === 'DeleteObject' && attempt === 0
          ? { status: 503, code: 'SlowDown' }
          : undefined;
      await Effect.runPromise(service.remove(newKey()));
      assert.equal(fake.count('DeleteObject'), 2);
    }));
});

describe('streamed parts', () => {
  test('every non-empty file is multipart, one byte included, with length-limited streamed parts', () =>
    withFake(async (fake, service) => {
      const bytes = randomBytes(40);
      assert.ok(Either.isRight(await putBytes(service, newKey(), bytes)));
      const parts = fake.seen.filter((seen) => seen.request === 'UploadPart');
      assert.deepEqual(
        parts.map((part) => [part.partNumber, part.bodyKind, part.contentLength, part.bodyBytes]),
        [
          [1, 'stream', 16, 16],
          [2, 'stream', 16, 16],
          [3, 'stream', 8, 8],
        ],
      );
      assert.equal(fake.count('PutObject'), 0);
      assert.deepEqual([...fake.objects.values()][0], bytes);

      fake.seen.length = 0;
      assert.ok(Either.isRight(await putBytes(service, newKey(), Buffer.from('x'))));
      assert.deepEqual(
        fake.seen.map((seen) => seen.request),
        ['CreateMultipartUpload', 'UploadPart', 'CompleteMultipartUpload'],
      );
    }));

  test('a zero-byte file is one PutObject with an empty, replayable body', () =>
    withFake(async (fake, service) => {
      assert.ok(Either.isRight(await putBytes(service, newKey(), Buffer.alloc(0))));
      assert.deepEqual(
        fake.seen.map((seen) => [seen.request, seen.bodyKind === 'stream', seen.contentLength]),
        [['PutObject', false, 0]],
      );
    }));

  test('objects are named with the configured prefix', () =>
    withFake(async (fake, service) => {
      const key = newKey();
      assert.ok(Either.isRight(await putBytes(service, key, Buffer.from('abc'))));
      assert.deepEqual([...fake.objects.keys()], [`${FAKE_SETTINGS.prefix}${key}`]);
    }));

  test('there is never more than one request in flight', () =>
    withFake(async (fake, service) => {
      assert.ok(Either.isRight(await putBytes(service, newKey(), randomBytes(200))));
      assert.equal(fake.count('UploadPart'), 13);
      assert.equal(fake.maxInFlight, 1);
    }));
});

describe('failure and cleanup', () => {
  test('an abort aborts the in-flight request and awaits it before cleanup starts', () =>
    withFake(async (fake, service) => {
      fake.hook = (seen) =>
        seen.request === 'UploadPart' && seen.partNumber === 2 ? 'hang' : undefined;
      const controller = new AbortController();
      const source = new PassThrough();
      const result = Effect.runPromise(
        Effect.either(service.put(newKey(), source, 40, controller.signal)),
      );
      source.write(randomBytes(30));
      await new Promise((resolve) => setTimeout(resolve, 50));
      controller.abort();
      const outcome = await result;
      assert.ok(Either.isLeft(outcome));
      assert.equal(outcome.left.source, 'aborted');
      const settledAt = fake.events.indexOf(
        'UploadPart:settled',
        fake.events.indexOf('UploadPart:aborted'),
      );
      assert.ok(settledAt >= 0, fake.events.join(' '));
      assert.ok(
        settledAt < fake.events.indexOf('AbortMultipartUpload:start'),
        fake.events.join(' '),
      );
      assert.ok(
        fake.events.indexOf('AbortMultipartUpload:settled') <
          fake.events.indexOf('DeleteObject:start'),
      );
      assert.equal(fake.maxInFlight, 1);
      assert.equal(fake.inFlight, 0);
      assert.equal(fake.uploads.size, 0);
    }));

  test('both cleanup requests are attempted when the first fails, and the detail says so', () =>
    withFake(async (fake, service) => {
      fake.hook = (seen) =>
        seen.request === 'CompleteMultipartUpload'
          ? { status: 400, code: 'InvalidPart' }
          : seen.request === 'AbortMultipartUpload'
            ? { status: 403, code: 'AccessDenied' }
            : undefined;
      const result = await putBytes(service, newKey(), randomBytes(20));
      assert.ok(Either.isLeft(result));
      assert.equal(result.left.source, 'store');
      assert.equal(fake.count('AbortMultipartUpload'), 1);
      assert.equal(fake.count('DeleteObject'), 1);
      assert.match(result.left.detail, /cleanup failed: AbortMultipartUpload/u);
      assert.doesNotMatch(result.left.detail, /DeleteObject \(/u);
    }));

  test('a provider refusal while a part is being produced is a store failure', () =>
    withFake(async (fake, service) => {
      fake.hook = (seen) =>
        seen.request === 'UploadPart' ? { status: 403, code: 'AccessDenied' } : undefined;
      const source = new PassThrough();
      const result = Effect.runPromise(
        Effect.either(service.put(newKey(), source, 40, new AbortController().signal)),
      );
      // The source is still open and silent when the provider refuses.
      source.write(randomBytes(4));
      const outcome = await result;
      assert.ok(Either.isLeft(outcome) && outcome.left instanceof StorageFailure);
      assert.equal(outcome.left.source, 'store');
      assert.equal(fake.uploads.size, 0);
    }));

  test('an interrupted remove returns only after its request settled', () =>
    withFake(async (fake, service) => {
      fake.hook = (seen) => (seen.request === 'DeleteObject' ? 'hang' : undefined);
      await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.fork(service.remove(newKey()));
          yield* Effect.sleep('30 millis');
          assert.equal(fake.inFlight, 1);
          yield* Fiber.interrupt(fiber);
          assert.equal(fake.inFlight, 0);
          assert.ok(fake.events.includes('DeleteObject:settled'));
        }),
      );
    }));

  test('a missing object opens as ObjectMissing', () =>
    withFake(async (_fake, service) => {
      const opened = await Effect.runPromise(
        Effect.either(service.open(newKey(), new AbortController().signal)),
      );
      assert.ok(Either.isLeft(opened));
      assert.equal(opened.left._tag, 'ObjectMissing');
    }));
});

describe('configuration', () => {
  test('part size is 16 MiB until a file would need more than 10,000 parts', () => {
    assert.equal(partSizeFor(1), MIN_PART_SIZE);
    assert.equal(partSizeFor(MIN_PART_SIZE * MAX_PARTS), MIN_PART_SIZE);
    assert.equal(partSizeFor(MIN_PART_SIZE * MAX_PARTS + 1), MIN_PART_SIZE + 1);
    const fiveTiB = 5 * 1024 ** 4;
    assert.equal(partSizeFor(fiveTiB), Math.ceil(fiveTiB / MAX_PARTS));
    assert.ok(partSizeFor(fiveTiB) < 5 * 1024 ** 3, 'parts stay under the 5 GiB part maximum');
    assert.ok(Math.ceil(fiveTiB / partSizeFor(fiveTiB)) <= MAX_PARTS);
  });

  test('the client sets connection and socket timeouts, no request timeout, and explicit settings', async () => {
    const config = clientConfig(FAKE_SETTINGS, S3Credentials.of('a', 'b'));
    assert.deepEqual(config.requestHandler, { connectionTimeout: 10_000, socketTimeout: 300_000 });
    assert.equal(config.requestChecksumCalculation, 'WHEN_REQUIRED');
    assert.equal(config.responseChecksumValidation, 'WHEN_REQUIRED');
    assert.equal(config.forcePathStyle, true);
    // Not the SDK's NoOpLogger, which it replaces with the console for streamed-request warnings.
    assert.equal(typeof config.logger?.warn, 'function');

    const client = new S3Client(config);
    try {
      const handler = client.config.requestHandler as unknown as {
        httpHandlerConfigs: () => Record<string, unknown>;
      };
      // The SDK resolves its handler configuration lazily; read it the way a request would.
      const resolved = await (
        handler as unknown as { configProvider: Promise<Record<string, unknown>> }
      ).configProvider;
      assert.equal(resolved.socketTimeout, 300_000);
      assert.equal(resolved.connectionTimeout, 10_000);
      assert.equal(resolved.requestTimeout, undefined);
      assert.equal(typeof handler.httpHandlerConfigs, 'function');
    } finally {
      client.destroy();
    }
  });
});
