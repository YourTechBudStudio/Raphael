import { ChevronRight, CloudOff } from 'lucide-react-native';
import { Text, View } from 'react-native';

import { Chip, Screen, SectionHeading, Snackbar } from '../../../ui';
import {
  activeProjects,
  containerLookup,
  HierarchyStale,
  ProjectShelf,
  useHierarchy,
  useHomeResources,
  usePull,
} from '../../collections';
import { RejectionNotice } from '../../connection';
import { InboxChip, useInboxCount } from '../../inbox';
import {
  openBrowse,
  openInbox,
  openSearch,
  openSettings,
  openUnfinished,
  HomeTopBar,
} from '../../navigation';
import {
  HOME_COPY,
  ResourceSection,
  SelectionBar,
  SessionMediaSection,
  useSessionMedia,
} from '../../resources';
import { useUnfinished, useUnfinishedFiles } from '../../unsent';
import { EmptyHome } from './EmptyHome';
import { FirstSprout } from './FirstSprout';
import { ActiveSkeleton } from './Skeletons';

/**
 * Home orients first: deliberately active projects in a horizontal shelf when any exist, then every
 * note and file on the server in a 2-column illustrated board. When both are empty and the hierarchy reading
 * is current, Home drops both section headings and renders one centered empty canvas.
 *
 * What is local is counted first, in a warm pill that is only there when there is something to count.
 */
export function HomeScreen() {
  const tree = useHierarchy();
  const inbox = useInboxCount();
  const feed = useHomeResources();
  const media = useSessionMedia();
  const hierarchy = tree.hierarchy;
  const projects = hierarchy === undefined ? undefined : activeProjects(hierarchy);
  const projectsFailed = tree.isError && hierarchy === undefined;
  const sessionMedia = media.data ?? [];
  // A draft counts once, whatever is attached to it: its own files are not listed apart from it.
  const unfinished = useUnfinished().length + useUnfinishedFiles().length;
  const isCompletelyEmpty =
    !projectsFailed &&
    !tree.isStale &&
    projects !== undefined &&
    projects.length === 0 &&
    feed.isEmpty &&
    sessionMedia.length === 0;
  // Pull down reloads everything Home shows: the hierarchy the project shelf is named and selected
  // from, and the notes and files from their first page, not by re-reading every page that happens to
  // be held. It is not a way to confirm a save; Retry is.
  const pull = usePull(feed.isFetching || tree.isFetching || inbox.isFetching, () => {
    tree.refetch();
    inbox.refresh();
    feed.refresh();
    void media.refetch();
  });
  const showActiveProjectsSection = projectsFailed || projects === undefined || projects.length > 0;

  return (
    <View className="flex-1">
      <Screen
        backdrop={isCompletelyEmpty ? <FirstSprout /> : undefined}
        contentContainerStyle={isCompletelyEmpty ? { flexGrow: 1 } : undefined}
        extraBottomPadding={isCompletelyEmpty ? -32 : 0}
        onEndReached={feed.loadMore}
        {...pull}
        header={
          feed.selection !== null ? (
            <SelectionBar {...feed.selection} />
          ) : (
            <HomeTopBar
              onBrowse={openBrowse}
              onSearch={() => {
                openSearch(null);
              }}
              onSettings={openSettings}
            />
          )
        }
      >
        <View className={isCompletelyEmpty ? 'flex-1' : 'gap-7'}>
          <RejectionNotice />
          <HierarchyStale tree={tree} />
          {unfinished === 0 && inbox.count === 0 ? null : (
            <View className="flex-row flex-wrap gap-2">
              {unfinished === 0 ? null : (
                <Chip
                  accessibilityHint="Opens everything not yet on your server"
                  icon={CloudOff}
                  label={`${String(unfinished)} unfinished`}
                  onPress={openUnfinished}
                  testID="home-unfinished-chip"
                  trailingIcon={ChevronRight}
                  variant="warm"
                />
              )}
              {inbox.count === 0 ? null : (
                <InboxChip count={inbox.count} hasMore={inbox.hasMore} onPress={openInbox} />
              )}
            </View>
          )}
          {isCompletelyEmpty ? (
            <EmptyHome />
          ) : (
            <>
              {showActiveProjectsSection ? (
                <View className="gap-3">
                  <SectionHeading>Active projects</SectionHeading>
                  {projectsFailed ? (
                    <Text
                      accessibilityLiveRegion="polite"
                      className="font-body text-[15px] leading-[22px] text-ink-soft"
                    >
                      Unable to load active projects.
                    </Text>
                  ) : projects === undefined ? (
                    <ActiveSkeleton />
                  ) : (
                    <ProjectShelf projects={projects} />
                  )}
                </View>
              ) : null}

              <ResourceSection
                {...feed.section}
                copy={HOME_COPY}
                locationFor={containerLookup(tree)}
                testID="home-resources"
              />

              <SessionMediaSection items={sessionMedia} testID="home-session-media" />
            </>
          )}
        </View>
      </Screen>

      <Snackbar {...feed.notice} />
    </View>
  );
}
