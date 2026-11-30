/**
 * Attachments on `create` and `update`: checked locally, uploaded first, then named in the one write.
 *
 * Uploads are preparatory. No item changes until the write that attaches them, so a failed upload
 * ends the command `not_sent`, and an upload that did reach the server stays unlinked until
 * collection removes it. The write's `attach` list is the `--attach-upload` ids in order, then the new
 * uploads in `--attach` order, and every index maps back to the flag occurrence that was typed.
 */

import type { Transport } from '@raphael/client';
import { upload } from '@raphael/client/files';
import {
  ATTACHMENTS_MAX_COUNT,
  asSentence,
  describeAttachmentListRejection,
  type AttachmentListField,
} from '@raphael/contracts/nodes';

import { UsageError, stringListOption, type ParsedArgs } from '../../shared/args.ts';
import type { CommandContext } from '../../shared/command.ts';
import type { ExitCode } from '../../shared/exit.ts';
import {
  reportClientFailure,
  type RequestContext,
  type RetryUpload,
} from '../../shared/failure.ts';
import { parseId } from '../nodes/input.ts';
import { openLocalFiles, type LocalFile } from './local.ts';

export interface AttachmentPlan {
  /** Present exactly when --attach or --attach-upload was given. */
  readonly attach?: {
    /** --attach-upload, in order. */
    readonly uploadIds: readonly number[];
    /** --attach, in order, opened and checked. */
    readonly files: readonly LocalFile[];
  };
  /** Present exactly when --remove-attachment was given (update only), in order. */
  readonly removeAttachments?: readonly number[];
}

/** Every file a plan holds open, for the command's `finally`. */
export const planFiles = (plan: AttachmentPlan): readonly LocalFile[] => plan.attach?.files ?? [];

const refuseList = (flags: string, field: AttachmentListField, command: string, repeat: boolean) =>
  new UsageError(
    `${flags}: ${asSentence(
      describeAttachmentListRejection(
        field,
        repeat ? { reason: 'repeat' } : { reason: 'too_many', limit: ATTACHMENTS_MAX_COUNT },
      ),
    )}`,
    command,
  );

const idsOf = (values: readonly string[], flag: string, command: string): readonly number[] =>
  values.map((value) => parseId(value, command, flag));

/**
 * Parses and checks every attachment flag locally - bounds per list, repeats, ids - and only then
 * opens the files. The decoder would refuse the same lists, but only after the uploads were sent.
 */
export const planAttachments = async (
  parsed: ParsedArgs,
  command: string,
): Promise<AttachmentPlan> => {
  const paths = stringListOption(parsed, 'attach');
  const uploadIds = idsOf(stringListOption(parsed, 'attach-upload'), '--attach-upload', command);
  const removals = idsOf(
    stringListOption(parsed, 'remove-attachment'),
    '--remove-attachment',
    command,
  );
  // --attach and --attach-upload fill one list, so they are bounded together.
  if (paths.length + uploadIds.length > ATTACHMENTS_MAX_COUNT) {
    throw refuseList('--attach and --attach-upload', 'attach', command, false);
  }
  if (new Set(uploadIds).size !== uploadIds.length) {
    throw refuseList('--attach-upload', 'attach', command, true);
  }
  if (removals.length > ATTACHMENTS_MAX_COUNT) {
    throw refuseList('--remove-attachment', 'removeAttachments', command, false);
  }
  if (new Set(removals).size !== removals.length) {
    throw refuseList('--remove-attachment', 'removeAttachments', command, true);
  }
  const attaching = paths.length > 0 || uploadIds.length > 0;
  const files = await openLocalFiles(
    paths.map((path) => ({ path, flag: '--attach' })),
    command,
  );
  return {
    ...(attaching ? { attach: { uploadIds, files } } : {}),
    ...(removals.length > 0 ? { removeAttachments: removals } : {}),
  };
};

/**
 * The `attach` list for the size preflight, before uploads: the --attach-upload ids, then one distinct
 * placeholder per --attach file, counting down from the largest safe id. A real id is never wider
 * than its placeholder, so the write cannot exceed a preflight that passed.
 */
export const preflightAttach = (plan: AttachmentPlan): readonly number[] | undefined => {
  if (plan.attach === undefined) return undefined;
  const { uploadIds, files } = plan.attach;
  const taken = new Set(uploadIds);
  const placeholders: number[] = [];
  for (let next = Number.MAX_SAFE_INTEGER; placeholders.length < files.length; next -= 1) {
    if (!taken.has(next)) placeholders.push(next);
  }
  return [...uploadIds, ...placeholders];
};

/** The flag occurrence for each `attach` index, for wording, and the retry candidates. */
export const attachmentContext = (
  plan: AttachmentPlan,
  uploaded: readonly number[],
): RequestContext => {
  if (plan.attach === undefined) return {};
  const { uploadIds, files } = plan.attach;
  const retryUploads: RetryUpload[] = [
    ...uploadIds.map((id) => ({ id, file: null })),
    ...uploaded.map((id, index) => ({ id, file: files[index]?.path ?? null })),
  ];
  return {
    attachments: [
      ...uploadIds.map((id) => `--attach-upload ${id}`),
      ...files.map((file) => `--attach ${file.path}`),
    ],
    retryUploads,
  };
};

export type UploadOutcome =
  | { readonly ok: true; readonly attach: readonly number[] | undefined }
  | { readonly ok: false; readonly exit: ExitCode };

/**
 * Uploads `plan.attach.files` in order. A failure is reported as a request made before the change,
 * naming the file, with the uploads stored so far as retry candidates.
 */
export const uploadAttachments = async (
  context: CommandContext,
  transport: Transport,
  plan: AttachmentPlan,
  request: RequestContext,
): Promise<UploadOutcome> => {
  if (plan.attach === undefined) return { ok: true, attach: undefined };
  const uploaded: number[] = [];
  for (const file of plan.attach.files) {
    const result = await upload(
      transport,
      {
        body: file.stream(),
        sizeBytes: file.sizeBytes,
        fileName: file.fileName,
        mediaType: file.mediaType,
      },
      context.signal,
    );
    if (!result.ok) {
      return {
        ok: false,
        exit: reportClientFailure(context.streams, context.session, result.failure, {
          ...request,
          ...attachmentContext(plan, uploaded),
          beforeChange: true,
          upload: { file: file.path },
        }),
      };
    }
    uploaded.push(result.value.upload.id);
  }
  return { ok: true, attach: [...plan.attach.uploadIds, ...uploaded] };
};
