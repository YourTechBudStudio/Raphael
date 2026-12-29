/**
 * What just happened to files on the server, until a read of their parent shows it.
 *
 * A landed file's row and a finished removal's row go at once, while the list they belong to is read
 * again over the network. Without this a file would vanish and come back, and a removed one would
 * reappear. It is kept in memory only: after a restart every list is read fresh anyway.
 */

import { create } from 'zustand';

export interface LandedFile {
  /** Its ID while it was pending. */
  readonly fileId: string;
  readonly nodeId: number;
  readonly parentId: number;
  /** Home leaves out what landed on a note: that is the note's own list to show. */
  readonly parentType: 'note' | 'area' | 'project';
  readonly slug: string;
  readonly fileName: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  /** The stored file it took the place of, which is gone too. */
  readonly replaces: number | null;
  readonly at: number;
}

export interface RemovedFile {
  readonly nodeId: number;
  readonly parentId: number;
  readonly at: number;
}

interface SettledState {
  readonly landed: readonly LandedFile[];
  readonly removed: readonly RemovedFile[];
  /**
   * The pending ID each landed file had, so its row or card keeps one key across the change. Outlives
   * the entries above: the server never reuses an ID, and dropping it would remount the row.
   */
  readonly rowKeys: Readonly<Record<number, string>>;
}

const EMPTY: SettledState = { landed: [], removed: [], rowKeys: {} };

export const useSettledState = create<SettledState>(() => EMPTY);

/** Orders landings, removals and the starts of reads. A counter, because clocks can go backwards. */
let clock = 0;

/**
 * The moment a read starts, for a list of many parents or many pages. What landed or was removed
 * later than this is not in that read's answer.
 */
export const settledClock = (): number => clock;

export const recordLanded = (file: Omit<LandedFile, 'at'>): void => {
  clock += 1;
  const entry = { ...file, at: clock };

  useSettledState.setState((state) => ({
    landed: [...state.landed.filter((it) => it.nodeId !== file.nodeId), entry],
    rowKeys: { ...state.rowKeys, [file.nodeId]: file.fileId },
  }));
};

export const recordRemoved = (file: Omit<RemovedFile, 'at'>): void => {
  clock += 1;
  const entry = { ...file, at: clock };

  useSettledState.setState((state) => ({
    landed: state.landed.filter((it) => it.nodeId !== file.nodeId),
    removed: [...state.removed.filter((it) => it.nodeId !== file.nodeId), entry],
  }));
};

/**
 * Call as a read of `parentId`'s files starts. Call what it returns once the answer is in the cache:
 * only then may what happened before the read started be forgotten, because only then does the list
 * on screen show it. A read that failed or was thrown away just never calls it.
 */
export const beginParentRead = (parentId: number): (() => void) => {
  const started = clock;
  const waits = (it: { readonly parentId: number; readonly at: number }) =>
    it.parentId !== parentId || it.at > started;

  return () => {
    const { landed, removed } = useSettledState.getState();

    if (landed.every(waits) && removed.every(waits)) return;
    useSettledState.setState({ landed: landed.filter(waits), removed: removed.filter(waits) });
  };
};

/** Another server, or nothing of this one kept: none of it means anything any more. */
export const forgetSettled = (): void => {
  useSettledState.setState(EMPTY);
};
