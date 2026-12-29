/**
 * One pending file taking the place of another, inside the transaction that adds the new one.
 *
 * The old one is only marked dropped: it may already be uploading, so the hand-over still has to find
 * out whether it landed. The new one waits for that (rule 12).
 */

import { sameOwner, type FileOwner } from './files.ts';
import type { UnsentRow } from './row.ts';
import type { StoreTx } from './store.ts';

/** Whether a draft's files are part of a save on its way, so none can be added to it or taken out. */
export const isDraftLockedForFileChange = (draft: UnsentRow | undefined): boolean =>
  draft === undefined || draft.jobId !== null || (draft.status === 'pending' && !draft.failed);

export type Displaced =
  /** It landed, was removed, or may be on the server: nothing was changed. */
  | { readonly kind: 'changed' }
  | {
      readonly kind: 'dropped';
      /** The stored file it was going to replace, which is now the new file's to replace. */
      readonly replaces: number | null;
      /** To cancel once the transaction is in. */
      readonly jobId: string | null;
    };

export const displacePendingFile = async (
  tx: StoreTx,
  id: string,
  owner: FileOwner,
): Promise<Displaced> => {
  const old = await tx.getFile(id);

  if (old === undefined || old.dropped || old.unresolved || !sameOwner(old.owner, owner)) {
    return { kind: 'changed' };
  }
  if (
    'draftId' in old.owner &&
    isDraftLockedForFileChange(await tx.getRow({ id: old.owner.draftId }))
  ) {
    return { kind: 'changed' };
  }

  await tx.putFile({ ...old, dropped: true });

  return { kind: 'dropped', replaces: old.replaces, jobId: old.jobId };
};
