/**
 * What Home, an area and a project share: one page of notes and files, with what is on its way,
 * opening them, and selecting several to move or archive.
 */

import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';

import type { ContainerRef } from '../../../infrastructure/api/contracts';
import { useBackPress, type SnackbarProps } from '../../../ui';
import { useConnectionSession } from '../../connection';
import {
  OPEN_IN_LABEL,
  resetFailedPreviews,
  serverFileKey,
  stagedFileKey,
  useFileOpener,
} from '../../files';
import { useArchiveMany } from '../../lifecycle';
import { openEditor, useSheetsStore, type MovingItem } from '../../navigation';
import {
  isSelectable,
  useResourceFeed,
  useResourcePages,
  useSelection,
  type ResourceCell,
  type ResourceFeed,
  type ResourceSectionProps,
  type SelectionBarProps,
} from '../../resources';
import {
  announce,
  removePendingFile,
  retryFile,
  settledClock,
  useNotesWithLocalWork,
  usePendingContainerFiles,
  usePendingFiles,
  useSettledState,
  useUploadProgress,
} from '../../unsent';
import { pendingCells, storedCells } from '../page-cells.ts';
import { archivedSentence } from '../page-copy.ts';

const CLOCK = { clock: settledClock };

export interface ResourcePage {
  /** Everything the section needs but its words. */
  readonly section: Omit<ResourceSectionProps, 'copy' | 'testID' | 'className' | 'locationFor'>;
  /** Known to hold nothing, neither on the server nor on its way there. */
  readonly isEmpty: boolean;
  readonly loadMore: () => void;
  readonly refresh: () => void;
  readonly isFetching: boolean;
  /** The bar that takes the page's top bar's place, or null with nothing selected. */
  readonly selection: SelectionBarProps | null;
  /** About a file that would not open. */
  readonly notice: Pick<SnackbarProps, 'message' | 'action' | 'onHidden'>;
}

/** Home: everything on the server but what is on a note. */
export const useHomeResources = (): ResourcePage => {
  const feed = useResourceFeed(CLOCK);

  return useResourcePage(feed, null, usePendingContainerFiles(), true);
};

/** One area or project. `archived` shows and opens what is in it, and nothing else. */
export const useContainerResources = (
  container: ContainerRef | null,
  archived: boolean,
): ResourcePage => {
  const feed = useResourcePages(container, { ...CLOCK, includeArchived: archived });
  const owner = useMemo(() => (container === null ? null : { parent: container }), [container]);

  return useResourcePage(feed, container?.id ?? -1, usePendingFiles(owner), !archived);
};

const movingItem = (cell: ResourceCell): MovingItem | null => {
  const summary = cell.kind === 'note' ? cell.note : cell.kind === 'file' ? cell.file : null;

  return summary === null
    ? null
    : {
        id: summary.id,
        kind: cell.kind === 'note' ? 'note' : 'file',
        title: summary.title,
        slug: summary.slug,
        revision: summary.revision,
        parentId: summary.parentId,
        mediaType: cell.kind === 'file' ? cell.mediaType : null,
      };
};

const idOf = (cell: ResourceCell): number | null =>
  cell.kind === 'note' ? cell.note.id : cell.kind === 'file' ? cell.id : null;

