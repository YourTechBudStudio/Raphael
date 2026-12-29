/** Temporary: files mock for story #24. Whose name is taken, by what, and what to do about it. */

import { BOARD, makeFile, MOOD, type MockFile } from './mock-files.ts';
import type { HomeItem } from './mock-home.ts';

export type Choice = 'both' | 'replace' | 'skip';

export type Holder =
  | { readonly kind: 'file'; readonly file: MockFile; readonly archived: boolean }
  /** Notes and files share one set of names, and a file cannot take a note's place. */
  | { readonly kind: 'note' };

export interface Clash {
  readonly file: MockFile;
  readonly holder: Holder;
}

/** Holders the grid does not show: an archived file in Moving house, a note in Q1 launch. */
const UNSEEN: readonly { parentId: number; name: string; holder: Holder }[] = [
  {
    parentId: 7,
    name: MOOD.name,
    holder: {
      kind: 'file',
      archived: true,
      file: makeFile({ ...MOOD, photo: BOARD.photo, size: '3.9 MB' }, 'saved'),
    },
  },
  { parentId: 9, name: BOARD.name, holder: { kind: 'note' } },
];

/** Files that hold their name. One the server refused does not hold the name it was refused. */
const holding = (items: readonly HomeItem[], placeId: number): readonly MockFile[] =>
  items.flatMap((item) =>
    item.kind === 'file' && item.parentId === placeId && item.file.state !== 'taken'
      ? [item.file]
      : [],
  );

export const takenIn = (items: readonly HomeItem[], placeId: number): ReadonlySet<string> =>
  new Set([
    ...holding(items, placeId).map((file) => file.name),
    ...UNSEEN.filter((it) => it.parentId === placeId).map((it) => it.name),
  ]);

export const clashesIn = (
  files: readonly MockFile[],
  items: readonly HomeItem[],
  placeId: number,
): readonly Clash[] => {
  const held = holding(items, placeId);

  return files.flatMap((file) => {
    const seen = held.find((it) => it.name === file.name);
    const holder: Holder | undefined =
      seen === undefined
        ? UNSEEN.find((it) => it.parentId === placeId && it.name === file.name)?.holder
        : { kind: 'file', file: seen, archived: false };

    return holder === undefined ? [] : [{ file, holder }];
  });
};

/** `report.pdf` becomes `report-2.pdf`, or the next number that is free. */
const freeName = (name: string, taken: ReadonlySet<string>): string => {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const [stem, end] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  let number = 2;

  while (taken.has(`${stem}-${String(number)}${end}`)) number += 1;

  return `${stem}-${String(number)}${end}`;
};

/** Each file under a name nothing else has, including the others in the same batch. */
export const named = (
  files: readonly MockFile[],
  taken: ReadonlySet<string>,
): readonly MockFile[] => {
  const used = new Set(taken);

  return files.map((file) => {
    const name = freeName(file.name, used);
    used.add(name);

    return { ...file, name };
  });
};
