import { apricot, orchid, periwinkle, rose, violet, type Tones } from '../illustration';

/**
 * Which ink belongs to what. An area, project or note has one color, taken from its id, and wears it
 * everywhere it is drawn: its mark in a list, its badge on a shelf, and the scene on its own page.
 */
const pick = (inks: readonly [Tones, ...Tones[]], index: number): Tones =>
  inks[Math.abs(Math.trunc(index)) % inks.length] ?? inks[0];

/** Ordered so areas made one after another never look alike. */
const AREA_INKS = [rose, periwinkle, orchid, apricot, violet] as const;

export const areaInk = (id: number): Tones => pick(AREA_INKS, id);

/** Per landmark, in the order of `LANDMARKS`: the inks that landmark looks right in. */
const PROJECT_INKS = [
  [rose, apricot],
  [periwinkle, orchid],
  [apricot, violet],
  [violet, periwinkle],
  [orchid, violet],
  [periwinkle, rose],
  [rose, periwinkle],
  [violet, apricot],
] as const;

/** Per note scene, in the order of the note card's plates. */
const NOTE_INKS = [
  [periwinkle, violet],
  [apricot, rose],
  [violet, periwinkle],
  [rose, orchid],
  [periwinkle, apricot],
  [violet, periwinkle],
  [apricot, periwinkle],
  [orchid, violet],
  [periwinkle, rose],
] as const;

/** A drawing changes ink each time its set comes round, so repeats are further apart. */
const paired = (sets: readonly (readonly [Tones, Tones])[], id: number): Tones => {
  const index = Math.abs(Math.trunc(id));
  const set = sets[index % sets.length] ?? [violet, periwinkle];

  return pick(set, Math.floor(index / sets.length));
};

export const projectInk = (id: number): Tones => paired(PROJECT_INKS, id);
export const noteInk = (id: number): Tones => paired(NOTE_INKS, id);

const FILE_INKS = [
  [orchid, violet],
  [periwinkle, orchid],
  [rose, violet],
  [apricot, periwinkle],
  [violet, rose],
] as const;

export const fileInk = (id: number): Tones => paired(FILE_INKS, id);
