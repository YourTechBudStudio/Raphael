/** Temporary: files mock for story #24. An invented account: places, notes, and files between them. */

import { useEffect, useRef, useState } from 'react';

import type { HierarchyNode } from '../../../collections';
import type { NoteSummaryItem } from '../../../resources';
import {
  BOARD,
  LIGHT,
  makeFile,
  MOOD,
  PDF,
  SLIDES,
  SPACES,
  type FileState,
  type MockFile,
  type Seed,
} from './mock-files.ts';

const node = (
  id: number,
  type: 'area' | 'project',
  title: string,
  parentId: number | null,
  children: readonly HierarchyNode[] = [],
): HierarchyNode => ({
  id,
  type,
  title,
  parentId,
  children,
  slug: String(id),
  revision: 1,
  description: '',
  active: type === 'project',
});

export const PLACES: readonly HierarchyNode[] = [
  node(3, 'area', 'Home life', null, [
    node(7, 'project', 'Moving house', 3),
    node(12, 'project', 'Kitchen and bathroom', 3),
  ]),
  node(5, 'area', 'Studio', null, [node(9, 'project', 'Q1 launch', 5)]),
  node(6, 'area', 'Reading', null),
];

export const everyPlace = (nodes: readonly HierarchyNode[] = PLACES): readonly HierarchyNode[] =>
  nodes.flatMap((it) => [it, ...everyPlace(it.children)]);
export const placeById = (id: number | null): HierarchyNode | undefined =>
  everyPlace().find((it) => it.id === id);

export type HomeItem =
  | { readonly kind: 'note'; readonly note: NoteSummaryItem; readonly attachments: number }
  | { readonly kind: 'file'; readonly file: MockFile; readonly parentId: number };

/** Tells notes and files apart in one list. */
export const keyOf = (item: HomeItem): string =>
  item.kind === 'note' ? `note-${String(item.note.id)}` : `file-${item.file.id}`;
export const placeIdOf = (item: HomeItem): number | null =>
  item.kind === 'note' ? item.note.parentId : item.parentId;

const note = (
  id: number,
  parentId: number,
  title: string,
  excerpt: string,
  attachments = 0,
  tags: readonly string[] = [],
): HomeItem => ({
  kind: 'note',
  attachments,
  note: {
    id,
    parentId,
    title,
    excerpt,
    tags,
    description: '',
    slug: String(id),
    revision: 1,
    archived: false,
    attachmentCount: attachments,
  },
});
const file = (seed: Seed, parentId: number, state: FileState = 'saved'): HomeItem => ({
  kind: 'file',
  file: makeFile(seed, state),
  parentId,
});

/** A different picture under a name Moving house already has, as phones reuse theirs. */
const RETAKE: Seed = { ...LIGHT, photo: SPACES.photo, size: SPACES.size };

/** `problems` holds one upload that failed and one refused because its name was taken meanwhile. */
export type Contents = 'mixed' | 'uploading' | 'problems';

const itemsFor = (contents: Contents): readonly HomeItem[] => {
  const flat = note(
    24,
    7,
    'Flat on Marlowe Street',
    'Viewing went well. The light in the front room is better than the listing suggests.',
    3,
  );
  const movers = note(31, 7, 'Movers to call', 'Two quotes in. The second one includes boxes.');
  const launch = note(
    18,
    9,
    'Launch checklist',
    'Freeze copy on Thursday, then one full run-through.',
    0,
    ['launch'],
  );
  const book = note(
    42,
    6,
    'Notes on slow productivity',
    'Do fewer things. Work at a natural pace.',
    1,
  );

  switch (contents) {
    case 'mixed':
      return [
        flat,
        file(LIGHT, 7),
        file(PDF, 7),
        launch,
        file(SPACES, 12),
        movers,
        file(SLIDES, 9),
        book,
      ];
    case 'uploading':
      return [
        file(LIGHT, 7, 'uploading'),
        file(PDF, 7, 'uploading'),
        flat,
        file(SPACES, 12),
        launch,
        movers,
      ];
    case 'problems':
      return [
        file(RETAKE, 7, 'taken'),
        file(PDF, 7, 'failed'),
        flat,
        file(LIGHT, 7),
        launch,
        movers,
      ];
  }
};

