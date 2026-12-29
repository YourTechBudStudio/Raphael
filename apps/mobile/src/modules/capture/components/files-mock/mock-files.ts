/** Temporary: files mock for story #24. Invented files. */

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
export const [LIGHT, SPACES, BOARD, MOOD] = PHOTOS as [Seed, Seed, Seed, Seed];

let nextId = 0;
export const makeFile = (seed: Seed, state: FileState): MockFile => {
  nextId += 1;

  return { ...seed, id: String(nextId), state };
};

export type Source = 'camera' | 'photos' | 'files';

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
