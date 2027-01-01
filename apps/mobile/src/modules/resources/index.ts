/**
 * The resources capability's public interface.
 *
 * What it publishes is notes as this app reads them - the two paged feeds, the cards and sections
 * that draw them, and the cache invalidations a write needs - plus the session-only media that has no
 * server operation yet and is kept visibly apart from all of it.
 *
 * What it does not publish is how a request or a key is built. Those are private on purpose: a
 * caller holding a key could read a page into a different cache entry, invalidate half a traversal,
 * or ask for an ordering nothing else uses and get a feed that silently disagrees with Home's.
 *
 * **There is no single-entity read here.** Opening a note is editing it, and the editor reads it
 * itself. Cards open by id; what they open is `/edit/[id]`.
 */

export {
  deriveResourceFeed,
  type FeedItem,
  type ResourceFeedView,
  type ResourceQueryObservation,
} from './client/feed-state';
export { invalidateResources, knownItemsIn, invalidateSessionMedia } from './client/cache';
export { useResourceFeed, useResourcePages, type ResourceFeed } from './client/pages';
export type { ResourceItem } from './client/requests';
export { useSelection, type Selection } from './client/selection';
export type { NoteEntity } from './client/entity';
export { useKnownTags } from './client/known-tags';
export { useSessionMedia } from './client/media';
// The summary projection is published by `summary.ts` as well, so a capability that only maps a
// server summary can take it without depending on the components this file also publishes.
// Re-exported here rather than declared twice: one definition, two doors.
export { toNoteSummaryItem, type FileSummaryItem, type NoteSummaryItem } from './summary';
/** A note's landscape, for its card and for the screen it is written on. */
export { NoteArt } from './components/note-art/NoteArt';
export { NoteCard, type NoteCardProps } from './components/NoteCard';
export { NoteCardShell, type NoteCardShellProps } from './components/NoteCardShell';
export { FileCard, type FileCardProps, type FileCardState } from './components/FileCard';
/** Whether two columns become one, for any page that lays out these cards itself. */
export { shouldCollapseColumns } from './components/layout';
export {
  ResourceGrid,
  type GridSelection,
  type ResourceGridProps,
} from './components/ResourceGrid';
export { ResourceSection, type ResourceSectionProps } from './components/ResourceSection';
export { SelectionBar, type SelectionBarProps } from './components/SelectionBar';
export { SELECT_ACTION } from './components/selection-copy';
export { CONTAINER_COPY, HOME_COPY, type SectionCopy } from './components/files-copy';
export { SessionMediaSection } from './components/SessionMediaSection';
export { MediaGrid, type MediaGridItem } from './components/MediaGrid';
export { isSelectable, type ResourceCell } from './cells';
