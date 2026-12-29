import { useRef, useState, type ReactNode } from 'react';
import { Text, useWindowDimensions, View } from 'react-native';

import {
  colors,
  KindGlyph,
  PressableFeedback,
  PrimaryButton,
  Sheet,
  SheetBody,
  SheetHeader,
  TOUCH_TARGET,
} from '../../../ui';
import { freeNames, isReplaceable, type NameHolder, type NameTakenChoice } from '../client/names';
import type { PictureSource } from '../client/picture';
import {
  HOLDER_ARCHIVED_TEXT,
  HOLDER_LOCKED_TEXT,
  HOLDER_UNKNOWN_TEXT,
  holderKindText,
  keepBothText,
  nameTakenButton,
  nameTakenTitle,
  REPLACE_PENDING_TEXT,
  REPLACE_STORED_TEXT,
  skipText,
  type NameTakenAction,
} from '../copy.ts';
import { FileFace } from './FileFace';

const FACE = 44;
const FACE_RADIUS = 14;
const FOR_ALL = 'For all of them';
const CHOICES: readonly { readonly key: NameTakenChoice; readonly label: string }[] = [
  { key: 'both', label: 'Keep both' },
  { key: 'replace', label: 'Replace' },
  { key: 'skip', label: 'Skip' },
];

/** One file whose name something else has. */
export interface NameTakenItem {
  readonly key: string;
  readonly fileName: string;
  /** What the next free name is worked out from, when that is not the name it goes by. */
  readonly renames?: string | undefined;
  readonly file: PictureSource;
  readonly holder: NameHolder;
}

export interface NameTakenAnswer {
  readonly key: string;
  readonly choice: NameTakenChoice;
  /** What it is called now: the next free name for Keep both, its own otherwise. */
  readonly fileName: string;
  readonly holder: NameHolder;
}

export interface NameTakenSheetProps {
  visible: boolean;
  items: readonly NameTakenItem[];
  /** Every slug in use where they are going, the clashing ones included. */
  taken: ReadonlySet<string>;
  /** Where the names are taken, and what is happening to the rest. */
  subtitle?: string | undefined;
  action?: NameTakenAction | undefined;
  /** Closing decides nothing: none of these files goes anywhere. */
  onClose: () => void;
  onClosed?: (() => void) | undefined;
  /** One answer for every item, in order. */
  onDone: (answers: readonly NameTakenAnswer[]) => void;
}

type Choices = Readonly<Record<string, NameTakenChoice>>;

/** Two files cannot both take the place of one. */
const samePlace = (a: NameHolder, b: NameHolder): boolean =>
  a.kind === b.kind && 'id' in a && 'id' in b && a.id === b.id;

const replacingAll = (items: readonly NameTakenItem[]): Choices => {
  const replaced: NameHolder[] = [];

  return Object.fromEntries(
    items.map(({ key, holder }) => {
      if (!isReplaceable(holder) || replaced.some((it) => samePlace(it, holder))) {
        return [key, 'both'];
      }
      replaced.push(holder);

      return [key, 'replace'];
    }),
  );
};

/**
 * Files whose names are already taken, all in one sheet: each beside what has its name, with its three
 * choices and what the chosen one does.
 *
 * Every file starts on Keep both, so pressing straight through never deletes anything.
 */
