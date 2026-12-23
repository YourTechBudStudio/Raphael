import { useMemo } from 'react';

import type { ContainerRef } from '../../../infrastructure/api/contracts';
import { asClientFailure, isNotFound } from '../../../infrastructure/query/failure';
import { ActiveButton } from '../../../ui';
import { lifecycleView, UNAVAILABLE_WHILE_ARCHIVED_HINT } from '../../lifecycle';
import { openEditor } from '../../navigation';
import {
  CONTAINER_NOTES_COPY,
  NoteSection,
  SessionMediaSection,
  useNotePages,
  useSessionMedia,
} from '../../resources';
import { useProjectActive } from '../client/active';
import { useContainer, useHierarchy } from '../client/queries';
import { useLocation } from '../client/use-location';
import { ActiveVerdict } from './ActiveVerdict';
import { ContainerFailed, ContainerMissing, ContainerPage } from './ContainerPage';
import { EmptyContainer } from './EmptyContainer';

/** Stands in when there is no client failure to inspect, so the not-found check stays total. */
const NO_FAILURE = { kind: 'network', effect: 'read', delivery: 'not_sent', message: '' } as const;

export interface ProjectScreenProps {
  /** Null when the route parameter did not name a container. */
  projectId: number | null;
}

/**
 * A project: whether it is active, and every note filed in it.
 *
 * The notes are the server's, in its default order, paged as the scroll reaches the end. Media
 * recorded in this session has no server operation at all and keeps its own heading below them.
 *
 * Archived, Active stays where it is, drawn unavailable with its saved value, because archiving does
 * not clear it. The notes are then read with archived ones included, since every note in an archived
 * project is archived with it.
 */
export function ProjectScreen({ projectId }: ProjectScreenProps) {
  const target = useMemo<ContainerRef | null>(
    () => (projectId === null ? null : { type: 'project', id: projectId }),
    [projectId],
  );

  const active = useProjectActive();
  const project = useContainer(target);
  const tree = useHierarchy();
  const entity = project.data?.entity;
  const notes = useNotePages(target, { includeArchived: entity?.archived === true });
  const media = useSessionMedia();

  const wrongType = entity !== undefined && entity.type !== 'project';
  // A server that looked and found nothing is a project that is gone. A server that could not be
  // asked is a read to try again. Only the first may say "not here".
  const gone = project.isError && isNotFound(asClientFailure(project.error) ?? NO_FAILURE);
  const missing = target === null || wrongType || gone;
  const location = useLocation(missing ? null : target, tree);

  if (missing) {
    return (
      <ContainerMissing
        description={
          wrongType
            ? 'That link points at an area, not a project.'
            : gone
              ? 'Your server has no project with that id. It may have been removed since this link was made.'
              : 'It may have been removed, or the link is out of date.'
        }
        kind="project"
        title={wrongType ? 'That is not a project.' : 'We could not find that project.'}
      />
    );
  }

  if (project.isError) {
    return (
      <ContainerFailed
        onRetry={() => {
          void project.refetch();
        }}
        retrying={project.isFetching}
        title="This project did not load."
      />
    );
  }

  const view = entity === undefined ? null : lifecycleView(entity.id, entity.archiveCauses);
  // Disabled spans the write and the re-read that follows it. While it holds, the ring is the whole
  // message and no sentence is drawn beside it.
  const activeBusy = entity !== undefined && active.isDisabled(entity.id);
  // The write is guarded by the revision this screen actually read, and reports the state it read,
  // so a change made elsewhere since then is refused rather than silently overwritten.
  const activeTarget =
    entity === undefined
      ? null
      : { id: entity.id, revision: entity.revision, active: entity.active };
  const sessionMedia = (media.data ?? []).filter(
    (resource) => resource.parent.type === 'project' && resource.parent.id === projectId,
  );
  const holdsSomething = notes.view.items.length > 0 || sessionMedia.length > 0;
  // Only a project that is known to be empty and can still be filled. An archived one stays quiet.
  const isEmpty = view?.standing === 'active' && notes.view.isEmpty && !holdsSomething;

  return (
    <ContainerPage
      contents={isEmpty ? 'empty' : 'holds'}
      entity={entity}
      location={location}
      onEndReached={notes.loadMore}
      // Everything this screen shows, reloaded together; the notes from their first page.
      onRefresh={() => {
        tree.refetch();
        void project.refetch();
        notes.refresh();
        void media.refetch();
      }}
      refreshing={tree.isFetching || project.isFetching || notes.isRefreshing}
      control={
        entity === undefined || activeTarget === null ? undefined : (
          <ActiveButton
            active={active.isActive(activeTarget)}
            busy={activeBusy}
            label={entity.title}
            onToggle={() => {
              active.toggle(activeTarget);
            }}
            unavailable={view?.standing === 'active' ? undefined : UNAVAILABLE_WHILE_ARCHIVED_HINT}
          />
        )
      }
      target={target}
      view={view}
    >
      <ActiveVerdict failure={activeBusy ? null : active.failure} message={active.failureMessage} />
      {/* They wait for the Get, which says whether the project is archived and so which read to show. */}
      {entity === undefined ? null : isEmpty ? (
        <EmptyContainer kind="project" />
      ) : (
        <NoteSection
          copy={CONTAINER_NOTES_COPY}
          onOpen={openEditor}
          testID="project-notes"
          view={notes.view}
        />
      )}
      <SessionMediaSection items={sessionMedia} testID="project-session-media" />
    </ContainerPage>
  );
}
