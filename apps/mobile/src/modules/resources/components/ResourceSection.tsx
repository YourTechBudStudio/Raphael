import clsx from 'clsx';
import { Text, View } from 'react-native';

import { SectionHeading, SkeletonBlock, SkeletonGroup } from '../../../ui';
import type { ResourceFeedView } from '../client/feed-state';
import type { SectionCopy } from './files-copy';
import { ResourceGrid, type ResourceGridProps } from './ResourceGrid';

/**
 * The Notes and files section, once.
 *
 * Home and the container screens show the same six states with two words different between them, so
 * they are one component taking its copy rather than two components that happen to agree today. The
 * states it has to keep apart are in `feed-state.ts`; what this file owns is which of them puts a
 * line on screen, which puts cards on screen, and which does both.
 *
 * A quiet line, never a card. A section with nothing to show is not content.
 */

export interface ResourceSectionProps extends Omit<ResourceGridProps, 'className' | 'testID'> {
  /** What the list said of itself. `cells` is what is drawn, which local files are part of too. */
  view: ResourceFeedView;
  copy: SectionCopy;
  className?: string | undefined;
  testID?: string | undefined;
}

/** The grid shape while the first page is on its way. */
function CardsSkeleton() {
  return (
    <SkeletonGroup className="gap-4" label="Loading notes and files">
      <View className="flex-row gap-4">
        <SkeletonBlock height={200} />
        <SkeletonBlock height={148} />
      </View>
      <View className="flex-row gap-4">
        <SkeletonBlock height={132} />
        <SkeletonBlock height={188} />
      </View>
    </SkeletonGroup>
  );
}

/** A soft line on the canvas, for the states that are not content. */
function Line({ children, live }: { children: string; live?: boolean | undefined }) {
  return (
    <Text
      accessibilityLiveRegion={live === true ? 'polite' : 'none'}
      className="font-body text-[16px] leading-[22px] text-ink-soft"
    >
      {children}
    </Text>
  );
}

export function ResourceSection({ view, copy, className, testID, ...grid }: ResourceSectionProps) {
  const hasCards = grid.cells.length > 0;

  return (
    <View className={clsx('gap-3', className)} testID={testID}>
      <SectionHeading>Notes and files</SectionHeading>

      {/* Nothing has arrived and nothing has failed. */}
      {view.isLoading && !hasCards ? <CardsSkeleton /> : null}

      {/* Everything below this is a statement about the reading that produced the cards - or failed
          to. */}
      {hasCards ? <ResourceGrid {...grid} /> : null}

      {/* The read failed. Beside cards this says what is not known about an earlier reading;
          with no cards it is the whole answer. Either way it is the same sentence, because the
          thing that went wrong is the same thing. */}
      {view.isUnavailable || view.isStale ? <Line live>{copy.failed}</Line> : null}

      {/* Read successfully, and the server holds nothing here. Distinct from a read that never
          answered, which is the line above: an empty account and a silent one are not the same. */}
      {view.isEmpty && !hasCards ? <Line>{copy.empty}</Line> : null}

      {/* The only statement of incompleteness. Nothing implies the list has ended while another
          page is on its way. */}
      {view.isLoadingMore ? <Line>Loading more…</Line> : null}

      {/* One page failed; the cards above it are untouched and still true. The automatic walk
          stops here rather than asking the same refused question on every scroll. */}
      {view.nextPageFailed ? <Line live>More did not load. Pull down to try again.</Line> : null}
    </View>
  );
}
