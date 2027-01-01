import { useIsFocused } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';

import { Chip, SectionError, Snackbar, StateLine, WaitingLine } from '../../../ui';
import { HierarchyError, HierarchyStale, usePull } from '../../collections';
import { RejectionNotice, useConnectionSession } from '../../connection';
import { OPEN_IN_LABEL, serverFileKey, useFileOpener } from '../../files';
import { archivedSentence, useArchiveMany } from '../../lifecycle';
import { goBack, openEditor, openProject, useSheetsStore, type MovingItem } from '../../navigation';
import { useSelection } from '../../resources';
import { announce } from '../../unsent';
import { useInboxItems, type InboxEntry } from '../client/queries';
import { InboxView, type InboxItem } from './InboxView';

/** As long as a row takes to fade, so the last one is seen leaving before the page empties. */
const LEAVE_MS = 240;

const toMovingItem = (entry: InboxEntry): MovingItem => ({
  id: entry.id,
  kind: entry.kind,
  title: entry.title,
  slug: entry.slug,
  revision: entry.revision,
  parentId: entry.parentId,
  mediaType: entry.file?.mediaType ?? null,
});

/** Live Inbox: direct children of `/inbox` (projects, notes, files), newest first. */
export function InboxScreen() {
  const inbox = useInboxItems();
  const activation = useConnectionSession()?.activation;
  const focused = useIsFocused();
  const opener = useFileOpener();
  const archiveMany = useArchiveMany();
  const openSheet = useSheetsStore((state) => state.open);
  const openMove = useSheetsStore((state) => state.openMove);
  const setSelecting = useSheetsStore((state) => state.setSelecting);

  const [archiving, setArchiving] = useState(false);
  // Hold the populated page briefly when the list transitions from non-empty to empty so the last
  // row(s) can fade before switching to the empty canvas, whether triggered by move, archive, or a
  // background refresh.
  const hadItems = useRef(inbox.items.length > 0);
  const [holdingEmpty, setHoldingEmpty] = useState(false);
  const emptyNow = !inbox.isPending && !inbox.isError && inbox.items.length === 0;

  if (inbox.items.length > 0) {
    hadItems.current = true;
  }
  const shouldHoldEmpty = emptyNow && hadItems.current;

  useEffect(() => {
    if (inbox.items.length > 0) {
      setHoldingEmpty(false);

      return;
    }
    if (!shouldHoldEmpty) return;

    setHoldingEmpty(true);
    const timer = setTimeout(() => {
      hadItems.current = false;
      setHoldingEmpty(false);
    }, LEAVE_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [inbox.items.length, shouldHoldEmpty]);

  const selection = useSelection(inbox.items);
  const { chosen, clear, keep } = selection;
  const selecting = chosen.length > 0;
  const selectedIds = useMemo(() => new Set(chosen.map((item) => item.id)), [chosen]);

  useEffect(() => {
    if (!focused) clear();
  }, [clear, focused]);
  useEffect(clear, [activation, clear]);
  useEffect(() => {
    if (!selecting) return;
    setSelecting(true);

    return () => {
      setSelecting(false);
    };
  }, [selecting, setSelecting]);

  const pull = usePull(inbox.isFetching, inbox.refresh);

  const openEntry = (item: InboxItem) => {
    const entry = inbox.items.find((candidate) => candidate.id === item.id);

    if (entry === undefined) return;
    if (entry.kind === 'note') {
      openEditor(entry.id);
    } else if (entry.kind === 'project') {
      openProject(entry.id);
    } else if (entry.file !== null) {
      opener.openServerFile({
        id: entry.id,
        fileName: entry.file.fileName,
        mediaType: entry.file.mediaType,
        sizeBytes: entry.file.sizeBytes,
      });
    }
  };

  const onMove = () => {
    openMove(chosen.map(toMovingItem), keep);
  };

  const onArchive = () => {
    if (archiving) return;
    setArchiving(true);
    void archiveMany(chosen)
      .then(({ archived, failed }) => {
        keep(new Set(failed.keys()));
        announce(archivedSentence(archived, [...failed.values()]));
      })
      .finally(() => {
        setArchiving(false);
      });
  };

  const openingId =
    inbox.items.find((entry) => entry.kind === 'file' && opener.isBusy(serverFileKey(entry.id)))
      ?.id ?? null;

  const fileError =
    focused &&
    opener.error !== null &&
    inbox.items.some(
      (entry) => entry.kind === 'file' && serverFileKey(entry.id) === opener.error?.key,
    )
      ? opener.error
      : null;

  const banner = (
    <>
      <RejectionNotice />
      <HierarchyStale tree={inbox.tree} />
      {inbox.isStale ? (
        <View className="gap-3" testID="inbox-stale">
          <StateLine>Inbox may be out of date. The last refresh did not load.</StateLine>
          <View className="flex-row">
            <Chip accessibilityHint="Reads Inbox again" label="Try again" onPress={inbox.refresh} />
          </View>
        </View>
      ) : null}
    </>
  );

  const body = inbox.isError ? (
    inbox.tree.isError && inbox.tree.hierarchy === undefined ? (
      <HierarchyError title="Inbox did not load." tree={inbox.tree} />
    ) : (
      <SectionError
        onRetry={inbox.refresh}
        retrying={inbox.isFetching}
        title="Inbox did not load."
      />
    )
  ) : inbox.isPending ? (
    <WaitingLine>Loading Inbox…</WaitingLine>
  ) : undefined;

  const footer = inbox.isFetchingNextPage ? (
    <WaitingLine>Loading more…</WaitingLine>
  ) : inbox.isMoreError ? (
    <View className="gap-3" testID="inbox-more-failed">
      <StateLine>More items did not load.</StateLine>
      <View className="flex-row">
        <Chip
          accessibilityHint="Asks for the next Inbox items again"
          label="Try again"
          onPress={inbox.retryMore}
        />
      </View>
    </View>
  ) : null;

  const isEmpty = emptyNow && !shouldHoldEmpty && !holdingEmpty;

  return (
    <View className="flex-1">
      <InboxView
        banner={banner}
        body={body}
        busy={archiving || openSheet?.kind === 'move-items'}
        empty={isEmpty}
        footer={footer}
        items={inbox.items}
        onArchive={onArchive}
        onBack={goBack}
        onClear={clear}
        onEndReached={inbox.loadMore}
        onLongPress={(item) => {
          selection.toggle(item.id);
        }}
        onMove={onMove}
        onPress={(item) => {
          if (selecting) selection.toggle(item.id);
          else openEntry(item);
        }}
        onRefresh={pull.onRefresh}
        openingId={openingId}
        refreshing={pull.refreshing}
        selected={selectedIds}
      />
      <Snackbar
        action={
          fileError?.canOpenIn === true
            ? {
                label: OPEN_IN_LABEL,
                onPress: () => {
                  opener.openIn(fileError.key);
                },
              }
            : undefined
        }
        message={fileError?.message ?? null}
        onHidden={() => {
          if (fileError !== null) opener.dismissError();
        }}
      />
    </View>
  );
}
