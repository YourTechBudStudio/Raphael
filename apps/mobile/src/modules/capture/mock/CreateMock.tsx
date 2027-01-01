import { ChevronDown, ChevronLeft, Layers, X } from 'lucide-react-native';
import { useState } from 'react';
import { Modal, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  Chip,
  colors,
  COMPOSER_HEADER_HEIGHT,
  ComposerFrame,
  ComposerStatus,
  IconButton,
  KindGlyph,
  radii,
  SavePill,
  Sheet,
  SheetBody,
  SheetHeader,
} from '../../../ui';
import { SelectableTree } from '../../browse';
import { TOP_LEVEL, type HierarchyNode } from '../../collections';
import { WritingScene } from '../components/WritingScene';

export type CreateMockKind = 'note' | 'project' | 'area';

const PLACE_ROOM = 64;

/** Areas alone, which is all a project or an area can go in. */
const areasIn = (nodes: readonly HierarchyNode[]): HierarchyNode[] =>
  nodes
    .filter((node) => node.type === 'area')
    .map((node) => ({ ...node, children: areasIn(node.children) }));

const inboxOf = (roots: readonly HierarchyNode[]) =>
  roots.find((node) => node.systemRole === 'inbox') ?? null;

export interface CreateMockProps {
  kind: CreateMockKind | null;
  roots: readonly HierarchyNode[];
  onClose: () => void;
}

/**
 * Temporary, for the Inbox mock: starting a note, a project or an area from Home, with the place
 * each one starts in. Nothing is saved.
 */
export function CreateMock({ kind, roots, onClose }: CreateMockProps) {
  return (
    <>
      {kind === 'note' ? <NoteMock onClose={onClose} roots={roots} /> : null}
      {kind === 'project' || kind === 'area' ? (
        <ContainerMock key={kind} kind={kind} onClose={onClose} roots={roots} />
      ) : null}
    </>
  );
}

function PlacePill({ place, onPress }: { place: HierarchyNode | null; onPress: () => void }) {
  return (
    <Chip
      accessibilityHint="Chooses somewhere else"
      accessibilityLabel={place === null ? 'Goes at the top level' : `Goes in ${place.title}`}
      icon={place === null ? Layers : undefined}
      label={place?.title ?? TOP_LEVEL}
      mark={place === null ? undefined : { kind: place.systemRole ?? place.type, id: place.id }}
      onPress={onPress}
      style={{ flexShrink: 1 }}
      trailingIcon={ChevronDown}
    />
  );
}

interface PlacesProps {
  nodes: readonly HierarchyNode[];
  place: HierarchyNode | null;
  onPick: (place: HierarchyNode | null) => void;
  /** Offers the top level too. */
  top?: boolean | undefined;
}

function Places({ nodes, place, onPick, top = false }: PlacesProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());

  return (
    <SelectableTree
      expandedIds={expanded}
      forceExpanded={false}
      nodes={nodes}
      onSelect={onPick}
      onToggle={(id) => {
        setExpanded((now) => {
          const next = new Set(now);
          if (!next.delete(id)) next.add(id);

          return next;
        });
      }}
      root={
        top
          ? {
              label: TOP_LEVEL,
              hint: 'Puts it at the top level',
              selected: place === null,
              onSelect: () => {
                onPick(null);
              },
            }
          : undefined
      }
      selected={place === null ? null : { type: place.type, id: place.id }}
    />
  );
}

