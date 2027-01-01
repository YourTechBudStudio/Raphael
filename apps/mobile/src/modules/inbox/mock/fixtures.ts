import type { HierarchyNode } from '../../collections';
import type { NoteSummaryItem } from '../../resources';

/** Invented. */
const node = (
  id: number,
  type: HierarchyNode['type'],
  title: string,
  children: readonly HierarchyNode[] = [],
): HierarchyNode => ({
  id,
  type,
  parentId: null,
  slug: String(id),
  revision: 1,
  title,
  description: '',
  active: false,
  children,
});

export const INBOX_ID = 900;
export const PROJECTS = [
  node(13, 'project', 'Plan the Lisbon trip'),
  node(21, 'project', 'Repaint the kitchen'),
  node(24, 'project', 'Raphael launch'),
];
/** Inbox first, then the person's own areas. */
export const ROOTS = [
  {
    ...node(INBOX_ID, 'area', 'Inbox', [node(13, 'project', 'Plan the Lisbon trip')]),
    systemRole: 'inbox' as const,
  },
  node(2, 'area', 'Health'),
  node(3, 'area', 'Home', [node(21, 'project', 'Repaint the kitchen')]),
  node(4, 'area', 'Money'),
  node(6, 'area', 'Work', [node(24, 'project', 'Raphael launch')]),
];

const note = (id: number, title: string, excerpt: string): NoteSummaryItem => ({
  id,
  title,
  excerpt,
  description: '',
  tags: [],
  slug: String(id),
  revision: 1,
  parentId: INBOX_ID,
  archived: false,
  attachmentCount: 0,
});
export const NOTES = [
  note(11, 'Ideas for the garden wall', 'Dry stone, or brick with lime mortar.'),
  note(14, 'Questions for the accountant', 'Does the shed count as an office?'),
];
