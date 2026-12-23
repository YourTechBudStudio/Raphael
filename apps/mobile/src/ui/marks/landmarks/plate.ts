import type { ComponentType } from 'react';

import type { PlateProps } from '../../illustration';

/** One landmark, in a 100-unit square, split by where it sits relative to the clover's edge. */
export interface Landmark {
  /** Clipped to the clover, behind the subject. */
  readonly Scene: ComponentType<PlateProps>;
  /** Free to rise past the clover's edge. */
  readonly Subject: ComponentType<PlateProps>;
  /** Clipped to the clover, in front: it plants the subject in the scene. */
  readonly Foreground: ComponentType<PlateProps>;
}