const useResourcePage = (
  feed: ResourceFeed,
  parentId: number | null,
  pending: ReturnType<typeof usePendingContainerFiles>,
  canSelect: boolean,
): ResourcePage => {
  const { view } = feed;
  const { landed, removed, rowKeys } = useSettledState();
  const notesWithLocalWork = useNotesWithLocalWork();
  const progress = useUploadProgress();
  const activation = useConnectionSession()?.activation;
  const focused = useIsFocused();
  const opener = useFileOpener();
  const archiveMany = useArchiveMany();
  const [archiving, setArchiving] = useState(false);
  const openSheet = useSheetsStore((state) => state.open);
  const openMove = useSheetsStore((state) => state.openMove);
  const openLateClash = useSheetsStore((state) => state.openLateClash);
  const setSelecting = useSheetsStore((state) => state.setSelecting);

  // Apart, because progress arrives many times a second and changes only what is on its way.
  const stored = useMemo(
    () => storedCells({ view, pending, landed, removed, rowKeys, notesWithLocalWork, parentId }),
    [landed, notesWithLocalWork, parentId, pending, removed, rowKeys, view],
  );
  const cells = useMemo(
    () => [...pendingCells(pending, progress), ...stored],
    [pending, progress, stored],
  );
  const selectable = useMemo(
    () =>
      canSelect
        ? stored
            .filter(isSelectable)
            .map(movingItem)
            .filter((item) => item !== null)
        : [],
    [canSelect, stored],
  );
  const selection = useSelection(selectable);
  const { chosen, clear, keep } = selection;
  const selecting = chosen.length > 0;

  // Leaving the page ends it. A sheet over the page does not leave it.
  useEffect(() => {
    if (!focused) clear();
  }, [clear, focused]);
  useEffect(clear, [activation, clear]);
  useBackPress(selecting && focused, clear);
  useEffect(() => {
    if (!selecting) return;
    setSelecting(true);

    return () => {
      setSelecting(false);
    };
  }, [selecting, setSelecting]);

  const archive = () => {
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

  const open = (cell: ResourceCell) => {
    if (cell.kind === 'note') {
      openEditor(cell.note.id);
    } else if (cell.kind === 'file') {
      opener.openServerFile({
        id: cell.id,
        fileName: cell.fileName,
        mediaType: cell.mediaType,
        sizeBytes: cell.sizeBytes,
      });
    } else if (cell.state.kind === 'name_taken') {
      openLateClash(cell.id);
    } else {
      opener.openStagedFile({
        id: cell.id,
        stagingKey: cell.stagingKey,
        fileName: cell.fileName,
        mediaType: cell.mediaType,
      });
    }
  };

  const keyOf = (cell: ResourceCell) =>
    cell.kind === 'file'
      ? serverFileKey(cell.id)
      : cell.kind === 'pending'
        ? stagedFileKey(cell.id)
        : null;
  const { refresh } = feed;
  // Another page's file may be what failed: the opener is shared.
  const error =
    focused && opener.error !== null && cells.some((cell) => keyOf(cell) === opener.error?.key)
      ? opener.error
      : null;

  return {
    section: {
      view,
      cells,
      onOpen: open,
      isOpening: (cell) => {
        const key = keyOf(cell);

        return (
          (key !== null && opener.isBusy(key)) ||
          // Its name is being looked up before the choices are offered.
          (openSheet?.kind === 'late-clash' && openSheet.fileId === cell.key)
        );
      },
      onRetry: (id) => {
        void retryFile(id);
      },
      onRemove: (id) => {
        const file = pending.find((it) => it.id === id);

        void removePendingFile(id).then((gone) => {
          announce(
            gone ? `Removed ${file?.fileName ?? 'the file'}.` : 'Couldn’t save on this phone.',
          );
        });
      },
      selection: canSelect
        ? {
            active: selecting,
            has: (cell) => {
              const id = idOf(cell);

              return id !== null && selection.has(id);
            },
            toggle: (cell) => {
              const id = idOf(cell);

              if (id !== null && isSelectable(cell)) selection.toggle(id);
            },
          }
        : undefined,
    },
    isEmpty: view.isEmpty && cells.length === 0,
    loadMore: feed.loadMore,
    refresh: useCallback(() => {
      resetFailedPreviews();
      refresh();
    }, [refresh]),
    isFetching: feed.isFetching,
    selection: selecting
      ? {
          count: chosen.length,
          busy: archiving || openSheet?.kind === 'move-items',
          onClear: clear,
          onArchive: archive,
          onMove: () => {
            openMove(chosen, keep);
          },
        }
      : null,
    notice: {
      message: error?.message ?? null,
      action:
        error?.canOpenIn === true
          ? {
              label: OPEN_IN_LABEL,
              onPress: () => {
                opener.openIn(error.key);
              },
            }
          : undefined,
      onHidden: () => {
        if (error !== null) opener.dismissError();
      },
    },
  };
};

/** The pull-down's spinner is for a person's pull, not for every read the page makes. */
export const usePull = (
  isFetching: boolean,
  refresh: () => void,
): { readonly refreshing: boolean; readonly onRefresh: () => void } => {
  const [pulled, setPulled] = useState(false);

  useEffect(() => {
    if (!isFetching) setPulled(false);
  }, [isFetching]);

  return {
    refreshing: pulled && isFetching,
    onRefresh: () => {
      setPulled(true);
      refresh();
    },
  };
};
