import type { ContainerType } from '@raphael/contracts/nodes';
import { ChevronDown, ChevronLeft, Layers, MapPin } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { Keyboard, Text, TextInput, View } from 'react-native';

import type { ContainerRef } from '../../../infrastructure/api/contracts';
import {
  Chip,
  colors,
  IconButton,
  KindGlyph,
  SavePill,
  Sheet,
  SheetHeader,
  useSettledFocus,
} from '../../../ui';
import { announce, type CreateProblem, type UnsentRow } from '../../unsent';
import { destinationFor, useContainerDraft } from '../client/container-creation';
import { inboxOf } from '../client/hierarchy';
import { containerLookup, useHierarchy } from '../client/queries';
import { TOP_LEVEL } from './place-copy';
import { PlaceList } from './PlaceList';

const NOUN = { area: 'area', project: 'project' } as const;

/** What the header says under the title, when there is something to say that the form does not. */
const subtitleFor = (
  row: UnsentRow | undefined,
  problem: CreateProblem | null,
  saving: boolean,
) => {
  if (saving) return 'Saving…';
  if (row?.status === 'pending') return 'Couldn’t save · will retry';
  if (problem === 'slug') return 'The title needs a letter or number to save';

  return undefined;
};

export interface NewContainerSheetProps {
  visible: boolean;
  /** A kept draft to reopen, or null for a new one. */
  draftId: string | null;
  containerType: ContainerType;
  /**
   * The area it starts in. Null is the top level for an area; for a project, null defaults to Inbox
   * when `defaultToInbox` is true, or asks before Save when false.
   */
  parentAreaId: number | null;
  /** True when opened with no implied container; false when started on a project whose parent area is unknown. */
  defaultToInbox?: boolean | undefined;
  onClose: () => void;
  onCreated: (container: ContainerRef) => void;
  /** Closes this one, keeping what was written, and starts an area. */
  onNewArea: () => void;
}

/**
 * Creating an area or a project: a title, and where it goes.
 *
 * The title comes first, because it is what someone arrives with. Where it goes is a pill beside
 * Save, filled in when the screen already said, and pressing it turns the sheet to the list of areas
 * and back without losing what was typed.
 *
 * Closing keeps anything written as a draft in Unfinished; a Save that cannot reach the server keeps
 * trying from there.
 */
