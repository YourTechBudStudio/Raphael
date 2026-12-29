import assert from 'node:assert/strict';
import test from 'node:test';

import * as packageRoot from '../src/index.ts';
import * as capability from '../src/modules/nodes/index.ts';

/**
 * What the backend publishes, pinned.
 *
 * A capability is only as deep as its narrowest reachable surface. The database service has to be public
 * so the runtime can compose it, which is exactly why the canonical table declarations must not be:
 * together they would let a future runtime or extension write straight past validation, parentage
 * and integrity - every rule the operations exist to enforce. Migration tooling reads
 * `schema.ts` by path and storage tests import it directly, so nothing is lost by keeping it internal.
 *
 * These assertions are exhaustive rather than "does not include", so widening the surface is a decision
 * someone makes here on purpose instead of a side effect of adding a re-export.
 */

const OPERATIONS = [
  'addFavorite',
  'archiveNode',
  'createNode',
  'deleteFile',
  'getNode',
  'getNodePath',
  'listFavorites',
  'listNodes',
  'moveNode',
  'openFile',
  'removeFavorite',
  'restoreNode',
  'searchNodes',
  'settleRequest',
  'updateNode',
  'uploadFile',
] as const;

const ERROR_CONTRACT = [
  'FileMissing',
  'FileStorageUnavailable',
  'InternalFailure',
  'InvalidInput',
  'InvalidParent',
  'NodeArchived',
  'NodeNotFound',
  'RequestSettled',
  'RevisionConflict',
  'SlugConflict',
  'UnsupportedContent',
  'UploadUnavailable',
  'toPublicError',
] as const;

/** Collection: the one deleter of stored bytes, run by `serve` and runnable by a composing runtime. */
const COLLECTION = [
  'COLLECTION_BATCH',
  'COLLECTION_INTERVAL',
  'collectUnlinkedFiles',
  'runCollection',
] as const;

const COMPOSITION = [
  'DatabaseUnavailableError',
  'Db',
  'FileStorage',
  // The configured store, so a composing runtime (or a test) can run collection against it.
  'fileStorageLayer',
  'ObjectMissing',
  'StorageFailure',
  'filesDirectoryFor',
  'MigrationHistoryError',
  'layer',
  'migrationsFolder',
  'openDatabase',
] as const;

/** Phase 05: starting a server, and working out what to start it with. */
const RUNTIME = [
  'API_KEY_VARIABLE',
  'ApiCredential',
  'CONFIG_DEFAULTS',
  'CONFIGURED_PORT_RANGE',
  'ConfigurationError',
  'consoleLogger',
  'S3Credentials',
  'S3_ACCESS_KEY_VARIABLE',
  'S3_SECRET_KEY_VARIABLE',
  'loadConfiguration',
  'resolveOptions',
  'serve',
  'silentLogger',
  'StartupFailure',
  'validateOptions',
] as const;

test('the nodes capability publishes its operations and its error contract, and no storage detail', () => {
  assert.deepEqual(
    [...Object.keys(capability)].sort(),
    [...OPERATIONS, ...COLLECTION, ...ERROR_CONTRACT].sort(),
  );
});

test('the package root adds composition and runtime primitives, and still no storage detail', () => {
  assert.deepEqual(
    [...Object.keys(packageRoot)].sort(),
    [...OPERATIONS, ...COLLECTION, ...ERROR_CONTRACT, ...COMPOSITION, ...RUNTIME].sort(),
  );
});