/** What each source hands back in the mock. The camera gives one at a time, as a phone's does. */
const SHOTS: readonly Seed[] = [BOARD, SPACES, MOOD];
let shots = 0;
export const pickedFrom = (source: 'camera' | 'photos' | 'files'): readonly MockFile[] => {
  if (source === 'camera') {
    const shot = SHOTS[shots % SHOTS.length] ?? BOARD;
    shots += 1;

    return [makeFile({ ...shot, name: `photo-20261228-14${String(10 + shots)}02.jpg` }, 'local')];
  }

  return (source === 'photos' ? [RETAKE, BOARD, MOOD] : [PDF, SLIDES]).map((seed) =>
    makeFile(seed, 'local'),
  );
};

export interface MockHome {
  readonly items: readonly HomeItem[];
  readonly openingId: string | null;
  readonly message: string | null;
  readonly say: (message: string | null) => void;
  /** `replaced` are the ids of old files that go. A file already in the grid is swapped for its new self. */
  readonly add: (
    files: readonly MockFile[],
    parentId: number,
    replaced?: readonly string[],
  ) => void;
  readonly open: (file: MockFile) => void;
  readonly retry: (file: MockFile) => void;
  /** Notes and files alike, by `keyOf`. */
  readonly remove: (keys: ReadonlySet<string>) => void;
  readonly move: (keys: ReadonlySet<string>, placeId: number) => void;
}

const DOWNLOAD_MS = 1200;

export function useMockHome(contents: Contents): MockHome {
  const [items, setItems] = useState(() => itemsFor(contents));
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const opening = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const running = timers.current;

    return () => {
      for (const timer of running) clearTimeout(timer);
    };
  }, []);

  const later = (run: () => void, ms: number) => {
    const timer = setTimeout(run, ms);
    timers.current.add(timer);

    return timer;
  };
  const setState = (id: string, state: FileState) => {
    setItems((now) =>
      now.map((item) =>
        item.kind === 'file' && item.file.id === id
          ? { ...item, file: { ...item.file, state } }
          : item,
      ),
    );
  };
  // One after another, so a batch is seen to land a file at a time.
  const upload = (files: readonly MockFile[]) => {
    files.forEach((it, index) => {
      later(
        () => {
          setState(it.id, 'saved');
        },
        2600 + index * 1100,
      );
    });
  };

  return {
    items,
    openingId,
    message,
    say: setMessage,
    add: (files, parentId, replaced = []) => {
      const gone = new Set([...replaced, ...files.map((it) => it.id)]);

      setItems((now) => [
        ...files.map((it): HomeItem => ({
          kind: 'file',
          file: { ...it, state: 'uploading' },
          parentId,
        })),
        ...now.filter((item) => item.kind !== 'file' || !gone.has(item.file.id)),
      ]);
      upload(files);
    },
    retry: (it) => {
      setState(it.id, 'uploading');
      upload([it]);
    },
    remove: (keys) => {
      setItems((now) => now.filter((item) => !keys.has(keyOf(item))));
    },
    move: (keys, placeId) => {
      setItems((now) =>
        now.map((item) =>
          !keys.has(keyOf(item))
            ? item
            : item.kind === 'note'
              ? { ...item, note: { ...item.note, parentId: placeId } }
              : { ...item, parentId: placeId },
        ),
      );
    },
    open: (it) => {
      clearTimeout(opening.current);
      if (openingId === it.id) {
        setOpeningId(null);

        return;
      }
      setOpeningId(it.id);
      opening.current = later(() => {
        setOpeningId(null);
        setMessage(`Mock: ${it.name} opens in the phone’s viewer.`);
      }, DOWNLOAD_MS);
    },
  };
}
