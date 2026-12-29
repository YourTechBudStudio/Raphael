/** The few types a file is told apart by before its name is read. */

export type FileType = 'photo' | 'pdf' | 'slides' | 'other';

export const FILE_TYPE_WORD: Record<FileType, string> = {
  photo: 'Photo',
  pdf: 'PDF',
  slides: 'Slides',
  other: 'File',
};

const SLIDES = new Set([
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.presentation',
  'application/vnd.apple.keynote',
  'application/x-iwork-keynote-sffkey',
]);

export const fileTypeOf = (mediaType: string): FileType => {
  const base = (mediaType.split(';')[0] ?? '').trim().toLowerCase();

  if (base.startsWith('image/')) return 'photo';
  if (base === 'application/pdf') return 'pdf';

  return SLIDES.has(base) ? 'slides' : 'other';
};
