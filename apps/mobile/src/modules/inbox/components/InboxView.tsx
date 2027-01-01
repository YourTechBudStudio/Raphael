import type { ReactNode } from 'react';
import { View } from 'react-native';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';

import {
  BusyRing,
  EmptyCanvas,
  ListRow,
  Screen,
  ScenePage,
  StateLine,
  useBackPress,
} from '../../../ui';
import { rose } from '../../../ui/illustration';
import { BackTopBar } from '../../navigation';
import { SELECT_ACTION, SelectionBar } from '../../resources';
import {
  INBOX_EMPTY_BODY,
  INBOX_EMPTY_TITLE,
  INBOX_INTRO,
  INBOX_TITLE,
  KIND_WORD,
  type InboxKind,
} from '../copy.ts';
import { Letterbox } from './Letterbox';

export interface InboxItem {
  readonly id: number;
  readonly kind: InboxKind;
  readonly title: string;
}

export interface InboxViewProps {
  onBack: () => void;
  /** Nothing is here. Said apart from `items`, so the last row can be seen leaving first. */
  empty: boolean;
  /** Newest first. */
  items: readonly InboxItem[];
  selected: ReadonlySet<number>;
  busy?: boolean | undefined;
  /** Shown instead of the list while loading or when the initial read failed. */
  body?: ReactNode | undefined;
  /** Shown above the list or empty canvas (e.g., stale or connection notices). */
  banner?: ReactNode | undefined;
  /** Shown below the list (e.g., pagination loading or retry). */
  footer?: ReactNode | undefined;
  /** The file currently being downloaded to open, if any. */
  openingId?: number | null | undefined;
  onRefresh?: (() => void) | undefined;
  refreshing?: boolean | undefined;
  onEndReached?: (() => void) | undefined;
  onPress: (item: InboxItem) => void;
  onLongPress: (item: InboxItem) => void;
  onClear: () => void;
  onMove: () => void;
  onArchive: () => void;
}

/** Inbox as it looks, and nothing about where its items come from. */
export function InboxView({
  onBack,
  empty,
  items,
  selected,
  busy = false,
  body,
  banner,
  footer,
  openingId = null,
  onRefresh,
  refreshing,
  onEndReached,
  onPress,
  onLongPress,
  onClear,
  onMove,
  onArchive,
}: InboxViewProps) {
  const reducedMotion = useReducedMotion();
  const selecting = selected.size > 0;

  useBackPress(selecting, onClear);

  if (empty && body === undefined) {
    return (
      <Animated.View
        {...(reducedMotion ? {} : { entering: FadeIn.duration(220) })}
        style={{ flex: 1 }}
      >
        <Screen
          backdrop={<Letterbox empty />}
          contentContainerStyle={{ flexGrow: 1 }}
          header={<BackTopBar onBack={onBack} />}
          onRefresh={onRefresh}
          refreshing={refreshing}
        >
          {banner}
          <EmptyCanvas body={INBOX_EMPTY_BODY} testID="inbox-empty" title={INBOX_EMPTY_TITLE} />
        </Screen>
      </Animated.View>
    );
  }

  return (
    <ScenePage
      header={(scrolledTitle) =>
        selecting ? (
          <SelectionBar
            busy={busy}
            count={selected.size}
            onArchive={onArchive}
            onClear={onClear}
            onMove={onMove}
          />
        ) : (
          <BackTopBar onBack={onBack} title={scrolledTitle} />
        )
      }
      onEndReached={onEndReached}
      onRefresh={onRefresh}
      refreshing={refreshing}
      scene={{ art: <Letterbox fit="slot" />, ground: rose.mid }}
      testID="inbox-screen"
      title={INBOX_TITLE}
    >
      {banner}
      {body !== undefined ? (
        body
      ) : (
        <View className="gap-4">
          <StateLine>{INBOX_INTRO}</StateLine>
          <View>
            {items.map((item) => {
              const opening = openingId === item.id;

              return (
                <ListRow
                  key={item.id}
                  kindLabel={KIND_WORD[item.kind]}
                  // Offered only until something is selected: from then on a tap does it.
                  longPressLabel={selecting ? undefined : SELECT_ACTION.label}
                  mark={item}
                  onLongPress={() => {
                    onLongPress(item);
                  }}
                  onPress={() => {
                    onPress(item);
                  }}
                  pending={opening}
                  selected={selecting ? selected.has(item.id) : undefined}
                  title={item.title}
                  trailing={
                    opening ? (
                      <View className="pr-2">
                        <BusyRing size={20} />
                      </View>
                    ) : undefined
                  }
                />
              );
            })}
          </View>
          {footer}
        </View>
      )}
    </ScenePage>
  );
}
