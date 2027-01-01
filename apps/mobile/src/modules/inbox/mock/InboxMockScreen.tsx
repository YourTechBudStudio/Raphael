import { useState } from 'react';
import { Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { gutter, PressableFeedback, Snackbar, useBackPress } from '../../../ui';
import { BrowseMock } from '../../browse';
import { CreateMock, type CreateMockKind } from '../../capture';
import { goBack } from '../../navigation';
import { InboxView, type InboxItem } from '../components/InboxView';
import { ROOTS } from './fixtures';
import { HomeMock } from './HomeMock';

type Page = 'home' | 'inbox' | 'browse';

/** Invented. */
const ITEMS: readonly InboxItem[] = [
  { id: 11, kind: 'note', title: 'Ideas for the garden wall' },
  { id: 12, kind: 'file', title: 'boiler-manual.pdf' },
  { id: 13, kind: 'project', title: 'Plan the Lisbon trip' },
  { id: 14, kind: 'note', title: 'Questions for the accountant' },
  { id: 15, kind: 'note', title: 'That book Priya mentioned' },
  { id: 16, kind: 'file', title: 'IMG_2041.jpg' },
  { id: 18, kind: 'project', title: 'Fix up the old bike before the spring ride with the club' },
];

/** As long as a row takes to fade, so the last one is seen leaving before the page empties. */
const LEAVE_MS = 240;

/**
 * Temporary: every Inbox surface over invented items, reached from Settings in development or at
 * `/inbox-mock`. Kept as the approved reference until the real screens are wired, then removed.
 */
export function InboxMockScreen() {
  const [items, setItems] = useState(ITEMS);
  const [leaving, setLeaving] = useState<ReadonlySet<number>>(new Set());
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [page, setPage] = useState<Page>('home');
  const [unfinished, setUnfinished] = useState(2);
  const [creating, setCreating] = useState<CreateMockKind | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const shown = items.filter((item) => !leaving.has(item.id));
  const clear = () => {
    setSelected(new Set());
  };
  const toggle = ({ id }: InboxItem) => {
    setSelected((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);

      return next;
    });
  };
  const open = (item: InboxItem) => {
    setMessage(`This would open “${item.title}”.`);
  };
  const take = (verb: string) => {
    const gone = selected;
    const rest = items.filter((item) => !gone.has(item.id));

    clear();
    setMessage(`${verb} ${String(gone.size)}.`);
    if (rest.length > 0) {
      setItems(rest);

      return;
    }
    setLeaving(gone);
    setTimeout(() => {
      setItems([]);
      setLeaving(new Set());
    }, LEAVE_MS);
  };

  const openInbox = () => {
    setPage('inbox');
  };
  const toHome = () => {
    clear();
    setPage('home');
  };

  useBackPress(page === 'inbox' && selected.size === 0, toHome);

  return (
    <View className="flex-1">
      {page === 'home' ? (
        <HomeMock
          inbox={items.length}
          onBrowse={() => {
            setPage('browse');
          }}
          onInbox={openInbox}
          onLeave={goBack}
          unfinished={unfinished}
        />
      ) : page === 'browse' ? (
        <BrowseMock roots={ROOTS} onBack={toHome} onInbox={openInbox} />
      ) : (
        <InboxView
          empty={items.length === 0}
          items={shown}
          onArchive={() => {
            take('Archived');
          }}
          onBack={toHome}
          onClear={clear}
          onLongPress={toggle}
          onMove={() => {
            take('Moved');
          }}
          onPress={selected.size > 0 ? toggle : open}
          selected={selected}
        />
      )}
      <Controls
        empty={items.length === 0}
        onInbox={() => {
          clear();
          setItems(items.length === 0 ? ITEMS : []);
        }}
        onUnfinished={
          page === 'home'
            ? () => {
                setUnfinished(unfinished === 0 ? 2 : 0);
              }
            : undefined
        }
        unfinished={unfinished}
        onCreate={page === 'home' ? setCreating : undefined}
      />
      <CreateMock
        kind={creating}
        onClose={() => {
          setCreating(null);
        }}
        roots={ROOTS}
      />
      <Snackbar
        message={message}
        onHidden={() => {
          setMessage(null);
        }}
      />
    </View>
  );
}

interface ControlsProps {
  empty: boolean;
  onInbox: () => void;
  unfinished: number;
  /** Only where the Unfinished chip is. */
  onUnfinished: (() => void) | undefined;
  onCreate: ((kind: CreateMockKind) => void) | undefined;
}

/** The mock's own controls. */
function Controls({ empty, onInbox, unfinished, onUnfinished, onCreate }: ControlsProps) {
  const insets = useSafeAreaInsets();

  return (
    <View
      className="absolute gap-1 rounded-[30px] border border-line bg-canvas p-1"
      style={{ bottom: insets.bottom + 8, left: gutter, right: gutter }}
    >
      {onCreate === undefined ? null : (
        <View className="flex-row gap-1">
          {(['note', 'project', 'area'] as const).map((kind) => (
            <Control
              key={kind}
              label={`New ${kind}`}
              onPress={() => {
                onCreate(kind);
              }}
            />
          ))}
        </View>
      )}
      <View className="flex-row gap-1">
        <Control label={empty ? 'Mock: fill Inbox' : 'Mock: empty Inbox'} onPress={onInbox} />
        {onUnfinished === undefined ? null : (
          <Control
            label={unfinished === 0 ? 'Add unfinished' : 'Hide unfinished'}
            onPress={onUnfinished}
          />
        )}
      </View>
    </View>
  );
}

function Control({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <PressableFeedback
      accessibilityLabel={label}
      className="h-12 items-center justify-center rounded-full bg-wave"
      hitSlop={0}
      onPress={onPress}
      style={{ flex: 1 }}
    >
      <Text className="font-body-semibold text-[15px] text-primary" maxFontSizeMultiplier={1.3}>
        {label}
      </Text>
    </PressableFeedback>
  );
}
