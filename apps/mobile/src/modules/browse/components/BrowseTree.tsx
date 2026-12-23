import { Text } from 'react-native';

import type { ContainerRef } from '../../../infrastructure/api/contracts';
import type { HierarchyNode } from '../../collections';
import { TreeRows, type TreeRowState } from './TreeRows';

export interface BrowseTreeProps {
  nodes: readonly HierarchyNode[];
  /** The node Browse was opened from, highlighted as current. Null when opened from Home. */
  current: ContainerRef | null;
  expandedIds: ReadonlySet<number>;
  /** True while filtering: every branch is open so matches are visible without tapping. */
  forceExpanded: boolean;
  onToggle: (id: number) => void;
  onSelect: (node: HierarchyNode) => void;
}

/**
 * The tree on the Browse screen: one you walk.
 *
 * A wrapper over the shared renderer rather than a tree of its own. What Browse adds is the current
 * highlight; the grammar underneath is the same one the note
 * destination picker draws, and keeping it one implementation is what stops the two drifting.
 */
export function BrowseTree({
  nodes,
  current,
  expandedIds,
  forceExpanded,
  onToggle,
  onSelect,
}: BrowseTreeProps) {
  const stateFor = (node: HierarchyNode): TreeRowState => {
    const isCurrent = current !== null && current.type === node.type && current.id === node.id;

    return {
      selected: isCurrent,
      label: isCurrent ? `${node.title}, current` : node.title,
      hint: isCurrent ? 'Closes Browse' : `Opens ${node.title}`,
      trailing: isCurrent ? (
        <Text className="font-body-medium text-[14px] text-primary">Current</Text>
      ) : undefined,
    };
  };

  return (
    <TreeRows
      expandedIds={expandedIds}
      forceExpanded={forceExpanded}
      nodes={nodes}
      onSelect={onSelect}
      onToggle={onToggle}
      stateFor={stateFor}
    />
  );
}
