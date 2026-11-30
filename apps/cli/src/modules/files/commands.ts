/**
 * The `file` commands: place a local file in Raphael, and save a stored file's bytes.
 *
 * `file add` is an upload followed by one create, the same two steps a note's `--attach` takes. The
 * upload is preparatory, so a failure there changed nothing. `file get` downloads into a staging file
 * and publishes it only when it is complete (`save.ts`), so no failure leaves a partial destination.
 */

import { lstat } from 'node:fs/promises';
import { resolve } from 'node:path';

import { download, upload } from '@raphael/client/files';
import { create } from '@raphael/client/nodes';
import { decodeCreateRequest, safeFileName } from '@raphael/contracts/nodes';

import {
  UsageError,
  booleanOption,
  parseArgs,
  stringListOption,
  stringOption,
} from '../../shared/args.ts';
import {
  HELP_OPTION,
  JSON_OPTION,
  optionsFor,
  type CommandContext,
  type CommandDefinition,
} from '../../shared/command.ts';
import { EXIT_FAILURE, EXIT_USAGE, type ExitCode } from '../../shared/exit.ts';
import { shellArg } from '../../shared/failure-wording.ts';
import {
  renderFailure,
  reportClientFailure,
  type Failure,
  type RequestContext,
} from '../../shared/failure.ts';
import { interruptionOf } from '../../shared/interrupt.ts';
import { forTerminal } from '../../shared/output.ts';
import { renderSuccess } from '../../shared/success.ts';
import {
  descriptionOption,
  fields,
  fileFields,
  metadataOption,
  returnFormatOption,
  sizeLabel,
  tagOption,
  parserContext,
  pathLabel,
  qualifiedType,
  returnedFormat,
  selectorFlags,
  textField,
} from '../nodes/commands.ts';
import {
  checkRequestSize,
  parseId,
  prevalidateMetadata,
  resolveMetadata,
  selectorFrom,
  validateDescription,
  validatePath,
  validateTags,
  type Selector,
} from '../nodes/input.ts';
import { openLocalFiles } from './local.ts';
import { saveToFile, saveToStdout, type SaveOutcome } from './save.ts';

const POSITIVE = { min: 1, max: Number.MAX_SAFE_INTEGER };

/** `raphael file` on its own: the group's page. */
export const FILE_DEFINITION: CommandDefinition = {
  name: 'file',
  summary: 'Place local files in Raphael and save stored ones.',
  group: 'Write',
  writes: false,
  usage: ['raphael file <subcommand> [options]'],
  behavior: [
    'Use `raphael file add` to place a file in an area, project or note, and `raphael file get` to save one. To attach files while creating or updating a note, use --attach.',
  ],
  options: [HELP_OPTION],
  examples: [{ argv: ['file', 'add', '--help'] }, { argv: ['file', 'get', '--help'] }],
  prints: 'Help for the file commands.',
  next: 'raphael file add --help',
  seeAlso: ['content'],
  fieldFlags: {},
};

const fieldFlags = {
  parent: '--parent-id',
  upload: '<file>',
  description: '--description',
  tags: '--tag',
  metadata: '--metadata',
  format: '--return-format',
  target: '<path|id> or --id',
};

export const FILE_ADD_DEFINITION: CommandDefinition = {
  name: 'file add',
  summary: 'Upload a local file into an area, project or note.',
  group: 'Write',
  writes: true,
  usage: [
    'raphael file add <parent> <file> [options]',
    'raphael file add --parent-id <id> <file> [options]',
  ],
  behavior: [
    "The file's name becomes its title and its slug; rename it afterwards with `raphael update`. Its body cannot be edited.",
    'The file is uploaded first, then placed. If placing it is refused, the upload is left unlinked and removed automatically; run the command again to upload it again.',
  ],
  options: [
    {
      name: 'parent-id',
      type: 'string',
      valueName: 'id',
      description: 'Parent id instead of a parent path.',
      whole: POSITIVE,
      example: '42',
    },
    descriptionOption('create'),
    tagOption('create'),
    metadataOption,
    returnFormatOption,
    JSON_OPTION,
    HELP_OPTION,
  ],
  examples: [
    { argv: ['file', 'add', '/work/clients', './contract.pdf'] },
    { argv: ['file', 'add', '/work/raphael/spec', './diagram.png', '--tag', 'design'] },
    { argv: ['file', 'add', '--parent-id', '42', './contract.pdf', '--json'] },
  ],
  prints:
    'The placed file with its id, path, revision, name, media type and size. JSON carries `entity`.',
  next: 'raphael file get --id 42',
  seeAlso: ['addressing', 'content'],
  fieldFlags,
};

