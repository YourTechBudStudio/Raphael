/** What a page of notes and files says about what was done to several of them. */

import type { ClientFailure } from '@raphael/client';

import { failedActionSentence, itemCount } from '../lifecycle/copy.ts';

/** `failures` are of those that did not go; the first says why. */
export const archivedSentence = (done: number, failures: readonly ClientFailure[]): string => {
  const first = failures[0];

  if (first === undefined) return `Archived ${itemCount(done)}.`;

  const why = failedActionSentence(`Couldn’t archive ${itemCount(failures.length)}`, first);

  return done === 0 ? why : `Archived ${itemCount(done)}. ${why}`;
};