export function NameTakenSheet({
  visible,
  items,
  taken,
  subtitle,
  action = 'add',
  onClose,
  onClosed,
  onDone,
}: NameTakenSheetProps) {
  const [choices, setChoices] = useState<Choices>({});
  const [open, setOpen] = useState(visible);
  const answered = useRef(false);
  // With large text there is no room for a name beside the two pictures, and the name is the question.
  const stacked = useWindowDimensions().fontScale > 1.5;

  // A new opening asks from the start.
  if (visible !== open) {
    setOpen(visible);
    if (visible) {
      setChoices({});
      answered.current = false;
    }
  }

  const choiceFor = (item: NameTakenItem): NameTakenChoice => choices[item.key] ?? 'both';
  const kept = items.filter((item) => choiceFor(item) === 'both');
  const names = freeNames(
    kept.map((item) => item.renames ?? item.fileName),
    taken,
  );
  const nameFor = (item: NameTakenItem): string => names[kept.indexOf(item)] ?? item.fileName;
  const adding = items.filter((item) => choiceFor(item) !== 'skip').length;
  const several = items.length > 1;
  const allReplaced = replacingAll(items);
  const shared =
    CHOICES.find(({ key }) =>
      items.every(
        (item) => choiceFor(item) === (key === 'replace' ? (allReplaced[item.key] ?? 'both') : key),
      ),
    )?.key ?? null;

  const choose = (item: NameTakenItem, choice: NameTakenChoice) => {
    const others =
      choice === 'replace'
        ? items.filter(
            (other) =>
              other !== item &&
              choiceFor(other) === 'replace' &&
              samePlace(other.holder, item.holder),
          )
        : [];

    setChoices((now) => ({
      ...now,
      ...Object.fromEntries(others.map((other) => [other.key, 'both' as const])),
      [item.key]: choice,
    }));
  };

  return (
    <Sheet
      className="gap-4 px-5"
      label="the name choices"
      onClose={onClose}
      onClosed={onClosed}
      testID="name-taken-sheet"
      visible={visible}
    >
      <SheetHeader onClose={onClose} subtitle={subtitle} title={nameTakenTitle(items.length)} />
      {several ? (
        <View className="flex-row flex-wrap items-center">
          <Text className="grow font-body text-[15px] text-ink-soft">{FOR_ALL}</Text>
          <ChoiceRow
            label={FOR_ALL}
            onChange={(choice) => {
              setChoices(
                choice === 'replace'
                  ? allReplaced
                  : Object.fromEntries(items.map((item) => [item.key, choice])),
              );
            }}
            plain
            replaceable={items.some((item) => isReplaceable(item.holder))}
            testID="name-taken-all"
            value={shared}
          />
        </View>
      ) : null}
      <SheetBody contentContainerStyle={{ gap: 10 }}>
        {items.map((item, index) => {
          const choice = choiceFor(item);

          return (
            <View
              className="gap-2 rounded-card border border-line bg-canvas px-3 py-2.5"
              key={item.key}
            >
              <View className={stacked ? 'gap-2' : 'flex-row gap-3'}>
                <View className="flex-row gap-3">
                  <HolderFace dimmed={choice === 'replace'} item={item} />
                  <Face caption="New" dimmed={choice === 'skip'}>
                    <FileFace file={item.file} radius={FACE_RADIUS} size={FACE} />
                  </Face>
                </View>
                <View className={stacked ? 'gap-0.5' : 'flex-1 gap-0.5'}>
                  <Text
                    className="font-heading text-[15px] leading-[20px] text-ink"
                    ellipsizeMode="middle"
                    numberOfLines={stacked ? undefined : 1}
                  >
                    {item.fileName}
                  </Text>
                  <Outcome
                    action={action}
                    choice={choice}
                    holder={item.holder}
                    name={nameFor(item)}
                    wraps={stacked || action === 'move'}
                  />
                </View>
              </View>
              <ChoiceRow
                label={item.fileName}
                onChange={(next) => {
                  choose(item, next);
                }}
                replaceable={isReplaceable(item.holder)}
                testID={`name-taken-${String(index)}`}
                value={choice}
              />
            </View>
          );
        })}
      </SheetBody>
      <PrimaryButton
        label={nameTakenButton(action, adding, items.length)}
        onPress={() => {
          // The sheet is still on screen while it leaves; a second press answers nothing.
          if (answered.current) return;
          answered.current = true;
          onDone(
            items.map((item) => ({
              key: item.key,
              choice: choiceFor(item),
              fileName: nameFor(item),
              holder: item.holder,
            })),
          );
        }}
        testID="name-taken-done"
      />
    </Sheet>
  );
}

const HOLDER_CAPTION: Record<NameHolder['kind'], string> = {
  file: 'Old',
  pending: 'Old',
  note: 'Note',
  area: 'Area',
  project: 'Project',
  unknown: 'Old',
};