export const FILE_GET_DEFINITION: CommandDefinition = {
  name: 'file get',
  summary: "Save a stored file's bytes.",
  group: 'Read',
  writes: false,
  usage: [
    'raphael file get <path|id> [--output <path>|-] [--force] [options]',
    'raphael file get --id <id> [--output <path>|-] [--force] [options]',
  ],
  behavior: [
    "Saves into the current directory under the file's original name, made safe to write, or to --output. An existing file is never replaced without --force.",
    'The download is written beside the destination under a hidden temporary name and moved into place only when complete, so a failure never leaves a partial file at the destination.',
    'With --output -, the bytes go to standard output and status to standard error.',
  ],
  options: [
    {
      name: 'id',
      type: 'string',
      valueName: 'id',
      description: 'Address by stable id instead of path.',
      whole: POSITIVE,
      example: '42',
    },
    {
      name: 'output',
      type: 'string',
      valueName: 'path|-',
      description: 'Save here instead, or - for standard output. Cannot be - with --json.',
      example: './copy.pdf',
    },
    {
      name: 'force',
      type: 'boolean',
      description: 'Replace an existing file at the destination.',
    },
    JSON_OPTION,
    HELP_OPTION,
  ],
  examples: [
    { argv: ['file', 'get', '/work/clients/contract.pdf'] },
    { argv: ['file', 'get', '42', '--output', './signed.pdf', '--force'] },
    { argv: ['file', 'get', '--id', '42', '--output', '-'] },
  ],
  prints:
    'Nothing on standard output, unless --output - sends the bytes there. Saved <path> (<size>) goes to standard error. JSON carries `file` with path, fileName, mediaType and sizeBytes.',
  next: 'raphael get --id 42',
  seeAlso: ['addressing'],
  fieldFlags,
};

/** Where `file add` places the file: a path, or `--parent-id`. */
const parentFrom = (
  positional: string | undefined,
  parentId: string | undefined,
): { id: number } | { path: string } => {
  if (parentId !== undefined) return { id: parseId(parentId, 'file add', '--parent-id') };
  if (positional === undefined) {
    throw new UsageError('Give a parent path, or --parent-id, then the file.', 'file add');
  }
  validatePath(positional, 'file add', 'path');
  return { path: positional };
};

export const runFileAdd = async (
  argv: readonly string[],
  context: CommandContext,
): Promise<ExitCode> => {
  const parsed = parseArgs(argv, optionsFor(FILE_ADD_DEFINITION), 'file add', parserContext);
  const parentId = stringOption(parsed, 'parent-id');
  const positionals = [...parsed.positionals];
  const parentPath = parentId === undefined ? positionals.shift() : undefined;
  const [path, ...extra] = positionals;
  if (extra.length > 0 || (parentId !== undefined && parsed.positionals.length > 1)) {
    throw new UsageError(
      'file add takes one parent and one file, or --parent-id and one file.',
      'file add',
    );
  }
  const parent = parentFrom(parentPath, parentId);
  if (path === undefined) throw new UsageError('Give the file to add.', 'file add');

  const description = stringOption(parsed, 'description');
  const tags = stringListOption(parsed, 'tag');
  const format = returnedFormat(parsed, 'file add');
  if (description !== undefined) validateDescription(description, 'file add');
  validateTags(tags, 'file add', '--tag');
  prevalidateMetadata(stringOption(parsed, 'metadata'), 'file add');
  const metadata = resolveMetadata(stringOption(parsed, 'metadata'), 'file add');

  const request = {
    type: 'resource' as const,
    kind: 'file' as const,
    parent,
    ...(description === undefined ? {} : { description }),
    ...(tags.length === 0 ? {} : { tags }),
    ...(metadata === undefined ? {} : { metadata }),
    ...(format === undefined ? {} : { format }),
    includePaths: true,
  };
  // With a placeholder no real upload id is wider than, so no size refusal arrives after the upload.
  checkRequestSize(
    { ...request, upload: Number.MAX_SAFE_INTEGER },
    'file add',
    decodeCreateRequest,
  );

  const [file] = await openLocalFiles([{ path, flag: '<file>' }], 'file add');
  if (file === undefined) throw new Error('openLocalFiles returned no file.');
  try {
    const transport = context.transport();
    const scene: RequestContext = {
      parent,
      addedFile: path,
      flags: { parent: 'path' in parent ? '<parent>' : '--parent-id' },
      check: `raphael list ${'path' in parent ? shellArg(forTerminal(parent.path)) : `--id ${parent.id}`}`,
    };
    const uploaded = await upload(
      transport,
      {
        body: file.stream(),
        sizeBytes: file.sizeBytes,
        fileName: file.fileName,
        mediaType: file.mediaType,
      },
      context.signal,
    );
    if (!uploaded.ok) {
      return reportClientFailure(context.streams, context.session, uploaded.failure, {
        ...scene,
        beforeChange: true,
        upload: { file: path },
      });
    }
    const result = await create(
      transport,
      { ...request, upload: uploaded.value.upload.id },
      context.signal,
    );
    if (!result.ok) {
      return reportClientFailure(context.streams, context.session, result.failure, scene);
    }
    const { entity } = result.value;
    return renderSuccess(context.streams, context.session, {
      data: { entity },
      lines: () => [
        `Created ${qualifiedType(entity)} ${entity.id}: ${textField(entity.title)}`,
        ...fields([
          ['path', pathLabel(entity)],
          ['revision', String(entity.revision)],
          ...(entity.file === undefined ? [] : fileFields(entity.file)),
        ]),
      ],
    });
  } finally {
    await file.close();
  }
};

