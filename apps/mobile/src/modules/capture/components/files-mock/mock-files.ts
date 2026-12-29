/** Temporary: files mock for story #24. Invented files, and what the mock can do to them. */

import { useEffect, useRef, useState } from 'react';

const quietLight = require('../../../../../assets/images/mock/quiet-light.jpg') as number;
const quietSpaces = require('../../../../../assets/images/mock/quiet-spaces.jpg') as number;
const shapeReferences = require('../../../../../assets/images/mock/shape-references.jpg') as number;
const visualReferences =
  require('../../../../../assets/images/mock/visual-references.jpg') as number;

export type FileState =
  /** On the server. */
  | 'saved'
  /** In a new note, waiting on this phone for Save. */
  | 'local'
  | 'uploading'
  | 'failed'
  /** The phone's copy is gone, so there is nothing to retry with. */
  | 'missing'
  /** The server refused it: something took its name while it uploaded. */
  | 'taken';

export interface MockFile {
  readonly id: string;
  readonly name: string;
  readonly size: string;
  readonly type: 'image' | 'pdf' | 'slides' | 'other';
  readonly photo?: number | undefined;
  readonly state: FileState;
}

export type Seed = Omit<MockFile, 'id' | 'state'>;

const PHOTOS: readonly Seed[] = [
  { name: 'IMG_4821.jpg', size: '3.1 MB', type: 'image', photo: quietLight },
  { name: 'IMG_4822.jpg', size: '2.8 MB', type: 'image', photo: quietSpaces },
  { name: 'whiteboard.png', size: '1.4 MB', type: 'image', photo: shapeReferences },
  { name: 'moodboard.png', size: '4.6 MB', type: 'image', photo: visualReferences },
];
export const PDF: Seed = {
  name: 'Lease agreement 2027 - signed copy.pdf',
  size: '842 KB',
  type: 'pdf',
};
export const SLIDES: Seed = { name: 'Q1 kickoff.pptx', size: '12.6 MB', type: 'slides' };
/** A type the phone has no viewer for, so opening it offers another app. */
const PAGES: Seed = { name: 'floor-plan.pages', size: '320 KB', type: 'other' };
export const [LIGHT, SPACES, BOARD, MOOD] = PHOTOS as [Seed, Seed, Seed, Seed];

export type FileSet = 'none' | 'mixed' | 'uploading' | 'problems';

let nextId = 0;
export const makeFile = (seed: Seed, state: FileState): MockFile => {
  nextId += 1;

  return { ...seed, id: String(nextId), state };
};

const filesFor = (set: FileSet, fresh: boolean): readonly MockFile[] => {
  const rest: FileState = fresh ? 'local' : 'saved';

  switch (set) {
    case 'none':
      return [];
    case 'mixed':
      return [LIGHT, PDF, SLIDES, PAGES].map((seed) => makeFile(seed, rest));
    case 'uploading':
      return [makeFile(PDF, 'saved'), makeFile(LIGHT, 'uploading'), makeFile(SLIDES, 'uploading')];
    case 'problems':
      return [makeFile(SLIDES, 'failed'), makeFile(LIGHT, 'saved'), makeFile(BOARD, 'missing')];
  }
};

export type Source = 'camera' | 'photos' | 'files';

const PICKED: Record<Source, readonly Seed[]> = {
  camera: [{ ...SPACES, name: 'photo-20261228-141502.jpg' }],
  photos: [BOARD, MOOD],
  files: [{ name: 'Inspection report.pdf', size: '1.9 MB', type: 'pdf' }],
};

export const stateText = (file: MockFile): string => {
  switch (file.state) {
    case 'uploading':
      return 'Uploading…';
    case 'failed':
      return 'Couldn’t upload';
    case 'missing':
      return 'No longer on this phone';
    case 'taken':
      return 'Name taken';
    case 'saved':
    case 'local':
      return file.size;
  }
};

export const isProblem = (file: MockFile): boolean =>
  file.state === 'failed' || file.state === 'missing' || file.state === 'taken';

export interface Notice {
  readonly key: number;
  readonly message: string;
  readonly action?: { readonly label: string; readonly onPress: () => void } | undefined;
  readonly holdMs: number;
}

const UPLOAD_MS = 2600;
const DOWNLOAD_MS = 1200;

export interface MockFiles {
  readonly files: readonly MockFile[];
  readonly openingId: string | null;
  readonly notice: Notice | null;
  readonly add: (source: Source) => void;
  readonly open: (file: MockFile) => void;
  readonly remove: (file: MockFile) => void;
  readonly retry: (file: MockFile) => void;
  readonly dismiss: () => void;
}

export function useMockFiles(set: FileSet, fresh: boolean): MockFiles {
  const [files, setFiles] = useState(() => filesFor(set, fresh));
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const opening = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeKey = useRef(0);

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
  const say = (message: string, holdMs: number, action?: Notice['action']) => {
    noticeKey.current += 1;
    setNotice({ key: noticeKey.current, message, holdMs, action });
  };
  const setState = (ids: readonly string[], state: FileState) => {
    setFiles((now) => now.map((file) => (ids.includes(file.id) ? { ...file, state } : file)));
  };
  const upload = (ids: readonly string[]) => {
    setState(ids, 'uploading');
    later(() => {
      setState(ids, 'saved');
    }, UPLOAD_MS);
  };

  return {
    files,
    openingId,
    notice,
    dismiss: () => {
      setNotice(null);
    },
    add: (source) => {
      const added = PICKED[source].map((seed) => makeFile(seed, fresh ? 'local' : 'uploading'));

      setFiles((now) => [...now, ...added]);
      if (!fresh) upload(added.map((file) => file.id));
    },
    retry: (file) => {
      upload([file.id]);
    },
    open: (file) => {
      if (opening.current !== null) clearTimeout(opening.current);
      opening.current = null;
      if (openingId === file.id) {
        setOpeningId(null);

        return;
      }

      const present = () => {
        setOpeningId(null);
        if (file.type === 'other') {
          say('This file can’t be previewed here.', 6000, {
            label: 'Open in…',
            onPress: () => {
              say('Mock: the share sheet opens here.', 2000);
            },
          });
        } else {
          say(`Mock: ${file.name} opens in the phone’s viewer.`, 2000);
        }
      };

      if (file.state !== 'saved') {
        present();

        return;
      }
      setOpeningId(file.id);
      opening.current = later(present, DOWNLOAD_MS);
    },
    remove: (file) => {
      setFiles((now) => now.filter((candidate) => candidate.id !== file.id));
      say('File removed', 2000);
    },
  };
}
