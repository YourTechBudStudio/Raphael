import { X } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Text, TextInput, View } from 'react-native';

import type { ContainerRef, ContainerType } from '../../../infrastructure/api/contracts';
import {
  Chip,
  colors,
  IconButton,
  KIND_ICONS,
  SavePill,
  SearchField,
  Sheet,
  SheetBody,
  SheetHeader,
  WaitingLine,
} from '../../../ui';
import { filterTree, SelectableTree } from '../../browse';
import {
  ancestorsOf,
  destinationFor,
  HierarchyError,
  HierarchyStale,
  useContainerDraft,
  useHierarchy,
  type HierarchyNode,
} from '../../collections';

export interface DestinationSheetProps {
  visible: boolean;
  /** Changes per opening, so each opening gets a fresh form. */
  sessionId: number;
  selected: ContainerRef | null;
  /** The chosen place. Persisting it is the caller's, and it may refuse. */
  onSelect: (destination: ContainerRef) => void;
  onClose: () => void;
}

const SUBTITLE_UNCHOSEN = 'An area or a project.';

/** Said over the title field. It is made straight away, whether or not the note is ever saved. */
const createdNote = (type: ContainerType, place: string | null): string =>
  place === null && type === 'project'
    ? 'Tap the area it goes in.'
    : `Goes ${place === null ? 'at the top level' : `in ${place}`}. It’s made straight away.`;

/** Said when a new container did not reach the server: it is kept, and Unfinished has it. */
const KEPT_NOTE = 'Couldn’t save it yet. It’s kept in Unfinished and will keep trying.';

/**
 * Where does this go?
 *
 * The same tree Browse draws, as radios. A note started inside an area or a project arrives with that
 * place already checked; one started without an implied container defaults to Inbox.
 *
 * Because the draft is durable, this sheet can no longer lose writing. Cancelling, a failed create
 * and a refused create all leave the earlier selection and everything written exactly where they
 * were - a hierarchy that will not load is a hierarchy that will not load, not a reason to forget
 * where a note was going.
 *
 * Creating here goes through `collections`' container draft, and the copy says so: the container is
 * made whether or not the note is ever saved.
 */
export function DestinationSheet({
  visible,
  sessionId,
  selected,
  onSelect,
  onClose,
}: DestinationSheetProps) {
  const tree = useHierarchy();
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set());
  const [creating, setCreating] = useState<ContainerType | null>(null);
  /** Counts forms, so each New area or New project press is its own draft. */
  const [form, setForm] = useState(0);
  /** The area tapped for a new project, when nothing already chosen says where it goes. */
  const [within, setWithin] = useState<HierarchyNode | null>(null);
  /** A new container is on its way to the server, so where it goes can no longer change. */
  const [held, setHeld] = useState(false);
  // Read when an answer arrives: one that comes after the sheet has closed chooses nothing.
  const showing = useRef(visible);
  showing.current = visible;
  const hierarchy = tree.hierarchy;
  const roots = hierarchy?.roots ?? [];
  const filtering = query.trim() !== '';
  const nodes = useMemo(() => filterTree(roots, query), [roots, query]);

  // The chosen place and everything above it opens, so the check is on screen when the sheet does.
  const ancestorIds = useMemo(
    () => ancestorsOf(hierarchy, selected?.id ?? null).map((step) => step.id),
    [hierarchy, selected],
  );

  useEffect(() => {
    if (!visible || ancestorIds.length === 0) return;

    setExpanded((current) => new Set([...current, ...ancestorIds]));
  }, [visible, ancestorIds]);

  useEffect(() => {
    setCreating(null);
    setWithin(null);
    setQuery('');
  }, [sessionId]);

  const selectedNode = selected === null ? null : (hierarchy?.byId.get(selected.id) ?? null);
  const subtitle = selectedNode === null ? SUBTITLE_UNCHOSEN : `In ${selectedNode.title} now.`;

  /**
   * Where a new container goes, from what is selected and nothing else.
   *
   * The selected area, or the area a selected project lives in, the same as the create buttons on
   * that project's page. With nothing selected (or when Inbox is selected, since Inbox cannot hold
   * sub-areas), a new area goes to the top level.
   *
   * New project needs an area to sit in either way, because the root holds only areas.
   */
  const area =
    within ?? ancestorsOf(hierarchy, selected?.id ?? null).findLast((step) => step.type === 'area');
  const areaForNewArea = area?.systemRole === 'inbox' ? undefined : area;
  const targetArea = creating === 'area' ? areaForNewArea : area;
  const insideArea = targetArea?.id ?? null;

  const startCreating = (type: ContainerType) => {
    setForm((value) => value + 1);
    setWithin(null);
    setCreating(type);
  };

  return (
    <Sheet
      className="gap-4 px-5 pb-4"
      label="the destination sheet"
      onClose={onClose}
      snapHeight={560}
      testID="destination-sheet"
      visible={visible}
    >
      <SheetHeader onClose={onClose} subtitle={subtitle} title="Choose a place" />

      <SearchField
        accessibilityLabel="Filter areas and projects"
        onChangeText={setQuery}
        onClear={() => {
          setQuery('');
        }}
        placeholder="Find an area or project"
        value={query}
      />

      <SheetBody className="flex-1">
        <HierarchyStale className="mb-3" tree={tree} />
        {tree.isError && hierarchy === undefined ? (
          <HierarchyError
            title="Areas and projects did not load. Where this is going has not changed."
            tree={tree}
          />
        ) : hierarchy === undefined ? (
          <WaitingLine>Loading areas and projects…</WaitingLine>
        ) : nodes.length === 0 ? (
          <Text className="font-body text-[15px] leading-[22px] text-ink-soft">
            {filtering
              ? 'Nothing here matches that. Try a shorter word.'
              : 'No areas or projects yet. Make one below.'}
          </Text>
        ) : (
          <SelectableTree
            expandedIds={expanded}
            forceExpanded={filtering}
            nodes={nodes}
            onSelect={(node: HierarchyNode) => {
              // A new project is waiting to be told its area, so this answers that instead.
              if (!held && creating === 'project' && node.type === 'area') {
                setWithin(node);

                return;
              }
              // One already on its way keeps its place and is sent from Unfinished. Letting go of its
              // form is what stops a late answer from replacing this choice.
              if (held) {
                setCreating(null);
                setWithin(null);
              }
              onSelect({ type: node.type, id: node.id });
            }}
            onToggle={(id) => {
              setExpanded((current) => {
                const next = new Set(current);
                if (!next.delete(id)) next.add(id);

                return next;
              });
            }}
            selected={within === null ? selected : { type: within.type, id: within.id }}
          />
        )}
      </SheetBody>

      {creating === null ? (
        <View className="flex-row gap-2">
          <Chip
            // The hint names where it will actually go. Saying "inside the chosen one" while a
            // project is selected would describe a placement this sheet does not make.
            accessibilityHint={
              areaForNewArea === undefined
                ? 'Creates an area at the top level'
                : `Creates an area inside ${areaForNewArea.title}`
            }
            label="New area"
            icon={KIND_ICONS.area}
            onPress={() => {
              startCreating('area');
            }}
          />
          <Chip
            accessibilityHint={
              area === undefined ? 'Then asks which area' : `Creates a project inside ${area.title}`
            }
            label="New project"
            icon={KIND_ICONS.project}
            onPress={() => {
              startCreating('project');
            }}
          />
        </View>
      ) : (
        <InlineCreate
          containerType={creating}
          key={form}
          onCancel={() => {
            setCreating(null);
            setWithin(null);
          }}
          onCreated={(container) => {
            if (showing.current) onSelect(container);
          }}
          onHeld={setHeld}
          parentAreaId={insideArea}
          place={targetArea?.title ?? null}
        />
      )}
    </Sheet>
  );
}