/** The command as typed with `--force` added, for the hint after an existing destination. */
const withForce = (argv: readonly string[] | undefined): string =>
  ['raphael', ...(argv ?? ['file', 'get']), '--force']
    .map((word) => shellArg(forTerminal(word)))
    .join(' ');

/** The next step after a failed write, from what the system said. */
const writeHint = (code: string | undefined): string => {
  const instead = 'or choose another path with --output.';
  if (code === 'ENOENT' || code === 'ENOTDIR') return `Create the directory first, ${instead}`;
  if (code === 'ENOSPC' || code === 'EDQUOT' || code === 'EFBIG')
    return `Free some space, ${instead}`;
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return `Check that the directory is writable, ${instead}`;
  }
  if (code === 'EISDIR') return `That path is a directory; name a file, ${instead}`;
  return `Free some space or check the directory's permissions, ${instead}`;
};

/** A save that ended on the destination's side rather than the download's. */
export type DestinationFailure = Extract<SaveOutcome, { readonly kind: 'write' | 'exists' }>;

/**
 * What a destination failure says, and how it exits: `output_exists` (2) for a file that is already
 * there, `output_failed` (1) for one that could not be written. Nothing partial is ever left at the
 * destination, so neither says anything about cleanup.
 */
export const describeSaveFailure = (
  failure: DestinationFailure,
  argv: readonly string[] | undefined,
): Failure => {
  const base = { state: 'not_sent', field: '--output', fromServer: false } as const;
  if (failure.kind === 'exists') {
    return {
      ...base,
      code: 'output_exists',
      exitCode: EXIT_USAGE,
      message: `${forTerminal(failure.path)} already exists, and file get does not replace a file without --force.`,
      hint: `Run "${withForce(argv)}" to replace it, or choose another path with --output.`,
    };
  }
  const code = failure.code === undefined ? '' : ` (${forTerminal(failure.code)})`;
  if (failure.path === null) {
    return {
      ...base,
      code: 'output_failed',
      exitCode: EXIT_FAILURE,
      message: 'Could not write the file to standard output.',
      hint: 'Check what standard output is connected to, or save with --output <path> instead.',
    };
  }
  const at = forTerminal(failure.path);
  return failure.noHardLinks === true
    ? {
        ...base,
        code: 'output_failed',
        exitCode: EXIT_FAILURE,
        message: `Could not save ${at}: its file system cannot save without risking replacing a file${code}.`,
        hint: 'Choose another path with --output, or add --force if replacing the file is intended.',
      }
    : {
        ...base,
        code: 'output_failed',
        exitCode: EXIT_FAILURE,
        message: `Could not save ${at}${code}. Nothing was written there.`,
        hint: writeHint(failure.code),
      };
};

const destinationFailed = (context: CommandContext, failure: DestinationFailure): ExitCode =>
  renderFailure(
    context.streams,
    context.session,
    describeSaveFailure(failure, context.session.invocation.argv),
  );

const existsFailure = (context: CommandContext, path: string): ExitCode =>
  destinationFailed(context, { ok: false, kind: 'exists', path });

/** What is at a path: nothing, a directory, or anything else, even a dangling link. */
const occupant = async (path: string): Promise<'none' | 'directory' | 'other'> => {
  try {
    return (await lstat(path)).isDirectory() ? 'directory' : 'other';
  } catch {
    return 'none';
  }
};

