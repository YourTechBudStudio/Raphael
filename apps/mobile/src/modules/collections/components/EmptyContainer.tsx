import type { ContainerType } from '../../../infrastructure/api/contracts';
import { EmptyMessage } from '../../../ui';

/** What to do next, naming the controls on the screen. */
const NEXT_STEP: Record<ContainerType, string> = {
  area: 'Add an area, a project or a note with the buttons below. It will go in here.',
  project: 'Tap Note below to write the first one. It will go in here.',
};

/**
 * Stands in for the sections of an area or project that holds nothing: one message saying what can be
 * done, in place of a heading over each thing that is missing.
 */
export function EmptyContainer({ kind }: { kind: ContainerType }) {
  return <EmptyMessage body={NEXT_STEP[kind]} testID="container-empty" title="Nothing here yet." />;
}
