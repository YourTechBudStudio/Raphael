import type { ContainerRef } from '../../../infrastructure/api/contracts';
import { pathSegments } from './hierarchy';
import { ancestorsOf, useContainerPath, type HierarchyQuery } from './queries';

export interface ContainerLocation {
  /** Titles from the top down, ending at the parent. Empty when nobody could say. */
  readonly path: readonly string[];
  /** The parent itself, while the hierarchy can name it. */
  readonly parent: { readonly kind: 'area' | 'project' | 'inbox'; readonly id: number } | undefined;
}

/**
 * Where a container sits, ending at its parent: the title under the bar already says the container.
 *
 * Titles come from the hierarchy, but only while it is a current reading: one that has not arrived,
 * failed, or is out of date would give last week's answer. The server is asked instead, and only
 * then, for the canonical address - slugs, which are less friendly and entirely true. An area at the
 * top level sits in nothing, and a location nobody could name is as empty.
 */
export const useLocation = (
  target: ContainerRef | null,
  tree: HierarchyQuery,
): ContainerLocation => {
  const ancestors = ancestorsOf(tree.hierarchy, target?.id ?? null);
  const named = ancestors.length > 0 && !tree.isStale;
  const canonical = useContainerPath(named || target === null ? null : target.id);
  const parent = named ? ancestors.at(-2) : undefined;
  const above = named
    ? ancestors.slice(0, -1).map((step) => step.title)
    : canonical.data === undefined
      ? undefined
      : pathSegments(canonical.data).slice(0, -1);

  return {
    path: above ?? [],
    parent:
      parent === undefined ? undefined : { kind: parent.systemRole ?? parent.type, id: parent.id },
  };
};
