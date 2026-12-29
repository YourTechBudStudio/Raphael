import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import { installNativeStubs } from './support/native-stub-loader.mjs';
import { openNodeDatabase } from './support/node-sqlite.mjs';

const hooks = installNativeStubs();
after(() => hooks.deregister());

const { startUnsent, stopUnsent, useUnsentState } =
  await import('../src/modules/unsent/client/unsent.ts');

after(() => {
  stopUnsent();
});

describe('unsent storage open diagnostics', () => {
  it('logs a distinguishing safe migration code when opening an unsupported schema version', async () => {
    const db = await openNodeDatabase(':memory:');
    await db.run('PRAGMA user_version = 99');

    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...args) => warnings.push(args);
    try {
      await startUnsent({
        driver: {
          open: async () => db,
          remove: async () => {},
        },
        transfer: {
          setCredential: async () => {},
          clearCredential: async () => {},
          enqueue: async () => {},
          cancel: async () => {},
          jobs: async () => [],
          acknowledge: async () => {},
          resume: async () => {},
          onChange: () => () => {},
          beginGracePeriod: async () => null,
          endGracePeriod: async () => {},
        },
        staging: {
          copyToStaging: async () => ({ sizeBytes: 0 }),
          resolveStagingUri: (k) => k,
          existsInStaging: async () => false,
          removeFromStaging: async () => {},
          listStagingIds: async () => [],
          removeStagingId: async () => {},
          clearStaging: async () => {},
        },
      });
    } finally {
      console.warn = origWarn;
      await db.close();
    }

    assert.equal(useUnsentState.getState().status, 'failed');
    const openWarn = warnings.find(
      (args) => typeof args[0] === 'string' && args[0].includes('could not open storage'),
    );
    assert.ok(openWarn, `expected storage open warning, got: ${JSON.stringify(warnings)}`);
    assert.deepEqual(openWarn[1], { reason: 'Error (migration_unsupported_version_v99)' });
  });
});
