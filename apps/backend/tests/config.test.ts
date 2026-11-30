import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { inspect } from 'node:util';

import { API_KEY_MAX_LENGTH, SENDABLE_API_KEY_RULE } from '@raphael/contracts/connection';
import { Effect } from 'effect';

import { ApiCredential, S3Credentials } from '../src/infrastructure/config/credential.ts';
import {
  API_KEY_VARIABLE,
  CLIENT_API_KEY_VARIABLE,
  S3_ACCESS_KEY_VARIABLE,
  S3_SECRET_KEY_VARIABLE,
  loadEnvironment,
} from '../src/infrastructure/config/env.ts';
import { ConfigurationError } from '../src/infrastructure/config/errors.ts';
import { loadConfiguration } from '../src/infrastructure/config/index.ts';
import {
  CONFIG_DEFAULTS,
  validateOptions,
  type BackendOptions,
} from '../src/infrastructure/config/options.ts';
import { openDatabase } from '../src/infrastructure/database/connection.ts';
import { silentLogger } from '../src/infrastructure/http/log.ts';
import { serve } from '../src/server.ts';
import { tempDatabase } from './support.ts';

/**
 * Configuration: what is accepted, what is refused, and where a value came from.
 *
 * A usable key is needed for almost every case, so these build one per test rather than sharing a
 * fixture. None of them is a real credential and none reaches a committed file.
 */

const GOOD_KEY = `test-${'k'.repeat(40)}`;