/**
 * A destination that cannot be saved to, or would be replaced without --force. A directory is
 * refused as a write failure whatever --force says, because no rename can replace it.
 */
const destinationRefusal = async (
  context: CommandContext,
  path: string,
  typed: string,
  force: boolean,
): Promise<ExitCode | undefined> => {
  const found = await occupant(path);
  if (found === 'directory') {
    return destinationFailed(context, { ok: false, kind: 'write', path, code: 'EISDIR' });
  }
  return found === 'other' && !force ? existsFailure(context, typed) : undefined;
};

export const runFileGet = async (
  argv: readonly string[],
  context: CommandContext,
): Promise<ExitCode> => {
  const parsed = parseArgs(argv, optionsFor(FILE_GET_DEFINITION), 'file get', parserContext);
  const [positional, ...extra] = parsed.positionals;
  if (extra.length > 0) throw new UsageError('file get takes one path or id, or --id.', 'file get');
  const target: Selector = selectorFrom(positional, stringOption(parsed, 'id'), 'file get', {
    positionalId: true,
  });
  const output = stringOption(parsed, 'output');
  const force = booleanOption(parsed, 'force');
  const json = booleanOption(parsed, 'json');
  const toStdout = output === '-';
  if (toStdout && json) {
    throw new UsageError(
      '--output - writes the bytes to standard output, where --json would also write; give one.',
      'file get',
    );
  }
  if (toStdout && force) {
    throw new UsageError(
      '--force replaces a file; --output - writes to standard output.',
      'file get',
    );
  }
  if (output === '')
    throw new UsageError('--output needs a path, or - for standard output.', 'file get');

  // A named destination is checked before anything is sent; the default one only once the name is
  // known, from the answer's headers.
  const named = output === undefined || toStdout ? undefined : resolve(context.cwd, output);
  if (named !== undefined) {
    const refused = await destinationRefusal(context, named, output ?? named, force);
    if (refused !== undefined) return refused;
  }

  const result = await download(context.transport(), { target }, context.signal);
  if (!result.ok) {
    return reportClientFailure(context.streams, context.session, result.failure, {
      subject: target,
      flags: selectorFlags(target),
    });
  }
  const file = result.value;
  const descriptor = {
    fileName: file.fileName,
    mediaType: file.mediaType,
    sizeBytes: file.sizeBytes,
  };

  if (toStdout) {
    const saved = await saveToStdout(file.body, context.streams, context.signal);
    return finish(context, saved, null, descriptor);
  }

  const destination = named ?? resolve(context.cwd, safeFileName(file.fileName));
  if (named === undefined) {
    const refused = await destinationRefusal(context, destination, destination, force);
    if (refused !== undefined) {
      // Nothing holds a reader yet, so the body can be released.
      await file.body.cancel().catch(() => {});
      return refused;
    }
  }
  const saved = await saveToFile(file.body, destination, force, context.signal);
  return finish(context, saved, destination, descriptor);
};

/** How a save ended, as the command's outcome. */
const finish = (
  context: CommandContext,
  saved: SaveOutcome,
  destination: string | null,
  descriptor: { readonly fileName: string; readonly mediaType: string; readonly sizeBytes: number },
): ExitCode => {
  if (!saved.ok) {
    switch (saved.kind) {
      case 'read':
        return reportClientFailure(context.streams, context.session, saved.failure);
      case 'exists':
        return destinationFailed(context, saved);
      case 'interrupted':
        throw interruptionOf(context.signal);
      case 'write':
        return destinationFailed(context, saved);
    }
  }
  if ('readerGone' in saved) {
    return renderSuccess(context.streams, context.session, {
      data: { file: { path: null, ...descriptor } },
      lines: () => [],
      notes: [
        `Standard output closed after ${saved.bytes} of ${descriptor.sizeBytes} bytes; the rest was not written.`,
      ],
    });
  }
  const size = sizeLabel(descriptor.sizeBytes);
  return renderSuccess(context.streams, context.session, {
    data: { file: { path: destination, ...descriptor } },
    lines: () => [],
    notes: [
      destination === null
        ? `Wrote ${size} to standard output.`
        : `Saved ${forTerminal(destination)} (${size}).`,
    ],
    warnings: saved.durabilityUnconfirmed
      ? [
          {
            code: 'durability_unconfirmed',
            message: `Saved ${forTerminal(destination ?? '')}, but the filesystem did not confirm the write is durable. If this machine loses power soon, run "raphael file get" again.`,
          },
        ]
      : [],
  });
};