function NoteMock({ roots, onClose }: { roots: readonly HierarchyNode[]; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const [place, setPlace] = useState(() => inboxOf(roots));
  const [choosing, setChoosing] = useState(false);
  const [title, setTitle] = useState('');

  return (
    <Modal
      animationType="slide"
      navigationBarTranslucent
      onRequestClose={onClose}
      statusBarTranslucent
      visible
    >
      <ComposerFrame
        backdrop={
          <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0 }}>
            <WritingScene
              height={insets.top + COMPOSER_HEADER_HEIGHT + PLACE_ROOM + radii.sheet}
              subject={{
                kind: 'new',
                place: place === null ? undefined : { kind: place.type, id: place.id },
              }}
            />
          </View>
        }
        bar={null}
        leading={<IconButton icon={X} label="Close" onPress={onClose} />}
        status={
          <View className="flex-row items-center">
            <View className="flex-1">
              <ComposerStatus>Mock, saves nothing</ComposerStatus>
            </View>
            <SavePill disabled={title.trim() === ''} label="Save" onPress={onClose} />
          </View>
        }
      >
        <View className="flex-row px-5 pt-1" style={{ height: PLACE_ROOM }}>
          <PlacePill
            onPress={() => {
              setChoosing(true);
            }}
            place={place}
          />
        </View>
        <View
          className="flex-1 bg-canvas p-5"
          style={{ borderTopLeftRadius: radii.sheet, borderTopRightRadius: radii.sheet }}
        >
          <TextInput
            accessibilityLabel="Note title"
            className="font-heading text-[26px] leading-[32px] text-ink"
            onChangeText={setTitle}
            placeholder="Title"
            placeholderTextColor={colors.inkSoft}
            value={title}
          />
        </View>
      </ComposerFrame>
      <Sheet
        className="gap-4 px-5 pb-4"
        label="the destination sheet"
        onClose={() => {
          setChoosing(false);
        }}
        snapHeight={560}
        visible={choosing}
      >
        <SheetHeader
          onClose={() => {
            setChoosing(false);
          }}
          subtitle={`In ${place?.title ?? TOP_LEVEL} now.`}
          title="Choose a place"
        />
        <SheetBody className="flex-1">
          <Places
            nodes={roots}
            onPick={(picked) => {
              setPlace(picked);
              setChoosing(false);
            }}
            place={place}
          />
        </SheetBody>
      </Sheet>
    </Modal>
  );
}

function ContainerMock({
  kind,
  roots,
  onClose,
}: {
  kind: 'project' | 'area';
  roots: readonly HierarchyNode[];
  onClose: () => void;
}) {
  const [place, setPlace] = useState(() => (kind === 'project' ? inboxOf(roots) : null));
  const [choosing, setChoosing] = useState(false);
  const [title, setTitle] = useState('');
  // Inbox holds projects, never areas.
  const areas = areasIn(roots).filter((node) => kind === 'project' || node.systemRole !== 'inbox');

  return (
    <Sheet className="px-5 pt-1" label={`New ${kind}`} onClose={onClose} visible>
      <SheetHeader
        leading={
          choosing ? (
            <IconButton
              icon={ChevronLeft}
              label={`Back to the new ${kind}`}
              onPress={() => {
                setChoosing(false);
              }}
            />
          ) : undefined
        }
        onClose={onClose}
        title={choosing ? 'Choose a place' : `New ${kind}`}
      />
      <View className="gap-5 pt-5" style={{ flexShrink: 1 }}>
        {choosing ? (
          <SheetBody>
            <Places
              nodes={areas}
              onPick={(picked) => {
                setPlace(picked);
                setChoosing(false);
              }}
              place={place}
              top={kind === 'area'}
            />
          </SheetBody>
        ) : (
          <>
            <View className="flex-row items-center gap-3">
              <View className="h-12 w-12 items-center justify-center rounded-tile bg-primary-soft">
                <KindGlyph kind={kind} size={30} />
              </View>
              <TextInput
                accessibilityLabel={`${kind} title`}
                className="min-w-0 flex-1 font-heading text-[24px] leading-[30px] text-ink"
                onChangeText={setTitle}
                placeholder={`Name this ${kind}`}
                placeholderTextColor={colors.inkSoft}
                value={title}
              />
            </View>
            <View className="flex-row items-center gap-3">
              <View className="flex-1 flex-row">
                <PlacePill
                  onPress={() => {
                    setChoosing(true);
                  }}
                  place={place}
                />
              </View>
              <SavePill disabled={title.trim() === ''} label="Save" onPress={onClose} />
            </View>
          </>
        )}
      </View>
    </Sheet>
  );
}
