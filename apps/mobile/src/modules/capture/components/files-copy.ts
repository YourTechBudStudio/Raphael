/** What adding files, moving several things and the shared sheets say. */

import type { ClientFailure } from '@raphael/client';

import { failedActionSentence, itemCount } from '../../lifecycle';

export const files = (count: number): string => `${String(count)} file${count === 1 ? '' : 's'}`;

export const ADD_FILES_TITLE = 'Add files';
export const ADD_FILES_INTRO = 'Take or choose as many as you like. They all go to the same place.';
export const NOTHING_CHOSEN = 'Nothing chosen yet';
export const CHOOSE_PLACE = 'Choose a place';
export const CHECKING_NAMES = 'Checking names…';
export const COPYING_FILES = 'Adding…';
export const LEAVE_TITLE = (count: number): string => `Leave without adding ${files(count)}?`;
export const LEAVE_BODY = 'Photos you took here are not kept anywhere else.';

export const chosenStatus = (count: number, placed: boolean): string =>
  count === 0 ? NOTHING_CHOSEN : placed ? files(count) : `${files(count)} · choose where they go`;

export const addingSentence = (count: number, place: string): string =>
  `Adding ${files(count)} to ${place}.`;

/** `others` went ahead, because their names were free. */
export const addNamesSubtitle = (place: string, others: number): string =>
  others === 0
    ? `In ${place}.`
    : `In ${place}. The other ${others === 1 ? 'file is' : `${String(others)} are`} uploading.`;

export const moveNamesSubtitle = (place: string, others: number): string =>
  others === 0
    ? `In ${place}.`
    : `In ${place}. The other ${others === 1 ? 'one has' : `${String(others)} have`} moved.`;

export const movedSentence = (
  moved: number,
  failures: readonly ClientFailure[],
  place: string,
): string | null => {
  const first = failures[0];

  if (first === undefined) return moved === 0 ? null : `Moved ${itemCount(moved)} to ${place}.`;

  const why = failedActionSentence(`Couldn’t move ${itemCount(failures.length)}`, first);

  return moved === 0 ? why : `Moved ${itemCount(moved)} to ${place}. ${why}`;
};