function HolderFace({ item, dimmed }: { item: NameTakenItem; dimmed: boolean }) {
  const { holder } = item;

  return (
    <Face caption={HOLDER_CAPTION[holder.kind]} dimmed={dimmed}>
      {holder.kind === 'note' || holder.kind === 'area' || holder.kind === 'project' ? (
        <View
          className={`items-center justify-center ${holder.kind === 'note' ? 'bg-primary' : 'bg-primary-soft'}`}
          style={{ width: FACE, height: FACE, borderRadius: FACE_RADIUS }}
        >
          <KindGlyph kind={holder.kind} size={28} />
        </View>
      ) : (
        <FileFace
          file={
            holder.kind === 'pending'
              ? { mediaType: holder.mediaType, stagingKey: holder.stagingKey }
              : holder.kind === 'file' && holder.mediaType !== undefined
                ? { mediaType: holder.mediaType, fileNodeId: holder.id }
                : { mediaType: 'application/octet-stream' }
          }
          radius={FACE_RADIUS}
          size={FACE}
        />
      )}
    </Face>
  );
}

function Face({
  caption,
  dimmed,
  children,
}: {
  caption: string;
  dimmed: boolean;
  children: ReactNode;
}) {
  return (
    <View className="items-center gap-0.5">
      <View style={{ opacity: dimmed ? 0.35 : 1 }}>{children}</View>
      <Text className="font-body text-[13px] leading-[16px] text-ink-soft">{caption}</Text>
    </View>
  );
}

const holderNote = (holder: NameHolder): string | null => {
  switch (holder.kind) {
    case 'file':
      return holder.archived === true ? HOLDER_ARCHIVED_TEXT : null;
    case 'pending':
      return holder.removable ? null : HOLDER_LOCKED_TEXT;
    case 'unknown':
      return HOLDER_UNKNOWN_TEXT;
    default:
      return holderKindText(holder.kind);
  }
};

function Outcome({
  action,
  choice,
  holder,
  name,
  wraps,
}: {
  action: NameTakenAction;
  choice: NameTakenChoice;
  holder: NameHolder;
  name: string;
  wraps: boolean;
}) {
  const text =
    choice === 'both'
      ? keepBothText(action, name)
      : choice === 'skip'
        ? skipText(action)
        : holder.kind === 'pending'
          ? REPLACE_PENDING_TEXT
          : REPLACE_STORED_TEXT;
  const note = holderNote(holder);

  return (
    <View accessibilityLiveRegion="polite">
      <Text
        className={`font-body text-[14px] leading-[19px] ${choice === 'replace' ? 'text-danger' : 'text-ink-soft'}`}
        ellipsizeMode="middle"
        numberOfLines={choice === 'both' && !wraps ? 1 : undefined}
      >
        {text}
      </Text>
      {note === null ? null : (
        <Text className="font-body text-[14px] leading-[19px] text-ink-soft">{note}</Text>
      )}
    </View>
  );
}

function ChoiceRow({
  label,
  value,
  onChange,
  replaceable,
  plain = false,
  testID,
}: {
  label: string;
  value: NameTakenChoice | null;
  onChange: (choice: NameTakenChoice) => void;
  replaceable: boolean;
  /** Words alone, for the shortcut above the files' own choices. */
  plain?: boolean | undefined;
  testID: string;
}) {
  return (
    <View
      accessibilityLabel={label}
      accessibilityRole="radiogroup"
      className={plain ? '-mr-3 flex-row' : 'flex-row rounded-full bg-wave p-0.5'}
    >
      {CHOICES.filter(({ key }) => replaceable || key !== 'replace').map(({ key, label: word }) => {
        const chosen = value === key;

        return (
          <PressableFeedback
            accessibilityLabel={`${word}, ${label}`}
            accessibilityRole="radio"
            accessibilityState={{ checked: chosen }}
            className={`min-h-11 items-center justify-center rounded-full ${plain ? 'px-3' : chosen ? 'bg-canvas' : ''}`}
            hitSlop={0}
            key={key}
            onPress={() => {
              onChange(key);
            }}
            stateLayerColor={colors.primary}
            style={plain ? TOUCH_TARGET : [TOUCH_TARGET, { flex: 1, alignItems: 'stretch' }]}
            testID={`${testID}-${key}`}
            treatment="button"
          >
            <Text
              className={`text-[15px] ${chosen ? 'font-body-semibold text-ink' : 'font-body-medium text-ink-soft'}`}
              maxFontSizeMultiplier={1.5}
              numberOfLines={1}
            >
              {word}
            </Text>
          </PressableFeedback>
        );
      })}
    </View>
  );
}
