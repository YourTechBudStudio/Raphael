import type { Tones } from './tones';

export interface PlateProps {
  tones: Tones;
  /** Unique per drawing. Gradient ids are document-wide on web, so each copy needs its own. */
  id: string;
}
