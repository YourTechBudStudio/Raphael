import type { ContainerType } from '../../../infrastructure/api/contracts';
import { EmptyMessage } from '../../../ui';

/** What to do next, naming the controls on the screen. */
const NEXT_STEP: Record<ContainerType, string> = {
  area: 'Tap Create to add a note, files, an area or a project. It will go in here.',
  project: 'Tap Create to write a note or add files. They will go in here.',
};

/**
 * Stands in for the sections of an area or project that holds nothing: one message saying what can be
 * done, in place of a heading over each thing that is missing.
 */
export function EmptyContainer({ kind }: { kind: ContainerType }) {
  return <EmptyMessage body={NEXT_STEP[kind]} testID="container-empty" title="Nothing here yet." />;
}
