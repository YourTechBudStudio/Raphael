import { decodeDownloadRequest } from '@raphael/contracts/nodes';
import { Effect, Either } from 'effect';

import { Db } from '../../infrastructure/database/index.ts';
import { FileStorage, ObjectMissing } from '../../infrastructure/file-storage/index.ts';
import type { OpenedFile } from '../../infrastructure/http/operation.ts';
import { invalidInputFrom } from './diagnostics.ts';
import {
  FileMissing,
  FileStorageUnavailable,
  InternalFailure,
  InvalidInput,
  type NodeError,
} from './errors.ts';
import { contentOf } from './file-store.ts';
import { resolveEntity } from './resolve.ts';
import { raise, unwrapFailure } from './storage-failures.ts';
import { orm, readTransaction } from './store.ts';

const OPERATION = 'files.get';

/**
 * Resolves a file node and opens its bytes. The read transaction ends before the store is touched, and
 * the host streams the body and writes the headers from what this returns. Archived files open like
 * any other, because reads stay available (ADR 0003).
 */
export const openFile = (
  input: unknown,
  signal: AbortSignal,
): Effect.Effect<OpenedFile, NodeError, Db | FileStorage> =>
  Effect.gen(function* () {
    const { db } = yield* Db;
    const storage = yield* FileStorage;

    const row = yield* Effect.try({
      try: () => {
        const request = decodeDownloadRequest(input);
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

    const body = yield* storage.open(row.storageKey, signal).pipe(
      Effect.mapError((failure) =>
        failure instanceof ObjectMissing
          ? new FileMissing()
          : new FileStorageUnavailable({
              operation: 'download',
              detail: `opening the file failed: ${failure.detail}`,
              cause: failure,
            }),
      ),
    );

    return { fileName: row.fileName, mediaType: row.mediaType, sizeBytes: row.sizeBytes, body };
  });
