import { ListTree, Star } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';

import type { ContainerRef } from '../../../infrastructure/api/contracts';
import {
  colors,
  PressableFeedback,
  ScenePage,
  SearchField,
  Snackbar,
  StateLine,
  WaitingLine,
  EmptyMessage,
} from '../../../ui';
import { violet } from '../../../ui/illustration';
import {
  ancestorsOf,
  HierarchyError,
  HierarchyStale,
  inboxOf,
  useHierarchy,
  type HierarchyNode,
  type HierarchyQuery,
} from '../../collections';
import { RejectionNotice } from '../../connection';
import { useFavoriteToggle } from '../../favorites';
import { goBack, openContainer, openInbox, openSearch, BackTopBar } from '../../navigation';
import { useBrowseStore } from '../state/tree';
import { BrowseTree } from './BrowseTree';
import { FavoritesList } from './FavoritesList';
import { Overlook } from './Overlook';
import { filterTree } from './tree';

type Tab = 'all' | 'favorites';

export interface BrowseScreenProps {
  /** The location Browse was opened from, highlighted as current. Null when opened from Home. */
  current: ContainerRef | null;
}

/**
 * Browse: the whole area and project tree, with the location it was opened from marked as current.
 * Tapping a row pushes that location, so back from it returns here.
 *
 * Creating happens in the app's create dock, as everywhere else.
 *
 * The filter runs over exactly what is loaded, and what is loaded is the complete hierarchy or
 * nothing at all - so "no areas or projects" here is a statement about the server, not about how
 * far a paginated read happened to get.
 */
export function BrowseScreen({ current }: BrowseScreenProps) {
  const expanded = useBrowseStore((state) => state.expanded);
  const toggle = useBrowseStore((state) => state.toggle);
  const expandMany = useBrowseStore((state) => state.expandMany);

  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<Tab>('all');
  const favorite = useFavoriteToggle();
  const swipe = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-24, 24])
        .failOffsetY([-16, 16])
        .runOnJS(true)
        .onEnd((event) => {
          if (Math.abs(event.translationX) > 50) {
            setTab(event.translationX < 0 ? 'favorites' : 'all');
            setQuery('');
          }
        }),
    [],
  );

  const tree = useHierarchy();
  const ancestorIds = useMemo(
    () => ancestorsOf(tree.hierarchy, current?.id ?? null).map((step) => step.id),
    [tree.hierarchy, current],
  );

  // The current location and everything above it opens, so the highlight is on screen.
  useEffect(() => {
    if (ancestorIds.length > 0) expandMany(ancestorIds);
  }, [ancestorIds, expandMany]);

  const filtering = query.trim() !== '';
  const roots = tree.hierarchy?.roots ?? [];
  const nodes = useMemo(() => filterTree(roots, query), [roots, query]);

  const inboxId = inboxOf(tree.hierarchy)?.id;
  const select = (node: ContainerRef) => {
    if (current !== null && current.type === node.type && current.id === node.id) {
      goBack();

      return;
    }
    if (node.type === 'area' && node.id === inboxId) {
      openInbox();

      return;
    }

    openContainer(node);
  };

  const selectTab = (value: Tab) => {
    setTab(value);
    setQuery('');
  };

  return (
    <GestureDetector gesture={swipe}>
      {/* The detector needs a real native view under it; a flattened one would drop the gesture. */}
      <View collapsable={false} style={{ flex: 1 }}>
        <ScenePage
          header={(scrolledTitle) => (
            <BackTopBar
              title={scrolledTitle}
              onBack={goBack}
              onSearch={() => {
                openSearch(null);
              }}
            />
          )}
          scene={{ art: <Overlook />, ground: violet.mid }}
          testID="browse-screen"
          title="Browse"
        >
          <RejectionNotice />
          <View className="gap-3">
            <Tabs onSelect={selectTab} tab={tab} />
            <SearchField
              accessibilityLabel={tab === 'all' ? 'Filter areas and projects' : 'Filter favorites'}
              onChangeText={setQuery}
              onClear={() => {
                setQuery('');
              }}
              placeholder={tab === 'all' ? 'Find an area or project' : 'Find a favorite'}
              value={query}
            />
          </View>
          {tab === 'favorites' ? (
            <FavoritesList favorite={favorite} onSelect={select} query={query} />
          ) : (
            <TreeBody
              current={current}
              expandedIds={expanded}
              filtering={filtering}
              query={query}
              hasHierarchy={tree.hierarchy !== undefined}
              isPending={tree.isPending}
              nodes={nodes}
              onSelect={select}
              onToggle={toggle}
              tree={tree}
            />
          )}
        </ScenePage>
        <Snackbar message={favorite.failureMessage} onHidden={favorite.dismiss} />
      </View>
    </GestureDetector>
  );
}

interface TabsProps {
  tab: Tab;
  onSelect: (tab: Tab) => void;
}

/** All and Favorites, as a pill switch that a horizontal swipe on the list also drives. */
function Tabs({ tab, onSelect }: TabsProps) {
  return (
    <View accessibilityRole="tablist" className="flex-row gap-2 rounded-full bg-card p-1">
      {(['all', 'favorites'] as const).map((value) => {
        const selected = tab === value;
        const Icon = value === 'all' ? ListTree : Star;

        return (
          <PressableFeedback
            accessibilityLabel={value === 'all' ? 'All' : 'Favorites'}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            className={`h-12 flex-row items-center justify-center gap-2 rounded-full ${selected ? 'bg-wave' : ''}`}
            hitSlop={0}
            key={value}
            onPress={() => {
              onSelect(value);
            }}
            style={{ flex: 1 }}
          >
            <Icon color={selected ? colors.primary : colors.inkSoft} size={20} />
            <Text className="font-body-semibold text-[16px] text-ink">
              {value === 'all' ? 'All' : 'Favorites'}
            </Text>
          </PressableFeedback>
        );
      })}
    </View>
  );
}

interface TreeBodyProps {
  nodes: readonly HierarchyNode[];
  /** The node Browse was opened from, or null when opened from Home. */
  current: ContainerRef | null;
  expandedIds: ReadonlySet<number>;
  filtering: boolean;
  query: string;
  hasHierarchy: boolean;
  isPending: boolean;
  tree: HierarchyQuery;
  onToggle: (id: number) => void;
  onSelect: (node: HierarchyNode) => void;
}

/** The tree, or an honest account of why it is not there. */
function TreeBody({
  nodes,
  current,
  expandedIds,
  filtering,
  query,
  hasHierarchy,
  isPending,
  tree,
  onToggle,
  onSelect,
}: TreeBodyProps) {
  // A failed refresh over a hierarchy that did load keeps the tree and says so. Blanking it would
  // throw away a complete reading because the next one was interrupted.
  if (tree.isError && !hasHierarchy) {
    return <HierarchyError title="Areas and projects did not load." tree={tree} />;
  }

  if (isPending || !hasHierarchy) {
    return <WaitingLine>Loading areas and projects…</WaitingLine>;
  }

  return (
    <View className="gap-3">
      <HierarchyStale tree={tree} />

      {nodes.length === 0 ? (
        filtering ? (
          <StateLine>{`No area or project matches “${query.trim()}”.`}</StateLine>
        ) : (
          <EmptyMessage
            body="Tap Area below to add the first one. Projects and notes go inside it."
            title="No areas yet."
          />
        )
      ) : (
        <BrowseTree
          current={current}
          expandedIds={expandedIds}
          forceExpanded={filtering}
          nodes={nodes}
          onSelect={onSelect}
          onToggle={onToggle}
        />
      )}
    </View>
  );
}
