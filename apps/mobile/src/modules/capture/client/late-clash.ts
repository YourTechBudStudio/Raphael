/** Carrying out what someone chose for a file the server refused for its name. */

import type { NameTakenAnswer } from '../../files';
import { removePendingFile, renameFile, replaceExisting, retryFile } from '../../unsent';

/** Answers whether it was kept on this phone. */
export const settleLateClash = async (answer: NameTakenAnswer): Promise<boolean> => {
  if (answer.choice === 'skip') return removePendingFile(answer.key);
  if (answer.choice === 'both') return renameFile(answer.key, answer.fileName);

  switch (answer.holder.kind) {
    case 'file':
      return replaceExisting(answer.key, answer.holder.id);
    // The other one goes first, so the name is free by the time this one is sent.
    case 'pending':
      return (await removePendingFile(answer.holder.id)) && retryFile(answer.key);
    default:
      return false;
  }
};
