import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { HELP_TOPICS } from '../src/help.ts';
import { COMMAND_DEFINITIONS } from '../src/main.ts';

/**
 * Help and version must work on a machine that is not set up.
 *
 * No network, no configuration, no credential, and - the one that needs real evidence - no backend
 * and no native SQLite driver. `import('@raphael/backend')` brings in the HTTP stack, Drizzle, and the
 * driver, whose native binary fails to load on a machine with an incompatible build. If that import
 * were reachable from the dispatcher, `raphael --help` would at best pay for all of it and at worst
 * depend on it, on exactly the machine where someone most needs to read the help.
 *
 * The check is a module hook that refuses to resolve the forbidden modules. A hook that silently did
 * not intercept would make every test here pass while establishing nothing, so there is a positive
 * control that deliberately imports the backend and must fail.
 */

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(here, '..');
// The build, on purpose: this is about what the installed program loads. The package's `pretest`
// builds first, so it is never older than the sources.
const binary = join(packageRoot, 'dist', 'main.js');

const directories: string[] = [];
after(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

/**
 * A hook that throws if anything in the process resolves the backend or the native driver.
 *
 * `module.registerHooks` rather than `module.register`: the latter is deprecated in Node 26 and warns
 * on stderr, which would both pollute the output these tests assert on and eventually stop working.
 * Hooks run synchronously in this thread, so one file is enough.
 *
 * Interception happens at `resolve`, before any of the module's own initialization can run, and both
 * the bare specifier and the path it resolves to are checked - a package reached through a relative
 * path inside another package would otherwise slip past a name-only test.
 */
const HOOK = `
import { registerHooks } from 'node:module';

const FORBIDDEN = ['@raphael/backend', 'better-sqlite3', 'drizzle-orm', 'express', 'undici'];

registerHooks({
  resolve(specifier, context, nextResolve) {
    for (const name of FORBIDDEN) {
      if (specifier === name || specifier.startsWith(name + '/')) {
        throw new Error('FORBIDDEN_IMPORT:' + specifier);
      }
    }
    const resolved = nextResolve(specifier, context);
    for (const name of FORBIDDEN) {
      if (
        resolved.url.includes('/node_modules/' + name + '/') ||
        resolved.url.includes('/' + name + '/dist/')
      ) {
        throw new Error('FORBIDDEN_IMPORT:' + resolved.url);
      }
    }
    return resolved;
  },
});
`;

const hookDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'raphael-hook-'));
  directories.push(directory);
  writeFileSync(join(directory, 'register.mjs'), HOOK);
  return directory;
};

interface Ran {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

const runGuarded = (args: readonly string[], script = binary): Promise<Ran> => {
  const directory = hookDirectory();
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(
      process.execPath,
      ['--import', join(directory, 'register.mjs'), script, ...args],
      {
        // A deliberately bare environment beyond PATH: no HOME, no XDG_CONFIG_HOME, no endpoint,
        // no key.
        env: { PATH: process.env.PATH ?? '' },
        cwd: packageRoot,
        timeout: 15_000,
        killSignal: 'SIGKILL',
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', rejectRun);
    child.stdin.end();
    child.on('close', (code) => resolveRun({ code, stdout, stderr }));
  });
};

describe('the import hook itself', () => {
  it('actually intercepts a forbidden import', async () => {
    // The positive control. Without this, every test below could be passing because the hook does
    // nothing at all.
    const directory = mkdtempSync(join(tmpdir(), 'raphael-probe-'));
    directories.push(directory);
    const probe = join(directory, 'probe.mjs');
    writeFileSync(probe, `import '@raphael/backend';\nconsole.log('loaded');\n`);

    const ran = await runGuarded([], probe);
    assert.notEqual(ran.code, 0, 'the probe should have been stopped by the hook');
    assert.match(ran.stderr, /FORBIDDEN_IMPORT/);
    assert.equal(ran.stdout.includes('loaded'), false);
  });

  it('lets an ordinary import through', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'raphael-probe-'));
    directories.push(directory);
    const probe = join(directory, 'probe.mjs');
    writeFileSync(probe, `import 'node:path';\nconsole.log('loaded');\n`);

    const ran = await runGuarded([], probe);
    assert.equal(ran.code, 0, ran.stderr);
    assert.match(ran.stdout, /loaded/);
  });
});

