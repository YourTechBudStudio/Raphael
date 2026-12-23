import { crystalSpires } from './crystal-spires';
import { floatingIsle } from './floating-isle';
import { greatTree } from './great-tree';
import { moonrise } from './moonrise';
import type { Landmark } from './plate';
import { ringGate } from './ring-gate';
import { riverValley } from './river-valley';
import { summit } from './summit';
import { thunderhead } from './thunderhead';

export interface ProjectLandmark extends Landmark {
  readonly night?: boolean | undefined;
}

/** Places rather than objects: a badge is assigned, so it must not suggest what a project is about. */
export const LANDMARKS: readonly [ProjectLandmark, ...ProjectLandmark[]] = [
  greatTree,
  floatingIsle,
  riverValley,
  { ...moonrise, night: true },
  { ...crystalSpires, night: true },
  thunderhead,
  { ...ringGate, night: true },
  summit,
];
