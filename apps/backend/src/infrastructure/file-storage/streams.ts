import { Readable, Transform } from 'node:stream';

/** The bytes that arrived were not the bytes that were declared. */
export class LengthMismatch extends Error {
  readonly expected: number;
  /** How many arrived before the mismatch was seen: at least one more than `expected` when excess. */
  readonly received: number;
  constructor(expected: number, received: number) {
    super(
      received > expected
        ? `more than the declared ${expected} bytes arrived`
        : `the body ended after ${received} of the declared ${expected} bytes`,
    );
    this.name = 'LengthMismatch';
    this.expected = expected;
    this.received = received;
  }
}

const asBuffer = (chunk: unknown): Buffer =>
  Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array | string);

/**
 * Passes exactly `sizeBytes` bytes through, except that the final byte is held until the source has
 * ended cleanly at exactly that length. More bytes, or an early end, is a `LengthMismatch`.
 *
 * A source error means `flush` never runs, so the held byte is never sent. That is what lets a
 * consumer that forwards bytes as they arrive still fail an exchange whose source breaks at or after
 * the declared length: the receiver never holds all the bytes it was promised.
 */
export const exactLength = (sizeBytes: number): Transform => {
  let received = 0;
  let held: Buffer | undefined;
  return new Transform({
    transform(chunk: unknown, _encoding, callback) {
      const bytes = asBuffer(chunk);
      if (bytes.length === 0) {
        callback();
        return;
      }
      received += bytes.length;
      if (received > sizeBytes) {
        callback(new LengthMismatch(sizeBytes, received));
        return;
      }
      if (received === sizeBytes) {
        held = bytes.subarray(bytes.length - 1);
        const rest = bytes.subarray(0, bytes.length - 1);
        callback(null, rest.length > 0 ? rest : undefined);
        return;
      }
      callback(null, bytes);
    },
    flush(callback) {
      if (received !== sizeBytes) {
        callback(new LengthMismatch(sizeBytes, received));
        return;
      }
      callback(null, held);
    },
  });
};

/** What `partReader` hands out. Every read it makes has a local lifetime that `stop` can end. */
export interface PartReader {
  /** A stream of exactly the next `length` bytes. A source that ends first is a `body` failure. */
  readonly next: (length: number) => Readable;
  /**
   * Whether the source ended cleanly with no further byte. Excess input or a failed source is a
   * `body` failure, and a stop settles it at once; both answer `false`.
   */
  readonly finish: () => Promise<boolean>;
  /**
   * Ends the reader's lifetime: removes its listeners, destroys the active part without an error and
   * leaves a no-op `error` listener, so a late source error is never unhandled. The source stays
   * paused and is never destroyed: the caller owns it.
   */
  readonly release: () => void;
}

type Taken = Buffer | 'end' | 'stop';

/**
 * The only consumer of `source` during an S3 `put`.
 *
 * It pulls with `source.read()` in paused mode, waking on its own removable listeners, never through
 * an async iterator, whose `return()` would queue behind a pending `next()`. Every wait is raced
 * against `stop`, so an abort releases the caller even while the source stays open and silent.
 *
 * Failures of the source travel through `fail`, never as an error emitted on a part: the HTTP client
 * pipes a part into its request without an error listener, so an emitted error would be unhandled.
 */
export const partReader = (
  source: Readable,
  fail: (cause: Error) => void,
  stop: AbortSignal,
): PartReader => {
  let carry: Buffer | undefined;
  let consumed = 0;
  let ended = source.readableEnded;
  let failed = false;
  let released = false;
  let wake: (() => void) | undefined;
  let active: Readable | undefined;

  const wakeUp = (): void => {
    const resume = wake;
    wake = undefined;
    resume?.();
  };
  const failWith = (cause: Error): void => {
    if (failed) return;
    failed = true;
    fail(cause);
    wakeUp();
  };

  const onReadable = (): void => wakeUp();
  const onEnd = (): void => {
    ended = true;
    wakeUp();
  };
  const onError = (cause: Error): void => failWith(cause);
  const onClose = (): void => {
    // A source destroyed without an error emits `close` alone and never reports its end.
    if (!ended && !source.readableEnded) {
      failWith(new Error('the request body closed before it ended'));
    }
    wakeUp();
  };
  const noop = (): void => {};

  source.pause();
  source.on('readable', onReadable);
  source.on('end', onEnd);
  source.on('error', onError);
  source.on('close', onClose);
  stop.addEventListener('abort', wakeUp);

  if (source.errored !== null && source.errored !== undefined) {
    failWith(source.errored);
  } else if (source.destroyed && !source.readableEnded) {
    failWith(new Error('the request body closed before it ended'));
  }

  const take = async (): Promise<Taken> => {
    for (;;) {
      if (released || failed || stop.aborted) return 'stop';
      if (carry !== undefined) {
        const chunk = carry;
        carry = undefined;
        return chunk;
      }
      const chunk: unknown = source.read();
      if (chunk !== null) {
        const bytes = asBuffer(chunk);
        if (bytes.length > 0) return bytes;
        continue;
      }
      if (ended || source.readableEnded) return 'end';
      if (source.destroyed) {
        onClose();
        continue;
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  };

  const next = (length: number): Readable => {
    let remaining = length;
    const part = new Readable({
      // One push per `read` call: the stream does not call `read` again until something was pushed.
      read() {
        void take().then((taken) => {
          if (part.destroyed) {
            if (Buffer.isBuffer(taken)) carry = taken;
            return;
          }
          if (taken === 'stop') {
            part.destroy();
            return;
          }
          if (taken === 'end') {
            failWith(new LengthMismatch(consumed + remaining, consumed));
            part.destroy();
            return;
          }
          const used = taken.length > remaining ? taken.subarray(0, remaining) : taken;
          if (taken.length > remaining) carry = taken.subarray(remaining);
          remaining -= used.length;
          consumed += used.length;
          part.push(used);
          if (remaining === 0) part.push(null);
        });
      },
    });
    active = part;
    return part;
  };

  const finish = async (): Promise<boolean> => {
    const taken = await take();
    if (taken === 'end') return true;
    if (taken === 'stop') return false;
    failWith(new LengthMismatch(consumed, consumed + taken.length));
    return false;
  };

  const release = (): void => {
    if (released) return;
    released = true;
    source.removeListener('readable', onReadable);
    source.removeListener('end', onEnd);
    source.removeListener('close', onClose);
    source.removeListener('error', onError);
    source.on('error', noop);
    stop.removeEventListener('abort', wakeUp);
    if (active !== undefined && !active.destroyed) active.destroy();
    active = undefined;
    wakeUp();
  };

  return { next, finish, release };
};