describe('help and version need nothing', () => {
  /**
   * Every help page, by every spelling, plus version. The pages come from the command table and the
   * topic list of the build under test, so a new command or topic is covered without being listed
   * here; the count is checked against the sources, so the matrix cannot silently shrink.
   */
  const MATRIX = `
const commandPages = COMMAND_DEFINITIONS.flatMap(({ name }) => {
  const words = name.split(' ');
  return [
    [name + ' --help', [...words, '--help']],
    [name + ' -h', [...words, '-h']],
    ['help ' + name, ['help', ...words]],
  ];
});
const topicPages = [...HELP_TOPICS.map(({ name }) => name), 'reference'].map((name) => [
  'help ' + name,
  ['help', name],
]);
const cases = [
  ['no arguments', []],
  ['--help', ['--help']],
  ['-h', ['-h']],
  ['help', ['help']],
  ['help --json', ['help', '--json']],
  ['server', ['server']],
  ['--version', ['--version']],
  ['version', ['version']],
  ['version --json', ['version', '--json']],
  ...commandPages,
  ...topicPages,
];
`;

  it('answers every help page and version without backend, native driver, or configuration', async () => {
    // One guarded process runs the whole matrix after loading the dispatcher once. Separate
    // executable cases below still verify OS exit codes and actual stdout/stderr wiring.
    const directory = hookDirectory();
    const probe = join(directory, 'aliases.mjs');
    writeFileSync(
      probe,
      `
import assert from 'node:assert/strict';
import { run, COMMAND_DEFINITIONS } from ${JSON.stringify(pathToFileURL(binary).href)};
import { HELP_TOPICS } from ${JSON.stringify(pathToFileURL(join(packageRoot, 'dist', 'help.js')).href)};
${MATRIX}
for (const [label, args] of cases) {
  let stdout = '';
  let stderr = '';
  const code = await run(args, {
    streams: { out: (text) => { stdout += text; }, err: (text) => { stderr += text; } },
    environment: {},
    platform: process.platform,
    cwd: process.cwd(),
    onSignal: () => { throw new Error('Unexpected signal registration'); },
    exit: () => { throw new Error('Unexpected process exit'); },
    connect: () => { throw new Error('Help and version must not connect'); },
    terminal: { stdin: false, stdout: false },
  });
  assert.equal(code, 0, label + ': ' + stderr);
  assert.equal(stderr, '', label);
  assert.ok(stdout.length > 0, label);
  assert.equal(stdout.includes('FORBIDDEN_IMPORT'), false, label);
}
console.log('passed ' + cases.length);
`,
    );
    const ran = await runGuarded([], probe);
    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(ran.stderr, '');
    // Nine fixed cases, three spellings of every command page, and every topic plus reference.
    const expected = 9 + COMMAND_DEFINITIONS.length * 3 + HELP_TOPICS.length + 1;
    assert.equal(ran.stdout.trim(), `passed ${expected}`);
  });

  it('reports the root manifest version, not a literal beside it', async () => {
    // The repository root is the only release-version authority; a checkout reports it, and the
    // packaged copy reports the manifest generated from it. If this ever drifts back to a
    // hand-maintained constant, or to the CLI's own source manifest, the two answers disagree here.
    const manifest: unknown = JSON.parse(
      readFileSync(resolve(packageRoot, '..', '..', 'package.json'), 'utf8'),
    );
    const { version } = manifest as { readonly version: string };
    const ran = await runGuarded(['--version']);
    assert.equal(ran.code, 0);
    assert.equal(ran.stdout.trim(), version);
  });

  it('reports an unknown command as a usage error without loading anything', async () => {
    const ran = await runGuarded(['frobnicate']);
    assert.equal(ran.code, 2);
    assert.match(ran.stderr, /is not a command/);
  });

  it('reports a bad flag before it needs a credential', async () => {
    // The order matters: someone with a typo should be told about the typo, not told they are not
    // logged in.
    const ran = await runGuarded(['get', '/work', '--nonsense']);
    assert.equal(ran.code, 2);
    assert.match(ran.stderr, /nonsense/);
  });
});

describe('remote commands never load the backend', () => {
  it('fails for want of configuration, not for want of a driver', async () => {
    const ran = await runGuarded(['get', '/work']);
    assert.equal(ran.code, 5, 'not configured');
    assert.equal(ran.stdout, '');
    assert.equal(ran.stderr.includes('FORBIDDEN_IMPORT'), false);
  });
});
