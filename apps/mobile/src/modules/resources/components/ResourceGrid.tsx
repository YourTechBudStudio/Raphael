import clsx from 'clsx';
import { memo, useRef, useState, type ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { useNearViewport, useScreenReader } from '../../../ui';
import { isSelectable, type ResourceCell } from '../cells';
import { FileCard, type FileCardProps, type FileCardState } from './FileCard';
import { buildColumnGrid, shouldCollapseColumns, type GridItem } from './layout';
import { NoteCard, type NoteLocation } from './NoteCard';
import { SelectionMark } from './SelectionMark';

/** How tall each cell is against the others, which only decides the column it joins. */
const NOTE_HEIGHT = 0.95;
const FILE_HEIGHT = 0.85;

/** What selecting does to the cards. Left out on a page with nothing to select. */
export interface GridSelection {
  /** Something is selected, so a tap selects rather than opens. */
  readonly active: boolean;
  readonly has: (cell: ResourceCell) => boolean;
  readonly toggle: (cell: ResourceCell) => void;
}

export interface ResourceGridProps {
  cells: readonly ResourceCell[];
  /**
   * The container a card sits in, when it is known. Returning undefined is the honest answer while
   * the hierarchy is absent, failed or no longer current.
   */
  locationFor?: ((parentId: number) => NoteLocation | undefined) | undefined;
  onOpen: (cell: ResourceCell) => void;
  isOpening?: ((cell: ResourceCell) => boolean) | undefined;
  onRetry?: ((id: string) => void) | undefined;
  onRemove?: ((id: string) => void) | undefined;
  selection?: GridSelection | undefined;
  className?: string | undefined;
  testID?: string | undefined;
}

/**
 * Notes and files together, in the paired-column arrangement.
 *
 * Two columns become one for three reasons, and `shouldCollapseColumns` holds all of them: scaled-up
 * text, a narrow window, and a screen reader. The first two are about room. The third is about
 * order - the paired arrangement renders the whole left column before the right, so it is walked
 * 1, 3, 2, 4 while the eye reads 1, 2, 3, 4, and stacking is the only layout whose reading order and
 * visual order are guaranteed to agree.
 */
export function ResourceGrid({
  cells,
  locationFor,
  onOpen,
  isOpening,
  onRetry,
  onRemove,
  selection,
  className,
  testID,
}: ResourceGridProps) {
  const { width, fontScale } = useWindowDimensions();
  const screenReader = useScreenReader();
  const stacked = shouldCollapseColumns(width, fontScale, screenReader);

  const items: GridItem<ResourceCell>[] = cells.map((cell) => ({
    key: cell.key,
    height: cell.kind === 'note' ? NOTE_HEIGHT : FILE_HEIGHT,
    value: cell,
  }));

  // One object for the life of the grid, so a card is drawn again only when it changes itself.
  const latest = useRef({ onOpen, onRetry, onRemove, selection });
  latest.current = { onOpen, onRetry, onRemove, selection };
  const [actions] = useState<CellActions>(() => ({
    press: (cell) => {
      const { selection: now, onOpen: openCell } = latest.current;

      if (now?.active === true) now.toggle(cell);
      else openCell(cell);
    },
    select: (cell) => {
      latest.current.selection?.toggle(cell);
    },
    retry: (id) => {
      latest.current.onRetry?.(id);
    },
    remove: (id) => {
      latest.current.onRemove?.(id);
    },
  }));

  const draw = (item: GridItem<ResourceCell>): ReactNode => {
    const cell = item.value;
    const selecting = selection?.active === true;

    return (
      <Cell
        actions={actions}
        canSelect={selection !== undefined && isSelectable(cell)}
        cell={cell}
        chosen={selecting && selection.has(cell)}
        key={item.key}
        location={locationFor?.(cell.parentId)}
        opening={isOpening?.(cell) ?? false}
        selecting={selecting}
      />
    );
  };

  // Stacked, every card is its own row, so the order they are rendered in - and therefore the order
  // they are read out in - is the order they were given in.
  if (stacked) {
    return (
      <View className={clsx('gap-4', className)} testID={testID}>
        {items.map(draw)}
      </View>
    );
  }

  return (
    <View className={clsx('gap-4', className)} testID={testID}>
      {buildColumnGrid(items).map((block, blockIndex) =>
        block.kind === 'full' ? (
          draw(block.item)
        ) : (
          <View
            className="flex-row gap-4"
            // Column blocks have no id of their own; their position is their identity.
            key={`columns-${String(blockIndex)}`}
            testID="resource-grid-columns"
          >
            {[block.left, block.right].map((column, columnIndex) => (
              <View className="flex-1 gap-4" key={columnIndex === 0 ? 'left' : 'right'}>
                {column.map(draw)}
              </View>
            ))}
          </View>
        ),
      )}
    </View>
  );
}

interface CellActions {
  readonly press: (cell: ResourceCell) => void;
  readonly select: (cell: ResourceCell) => void;
  readonly retry: (id: string) => void;
  readonly remove: (id: string) => void;
}

interface CellProps {
  cell: ResourceCell;
  actions: CellActions;
  location: NoteLocation | undefined;
  canSelect: boolean;
  selecting: boolean;
  chosen: boolean;
  opening: boolean;
}

const sameLocation = (a: NoteLocation | undefined, b: NoteLocation | undefined): boolean =>
  a?.id === b?.id &&
  a?.title === b?.title &&
  a?.type === b?.type &&
  a?.systemRole === b?.systemRole;

const Cell = memo(
  function Cell({ cell, actions, location, canSelect, selecting, chosen, opening }: CellProps) {
    const press = {
      onPress: () => {
        actions.press(cell);
      },
      onLongPress: canSelect
        ? () => {
            actions.select(cell);
          }
        : undefined,
      selected: selecting ? chosen : undefined,
    };
    const state = chosen ? 'chosen' : selecting && !canSelect ? 'barred' : 'plain';

    if (cell.kind === 'note') {
      return (
        <SelectionMark state={state}>
          <NoteCard
            location={location}
            note={cell.note}
            onLongPress={press.onLongPress}
            onOpen={press.onPress}
            selected={press.selected}
            testID={`note-card-${String(cell.note.id)}`}
          />
        </SelectionMark>
      );
    }

    // One element for a file before and after it lands, so its picture is held across the change.
    return (
      <SelectionMark state={state}>
        <NearFileCard
          {...press}
          fileName={cell.fileName}
          mediaType={cell.mediaType}
          opening={opening}
          parent={
            location === undefined
              ? undefined
              : {
                  kind: location.systemRole ?? location.type,
                  id: location.id,
                  title: location.title,
                }
          }
          sizeBytes={cell.sizeBytes}
          {...(cell.kind === 'file'
            ? {
                fileNodeId: cell.id,
                state: STORED,
                testID: `file-card-${String(cell.id)}`,
                title: cell.title,
              }
            : {
                onRemove: cell.canRemove
                  ? () => {
                      actions.remove(cell.id);
                    }
                  : undefined,
                onRetry: () => {
                  actions.retry(cell.id);
                },
                stagingKey: cell.stagingKey,
                state: cell.state,
                testID: `pending-file-${cell.id}`,
              })}
        />
      </SelectionMark>
    );
  },
  (before, after) =>
    before.cell === after.cell &&
    before.canSelect === after.canSelect &&
    before.selecting === after.selecting &&
    before.chosen === after.chosen &&
    before.opening === after.opening &&
    sameLocation(before.location, after.location),
);

const STORED: FileCardState = { kind: 'stored' };

/** Holds its picture only while it is near the screen, so a long page keeps few of them. */
function NearFileCard(props: Omit<FileCardProps, 'near'>) {
  const ref = useRef<View>(null);
  const { near, onLayout } = useNearViewport(ref);

  return (
    <View collapsable={false} onLayout={onLayout} ref={ref}>
      <FileCard {...props} near={near} />
    </View>
  );
}
