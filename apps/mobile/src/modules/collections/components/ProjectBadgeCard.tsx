import { Text } from 'react-native';

import { NodeMark, PressableFeedback } from '../../../ui';
import { openProject } from '../../navigation';
import type { HierarchyNode } from '../hierarchy';

export interface ProjectBadgeCardProps {
  project: HierarchyNode;
  width: number;
}

const BADGE_SIZE = 96;

/**
 * A project on a shelf: an illustrated badge chosen by `project.id`, with its title centered
 * underneath. Home and an area draw it the same, so a project looks like itself in both.
 */
export function ProjectBadgeCard({ project, width }: ProjectBadgeCardProps) {
  return (
    <PressableFeedback
      accessibilityHint="Opens project"
      accessibilityLabel={project.title}
      className="items-center gap-2 rounded-[20px] py-1"
      onPress={() => {
        openProject(project.id);
      }}
      style={{ width }}
      treatment="icon"
    >
      <NodeMark id={project.id} kind="project" size={BADGE_SIZE} />
      <Text
        className="text-center font-body-semibold text-[14px] leading-[18px] text-ink"
        numberOfLines={2}
      >
        {project.title}
      </Text>
    </PressableFeedback>
  );
}