interface InlineCreateProps {
  containerType: ContainerType;
  parentAreaId: number | null;
  /** Its name, for the sentence that says where this will be. */
  place: string | null;
  onCreated: (container: ContainerRef) => void;
  /** Whether its request is out, or will be retried. */
  onHeld: (held: boolean) => void;
  onCancel: () => void;
}

/** A title and Create, inside the sheet. Nothing is navigated to: the new place is selected. */
function InlineCreate({
  containerType,
  parentAreaId,
  place,
  onCreated,
  onHeld,
  onCancel,
}: InlineCreateProps) {
  const draft = useContainerDraft({ draftId: null, containerType, parentAreaId });
  const [title, setTitle] = useState('');
  const [kept, setKept] = useState(false);
  const [unwritable, setUnwritable] = useState(false);
  const titleInput = useRef<TextInput>(null);

  useEffect(() => {
    const timer = setTimeout(() => titleInput.current?.focus(), 0);

    return () => {
      clearTimeout(timer);
    };
  }, []);

  const held = draft.saving || draft.row?.status === 'pending';
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    onHeld(held);

    return () => {
      onHeld(false);
    };
  }, [held, onHeld]);

  const ready = title.trim() !== '' && (containerType === 'area' || parentAreaId !== null);

  const create = () => {
    if (draft.saving || !ready) return;

    void draft
      .save({ title, destination: destinationFor(containerType, parentAreaId) })
      .then((outcome) => {
        if (!mounted.current) return;
        if (outcome.kind === 'created') onCreated(outcome.container);
        setKept(outcome.kind === 'kept');
        setUnwritable(outcome.kind === 'unwritable');
      });
  };

  const refusal = draft.row?.status === 'refused' ? `Not saved: ${draft.row.error ?? ''}` : null;

  return (
    <View className="gap-2">
      <Text className="font-body text-[14px] leading-[20px] text-ink-soft">
        {createdNote(containerType, place)}
      </Text>
      <View className="flex-row items-center gap-2">
        <TextInput
          accessibilityLabel={containerType === 'area' ? 'Area title' : 'Project title'}
          className="h-11 flex-1 rounded-full border border-line bg-canvas px-4 font-body text-[16px] text-ink"
          editable={!draft.saving}
          onChangeText={(value) => {
            setTitle(value);
            draft.write({ title: value });
          }}
          onSubmitEditing={create}
          placeholder={containerType === 'area' ? 'New area' : 'New project'}
          placeholderTextColor={colors.inkSoft}
          ref={titleInput}
          returnKeyType="done"
          value={title}
        />
        <SavePill
          accessibilityHint={`Creates this ${containerType} on your server`}
          disabled={draft.saving || !ready}
          label={draft.saving ? 'Saving…' : 'Create'}
          onPress={create}
        />
        <IconButton
          icon={X}
          label="Cancel"
          onPress={() => {
            void draft.leave({ title }).then((left) => {
              if (left === 'unwritable') setUnwritable(true);
              else onCancel();
            });
          }}
        />
      </View>
      {refusal === null ? null : (
        <Text accessibilityLiveRegion="assertive" className="font-body text-[15px] text-danger">
          {refusal}
        </Text>
      )}
      {unwritable ? (
        <Text accessibilityLiveRegion="assertive" className="font-body text-[15px] text-danger">
          Couldn’t save on this phone.
        </Text>
      ) : null}
      {kept && refusal === null ? (
        <Text
          accessibilityLiveRegion="assertive"
          className="font-body text-[15px] leading-[22px] text-ink"
        >
          {draft.problem === 'slug' ? 'The title needs a letter or number.' : KEPT_NOTE}
        </Text>
      ) : null}
    </View>
  );
}
