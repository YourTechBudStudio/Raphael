/**
 * Temporary: files mock for story #24. Several files, one place, one press.
 *
 * It is the new-note screen's own frame, so what is known there holds here: where it goes is the chip in
 * the landscape, and the button that commits is at the top right.
 */

import { Camera, ChevronDown, File, Images, MapPin, X, type LucideIcon } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { Modal, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  Chip,
  colors,
  COMPOSER_HEADER_HEIGHT,
  ComposerFrame,
  ComposerStatus,
  confirmDiscard,
  floatingPillShadow,
  gutter,
  IconButton,
  PressableFeedback,
  radii,
  SavePill,
} from '../../../../ui';
import { WritingScene } from '../WritingScene';
import { CornerButton } from './FileCard';
import { FileFace } from './FileFace';
import { clashesIn, named, takenIn } from './mock-clashes.ts';
import type { MockFile, Source } from './mock-files.ts';
import { pickedFrom, placeById, type HomeItem } from './mock-home.ts';
import { NameTakenSheet } from './NameTakenSheet';
import { PlaceSheet } from './PlaceSheet';

const PLACE_ROOM = 64;
const SHEET_GONE_MS = 350;
const GAP = 10;
const SOURCES: readonly { source: Source; icon: LucideIcon; label: string }[] = [
  { source: 'camera', icon: Camera, label: 'Camera' },
  { source: 'photos', icon: Images, label: 'Photos' },
  { source: 'files', icon: File, label: 'Files' },
];

const counted = (count: number) => `${String(count)} ${count === 1 ? 'file' : 'files'}`;

export interface AddFilesPageProps {
  visible: boolean;
  /** Where it was opened from, already chosen. Null from Home. */
  startIn: number | null;
  onClose: () => void;
  /** What is already there, to check names against. */
  items: readonly HomeItem[];
  onAdd: (files: readonly MockFile[], placeId: number, replaced: readonly string[]) => void;
  /** Everything is settled. `count` files went in altogether. */
  onDone: (count: number, placeId: number) => void;
}

