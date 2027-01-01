import { useEffect, useMemo } from 'react';
import { Text, View } from 'react-native';

import type { ContainerRef } from '../../../infrastructure/api/contracts';
import { asClientFailure, isNotFound } from '../../../infrastructure/query/failure';
import { Chip, SectionError, SectionHeading, WaitingLine } from '../../../ui';
import { lifecycleView } from '../../lifecycle';
import { openArea, replaceWithInbox } from '../../navigation';
import {
  SessionMediaSection,
  useSessionMedia,
  CONTAINER_COPY,
  ResourceSection,
} from '../../resources';
import { inboxOf } from '../client/hierarchy';
import {
  childrenOf,
  useContainer,
  useContainerChildren,
  useHierarchy,
  type ContainerChildren,
} from '../client/queries';
import { useContainerResources, usePull } from '../client/resource-page';
import { useLocation } from '../client/use-location';
import { ContainerFailed, ContainerMissing, ContainerPage } from './ContainerPage';
import { EmptyContainer } from './EmptyContainer';
import { HierarchyError, HierarchyStale } from './HierarchyError';
import { ProjectShelf } from './ProjectShelf';

/** Stands in when there is no client failure to inspect, so the not-found check stays total. */
const NO_FAILURE = { kind: 'network', effect: 'read', delivery: 'not_sent', message: '' } as const;

export interface AreaScreenProps {
  /** Null when the route parameter did not name a container. */
  areaId: number | null;
}

/**
 * The Area screen: where it sits, what it holds, and what it is called.
 *
 * Two reads, and deliberately not three. Get supplies the area itself, because only Get carries a
 * body. What the area holds comes from the one shared hierarchy every screen reads, rather than a
 * List of its own: two reads of the same fact can disagree, and someone with the tree and this
 * screen both in front of them would see the disagreement.
 *
 * Notes and files are the server's: the ones filed directly in this area, newest first, paged as the
 * scroll reaches the end, led by files still on their way here. Not everything underneath it - a project's notes belong to the project.
 * Media recorded in this session has no server operation and sits under its own heading, so one
 * word never covers two different promises.
 *
 * An archived area is the exception to reading children from the hierarchy: the hierarchy never
 * contains one, so it reads its own children, complete or not at all, with archived ones included.
 * Its notes are read the same way. `ContainerPage` owns what the rest of the page does in that state.
 */
