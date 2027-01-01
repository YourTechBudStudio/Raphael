import { Camera, ChevronDown, File, Images, MapPin, X, type LucideIcon } from 'lucide-react-native';
import { useState } from 'react';
import { Modal, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { ContainerRef } from '../../../infrastructure/api/contracts';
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
  Snackbar,
  TOUCH_TARGET,
} from '../../../ui';
import { FileFace, fileTypeOf, NameTakenSheet, type FileSource } from '../../files';
import { useAddFiles, type ChosenFile } from '../client/add-files.ts';
import { useDestinationName, useInboxRef, usePlaceMark } from '../client/destinations.ts';
import { DestinationSheet } from './DestinationSheet';
import {
  ADD_FILES_INTRO,
  ADD_FILES_TITLE,
  addNamesSubtitle,
  CHECKING_NAMES,
  CHOOSE_PLACE,
  chosenStatus,
  COPYING_FILES,
  LEAVE_BODY,
  LEAVE_TITLE,
} from './files-copy.ts';
import { WritingScene } from './WritingScene';

/** The place chip's row, over the landscape. */
const PLACE_ROOM = 64;
const GAP = 10;
const COLUMNS = 3;
/** Past this a file's name has no room in a third of the width. */
const TWO_COLUMNS_FONT_SCALE = 1.3;
const SOURCES: readonly { source: FileSource; icon: LucideIcon; label: string; hint: string }[] = [
  { source: 'camera', icon: Camera, label: 'Camera', hint: 'Takes a photo and adds it here' },
  { source: 'photos', icon: Images, label: 'Photos', hint: 'Adds as many as you choose' },
  { source: 'files', icon: File, label: 'Files', hint: 'Adds as many as you choose' },
];

export interface AddFilesScreenProps {
  visible: boolean;
  /** Where it was opened from, already chosen. Null asks. */
  startIn: ContainerRef | null;
  onClose: () => void;
}

/**
 * Several files, one place, one press. It is the new-note screen's own frame, so what is known there
 * holds here: where they go is the chip in the landscape, and the button that commits is at the top
 * right.
 *
 * Nothing leaves this page, or is kept by the app, until Add.
 */