export function AddFilesPage({
  visible,
  startIn,
  items,
  onClose,
  onAdd,
  onDone,
}: AddFilesPageProps) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [files, setFiles] = useState<readonly MockFile[]>([]);
  const [placeId, setPlaceId] = useState<number | null>(startIn);
  const [choosing, setChoosing] = useState(false);
  const [settling, setSettling] = useState(false);
  // Files with free names go at once, so only the ones needing an answer wait for it.
  const [sent, setSent] = useState(0);
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(leaving.current);
    },
    [],
  );
  const place = placeById(placeId);
  const clashes = placeId === null ? [] : clashesIn(files, items, placeId);
  const taken = placeId === null ? new Set<string>() : takenIn(items, placeId);
  const columns = 3;
  const side = Math.floor((width - gutter * 2 - GAP * (columns - 1)) / columns);

  useEffect(() => {
    if (!visible) return;
    setFiles([]);
    setSettling(false);
    setSent(0);
    setPlaceId(startIn);
  }, [visible, startIn]);

  const close = () => {
    if (files.length === 0) {
      onClose();

      return;
    }
    void confirmDiscard({
      title: `Leave without adding ${counted(files.length)}?`,
      message: 'Photos you took here are not kept anywhere else.',
      keepLabel: 'Stay',
      discardLabel: 'Leave',
    }).then((confirmed) => {
      if (confirmed) onClose();
    });
  };
  const add = () => {
    if (place === undefined) return;
    const waiting = new Set(clashes.map((clash) => clash.file.id));
    const free = named(
      files.filter((file) => !waiting.has(file.id)),
      taken,
    );

    if (free.length > 0) onAdd(free, place.id, []);
    if (waiting.size === 0) {
      onDone(free.length, place.id);

      return;
    }
    setFiles(clashes.map((clash) => clash.file));
    setSent(free.length);
    setSettling(true);
  };
  const subject = {
    kind: 'new',
    place: place === undefined ? undefined : { kind: place.type, id: place.id },
  } as const;

  return (
    <Modal animationType="slide" onRequestClose={close} statusBarTranslucent visible={visible}>
      <ComposerFrame
        backdrop={
          <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0 }}>
            <WritingScene
              height={insets.top + COMPOSER_HEADER_HEIGHT + PLACE_ROOM + radii.sheet}
              subject={subject}
            />
          </View>
        }
        bar={
          <View className="flex-row gap-2.5 px-5">
            {SOURCES.map(({ source, icon: Icon, label }) => (
              <PressableFeedback
                accessibilityHint={
                  source === 'camera'
                    ? 'Takes a photo and adds it here'
                    : 'Adds as many as you choose'
                }
                accessibilityLabel={label}
                className="items-center justify-center gap-1 rounded-card border border-line bg-canvas py-3"
                hitSlop={0}
                key={source}
                onPress={() => {
                  const picked = pickedFrom(source);

                  setFiles((now) => [...now, ...picked]);
                }}
                stateLayerColor={colors.primary}
                style={{ flex: 1, borderRadius: radii.card, boxShadow: floatingPillShadow }}
                testID={`mock-from-${source}`}
                treatment="button"
              >
                <Icon color={colors.primary} size={24} strokeWidth={2} />
                <Text className="font-body-semibold text-[15px] text-ink">{label}</Text>
              </PressableFeedback>
            ))}
          </View>
        }
        leading={<IconButton icon={X} label="Close" onPress={close} />}
        status={
          <View className="flex-row items-center">
            <View className="flex-1">
              <ComposerStatus>
                {files.length === 0
                  ? 'Nothing chosen yet'
                  : place === undefined
                    ? `${counted(files.length)} · choose where they go`
                    : counted(files.length)}
              </ComposerStatus>
            </View>
            <SavePill
              accessibilityHint="Uploads these files to the chosen place"
              disabled={files.length === 0 || place === undefined}
              label={files.length === 0 ? 'Add' : `Add ${String(files.length)}`}
              onPress={add}
              testID="mock-add"
            />
          </View>
        }
      >
        <View className="flex-row px-5 pt-1" style={{ height: PLACE_ROOM }}>
          <Chip
            accessibilityHint="Chooses the area or project these files go in"
            icon={place === undefined ? MapPin : undefined}
            label={place?.title ?? 'Choose a place'}
            mark={place === undefined ? undefined : { kind: place.type, id: place.id }}
            onPress={() => {
              setChoosing(true);
            }}
            style={{ flexShrink: 1 }}
            testID="mock-place"
            trailingIcon={ChevronDown}
          />
        </View>
        <View
          className="flex-1 overflow-hidden bg-canvas"
          style={{ borderTopLeftRadius: radii.sheet, borderTopRightRadius: radii.sheet }}
        >
          <ScrollView contentContainerStyle={{ padding: gutter, paddingBottom: 32, gap: 16 }}>
            <Text
              accessibilityRole="header"
              className="font-heading text-[26px] leading-[32px] text-ink"
            >
              Add files
            </Text>
            {files.length === 0 ? (
              <Text className="max-w-[320px] font-body text-[17px] leading-[25px] text-ink-soft">
                Take or choose as many as you like. They all go to the same place.
              </Text>
            ) : (
              <View className="flex-row flex-wrap" style={{ gap: GAP }}>
                {files.map((file) => (
                  <View key={file.id} style={{ width: side }}>
                    <View
                      accessibilityLabel={`${file.name}, ${file.size}`}
                      accessible
                      className="overflow-hidden rounded-card border border-line"
                    >
                      <FileFace file={file} height={side} iconSize={32} radius={0} width="100%" />
                      {file.photo === undefined ? (
                        <View className="absolute inset-x-0 bottom-0 px-2 pb-1.5">
                          <Text
                            className="text-center font-body-medium text-[13px] leading-[16px] text-ink"
                            ellipsizeMode="middle"
                            numberOfLines={1}
                          >
                            {file.name}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    <View className="absolute right-0 top-0">
                      <CornerButton
                        icon="remove"
                        label={`Remove ${file.name}`}
                        onPress={() => {
                          setFiles((now) => now.filter((it) => it.id !== file.id));
                        }}
                      />
                    </View>
                  </View>
                ))}
              </View>
            )}
          </ScrollView>
        </View>
      </ComposerFrame>
      <PlaceSheet
        onChoose={(id) => {
          setPlaceId(id);
          setChoosing(false);
        }}
        onClose={() => {
          setChoosing(false);
        }}
        placeId={placeId}
        subtitle="An area or a project."
        title="Choose a place"
        visible={choosing}
      />
      <NameTakenSheet
        clashes={clashes}
        onClose={() => {
          setSettling(false);
        }}
        onDone={(settled, replaced) => {
          if (place === undefined) return;
          setSettling(false);
          // iOS strands a blank page when a sheet and the page it sits on are dismissed together.
          leaving.current = setTimeout(() => {
            if (settled.length > 0) onAdd(settled, place.id, replaced);
            onDone(sent + settled.length, place.id);
          }, SHEET_GONE_MS);
        }}
        subtitle={`In ${place?.title ?? ''}.${
          sent === 0
            ? ''
            : sent === 1
              ? ' The other one is uploading.'
              : ` The other ${String(sent)} are uploading.`
        }`}
        taken={taken}
        visible={settling}
      />
    </Modal>
  );
}
