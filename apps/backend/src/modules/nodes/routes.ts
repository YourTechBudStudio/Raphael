import { FILE_ROUTES, NODE_ROUTES } from '@raphael/contracts/nodes';
import { Effect } from 'effect';

import type { Db } from '../../infrastructure/database/index.ts';
import type { OperationFailure, OperationRoute } from '../../infrastructure/http/operation.ts';
import { archiveNode, restoreNode } from './archive.ts';
import { createNode } from './create.ts';
import { deleteFile } from './delete-file.ts';
import { openFile } from './download.ts';
import { toPublicError, type NodeError } from './errors.ts';
import { addFavorite, listFavorites, removeFavorite } from './favorites.ts';
import { getNodePath } from './get-path.ts';
import { getNode } from './get.ts';
import { listNodes } from './list.ts';
import { moveNode } from './move.ts';
import { openPreview } from './preview.ts';
import { settleRequest } from './requests.ts';
import { searchNodes } from './search.ts';
import { updateNode } from './update.ts';
import { uploadFile } from './upload.ts';

/**
 * The capability publishes its own routes and projects its own failures with `toPublicError`. Only
 * `InternalFailure` and `FileStorageUnavailable` are logged, with their sanitized `detail` and never
 * their `cause`.
 */
const failureOf = (error: NodeError): OperationFailure => {
  const projected = toPublicError(error);
  const failure: OperationFailure = {
    error: {
      code: projected.code,
      message: projected.message,
      ...(projected.details === undefined ? {} : { details: projected.details }),
    },
  };
  if (error._tag === 'InternalFailure') {
    return { ...failure, diagnostic: { stage: error.operation, detail: error.detail } };
  }
  if (error._tag === 'FileStorageUnavailable') {
    return {
      ...failure,
      diagnostic: { stage: 'files', detail: `${error.operation}: ${error.detail}` },
    };
  }
  return failure;
};

const adapt =
  <A>(operation: (request: unknown) => Effect.Effect<A, NodeError, Db>) =>
  (body: unknown): Effect.Effect<A, OperationFailure, Db> =>
    Effect.mapError(operation(body), failureOf);

/** Creation and upload answer 201; everything else answers 200. */
export const nodeRoutes: readonly OperationRoute[] = [
  {
    kind: 'json',
    descriptor: NODE_ROUTES.create,
    label: 'nodes.create',
    successStatus: 201,
    run: adapt(createNode),
  },
  {
    kind: 'json',
    descriptor: NODE_ROUTES.get,
    label: 'nodes.get',
    successStatus: 200,
    run: adapt(getNode),
  },
  {
    kind: 'json',
    descriptor: NODE_ROUTES.list,
    label: 'nodes.list',
    successStatus: 200,
    run: adapt(listNodes),
  },
  {
    kind: 'json',
    descriptor: NODE_ROUTES.search,
    label: 'nodes.search',
    successStatus: 200,
    run: adapt(searchNodes),
  },
  {
    kind: 'json',
    descriptor: NODE_ROUTES.getPath,
    label: 'nodes.get-path',
    successStatus: 200,
    run: adapt(getNodePath),
  },
  {
    kind: 'json',
    descriptor: NODE_ROUTES.update,
    label: 'nodes.update',
    successStatus: 200,
    run: adapt(updateNode),
  },
  {
    kind: 'json',
    descriptor: NODE_ROUTES.move,
    label: 'nodes.move',
    successStatus: 200,
    run: adapt(moveNode),
  },
  {
    kind: 'json',
    descriptor: NODE_ROUTES.archive,
    label: 'nodes.archive',
    successStatus: 200,
    run: adapt(archiveNode),
  },
  {
    kind: 'json',
    descriptor: NODE_ROUTES.restore,
    label: 'nodes.restore',
    successStatus: 200,
    run: adapt(restoreNode),
  },
  {
    kind: 'json',
    descriptor: NODE_ROUTES.addFavorite,
    label: 'favorites.add',
    successStatus: 200,
    run: adapt(addFavorite),
  },
  {
    kind: 'json',
    descriptor: NODE_ROUTES.removeFavorite,
    label: 'favorites.remove',
    successStatus: 200,
    run: adapt(removeFavorite),
  },
  {
    kind: 'json',
    descriptor: NODE_ROUTES.listFavorites,
    label: 'favorites.list',
    successStatus: 200,
    run: adapt(listFavorites),
  },
  {
    kind: 'json',
    descriptor: NODE_ROUTES.settle,
    label: 'requests.settle',
    successStatus: 200,
    run: adapt(settleRequest),
  },
  {
    kind: 'upload',
    descriptor: FILE_ROUTES.upload,
    label: 'files.upload',
    successStatus: 201,
    run: (input, signal) => Effect.mapError(uploadFile(input, signal), failureOf),
  },
  {
    kind: 'download',
    descriptor: FILE_ROUTES.download,
    label: 'files.get',
    successStatus: 200,
    run: (body, signal) => Effect.mapError(openFile(body, signal), failureOf),
  },
  {
    kind: 'download',
    descriptor: FILE_ROUTES.preview,
    label: 'files.preview',
    successStatus: 200,
    run: (body, signal) => Effect.mapError(openPreview(body, signal), failureOf),
  },
  {
    kind: 'json',
    descriptor: FILE_ROUTES.delete,
    label: 'files.delete',
    successStatus: 200,
    run: adapt(deleteFile),
  },
];