export function NewContainerSheet({
  visible,
  draftId,
  containerType,
  parentAreaId,
  defaultToInbox = true,
  onClose,
  onCreated,
  onNewArea,
}: NewContainerSheetProps) {
  const tree = useHierarchy();
  const defaultAreaId =
    parentAreaId ??
    (containerType === 'project' && defaultToInbox ? (inboxOf(tree.hierarchy)?.id ?? null) : null);
  const [picked, setPicked] = useState<{ readonly areaId: number | null } | null>(null);
  const draft = useContainerDraft({
    draftId,
    containerType,
    parentAreaId: picked === null ? defaultAreaId : picked.areaId,
  });
  const [title, setTitle] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [unwritable, setUnwritable] = useState(false);
  const titleInput = useRef<TextInput>(null);
  const noun = NOUN[containerType];
  const { row } = draft;

  const kept = row?.destination;
  const placeId =
    picked !== null
      ? picked.areaId
      : kept === undefined || kept === null
        ? defaultAreaId
        : 'root' in kept
          ? null
          : kept.id;
  const place = containerLookup(tree)(placeId ?? 0);
  const placed = placeId !== null || containerType === 'area';

  useSettledFocus(titleInput, visible && !choosing);

  const onScreen = () => ({
    title: title ?? row?.title ?? '',
    description: row?.description ?? '',
    destination: destinationFor(containerType, placeId),
  });

  const retrying = row?.status === 'pending';
  // From what is on screen: the row catches up a moment after each keystroke.
  const written = (title ?? row?.title ?? '').trim() !== '';
  const savable = !draft.saving && placed && (written || retrying);

  const save = () => {
    if (!savable) return;

    void draft.save(onScreen()).then((outcome) => {
      setUnwritable(outcome.kind === 'unwritable');
      if (outcome.kind === 'created') onCreated(outcome.container);
    });
  };

  const close = (then: () => void = onClose) => {
    if (draft.saving) return;

    void draft.leave(onScreen()).then((left) => {
      // What is on screen did not reach this phone, so the sheet stays and says so.
      if (left === 'unwritable') {
        setChoosing(false);
        setUnwritable(true);

        return;
      }
      if (left === 'kept') {
        announce(
          row?.status === 'pending'
            ? 'Kept in Unfinished. It will keep trying.'
            : 'Kept in Unfinished as a draft.',
        );
      }
      then();
    });
  };

  const pick = (areaId: number | null) => {
    setPicked({ areaId });
    setChoosing(false);
    // Without a row there is nothing to move: the first keystroke makes one, already there.
    if (row !== undefined) draft.write({ destination: destinationFor(containerType, areaId) });
  };

  return (
    <Sheet
      className="px-5 pt-1"
      label={`New ${noun}`}
      onClose={() => {
        close();
      }}
      visible={visible}
    >
      <SheetHeader
        leading={
          choosing ? (
            <IconButton
              icon={ChevronLeft}
              label={`Back to the new ${noun}`}
              onPress={() => {
                setChoosing(false);
              }}
            />
          ) : undefined
        }
        onClose={() => {
          close();
        }}
        subtitle={choosing ? undefined : subtitleFor(row, draft.problem, draft.saving)}
        title={choosing ? 'Choose a place' : `New ${noun}`}
      />
      <View className="gap-5 pt-5" style={{ flexShrink: 1 }}>
        {choosing ? (
          <PlaceList
            containerType={containerType}
            onNewArea={() => {
              close(onNewArea);
            }}
            onPick={pick}
            selected={placed ? placeId : undefined}
          />
        ) : (
          <>
            <View className="flex-row items-center gap-3">
              <View className="h-12 w-12 items-center justify-center rounded-tile bg-primary-soft">
                <KindGlyph kind={containerType} size={30} />
              </View>
              <TextInput
                accessibilityLabel={`${noun.charAt(0).toUpperCase()}${noun.slice(1)} title`}
                className="min-w-0 flex-1 font-heading text-[24px] leading-[30px] text-ink"
                editable={!draft.saving}
                onChangeText={(value) => {
                  setTitle(value);
                  draft.write({ title: value });
                }}
                onSubmitEditing={save}
                placeholder={containerType === 'area' ? 'Name this area' : 'Name this project'}
                placeholderTextColor={colors.inkSoft}
                ref={titleInput}
                returnKeyType="done"
                value={title ?? row?.title ?? ''}
              />
            </View>

            {unwritable ? (
              <Text
                accessibilityLiveRegion="assertive"
                className="font-body text-[15px] text-danger"
              >
                Couldn’t save on this phone.
              </Text>
            ) : row?.status === 'refused' ? (
              <Text
                accessibilityLiveRegion="assertive"
                className="font-body text-[15px] text-danger"
              >
                {`Not saved: ${row.error ?? ''}`}
              </Text>
            ) : null}

            <View className="flex-row items-center gap-3">
              <View className="flex-1 flex-row">
                <Chip
                  accessibilityHint={`Chooses the area this ${noun} goes in`}
                  accessibilityLabel={
                    place !== undefined
                      ? `Goes in ${place.title}`
                      : placeId !== null
                        ? 'Goes in a chosen area'
                        : placed
                          ? 'Goes at the top level'
                          : `Choose where this ${noun} goes`
                  }
                  disabled={draft.saving || retrying}
                  icon={place !== undefined ? undefined : placed ? Layers : MapPin}
                  label={
                    place?.title ??
                    (placeId !== null ? 'Chosen area' : placed ? TOP_LEVEL : 'Where does it go?')
                  }
                  mark={
                    place === undefined
                      ? undefined
                      : { kind: place.systemRole ?? place.type, id: place.id }
                  }
                  onPress={() => {
                    Keyboard.dismiss();
                    setChoosing(true);
                  }}
                  style={{ flexShrink: 1 }}
                  testID="container-place"
                  trailingIcon={ChevronDown}
                />
              </View>
              <SavePill
                accessibilityHint={`Creates this ${noun} on your server`}
                disabled={!savable}
                label={draft.saving ? 'Saving…' : retrying ? 'Try now' : 'Save'}
                onPress={save}
              />
            </View>
          </>
        )}
      </View>
    </Sheet>
  );
}