export function AreaScreen({ areaId }: AreaScreenProps) {
  const target = useMemo<ContainerRef | null>(
    () => (areaId === null ? null : { type: 'area', id: areaId }),
    [areaId],
  );

  const areaQuery = useContainer(target);
  const tree = useHierarchy();
  // Only once the area's own Get says it is archived. An active area's children are the hierarchy's,
  // and a second read of the same fact could disagree with it.
  const archivedRead = areaQuery.data?.entity.archived === true;
  const childrenQuery = useContainerChildren(archivedRead ? areaId : null);
  const notes = useContainerResources(target, archivedRead);
  const media = useSessionMedia();

  const entity = areaQuery.data?.entity;
  const isInbox =
    entity?.systemRole === 'inbox' || (areaId !== null && inboxOf(tree.hierarchy)?.id === areaId);

  useEffect(() => {
    if (isInbox) replaceWithInbox();
  }, [isInbox]);

  if (isInbox) return null;

  // A route can name a real container of the wrong kind. Rendering a project as an area would
  // describe it with the wrong vocabulary and offer the wrong actions, so it is refused.
  const wrongType = entity !== undefined && entity.type !== 'area';
  // The server looking and finding nothing is not the same as not being able to ask. Only the
  // first is "this is gone"; the second is a read to try again, and offering the wrong one of the
  // two either loops someone forever or tells them their area was deleted because the wifi dropped.
  const gone = areaQuery.isError && isNotFound(asClientFailure(areaQuery.error) ?? NO_FAILURE);
  const missing = areaId === null || target === null || wrongType || gone;
  const location = useLocation(missing ? null : target, tree);
  // Everything this screen shows, reloaded together; the notes and files from their first page.
  const pull = usePull(
    tree.isFetching ||
      areaQuery.isFetching ||
      (archivedRead && childrenQuery.isFetching) ||
      notes.isFetching,
    () => {
      tree.refetch();
      void areaQuery.refetch();
      // Only when this screen asked for them: TanStack refetches a disabled query too, and an
      // active area must make no children request.
      if (archivedRead) childrenQuery.refetch();
      notes.refresh();
      void media.refetch();
    },
  );

  if (missing) {
    return (
      <ContainerMissing
        description={
          wrongType
            ? 'That link points at a project, not an area. Browse knows where everything is.'
            : gone
              ? 'Your server has no area with that id. It may have been removed since this link was made.'
              : 'The link may be old, or the area was removed. Browse still knows where everything is.'
        }
        kind="area"
        title={wrongType ? 'That is not an area.' : 'We could not find that area.'}
      />
    );
  }

  if (areaQuery.isError) {
    return (
      <ContainerFailed
        onRetry={() => {
          void areaQuery.refetch();
        }}
        retrying={areaQuery.isFetching}
        title="This area did not load."
      />
    );
  }

  const view = entity === undefined ? null : lifecycleView(entity.id, entity.archiveCauses);
  const children: ContainerChildren | undefined = archivedRead
    ? childrenQuery.children
    : childrenOf(tree.hierarchy, areaId);
  const subareas = children?.subareas ?? [];
  const projects = children?.projects ?? [];
  const sessionMedia = (media.data ?? []).filter(
    (resource) => resource.parent.type === 'area' && resource.parent.id === areaId,
  );
  const holdsSomething =
    subareas.length > 0 ||
    projects.length > 0 ||
    notes.section.cells.length > 0 ||
    sessionMedia.length > 0;
  // Only an area that is known to hold nothing and can still be filled: a hierarchy or a list that
  // has not answered is not an empty one.
  const isEmpty =
    view?.standing === 'active' && children !== undefined && notes.isEmpty && !holdsSomething;

  // Subareas and projects appear only when there are some: the create dock is always there, so
  // an empty section has nothing left to say. Drawn the same from either read.
  const sections = (
    <>
      {subareas.length > 0 ? (
        <View className="gap-3">
          <SectionHeading>Subareas</SectionHeading>
          <View className="flex-row flex-wrap gap-2">
            {subareas.map((subarea) => (
              <Chip
                accessibilityHint="Opens the area"
                key={subarea.id}
                label={subarea.title}
                mark={{ kind: 'area', id: subarea.id }}
                onPress={() => {
                  openArea(subarea.id);
                }}
                style={{ maxWidth: '100%' }}
              />
            ))}
          </View>
        </View>
      ) : null}

      {projects.length > 0 ? (
        <View className="gap-3">
          <SectionHeading>Projects</SectionHeading>
          <ProjectShelf projects={projects} />
        </View>
      ) : null}
    </>
  );

  return (
    <ContainerPage
      contents={isEmpty ? 'empty' : 'holds'}
      entity={entity}
      location={location}
      onEndReached={notes.loadMore}
      onRefresh={pull.onRefresh}
      refreshing={pull.refreshing}
      resources={notes}
      target={target}
      view={view}
    >
      {archivedRead ? (
        // The hierarchy never holds an archived area, so its own read answers here, drawn in the
        // same four states: a failed read is never shown as an empty area.
        childrenQuery.children === undefined ? (
          childrenQuery.isError ? (
            <View>
              <HierarchyError tree={childrenQuery} title="Unable to load what this area holds." />
            </View>
          ) : (
            <WaitingLine>Loading what this area holds…</WaitingLine>
          )
        ) : (
          <>
            <HierarchyStale tree={childrenQuery} />
            {sections}
          </>
        )
      ) : tree.isError && tree.hierarchy === undefined ? (
        <Text
          accessibilityLiveRegion="polite"
          className="font-body text-[16px] leading-[22px] text-ink-soft"
        >
          Unable to load what this area holds.
        </Text>
      ) : tree.hierarchy === undefined ? (
        // Until the hierarchy arrives, say so. Empty sections here would claim the area is bare.
        <WaitingLine>Loading what this area holds…</WaitingLine>
      ) : children === undefined ? (
        // The hierarchy loaded and this area is not in it, while Get answered for it. The two
        // reads disagree, which is a real possibility while someone is editing on the server.
        // Saying "loading" forever, or showing no subareas as though it had none, would both be
        // inventions; the honest move is to name the disagreement and offer a fresh read.
        <View>
          <SectionError
            onRetry={tree.refetch}
            retrying={tree.isFetching}
            title="This area was not in the hierarchy Raphael last read."
          />
        </View>
      ) : (
        <>
          <HierarchyStale tree={tree} />
          {sections}
        </>
      )}

      {/* Notes are here whatever the hierarchy is doing. They are their own read: a tree that will
            not load says nothing about what this area holds, and hiding the section behind it would
            turn one failure into two. They wait only for the Get, which says whether the area is
            archived and so which read to show: under the default an archived area's notes would
            flash as an empty section. */}
      {entity === undefined ? null : isEmpty ? (
        <EmptyContainer kind="area" />
      ) : (
        <ResourceSection {...notes.section} copy={CONTAINER_COPY} testID="area-resources" />
      )}

      <SessionMediaSection items={sessionMedia} testID="area-session-media" />
    </ContainerPage>
  );
}
