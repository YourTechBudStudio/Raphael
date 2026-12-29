import { decodeFileDeleteRequest, type FileDeleteResponse } from '@raphael/contracts/nodes';
import { Effect, Either } from 'effect';

import { Db } from '../../infrastructure/database/index.ts';
import { invalidInputFrom } from './diagnostics.ts';
import { InvalidInput, type NodeError } from './errors.ts';
import { deleteFileNode } from './file-nodes.ts';
import { requireActive } from './lifecycle.ts';
import { lookupScope } from './resolve.ts';
import { raise, unwrapFailure } from './storage-failures.ts';
import { orm, sampleNow, writeTransaction } from './store.ts';

const OPERATION = 'files.delete';

/**
 * Permanently deletes one attachment (a file whose parent is a note) and marks its stored bytes for
 * collection, without touching the parent note's revision or update time.
 *
 * Already-gone IDs answer `{ deleted: false }`. Non-file nodes and standalone files (parent is an
 * area or project) are refused as `not_attachment`. An archived parent note is refused as
 * `node_archived`. A file that still carries a legacy direct archive cause while its note is active
 * is deleted normally.
 */
export const deleteFile = (input: unknown): Effect.Effect<FileDeleteResponse, NodeError, Db> =>
  Effect.clockWith((clock) =>
    Effect.gen(function* () {
      const { db } = yield* Db;

      const request = yield* Effect.try({
        try: () => {
          const decoded = decodeFileDeleteRequest(input);
          if (Either.isLeft(decoded)) return raise(invalidInputFrom(decoded.left, input));
          return decoded.right;
        },
        catch: (cause) =>
          unwrapFailure({ operation: OPERATION, stage: 'request preparation' }, cause),
      });

      return yield* Effect.try({
        try: () =>
          writeTransaction(db, () => {
            const handle = orm(db);
            const found = lookupScope(handle, { id: request.target.id }, 'target', OPERATION);
            if (found === undefined || found.kind !== 'node') {
              return { deleted: false };
            }
            const file = found.node;
            if (file.type !== 'resource' || file.kind !== 'file' || file.parentId === null) {
              return raise(new InvalidInput({ field: 'target', reason: 'not_attachment' }));
            }
            const parentScope = lookupScope(handle, { id: file.parentId }, 'target', OPERATION);
            if (
              parentScope === undefined ||
              parentScope.kind !== 'node' ||
              parentScope.node.type !== 'resource' ||
              parentScope.node.kind !== 'note'
            ) {
              return raise(new InvalidInput({ field: 'target', reason: 'not_attachment' }));
            }
            requireActive(handle, parentScope.node, 'target', OPERATION);
            const now = sampleNow(clock, OPERATION);
            deleteFileNode(handle, file.id, now);
            return { deleted: true };
          }),
        catch: (cause) => unwrapFailure({ operation: OPERATION, stage: 'write' }, cause),
      });
    }),
  );
