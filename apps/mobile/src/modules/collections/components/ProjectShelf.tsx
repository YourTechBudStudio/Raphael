import { ScrollView, useWindowDimensions } from 'react-native';

import { gutter } from '../../../ui';
import type { HierarchyNode } from '../hierarchy';
import { ProjectBadgeCard } from './ProjectBadgeCard';

const WIDTH = 104;
const GAP = 8;
const TIGHT_GAP = 4;
const EDGE = gutter - 4;
/** The least of a badge past the edge that still reads as one more. */
const PEEK = 0.3;

/** Badges at their usual width, drawn a little closer where that would hide that there are more. */
const layoutFor = (count: number, room: number): { width: number; gap: number } => {
  const fit = room / (WIDTH + GAP);
  const whole = Math.floor(fit);

  if (count <= whole || whole === 0 || fit - whole >= PEEK) return { width: WIDTH, gap: GAP };

  return { width: Math.max(96, room / (whole + PEEK) - TIGHT_GAP), gap: TIGHT_GAP };
};

/**
 * Projects side by side, scrolling to both edges of the screen so a cut-off badge says there are
 * more. One row however many there are, and each name has two lines of its own.
 */
export function ProjectShelf({ projects }: { projects: readonly HierarchyNode[] }) {
  const { width: screen } = useWindowDimensions();
  const { width, gap } = layoutFor(projects.length, screen - EDGE);

  return (
    <ScrollView
      contentContainerStyle={{ gap, paddingHorizontal: EDGE, paddingVertical: 4 }}
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -gutter }}
    >
      {projects.map((project) => (
        <ProjectBadgeCard key={project.id} project={project} width={width} />
      ))}
    </ScrollView>
  );
}
