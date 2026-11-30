import { randomBytes } from 'node:crypto';

import {
  fileNameFromContentDisposition,
  inspectFileName,
  inspectMediaType,
  normalizeFileName,
  type UploadResponse,
} from '@raphael/contracts/nodes';
import { Effect } from 'effect';

import { Db } from '../../infrastructure/database/index.ts';
import { FileStorage, type StorageFailure } from '../../infrastructure/file-storage/index.ts';
import type { UploadInput } from '../../infrastructure/http/operation.ts';
import { FileStorageUnavailable, InvalidInput, type NodeError } from './errors.ts';
import { recordUpload } from './file-store.ts';
import { unwrapFailure } from './storage-failures.ts';
import { orm, safeRowId, sampleNow, writeTransaction } from './store.ts';

const OPERATION = 'files.upload';

/** `body` is the client's; `store` and `aborted` are the store's or the connection's. */
const storageFailureOf = (failure: StorageFailure): NodeError =>
  failure.source === 'body'
    ? new InvalidInput({ reason: 'incomplete_body' })
    : new FileStorageUnavailable({
        operation: 'upload',
        detail: `storing the upload failed: ${failure.detail}`,
        cause: failure,
      });

/**
 * Stores an upload's bytes, then records them as an unlinked `files` row (ADR 0008). The name and the
 * media type are checked before a byte is read. Nothing here runs inside a transaction except the
 * insert, and the host never interrupts this effect: `signal` is the only cancellation, and only
 * storage I/O observes it. So an abort cannot strand bytes between `put` and the insert, and cannot
 * turn a committed row into a reported refusal.
 *
 * A failed insert removes the object it just stored, best effort. No row ever referenced it, so this
 * is not a deletion of stored content (R1).
 */
export const uploadFile = (
  input: UploadInput,
  signal: AbortSignal,
): Effect.Effect<UploadResponse, NodeError, Db | FileStorage> =>
  Effect.gen(function* () {
    const { db } = yield* Db;
    const storage = yield* FileStorage;
    const clock = yield* Effect.clock;

    const sent = fileNameFromContentDisposition(input.contentDisposition);
    if (sent === undefined) {
      return yield* Effect.fail(new InvalidInput({ reason: 'file_name_required' }));
    }
    const fileName = normalizeFileName(sent);
    const rejection = inspectFileName(fileName);
    if (rejection !== undefined) {
      return yield* Effect.fail(new InvalidInput(rejection));
    }
    const mediaType = inspectMediaType(input.contentType);
    if (mediaType === undefined) {
      return yield* Effect.fail(new InvalidInput({ reason: 'media_type_invalid' }));
    }

    const storageKey = randomBytes(16).toString('hex');
    const { sizeBytes } = input;
    yield* storage
      .put(storageKey, input.body, sizeBytes, signal)
      .pipe(Effect.mapError(storageFailureOf));

    const id = yield* Effect.try({
      try: () => {
        const createdAt = sampleNow(clock, OPERATION);
        return writeTransaction(db, () =>
          safeRowId(
            recordUpload(orm(db), { storageKey, fileName, mediaType, sizeBytes, createdAt }),
            OPERATION,
          ),
        );
      },
      catch: (cause) => unwrapFailure({ operation: OPERATION, stage: 'record' }, cause),
      // Without a slug in its context, the classifier reads every failure here as an InternalFailure.
    }).pipe(Effect.tapError(() => Effect.ignore(storage.remove(storageKey))));

    return { upload: { id, fileName, mediaType, sizeBytes } };
  });