export function AddFilesScreen({ visible, startIn, onClose }: AddFilesScreenProps) {
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const nameOf = useDestinationName();
  const markOf = usePlaceMark();
  const inbox = useInboxRef();
  const [picked, setPicked] = useState<ContainerRef | null>(null);
  const place = picked ?? startIn ?? inbox;
  const placeMark = markOf(place);
  const [choosing, setChoosing] = useState(false);
  const [opening, setOpening] = useState(0);
  const name = nameOf(place);
  const adding = useAddFiles({
    place,
    placeName: name.leaf ?? 'the chosen place',
    onDone: onClose,
  });
  const { files, phase } = adding;
  const { cancel } = adding;
  const busy = phase !== 'idle';
  const columns = fontScale >= TWO_COLUMNS_FONT_SCALE ? 2 : COLUMNS;
  const side = Math.floor((width - gutter * 2 - GAP * (columns - 1)) / columns);

  const close = () => {
    // Copying is short, and stopping halfway would leave some of them added.
    if (phase === 'copying') return;
    if (files.length === 0) {
      onClose();

      return;
    }
    // Before asking, or the files could go while the question is up.
    cancel();
    void confirmDiscard({
      title: LEAVE_TITLE(files.length),
      message: LEAVE_BODY,
      keepLabel: 'Stay',
      discardLabel: 'Leave',
    }).then((confirmed) => {
      if (confirmed) onClose();
    });
  };

  return (
    <Modal
      animationType="slide"
      navigationBarTranslucent
      onRequestClose={close}
      statusBarTranslucent
      visible={visible}
    >
      <ComposerFrame
        backdrop={
          <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0 }}>
            <WritingScene
              height={insets.top + COMPOSER_HEADER_HEIGHT + PLACE_ROOM + radii.sheet}
              subject={{
                kind: 'new',
                place: placeMark,
              }}
            />
          </View>
        }
        bar={
          <View className="flex-row gap-2.5 px-5">
            {SOURCES.map(({ source, icon: Icon, label, hint }) => (
              <PressableFeedback
                accessibilityHint={hint}
                accessibilityLabel={label}
                className="items-center justify-center gap-1 rounded-card border border-line bg-canvas py-3"
                disabled={busy}
                hitSlop={0}
                key={source}
                onPress={() => {
                  adding.pick(source);
                }}
                stateLayerColor={colors.primary}
                style={{ flex: 1, borderRadius: radii.card, boxShadow: floatingPillShadow }}
                testID={`add-from-${source}`}
                treatment="button"
              >
                <Icon color={colors.primary} size={24} strokeWidth={2} />
                <Text
                  className="font-body-semibold text-[15px] text-ink"
                  maxFontSizeMultiplier={1.5}
                >
                  {label}
                </Text>
              </PressableFeedback>
            ))}
          </View>
        }
        leading={
          <IconButton
            disabled={phase === 'copying'}
            icon={X}
            label="Close"
            onPress={close}
            testID="add-files-close"
          />
        }
        status={
          <View className="flex-row items-center">
            <View className="flex-1">
              <ComposerStatus>
                {phase === 'checking'
                  ? CHECKING_NAMES
                  : phase === 'copying'
                    ? COPYING_FILES
                    : chosenStatus(files.length, place !== null)}
              </ComposerStatus>
            </View>
            <SavePill
              accessibilityHint="Uploads these files to the chosen place"
              disabled={busy || files.length === 0 || place === null}
              label={files.length === 0 ? 'Add' : `Add ${String(files.length)}`}
              onPress={adding.add}
              testID="add-files-add"
            />
          </View>
        }
      >
        <View className="flex-row px-5 pt-1" style={{ height: PLACE_ROOM }}>
          <Chip
            accessibilityHint="Chooses the area or project these files go in"
            accessibilityLabel={
              place === null ? CHOOSE_PLACE : `Going to ${name.spoken ?? name.chip ?? ''}`
            }
            icon={place === null ? MapPin : undefined}
            label={name.chip ?? CHOOSE_PLACE}
            mark={placeMark}
            onPress={() => {
              if (busy) return;
              setOpening((value) => value + 1);
              setChoosing(true);
            }}
            style={{ flexShrink: 1 }}
            testID="add-files-place"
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
              {ADD_FILES_TITLE}
            </Text>
            {files.length === 0 ? (
              <Text className="max-w-[320px] font-body text-[17px] leading-[25px] text-ink-soft">
                {ADD_FILES_INTRO}
              </Text>
            ) : (
              <View className="flex-row flex-wrap" style={{ gap: GAP }}>
                {files.map((file) => (
                  <Tile
                    disabled={busy}
                    file={file}
                    key={file.key}
                    onRemove={() => {
                      adding.remove(file.key);
                    }}
                    side={side}
                  />
                ))}
              </View>
            )}
          </ScrollView>
        </View>
      </ComposerFrame>
      <DestinationSheet
        onClose={() => {
          setChoosing(false);
        }}
        onSelect={(chosen) => {
          setPicked(chosen);
          setChoosing(false);
        }}
        selected={place}
        sessionId={opening}
        visible={choosing}
      />
      <NameTakenSheet
        items={adding.names.items}
        onClose={adding.names.onClose}
        onClosed={adding.names.onClosed}
        onDone={adding.names.onDone}
        subtitle={addNamesSubtitle(name.leaf ?? 'the chosen place', adding.names.others)}
        taken={adding.names.taken}
        visible={adding.names.visible}
      />
      {/* This page is a window of its own, so what is said behind it would not be seen. */}
      <Snackbar message={adding.message} onHidden={adding.dismiss} />
    </Modal>
  );
}

function Tile({
  file,
  side,
  disabled,
  onRemove,
}: {
  file: ChosenFile;
  side: number;
  disabled: boolean;
  onRemove: () => void;
}) {
  const named = fileTypeOf(file.mediaType) !== 'photo' || file.error !== null;

  return (
    <View style={{ width: side }}>
      <View
        accessibilityLabel={`${file.fileName}${file.error === null ? '' : `. ${file.error}`}`}
        accessible
        className={`overflow-hidden rounded-card border ${file.error === null ? 'border-line' : 'border-danger'}`}
      >
        <FileFace
          file={{ mediaType: file.mediaType, pickedUri: file.sourceUri }}
          iconSize={32}
          problem={file.error !== null}
          radius={0}
          size={side}
        />
        {named ? (
          <View className="absolute inset-x-0 bottom-0 px-2 pb-1.5">
            <Text
              className="text-center font-body-medium text-[13px] leading-[16px] text-ink"
              ellipsizeMode="middle"
              numberOfLines={1}
            >
              {file.fileName}
            </Text>
          </View>
        ) : null}
      </View>
      {file.error === null ? null : (
        <Text className="mt-1 font-body text-[13px] leading-[17px] text-danger">{file.error}</Text>
      )}
      <View className="absolute right-0 top-0">
        <PressableFeedback
          accessibilityLabel={`Remove ${file.fileName}`}
          className="h-11 w-11 items-center justify-center"
          disabled={disabled}
          hitSlop={0}
          onPress={onRemove}
          style={TOUCH_TARGET}
          treatment="icon"
        >
          <View className="h-[30px] w-[30px] items-center justify-center rounded-full border border-line bg-canvas">
            <X color={colors.ink} size={16} strokeWidth={2.25} />
          </View>
        </PressableFeedback>
      </View>
    </View>
  );
}
