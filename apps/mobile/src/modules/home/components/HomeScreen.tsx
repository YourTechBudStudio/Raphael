import { ChevronRight, CloudOff } from 'lucide-react-native';
import { Text, View } from 'react-native';

import { Chip, Screen, SectionHeading, Snackbar } from '../../../ui';
import {
  activeProjects,
  containerLookup,
  HierarchyStale,
  ProjectShelf,
  useHierarchy,
} from '../../collections';
import { RejectionNotice } from '../../connection';
import {
  openBrowse,
  openEditor,
  openSearch,
  openSettings,
  openUnfinished,
  HomeTopBar,
} from '../../navigation';
import {
  HOME_NOTES_COPY,
  NoteSection,
  SessionMediaSection,
  useNoteFeed,
  useSessionMedia,
} from '../../resources';
import { useNotice, useUnfinished, useUnfinishedFiles } from '../../unsent';
import { EmptyHome } from './EmptyHome';
import { FirstSprout } from './FirstSprout';
import { ActiveSkeleton } from './Skeletons';

/**
 * Home orients first: deliberately active projects in a horizontal shelf when any exist, then every
 * note on the server in a 2-column illustrated board. When both are empty and the hierarchy reading
 * is current, Home drops both section headings and renders one centered empty canvas.
 *
 * What is local is counted first, in a warm pill that is only there when there is something to count.
 */
export function HomeScreen() {
  const tree = useHierarchy();
  const feed = useNoteFeed();
  const media = useSessionMedia();
  const notice = useNotice();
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
    feed.view.isEmpty &&
    sessionMedia.length === 0;
  const showActiveProjectsSection = projectsFailed || projects === undefined || projects.length > 0;

  return (
    <View className="flex-1">
      <Screen
        backdrop={isCompletelyEmpty ? <FirstSprout /> : undefined}
        contentContainerStyle={isCompletelyEmpty ? { flexGrow: 1 } : undefined}
        extraBottomPadding={isCompletelyEmpty ? -32 : 0}
        onEndReached={feed.loadMore}
        // Pull down reloads everything Home shows: the hierarchy the project shelf is named and
        // selected from, and the notes - the notes from their first page, not by re-reading every
        // page that happens to be held. It is not a way to confirm a save; Retry is.
        onRefresh={() => {
          tree.refetch();
          feed.refresh();
          void media.refetch();
        }}
        refreshing={feed.isRefreshing || tree.isFetching}
        header={
          <HomeTopBar
            onBrowse={openBrowse}
            onSearch={() => {
              openSearch(null);
            }}
            onSettings={openSettings}
          />
        }
      >
        <View className={isCompletelyEmpty ? 'flex-1' : 'gap-7'}>
          <RejectionNotice />
          <HierarchyStale tree={tree} />
          {unfinished === 0 ? null : (
            <View className="flex-row">
              <Chip
                accessibilityHint="Opens everything not yet on your server"
                icon={CloudOff}
                label={`${String(unfinished)} unfinished`}
                onPress={openUnfinished}
                testID="home-unfinished-chip"
                trailingIcon={ChevronRight}
                variant="warm"
              />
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

              <NoteSection
                copy={HOME_NOTES_COPY}
                locationFor={containerLookup(tree)}
                onOpen={openEditor}
                testID="home-notes"
                view={feed.view}
              />

              <SessionMediaSection items={sessionMedia} testID="home-session-media" />
            </>
          )}
        </View>
      </Screen>

      <Snackbar message={notice.message} onHidden={notice.onHidden} testID="home-snackbar" />
    </View>
  );
}
