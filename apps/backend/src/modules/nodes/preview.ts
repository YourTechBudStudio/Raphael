import { decodePreviewRequest, isPreviewableImageMediaType } from '@raphael/contracts/nodes';
import { Effect, Either } from 'effect';

import { Db } from '../../infrastructure/database/index.ts';
import { FileStorage, ObjectMissing } from '../../infrastructure/file-storage/index.ts';
import type { OpenedFile } from '../../infrastructure/http/operation.ts';
import { invalidInputFrom } from './diagnostics.ts';
import {
  FileStorageUnavailable,
  InternalFailure,
  InvalidInput,
  PreviewUnavailable,
  type NodeError,
} from './errors.ts';
import {
  clearPreviewState,
  contentOf,
  markPreviewUnavailable,
  previewStorageKey,
} from './file-store.ts';
import { PhotoPreview } from './preview-service.ts';
import { resolveEntity } from './resolve.ts';
import { raise, unwrapFailure } from './storage-failures.ts';
import { orm, readTransaction, writeTransaction } from './store.ts';

const OPERATION = 'files.preview';

/**
 * Serves a small JPEG preview for a linked photo file (archived or not), generating and storing it
 * on the first request. Unsupported declared media types answer `preview_unavailable` immediately
 * without opening the file or writing to its row. A `ready` row whose preview object is missing
 * falls through to generation at most once for this request.
 */
export const openPreview = (
  input: unknown,
  signal: AbortSignal,
): Effect.Effect<OpenedFile, NodeError, Db | FileStorage | PhotoPreview> =>
  Effect.gen(function* () {
    const { db } = yield* Db;
    const storage = yield* FileStorage;
    const preview = yield* PhotoPreview;

    const row = yield* Effect.try({
      try: () => {
        const request = decodePreviewRequest(input);
        if (Either.isLeft(request)) return raise(invalidInputFrom(request.left, input));
        return readTransaction(db, () => {
          const handle = orm(db);
          const node = resolveEntity(handle, request.right.target, 'target', OPERATION);
          if (node.type !== 'resource' || node.kind !== 'file') {
            return raise(new InvalidInput({ field: 'target', reason: 'not_file' }));
          }
          const content = contentOf(handle, node.id);
          if (content === undefined) {
            return raise(
              new InternalFailure({
                operation: OPERATION,
                detail: 'a file node has no stored row',
              }),
            );
          }
          return content;
        });
      },
      catch: (cause) => unwrapFailure({ operation: OPERATION, stage: 'read' }, cause),
    });

    // Declared media type outside the allowlist is answered immediately without touching the file
    // or writing to its row.
    if (!isPreviewableImageMediaType(row.mediaType)) {
      return yield* Effect.fail(new PreviewUnavailable());
    }

    if (row.previewState === 'unavailable') {
      return yield* Effect.fail(new PreviewUnavailable());
    }

    const derivedKey = previewStorageKey(row.storageKey);

    if (row.previewState === 'ready' && row.previewSizeBytes !== null) {
      const opened = yield* Effect.either(storage.open(derivedKey, signal));
      if (Either.isRight(opened)) {
        return {
          mediaType: 'image/jpeg',
          sizeBytes: row.previewSizeBytes,
          body: opened.right,
        };
      }
      if (!(opened.left instanceof ObjectMissing)) {
        return yield* Effect.fail(
          new FileStorageUnavailable({
            operation: 'download',
            detail: `opening the preview failed: ${opened.left.detail}`,
            cause: opened.left,
          }),
        );
      }
      // Preview object was removed from cache while DB said ready: clear the row back to NULL
      // before touching the derived key so a crash or concurrent request never sees `ready` over a
      // partial file, then fall through and regenerate once.
      yield* Effect.try({
        try: () =>
          writeTransaction(db, () => {
            clearPreviewState(orm(db), row.id);
          }),
        catch: (cause) => unwrapFailure({ operation: OPERATION, stage: 'write' }, cause),
      });
    }

    // Refuse oversized inputs before queueing so they never wait for a worker slot.
    if (row.sizeBytes > preview.maxInputBytes) {
      yield* Effect.try({
        try: () =>
          writeTransaction(db, () => {
            markPreviewUnavailable(orm(db), row.id);
          }),
        catch: (cause) => unwrapFailure({ operation: OPERATION, stage: 'write' }, cause),
      });
      return yield* Effect.fail(new PreviewUnavailable());
    }

    const generated = yield* preview.ensure(row, signal);

    const body = yield* storage.open(generated.previewKey, signal).pipe(
      Effect.mapError(
        (failure) =>
          new FileStorageUnavailable({
            operation: 'download',
            detail: `opening the generated preview failed: ${failure instanceof ObjectMissing ? 'object missing' : failure.detail}`,
            cause: failure,
          }),
      ),
    );

    return {
      mediaType: 'image/jpeg',
      sizeBytes: generated.sizeBytes,
      body,
    };
  });