const withTempDir = <T>(tag: string, body: (dir: string) => T): T => {
  const dir = mkdtempSync(join(tmpdir(), `raphael-${tag}-`));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const writeConfig = (dir: string, yaml: string): string => {
  const path = join(dir, 'raphael.yaml');
  writeFileSync(path, yaml, 'utf8');
  return path;
};

/** Load with an isolated environment, so a developer's own server key cannot affect a test. */
const load = (context: {
  dir: string;
  configPath?: string;
  env?: Record<string, string>;
  readEnvFile?: boolean;
}) =>
  loadConfiguration({
    cwd: context.dir,
    processEnv: context.env ?? { [API_KEY_VARIABLE]: GOOD_KEY },
    ...(context.configPath === undefined ? {} : { configPath: context.configPath }),
    ...(context.readEnvFile === undefined ? {} : { readEnvFile: context.readEnvFile }),
  });

const refuses = (run: () => unknown, reason: string): ConfigurationError => {
  try {
    run();
  } catch (error) {
    assert.ok(
      error instanceof ConfigurationError,
      `expected a ConfigurationError, got ${String(error)}`,
    );
    assert.equal(error.reason, reason);
    return error;
  }
  throw new Error(`expected a ${reason} failure, but the configuration loaded`);
};

describe('defaults and resolution', () => {
  test('no file at all produces the documented defaults', () => {
    withTempDir('config-defaults', (dir) => {
      const { options } = load({ dir, readEnvFile: false });
      assert.equal(options.server.host, CONFIG_DEFAULTS.host);
      assert.equal(options.server.port, CONFIG_DEFAULTS.port);
      // With no file, a relative default resolves against the invocation directory.
      assert.equal(options.database.databasePath, resolve(dir, CONFIG_DEFAULTS.databasePath));
    });
  });

  test('a relative database path resolves against the configuration file, not the invocation directory', () => {
    withTempDir('config-relative', (dir) => {
      const nested = join(dir, 'etc');
      writeFileSync(join(dir, 'marker'), '', 'utf8');
      rmSync(nested, { recursive: true, force: true });
      writeFileSync(join(dir, 'raphael.yaml'), 'database:\n  path: ./var/raphael.sqlite\n', 'utf8');

      const { options } = load({
        dir: join(dir, 'somewhere-else'),
        configPath: join(dir, 'raphael.yaml'),
        readEnvFile: false,
      });
      assert.equal(options.database.databasePath, resolve(dir, 'var/raphael.sqlite'));
    });
  });

  test('an absolute database path is taken as given', () => {
    withTempDir('config-absolute', (dir) => {
      const path = writeConfig(dir, `database:\n  path: ${join(dir, 'data.sqlite')}\n`);
      const { options } = load({ dir, configPath: path, readEnvFile: false });
      assert.equal(options.database.databasePath, join(dir, 'data.sqlite'));
    });
  });

  test('stated values win over defaults', () => {
    withTempDir('config-values', (dir) => {
      const path = writeConfig(dir, 'server:\n  host: 0.0.0.0\n  port: 8080\n');
      const { options } = load({ dir, configPath: path, readEnvFile: false });
      assert.equal(options.server.host, '0.0.0.0');
      assert.equal(options.server.port, 8080);
    });
  });
});

describe('a configuration file is read as data', () => {
  test('an unknown field is refused rather than ignored', () => {
    withTempDir('config-unknown', (dir) => {
      const path = writeConfig(dir, 'server:\n  prot: 3000\n');
      const error = refuses(
        () => load({ dir, configPath: path, readEnvFile: false }),
        'config_invalid',
      );
      assert.match(error.message, /prot/u);
    });
  });

  test('a duplicate key is an error, not a silent last-one-wins', () => {
    withTempDir('config-duplicate', (dir) => {
      const path = writeConfig(dir, 'server:\n  port: 3000\nserver:\n  port: 4000\n');
      refuses(() => load({ dir, configPath: path, readEnvFile: false }), 'config_invalid');
    });
  });

  test('a duplicate key nested inside one mapping is caught too', () => {
    withTempDir('config-duplicate-nested', (dir) => {
      const path = writeConfig(dir, 'server:\n  port: 3000\n  port: 4000\n');
      refuses(() => load({ dir, configPath: path, readEnvFile: false }), 'config_invalid');
    });
  });

  test('anchors, aliases, and merge keys are all refused', () => {
    withTempDir('config-anchors', (dir) => {
      for (const source of [
        'defaults: &d\n  port: 3000\nserver: *d\n',
        'anchored: &d 3000\nserver:\n  port: 1234\n',
        'defaults: &d\n  port: 3000\nserver:\n  <<: *d\n',
      ]) {
        const path = writeConfig(dir, source);
        refuses(() => load({ dir, configPath: path, readEnvFile: false }), 'config_unsafe');
      }
    });
  });

  test('an explicit tag is refused, standard or custom', () => {
    withTempDir('config-tags', (dir) => {
      for (const source of [
        'server:\n  host: !!binary aGk=\n',
        'server:\n  host: !Custom {}\n',
        'server:\n  port: !!str 3000\n',
      ]) {
        const path = writeConfig(dir, source);
        const error = refuses(
          () => load({ dir, configPath: path, readEnvFile: false }),
          'config_unsafe',
        );
        assert.match(error.message, /tag/u);
      }
    });
  });

  test('more than one document in a file is refused', () => {
    withTempDir('config-multidoc', (dir) => {
      const path = writeConfig(dir, 'server:\n  port: 3000\n---\nserver:\n  port: 4000\n');
      refuses(() => load({ dir, configPath: path, readEnvFile: false }), 'config_unsafe');
    });
  });

  test('an explicitly supplied path that cannot be read fails rather than falling back', () => {
    withTempDir('config-missing', (dir) => {
      refuses(
        () => load({ dir, configPath: join(dir, 'absent.yaml'), readEnvFile: false }),
        'config_unreadable',
      );
    });
  });

  test('a file larger than the limit is refused before it is parsed', () => {
    withTempDir('config-large', (dir) => {
      const path = writeConfig(dir, `# ${'x'.repeat(100_000)}\nserver:\n  port: 3000\n`);
      refuses(() => load({ dir, configPath: path, readEnvFile: false }), 'config_too_large');
    });
  });

  test('YAML 1.1 spellings do not survive the core schema', () => {
    withTempDir('config-core-schema', (dir) => {
      // `yes` is a string under the 1.2 core schema, so this fails as a wrong type rather than
      // silently becoming a boolean host.
      const path = writeConfig(dir, 'server:\n  port: yes\n');
      refuses(() => load({ dir, configPath: path, readEnvFile: false }), 'config_invalid');
    });
  });
});

describe('bounds', () => {
  test('port 0 is refused in a file, because an arbitrary port is useless to a client', () => {
    withTempDir('config-port-zero', (dir) => {
      const path = writeConfig(dir, 'server:\n  port: 0\n');
      refuses(() => load({ dir, configPath: path, readEnvFile: false }), 'config_invalid');
    });
  });

  test('every numeric option is bounded at both ends', () => {
    withTempDir('config-bounds', (dir) => {
      const outOfRange = [
        'server:\n  port: 65536\n',
        'server:\n  port: -1\n',
        'server:\n  port: 3000.5\n',
      ];
      for (const source of outOfRange) {
        const path = writeConfig(dir, source);
        refuses(() => load({ dir, configPath: path, readEnvFile: false }), 'config_invalid');
      }
    });
  });

  test('a host with whitespace or a control character is refused', () => {
    withTempDir('config-host', (dir) => {
      for (const host of ['"127.0.0.1 "', '"1 2 7"', '"127.0.0.1\\u0000"']) {
        const path = writeConfig(dir, `server:\n  host: ${host}\n`);
        refuses(() => load({ dir, configPath: path, readEnvFile: false }), 'config_invalid');
      }
    });
  });
});

describe('the environment and the credential', () => {
  test('the process environment wins over a .env file', () => {
    withTempDir('env-precedence', (dir) => {
      writeFileSync(join(dir, '.env'), `${API_KEY_VARIABLE}=${'f'.repeat(40)}\n`, 'utf8');
      const environment = loadEnvironment({
        directory: dir,
        processEnv: { [API_KEY_VARIABLE]: GOOD_KEY },
      });
      assert.equal(environment.get(API_KEY_VARIABLE), GOOD_KEY);
      assert.equal(environment.sourceOf(API_KEY_VARIABLE), 'process');
    });
  });

  test('an explicitly empty process variable still wins, and then fails validation', () => {
    withTempDir('env-empty', (dir) => {
      writeFileSync(join(dir, '.env'), `${API_KEY_VARIABLE}=${GOOD_KEY}\n`, 'utf8');
      const environment = loadEnvironment({
        directory: dir,
        processEnv: { [API_KEY_VARIABLE]: '' },
      });
      // Setting a variable to the empty string is a statement. It is not the same as not setting it,
      // and it must not silently fall through to a file value the operator may have forgotten.
      assert.equal(environment.get(API_KEY_VARIABLE), '');
      assert.equal(environment.sourceOf(API_KEY_VARIABLE), 'process');

      refuses(() => load({ dir, env: { [API_KEY_VARIABLE]: '' } }), 'api_key_missing');
    });
  });

  test('a .env supplies what the process environment does not define', () => {
    withTempDir('env-file', (dir) => {
      writeFileSync(join(dir, '.env'), `${API_KEY_VARIABLE}=${GOOD_KEY}\n`, 'utf8');
      const environment = loadEnvironment({ directory: dir, processEnv: {} });
      assert.equal(environment.get(API_KEY_VARIABLE), GOOD_KEY);
      assert.equal(environment.sourceOf(API_KEY_VARIABLE), 'file');
    });
  });

  test('loading never mutates the real process environment', () => {
    withTempDir('env-no-mutation', (dir) => {
      writeFileSync(join(dir, '.env'), 'RAPHAEL_TEST_MARKER=set-by-file\n', 'utf8');
      loadEnvironment({ directory: dir, processEnv: { [API_KEY_VARIABLE]: GOOD_KEY } });
      assert.equal(process.env.RAPHAEL_TEST_MARKER, undefined);
    });
  });

  test('an absent .env is ordinary, an unreadable one is not', () => {
    withTempDir('env-unreadable', (dir) => {
      assert.doesNotThrow(() => loadEnvironment({ directory: dir, processEnv: {} }));

      const path = join(dir, '.env');
      writeFileSync(path, `${API_KEY_VARIABLE}=${GOOD_KEY}\n`, 'utf8');
      chmodSync(path, 0o000);
      try {
        // Even with the key in the environment: a present file that is not being used is the
        // problem, and the next step says how to fix it.
        const error = refuses(
          () => load({ dir, env: { [API_KEY_VARIABLE]: GOOD_KEY } }),
          'env_unreadable',
        );
        assert.equal(
          error.message,
          `Cannot read "${path}": permission denied. Raphael will not start while a .env it cannot read is present.`,
        );
        assert.equal(error.hint, `Fix the permissions on "${path}", or remove it.`);
      } finally {
        chmodSync(path, 0o600);
      }
    });
  });

  test('a .env that starts with a byte order mark sets its first variable', () => {
    withTempDir('env-bom', (dir) => {
      writeFileSync(join(dir, '.env'), `\uFEFF${API_KEY_VARIABLE}=${GOOD_KEY}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      const loaded = load({ dir, env: {} });
      assert.deepEqual(loaded.keySource, {
        variable: API_KEY_VARIABLE,
        file: join(dir, '.env'),
        cutAtComment: false,
      });
    });
  });

  test('says when an unquoted # in the .env value started a comment and cut the key short', () => {
    for (const [line, cut] of [
      [`${API_KEY_VARIABLE}=${GOOD_KEY}#rest`, true],
      [`export ${API_KEY_VARIABLE}=${GOOD_KEY}#rest`, true],
      [`${API_KEY_VARIABLE}="${GOOD_KEY}#rest"`, false],
      [`${API_KEY_VARIABLE}='${GOOD_KEY}#rest'`, false],
      [`${API_KEY_VARIABLE}=${GOOD_KEY} # a comment, as written`, false],
    ] as const) {
      withTempDir('env-hash', (dir) => {
        writeFileSync(join(dir, '.env'), `${line}\n`, { encoding: 'utf8', mode: 0o600 });
        const loaded = load({ dir, env: {} });
        assert.equal(loaded.keySource.cutAtComment, cut, line);
      });
    }
  });

  test('a .env property named __proto__ is read as data, not as a prototype', () => {
    withTempDir('env-proto', (dir) => {
      writeFileSync(
        join(dir, '.env'),
        `__proto__=polluted\n${API_KEY_VARIABLE}=${GOOD_KEY}\n`,
        'utf8',
      );
      const environment = loadEnvironment({ directory: dir, processEnv: {} });
      assert.equal(environment.get(API_KEY_VARIABLE), GOOD_KEY);
      assert.equal(({} as Record<string, unknown>).polluted, undefined);
    });
  });

  test('a missing key fails before anything is acquired', () => {
    withTempDir('key-missing', (dir) => {
      const error = refuses(() => load({ dir, env: {}, readEnvFile: false }), 'api_key_missing');
      assert.equal(
        error.message,
        'RAPHAEL_SERVER_API_KEY is not set in the environment. Raphael will not start without a key.',
      );
    });
  });

  test('a key may be any length up to the limit, in visible ASCII with no whitespace', () => {
    withTempDir('key-shapes', (dir) => {
      // There is no length floor. Hex, base64, a single character: if it can be sent, it is the key.
      for (const key of ['x', 'a3f9'.repeat(16), 'Zm9vYmFyLWJhei1xdXV4LWNvcmdlLWdyYXVsdA==']) {
        assert.doesNotThrow(
          () => load({ dir, env: { [API_KEY_VARIABLE]: key }, readEnvFile: false }),
          JSON.stringify(key),
        );
      }
    });
  });

  test('a key no client could send is refused at startup, naming its source and not the key', () => {
    withTempDir('key-unsendable', (dir) => {
      // `fetch` strips surrounding whitespace from a header and refuses non-Latin-1; a Latin-1 key
      // above U+007F arrives as a different string. Each would start a server every client fails.
      for (const key of [
        'a key with spaces',
        `${GOOD_KEY}\n`,
        `  ${GOOD_KEY}`,
        '\u{1F511}'.repeat(8),
        'café-key',
        // Visible ASCII, but longer than any client sends.
        'a'.repeat(API_KEY_MAX_LENGTH + 1),
      ]) {
        const error = refuses(
          () => load({ dir, env: { [API_KEY_VARIABLE]: key }, readEnvFile: false }),
          'api_key_unsendable',
        );
        assert.equal(
          error.message,
          `${API_KEY_VARIABLE} in the environment is not a key any client could send: a key must be ${SENDABLE_API_KEY_RULE}.`,
        );
        assert.equal(error.message.includes(key.trim()), false);
        assert.match(error.hint ?? '', /openssl rand -hex 32/u);
      }
      const envFile = join(dir, '.env');
      writeFileSync(envFile, `${API_KEY_VARIABLE}="two words"\n`, 'utf8');
      const fromFile = refuses(() => load({ dir, env: {} }), 'api_key_unsendable');
      assert.match(
        fromFile.message,
        new RegExp(`^${API_KEY_VARIABLE} in "${envFile}" is not a key any client could send`, 'u'),
      );
    });
  });

  test('a programmatic caller is held to the same key rule', () => {
    // `serve` is importable, so the rule has to live in the constructor rather than in the loader, or
    // it would be a rule about configuration files rather than about this server.
    assert.throws(() => ApiCredential.fromKey(''), ConfigurationError);
    assert.throws(() => ApiCredential.fromKey(`  ${GOOD_KEY}  `), ConfigurationError);
    assert.doesNotThrow(() => ApiCredential.fromKey('x'));
    assert.doesNotThrow(() => ApiCredential.fromKey('a'.repeat(API_KEY_MAX_LENGTH)));
    assert.throws(
      () => ApiCredential.fromKey('a'.repeat(API_KEY_MAX_LENGTH + 1)),
      ConfigurationError,
    );
  });

  test('a credential does not become readable by being printed or serialized', () => {
    const credential = ApiCredential.fromKey(GOOD_KEY);
    assert.equal(`${credential}`, '[ApiCredential]');
    assert.equal(JSON.stringify({ credential }).includes(GOOD_KEY), false);
    assert.equal(JSON.stringify({ credential }), '{"credential":{}}');
    assert.equal(credential.matches(GOOD_KEY), true);
    assert.equal(credential.matches(`${GOOD_KEY}x`), false);
    // A token of a different length must be answered, not thrown at: both sides are hashed first.
    assert.equal(credential.matches(''), false);
  });

  test('the loaded result separates non-secret options from the credential', () => {
    withTempDir('config-split', (dir) => {
      const loaded = load({ dir, readEnvFile: false });
      assert.deepEqual(Object.keys(loaded).sort(), [
        'credential',
        'keySource',
        'options',
        'storageCredentials',
      ]);
      assert.equal(JSON.stringify(loaded.keySource).includes(GOOD_KEY), false);
      // Serializing the options - a diagnostic, a debug dump - cannot reach a credential.
      assert.equal(JSON.stringify(loaded.options).includes(GOOD_KEY), false);
    });
  });
});

describe('programmatic options', () => {
  const valid = {
    server: { host: '127.0.0.1', port: 0 },
    database: { databasePath: '/tmp/raphael-validate/raphael.sqlite' },
    storage: { backend: 'disk' },
  } satisfies BackendOptions;

  test('an ephemeral port is allowed here, though a configuration file may not ask for one', () => {
    // A caller that passes 0 can read the bound address back, which is what finite integration tests
    // do. An operator's clients need a fixed address, so the file surface still refuses it.
    assert.doesNotThrow(() => validateOptions(valid));
  });

  test('every bound that applies to a file applies to a caller too', () => {
    const cases: [string, BackendOptions][] = [
      ['port above range', { ...valid, server: { ...valid.server, port: 70_000 } }],
      ['negative port', { ...valid, server: { ...valid.server, port: -1 } }],
      ['fractional port', { ...valid, server: { ...valid.server, port: 80.5 } }],
      ['empty host', { ...valid, server: { ...valid.server, host: '' } }],
      ['host with a space', { ...valid, server: { ...valid.server, host: '127.0.0.1 ' } }],
      [
        'relative database path',
        { ...valid, database: { ...valid.database, databasePath: './x.db' } },
      ],
    ];
    for (const [label, options] of cases) {
      assert.throws(() => validateOptions(options), ConfigurationError, `${label} was accepted`);
    }
  });

  test("validation returns a snapshot, not the caller's object", () => {
    const options: BackendOptions = {
      server: { host: '127.0.0.1', port: 0 },
      database: { databasePath: '/tmp/raphael-validate/raphael.sqlite' },
      storage: { backend: 'disk' },
    };
    const validated = validateOptions(options);
    assert.notEqual(
      validated,
      options,
      'the caller must not keep a handle on what the server uses',
    );

    (options.database as { databasePath: string }).databasePath = '/etc/passwd';
    (options.server as { port: number }).port = 70_000;

    assert.equal(validated.database.databasePath, '/tmp/raphael-validate/raphael.sqlite');
    assert.equal(validated.server.port, 0);
  });

  test('a value is read once, so an accessor cannot answer differently the second time', () => {
    let reads = 0;
    const options: BackendOptions = {
      server: { host: '127.0.0.1', port: 0 },
      database: {
        // Valid when inspected, relative afterwards.
        get databasePath() {
          reads += 1;
          return reads === 1 ? '/tmp/raphael-validate/raphael.sqlite' : './x.db';
        },
      },
      storage: { backend: 'disk' },
    };

    const validated = validateOptions(options);
    assert.equal(reads, 1, "the caller's value must be read exactly once");
    assert.equal(validated.database.databasePath, '/tmp/raphael-validate/raphael.sqlite');
    assert.equal(
      validated.database.databasePath,
      '/tmp/raphael-validate/raphael.sqlite',
      'the snapshot must be a plain value',
    );
    assert.equal(reads, 1, "nothing may go back to the caller's object after validation");
  });

  test('serve refuses options it was handed rather than trusting them', async () => {
    const temp = tempDatabase('validate-serve');
    try {
      const outcome = await Effect.runPromiseExit(
        Effect.scoped(
          serve({
            options: {
              server: { host: '127.0.0.1', port: 0 },
              database: { databasePath: 'relative.sqlite' },
              storage: { backend: 'disk' },
            },
            credential: ApiCredential.fromKey(GOOD_KEY),
            release: '0.0.0-test',
            logger: silentLogger,
          }),
        ),
      );
      assert.equal(outcome._tag, 'Failure');
      // Refused before anything was acquired: the database is untouched and still openable.
      const reopened = openDatabase({ databasePath: temp.file, acquisitionTimeoutMs: 200 });
      reopened.close();
    } finally {
      temp.cleanup();
    }
  });

  test("serve reads the caller's options once and runs from the snapshot", async () => {
    const temp = tempDatabase('validate-serve-snapshot');
    const reads = { databasePath: 0, port: 0 };
    try {
      const options: BackendOptions = {
        server: {
          host: '127.0.0.1',
          get port() {
            reads.port += 1;
            return 0;
          },
        },
        database: {
          get databasePath() {
            reads.databasePath += 1;
            return reads.databasePath === 1 ? temp.file : './elsewhere.sqlite';
          },
        },
        storage: { backend: 'disk' },
      };

      await Effect.runPromise(
        Effect.scoped(
          Effect.flatMap(
            serve({
              options,
              credential: ApiCredential.fromKey(GOOD_KEY),
              release: '0.0.0-test',
              logger: silentLogger,
            }),
            (running) =>
              Effect.sync(() => {
                assert.ok(running.port > 0);
              }),
          ),
        ),
      );

      assert.deepEqual(
        reads,
        { databasePath: 1, port: 1 },
        'startup must read each supplied value exactly once and then use its own snapshot',
      );
    } finally {
      temp.cleanup();
    }
  });
});

describe('where the key is looked for, and what a missing key says', () => {
  test("the server reads its own variable, not the clients'", () => {
    assert.equal(API_KEY_VARIABLE, 'RAPHAEL_SERVER_API_KEY');
    assert.equal(CLIENT_API_KEY_VARIABLE, 'RAPHAEL_API_KEY');
  });

  test('with --config, .env is read beside the file, not from the current directory', () => {
    withTempDir('env-anchor', (dir) => {
      const configDir = join(dir, 'srv');
      const elsewhere = join(dir, 'elsewhere');
      mkdirSync(configDir);
      mkdirSync(elsewhere);
      const configPath = writeConfig(configDir, 'server:\n  port: 3100\n');
      writeFileSync(join(configDir, '.env'), `${API_KEY_VARIABLE}=${GOOD_KEY}\n`, 'utf8');
      writeFileSync(join(elsewhere, '.env'), `${API_KEY_VARIABLE}=${'z'.repeat(40)}\n`, 'utf8');
      const loaded = loadConfiguration({ cwd: elsewhere, processEnv: {}, configPath });
      assert.equal(loaded.credential.matches(GOOD_KEY), true);
      assert.deepEqual(loaded.keySource, {
        variable: API_KEY_VARIABLE,
        file: join(configDir, '.env'),
        cutAtComment: false,
      });
    });
  });

  test('without --config, .env is read from the current directory', () => {
    withTempDir('env-cwd', (dir) => {
      writeFileSync(join(dir, '.env'), `${API_KEY_VARIABLE}=${GOOD_KEY}\n`, 'utf8');
      const loaded = loadConfiguration({ cwd: dir, processEnv: {} });
      assert.equal(loaded.credential.matches(GOOD_KEY), true);
      assert.equal(loaded.keySource.file, join(dir, '.env'));
    });
  });

  test('a missing key names the exact .env path checked and how to make a key', () => {
    withTempDir('key-missing-path', (dir) => {
      const error = refuses(() => load({ dir, env: {} }), 'api_key_missing');
      const envFile = join(dir, '.env');
      assert.equal(
        error.message,
        `${API_KEY_VARIABLE} is not set in the environment or in "${envFile}". Raphael will not start without a key.`,
      );
      assert.equal(
        error.hint,
        `Generate a key with "openssl rand -hex 32" and add ${API_KEY_VARIABLE}=<key> to "${envFile}".`,
      );
    });
  });

  test("a missing key says when the clients' variable was set instead, and where", () => {
    withTempDir('key-old-variable', (dir) => {
      const inProcess = refuses(
        () => load({ dir, env: { [CLIENT_API_KEY_VARIABLE]: GOOD_KEY } }),
        'api_key_missing',
      );
      assert.equal(
        inProcess.hint,
        `${CLIENT_API_KEY_VARIABLE} is set in the environment, but only clients read it. Set ${API_KEY_VARIABLE} instead.`,
      );
      const envFile = join(dir, '.env');
      writeFileSync(envFile, `${CLIENT_API_KEY_VARIABLE}=${GOOD_KEY}\n`, 'utf8');
      const inFile = refuses(() => load({ dir, env: {} }), 'api_key_missing');
      assert.equal(
        inFile.hint,
        `"${envFile}" sets ${CLIENT_API_KEY_VARIABLE}, which only clients read. Rename it to ${API_KEY_VARIABLE}.`,
      );
      assert.equal(`${inProcess.message}${inFile.message}`.includes(GOOD_KEY), false);
    });
  });

  test('an empty environment value that hides .env is described as exactly that', () => {
    withTempDir('key-empty-shadow', (dir) => {
      const envFile = join(dir, '.env');
      writeFileSync(envFile, `${API_KEY_VARIABLE}=${GOOD_KEY}\n`, 'utf8');
      const error = refuses(
        () => load({ dir, env: { [API_KEY_VARIABLE]: '' } }),
        'api_key_missing',
      );
      assert.equal(
        error.message,
        `${API_KEY_VARIABLE} is set to an empty value in the environment, which overrides "${envFile}".`,
      );
      assert.equal(error.hint, `Unset it with "unset ${API_KEY_VARIABLE}", or give it a value.`);
    });
  });
});

describe('configuration problems and flag overrides', () => {
  test('every problem is one line, with no optional-branch noise, and an unknown key gets a suggestion', () => {
    withTempDir('config-lines', (dir) => {
      const path = writeConfig(
        dir,
        'foo: 1\nserver:\n  port: "3105"\n  hots: x\ndatabase:\n  pth: a\n',
      );
      const error = refuses(
        () => load({ dir, configPath: path, readEnvFile: false }),
        'config_invalid',
      );
      assert.equal(
        error.message,
        [
          `"${path}" is not valid:`,
          '  foo: unknown key. Allowed keys: server, database, storage.',
          '  server.hots: unknown key. Did you mean "host"?',
          '  server.port: must be a number, got the string "3105". Remove the quotes.',
          '  database.pth: unknown key. Did you mean "path"?',
        ].join('\n'),
      );
    });
  });

  test('a YAML syntax error is one sentence with its position, without the source excerpt', () => {
    withTempDir('config-syntax', (dir) => {
      const path = writeConfig(dir, 'server:\n  port: [1\n');
      const error = refuses(
        () => load({ dir, configPath: path, readEnvFile: false }),
        'config_malformed',
      );
      assert.equal(error.message.includes('\n'), false, error.message);
      assert.match(
        error.message,
        /^".*raphael\.yaml" could not be read: .* at line \d+, column \d+\.$/u,
      );
    });
  });

  test('a bound is stated once per key', () => {
    withTempDir('config-bound', (dir) => {
      const path = writeConfig(dir, 'server:\n  port: 0\n');
      const error = refuses(
        () => load({ dir, configPath: path, readEnvFile: false }),
        'config_invalid',
      );
      assert.equal(
        error.message,
        `"${path}" is not valid:\n  server.port: must be a whole number between 1 and 65535.`,
      );
    });
  });

  test('flags win over the file and are checked by the same rules, reported by flag name', () => {
    withTempDir('config-overrides', (dir) => {
      const path = writeConfig(
        dir,
        'server:\n  host: 0.0.0.0\n  port: 3100\ndatabase:\n  path: ./a.sqlite\n',
      );
      const elsewhere = join(dir, 'run');
      mkdirSync(elsewhere);
      const loaded = loadConfiguration({
        cwd: elsewhere,
        processEnv: { [API_KEY_VARIABLE]: GOOD_KEY },
        configPath: path,
        readEnvFile: false,
        overrides: { host: '127.0.0.1', port: 3200, databasePath: 'b.sqlite' },
      });
      assert.deepEqual(loaded.options, {
        server: { host: '127.0.0.1', port: 3200 },
        // A typed path resolves against where it was typed.
        database: { databasePath: join(elsewhere, 'b.sqlite') },
        storage: { backend: 'disk' },
      });

      const error = refuses(
        () =>
          loadConfiguration({
            cwd: dir,
            processEnv: { [API_KEY_VARIABLE]: GOOD_KEY },
            readEnvFile: false,
            overrides: { host: 'a b', port: 0, databasePath: ' ' },
          }),
        'option_invalid',
      );
      assert.equal(
        error.message,
        [
          'The server serve options are not valid:',
          '  --host: must be a non-empty address with no spaces or control characters.',
          '  --port: must be a whole number between 1 and 65535.',
          '  --database: must be a non-empty path with no control characters.',
        ].join('\n'),
      );
      const typed = refuses(
        () =>
          loadConfiguration({
            cwd: dir,
            processEnv: { [API_KEY_VARIABLE]: GOOD_KEY },
            readEnvFile: false,
            overrides: { port: 'abc' },
          }),
        'option_invalid',
      );
      assert.equal(
        typed.message,
        'The server serve options are not valid:\n  --port: must be a number, got "abc".',
      );
    });
  });

  test('a host that is clearly not an address to bind is refused, saying what to drop', () => {
    withTempDir('config-host-shapes', (dir) => {
      const cases: ReadonlyArray<readonly [string, string]> = [
        ['http://127.0.0.1', 'must be an address, not a URL; leave out the scheme and any port.'],
        ['127.0.0.1:3000', 'must be an address without a port; give the port on its own.'],
        ['localhost:3000', 'must be an address without a port; give the port on its own.'],
        ['[::1]', 'must be an IPv6 address without brackets, such as ::1.'],
        ['999.1.1.1', 'must be a valid IPv4 address, with each of its four numbers from 0 to 255.'],
      ];
      for (const [host, problem] of cases) {
        const error = refuses(
          () =>
            loadConfiguration({
              cwd: dir,
              processEnv: { [API_KEY_VARIABLE]: GOOD_KEY },
              readEnvFile: false,
              overrides: { host },
            }),
          'option_invalid',
        );
        assert.equal(
          error.message,
          `The server serve options are not valid:\n  --host: ${problem}`,
          host,
        );
      }
      // Addresses and names the system judges when it listens are left to it.
      for (const host of ['::1', '::', 'fe80::1', '0.0.0.0', 'localhost', 'raphael.internal']) {
        const loaded = loadConfiguration({
          cwd: dir,
          processEnv: { [API_KEY_VARIABLE]: GOOD_KEY },
          readEnvFile: false,
          overrides: { host },
        });
        assert.equal(loaded.options.server.host, host);
      }
      // The file's key follows the same rule, as configuration.
      const path = writeConfig(dir, 'server:\n  host: "http://127.0.0.1"\n');
      const fromFile = refuses(
        () =>
          loadConfiguration({
            cwd: dir,
            processEnv: { [API_KEY_VARIABLE]: GOOD_KEY },
            readEnvFile: false,
            configPath: path,
          }),
        'config_invalid',
      );
      assert.match(fromFile.message, /server\.host: must be an address, not a URL/u);
    });
  });
});

describe('what is checked before the key', () => {
  test('a configuration file that cannot be read is reported before a missing key', () => {
    withTempDir('config-before-key', (dir) => {
      const error = refuses(
        () => load({ dir, env: {}, configPath: join(dir, 'nope', 'raphael.yaml') }),
        'config_unreadable',
      );
      assert.match(error.message, /it does not exist\.$/u);
    });
  });

  test('a flag value is refused before the file or the key', () => {
    withTempDir('flags-before-key', (dir) => {
      refuses(
        () =>
          loadConfiguration({
            cwd: dir,
            processEnv: {},
            configPath: join(dir, 'nope.yaml'),
            overrides: { port: 0 },
          }),
        'option_invalid',
      );
    });
  });

  test('a .env link to nothing is reported, not treated as absent', () => {
    withTempDir('env-dangling', (dir) => {
      symlinkSync(join(dir, 'missing'), join(dir, '.env'));
      const error = refuses(() => load({ dir, env: {} }), 'env_unreadable');
      assert.match(error.message, /is a link to a file that does not exist/u);
      assert.match(error.hint ?? '', /remove/u);
    });
  });
});

describe('storage', () => {
  const ACCESS = 'access-id-value-1234';
  const SECRET = 'secret-value-abcdefgh';
  const s3Env = {
    [API_KEY_VARIABLE]: GOOD_KEY,
    [S3_ACCESS_KEY_VARIABLE]: ACCESS,
    [S3_SECRET_KEY_VARIABLE]: SECRET,
  };
  const S3_YAML = [
    'storage:',
    '  backend: s3',
    '  s3:',
    '    endpoint: http://localhost:3900',
    '    region: garage',
    '    bucket: raphael',
    '    prefix: files',
    '',
  ].join('\n');

  test('with no storage mapping the store is disk and no S3 credential is read', () => {
    withTempDir('storage-default', (dir) => {
      const loaded = load({ dir, readEnvFile: false });
      assert.deepEqual(loaded.options.storage, { backend: 'disk' });
      assert.equal(loaded.storageCredentials, undefined);
    });
  });

  test('an s3 mapping resolves with a normalized prefix and path-style addressing by default', () => {
    withTempDir('storage-s3', (dir) => {
      const loaded = load({ dir, configPath: writeConfig(dir, S3_YAML), env: s3Env });
      assert.deepEqual(loaded.options.storage, {
        backend: 's3',
        s3: {
          endpoint: 'http://localhost:3900',
          region: 'garage',
          bucket: 'raphael',
          prefix: 'files/',
          forcePathStyle: true,
        },
      });
      assert.deepEqual(loaded.storageCredentials?.forClient(), {
        accessKeyId: ACCESS,
        secretAccessKey: SECRET,
      });
    });
  });

  test('S3 credentials never print, serialize or reach the options', () => {
    withTempDir('storage-secret', (dir) => {
      const loaded = load({ dir, configPath: writeConfig(dir, S3_YAML), env: s3Env });
      for (const text of [
        JSON.stringify(loaded),
        inspect(loaded, { depth: 10 }),
        String(loaded.storageCredentials),
        JSON.stringify(loaded.options),
      ]) {
        assert.equal(text.includes(ACCESS), false);
        assert.equal(text.includes(SECRET), false);
      }
      assert.equal(JSON.stringify(loaded.storageCredentials), '"[S3Credentials]"');
    });
  });

  test('a disk store and an empty prefix need nothing more', () => {
    withTempDir('storage-disk', (dir) => {
      const disk = load({ dir, configPath: writeConfig(dir, 'storage:\n  backend: disk\n') });
      assert.deepEqual(disk.options.storage, { backend: 'disk' });
      const yaml = S3_YAML.replace('prefix: files', 'prefix: ""').replace(
        'bucket: raphael',
        'bucket: raphael\n    forcePathStyle: false',
      );
      const s3 = load({ dir, configPath: writeConfig(dir, yaml), env: s3Env });
      assert.equal(s3.options.storage.backend === 's3' && s3.options.storage.s3.prefix, '');
      assert.equal(
        s3.options.storage.backend === 's3' && s3.options.storage.s3.forcePathStyle,
        false,
      );
    });
  });

  test('unknown storage keys are refused with a suggestion', () => {
    withTempDir('storage-unknown', (dir) => {
      const configPath = writeConfig(
        dir,
        S3_YAML.replace('backend: s3', 'backend: s3\n  backnd: s3').replace('bucket:', 'bukcet:'),
      );
      const error = refuses(() => load({ dir, configPath, env: s3Env }), 'config_invalid');
      assert.match(error.message, /storage\.backnd: unknown key\. Did you mean "backend"\?/u);
      assert.match(error.message, /storage\.s3\.bukcet: unknown key\. Did you mean "bucket"\?/u);
      assert.match(error.message, /storage\.s3\.bucket: is required\./u);
    });
  });

  test('each S3 field rule is enforced', () => {
    const cases: [string, string, RegExp][] = [
      ['backend', 'backend: s3 ', /storage\.backend: must be disk or s3\./u],
      [
        'endpoint path',
        'endpoint: http://localhost:3900/bucket',
        /storage\.s3\.endpoint: must be the service address alone/u,
      ],
      ['endpoint scheme', 'endpoint: ftp://localhost', /storage\.s3\.endpoint: must be an http/u],
      [
        'endpoint credentials',
        'endpoint: http://user:pw@localhost',
        /storage\.s3\.endpoint: must not contain credentials/u,
      ],
      [
        'endpoint query',
        'endpoint: http://localhost/?a=1',
        /storage\.s3\.endpoint: must be the service address alone/u,
      ],
      ['bucket', 'bucket: Raphael', /storage\.s3\.bucket: must be 3 to 63/u],
      ['region', 'region: "two words"', /storage\.s3\.region: must be 1 to 64/u],
      ['prefix', 'prefix: /files', /storage\.s3\.prefix: must be at most 512 characters/u],
      [
        'forcePathStyle',
        'forcePathStyle: "yes"',
        /storage\.s3\.forcePathStyle: must be true or false/u,
      ],
    ];
    withTempDir('storage-fields', (dir) => {
      for (const [label, line, pattern] of cases) {
        const key = line.split(':')[0] ?? '';
        const yaml =
          key === 'backend'
            ? S3_YAML.replace('backend: s3', 'backend: ftp')
            : key === 'forcePathStyle'
              ? S3_YAML.replace('prefix: files', `prefix: files\n    ${line}`)
              : S3_YAML.replace(new RegExp(`${key}: .*`, 'u'), line);
        const error = refuses(
          () => load({ dir, configPath: writeConfig(dir, yaml), env: s3Env }),
          'config_invalid',
        );
        assert.match(error.message, pattern, label);
      }
    });
  });

  test('s3 settings are required exactly when the backend is s3', () => {
    withTempDir('storage-cross', (dir) => {
      const missing = refuses(
        () => load({ dir, configPath: writeConfig(dir, 'storage:\n  backend: s3\n'), env: s3Env }),
        'config_invalid',
      );
      assert.match(missing.message, /storage\.s3: required when storage\.backend is s3\./u);
      for (const yaml of [
        S3_YAML.replace('backend: s3', 'backend: disk'),
        S3_YAML.replace('  backend: s3\n', ''),
      ]) {
        const unused = refuses(
          () => load({ dir, configPath: writeConfig(dir, yaml), env: s3Env }),
          'config_invalid',
        );
        assert.match(unused.message, /storage\.s3: only used when storage\.backend is s3\./u);
      }
    });
  });

  test('a missing or empty S3 credential names the variable and never a value', () => {
    withTempDir('storage-credentials', (dir) => {
      const configPath = writeConfig(dir, S3_YAML);
      const cases: [Record<string, string>, string][] = [
        [
          { [API_KEY_VARIABLE]: GOOD_KEY, [S3_ACCESS_KEY_VARIABLE]: ACCESS },
          S3_SECRET_KEY_VARIABLE,
        ],
        [
          { [API_KEY_VARIABLE]: GOOD_KEY, [S3_SECRET_KEY_VARIABLE]: SECRET },
          S3_ACCESS_KEY_VARIABLE,
        ],
        [{ ...s3Env, [S3_SECRET_KEY_VARIABLE]: '' }, S3_SECRET_KEY_VARIABLE],
      ];
      for (const [env, variable] of cases) {
        const error = refuses(
          () => load({ dir, configPath, env, readEnvFile: false }),
          'storage_credentials_missing',
        );
        assert.ok(error.message.includes(variable), error.message);
        for (const text of [error.message, error.hint ?? '']) {
          assert.equal(text.includes(ACCESS), false);
          assert.equal(text.includes(SECRET), false);
          assert.equal(text.includes(GOOD_KEY), false);
        }
      }
    });
  });

  test('validateOptions re-checks storage and refuses options without it', () => {
    const base = {
      server: { host: '127.0.0.1', port: 0 },
      database: { databasePath: '/tmp/raphael-validate/raphael.sqlite' },
    };
    const s3 = {
      endpoint: 'https://s3.example.com',
      region: 'eu-1',
      bucket: 'raphael',
      prefix: 'a/',
      forcePathStyle: false,
    };
    assert.deepEqual(validateOptions({ ...base, storage: { backend: 's3', s3 } }).storage, {
      backend: 's3',
      s3,
    });
    refuses(
      () => validateOptions({ ...base, storage: { backend: 's3', s3: { ...s3, bucket: 'X' } } }),
      'config_invalid',
    );
    refuses(
      () => validateOptions({ ...base, storage: { backend: 's3' } } as unknown as BackendOptions),
      'config_invalid',
    );
    refuses(() => validateOptions(base as unknown as BackendOptions), 'config_invalid');
  });

  test('serve refuses an s3 store without credentials before binding anything', async () => {
    const temp = tempDatabase('storage-serve-s3');
    try {
      const outcome = await Effect.runPromiseExit(
        Effect.scoped(
          serve({
            options: {
              server: { host: '127.0.0.1', port: 0 },
              database: { databasePath: temp.file },
              storage: {
                backend: 's3',
                s3: {
                  endpoint: 'http://127.0.0.1:9',
                  region: 'r',
                  bucket: 'raphael',
                  prefix: '',
                  forcePathStyle: true,
                },
              },
            },
            credential: ApiCredential.fromKey(GOOD_KEY),
            release: '0.0.0-test',
            logger: silentLogger,
          }),
        ),
      );
      assert.equal(outcome._tag, 'Failure');
      const error = outcome._tag === 'Failure' ? outcome.cause : undefined;
      assert.match(String(error), /no storage credentials were given/u);
      openDatabase({ databasePath: temp.file, acquisitionTimeoutMs: 200 }).close();
    } finally {
      temp.cleanup();
    }
  });

  test('a prefix of up to 512 characters round-trips, within the S3 object name budget', () => {
    withTempDir('storage-prefix', (dir) => {
      const loadPrefix = (prefix: string) =>
        load({
          dir,
          configPath: writeConfig(dir, S3_YAML.replace('prefix: files', `prefix: "${prefix}"`)),
          env: s3Env,
        });
      // 512 ASCII characters plus "/" and a 32-character key is 545 bytes.
      for (const accepted of ['a'.repeat(512), `${'a'.repeat(512)}/`, 'é'.repeat(495)]) {
        const loaded = loadPrefix(accepted);
        assert.deepEqual(validateOptions(loaded.options).storage, loaded.options.storage);
      }
      const long = refuses(() => loadPrefix('a'.repeat(513)), 'config_invalid');
      assert.match(long.message, /storage\.s3\.prefix: must be at most 512 characters/u);
      // 496 two-byte characters, "/" and the key exceed 1,024 bytes.
      const wide = refuses(() => loadPrefix('é'.repeat(496)), 'config_invalid');
      assert.match(wide.message, /storage\.s3\.prefix: must leave room for a 32-character key/u);
    });
  });

  test('programmatic options meet the same cross-field storage rule as a file', () => {
    const error = refuses(
      () =>
        validateOptions({
          server: { host: '127.0.0.1', port: 0 },
          database: { databasePath: '/tmp/raphael-validate/raphael.sqlite' },
          storage: {
            backend: 'disk',
            s3: { endpoint: 'http://localhost:3900', region: 'r', bucket: 'raphael' },
          },
        } as unknown as BackendOptions),
      'config_invalid',
    );
    assert.match(error.message, /storage\.s3: only used when storage\.backend is s3\./u);
  });

  test('an empty process credential that overrides .env says to unset it, not to edit the file', () => {
    withTempDir('storage-credentials-override', (dir) => {
      writeFileSync(
        join(dir, '.env'),
        `${S3_ACCESS_KEY_VARIABLE}=${ACCESS}\n${S3_SECRET_KEY_VARIABLE}=${SECRET}\n`,
        { mode: 0o600 },
      );
      const error = refuses(
        () =>
          load({
            dir,
            configPath: writeConfig(dir, S3_YAML),
            env: { ...s3Env, [S3_SECRET_KEY_VARIABLE]: '' },
          }),
        'storage_credentials_missing',
      );
      assert.match(error.message, /empty value in the environment, which overrides/u);
      assert.equal(
        error.hint,
        `Unset it with "unset ${S3_SECRET_KEY_VARIABLE}", or give it a value.`,
      );
      assert.equal(`${error.message}${error.hint}`.includes(SECRET), false);
    });
  });

  test('S3Credentials.of keeps its values private', () => {
    const credentials = S3Credentials.of(ACCESS, SECRET);
    assert.equal(inspect(credentials), '[S3Credentials]');
    assert.equal(Object.keys(credentials).length, 0);
  });
});
