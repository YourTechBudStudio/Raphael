/**
 * The two sentences that differ between Home's Notes and files section and a container's.
 *
 * Copy rather than a component, so the section itself has no branch on which screen it is drawn on.
 * Both variants are flat lines under the heading: a section with nothing to show is not content, and
 * a card saying so would claim otherwise.
 */
export interface SectionCopy {
  /** Read successfully, and there is nothing here. */
  readonly empty: string;
  /** The list could not be read. Also shown beside cards from an earlier reading. */
  readonly failed: string;
}

export const HOME_COPY: SectionCopy = {
  empty: 'No notes or files yet. Tap Create to add one. It can find its place later.',
  failed: 'Unable to load notes and files. Pull down to try again.',
};

/** An area or a project: what is filed in it, and nothing from underneath it. */
export const CONTAINER_COPY: SectionCopy = {
  empty: 'No notes or files yet.',
  failed: 'Unable to load notes and files.',
};
