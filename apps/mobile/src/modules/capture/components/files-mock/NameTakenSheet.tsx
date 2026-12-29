/**
 * Temporary: files mock for story #24. Files whose names are already taken, all in one sheet.
 *
 * Every file starts on Keep both, so pressing straight through never deletes anything.
 */

import { useState } from 'react';
import { Text, View } from 'react-native';

import {
  colors,
  KindGlyph,
  PressableFeedback,
  PrimaryButton,
  Sheet,
  SheetBody,
  SheetHeader,
} from '../../../../ui';
import { FileFace } from './FileFace';
import { named, type Choice, type Clash, type Holder } from './mock-clashes.ts';
import type { MockFile } from './mock-files.ts';

const CHOICES: readonly { key: Choice; label: string }[] = [
  { key: 'both', label: 'Keep both' },
  { key: 'replace', label: 'Replace' },
  { key: 'skip', label: 'Skip' },
];
const FACE = 44;

export interface NameTakenSheetProps {
  visible: boolean;
  clashes: readonly Clash[];
  taken: ReadonlySet<string>;
  subtitle: string;
  onClose: () => void;
  /** What to add, under its final name, and the old files that go. */
  onDone: (files: readonly MockFile[], replaced: readonly string[]) => void;
}

export function NameTakenSheet({
  visible,
  clashes,
  taken,
  subtitle,
  onClose,
  onDone,
}: NameTakenSheetProps) {
  const [choices, setChoices] = useState<Readonly<Record<string, Choice>>>({});
  const choiceFor = (clash: Clash): Choice => choices[clash.file.id] ?? 'both';
  const kept = named(
    clashes.filter((clash) => choiceFor(clash) === 'both').map((clash) => clash.file),
    taken,
  );
  const replacing = clashes.filter((clash) => choiceFor(clash) === 'replace');
  const count = kept.length + replacing.length;
  const first = clashes[0];
  const shared =
    first !== undefined && clashes.every((clash) => choiceFor(clash) === choiceFor(first))
      ? choiceFor(first)
      : null;
  const several = clashes.length > 1;

  return (
    <Sheet className="gap-4 px-5" label="the name choices" onClose={onClose} visible={visible}>
      <SheetHeader
        onClose={onClose}
        subtitle={subtitle}
        title={several ? `${String(clashes.length)} names are taken` : 'This name is taken'}
      />
      {several ? (
        <View className="flex-row items-center">
          <Text className="flex-1 font-body text-[15px] text-ink-soft">For all of them</Text>
          <Choices
            label="For all of them"
            plain
            onChange={(choice) => {
              setChoices(
                Object.fromEntries(
                  clashes.map((clash) => [
                    clash.file.id,
                    choice === 'replace' && clash.holder.kind === 'note' ? 'both' : choice,
                  ]),
                ),
              );
            }}
            testID="mock-all"
            value={shared}
          />
        </View>
      ) : null}
      <SheetBody contentContainerStyle={{ gap: 10 }}>
        {clashes.map((clash, index) => {
          const choice = choiceFor(clash);

          return (
            <View
              className="gap-2 rounded-card border border-line bg-canvas px-3 py-2.5"
              key={clash.file.id}
            >
              <View className="flex-row gap-3">
                <Face
                  caption={clash.holder.kind === 'note' ? 'Note' : 'Old'}
                  dimmed={choice === 'replace'}
                >
                  {clash.holder.kind === 'file' ? (
                    <FileFace
                      file={clash.holder.file}
                      height={FACE}
                      iconSize={24}
                      radius={14}
                      width={FACE}
                    />
                  ) : (
                    <View
                      className="items-center justify-center bg-primary"
                      style={{ width: FACE, height: FACE, borderRadius: 14 }}
                    >
                      <KindGlyph kind="note" size={28} />
                    </View>
                  )}
                </Face>
                <Face caption="New" dimmed={choice === 'skip'}>
                  <FileFace
                    file={{ ...clash.file, state: 'local' }}
                    height={FACE}
                    iconSize={24}
                    radius={14}
                    width={FACE}
                  />
                </Face>
                <View className="flex-1 gap-0.5">
                  <Text
                    className="font-heading text-[15px] leading-[20px] text-ink"
                    ellipsizeMode="middle"
                    numberOfLines={1}
                  >
                    {clash.file.name}
                  </Text>
                  <Outcome
                    choice={choice}
                    holder={clash.holder}
                    newName={kept.find((file) => file.id === clash.file.id)?.name}
                  />
                </View>
              </View>
              <Choices
                label={clash.file.name}
                onChange={(next) => {
                  setChoices((now) => ({ ...now, [clash.file.id]: next }));
                }}
                replaceable={clash.holder.kind === 'file'}
                testID={`mock-clash-${String(index)}`}
                value={choice}
              />
            </View>
          );
        })}
      </SheetBody>
      <PrimaryButton
        label={
          count === 0
            ? several
              ? 'Skip them all'
              : 'Skip this file'
            : `Add ${String(count)} ${count === 1 ? 'file' : 'files'}`
        }
        onPress={() => {
          onDone(
            [...kept, ...replacing.map((clash) => clash.file)],
            replacing.flatMap(({ holder }) => (holder.kind === 'file' ? [holder.file.id] : [])),
          );
        }}
        testID="mock-clash-done"
      />
    </Sheet>
  );
}

function Face({
  caption,
  dimmed,
  children,
}: {
  caption: string;
  dimmed: boolean;
  children: React.ReactNode;
}) {
  return (
    <View className="items-center gap-0.5">
      <View style={{ opacity: dimmed ? 0.35 : 1 }}>{children}</View>
      <Text className="font-body text-[13px] leading-[16px] text-ink-soft">{caption}</Text>
    </View>
  );
}

function Outcome({
  choice,
  holder,
  newName,
}: {
  choice: Choice;
  holder: Holder;
  newName: string | undefined;
}) {
  const [text, tone] =
    choice === 'replace'
      ? ['The old file is deleted for good.', 'text-danger']
      : choice === 'skip'
        ? ['The new file won’t be added.', 'text-ink-soft']
        : [`Adds ${newName ?? ''}`, 'text-ink-soft'];

  return (
    <>
      <Text
        className={`font-body text-[14px] leading-[19px] ${tone}`}
        ellipsizeMode="middle"
        numberOfLines={choice === 'both' ? 1 : undefined}
      >
        {text}
      </Text>
      {holder.kind === 'note' ? (
        <Text className="font-body text-[14px] leading-[19px] text-ink-soft">
          A note has this name, so it can’t be replaced.
        </Text>
      ) : holder.archived ? (
        <Text className="font-body text-[14px] leading-[19px] text-ink-soft">
          The old file is in the archive.
        </Text>
      ) : null}
    </>
  );
}

function Choices({
  label,
  value,
  onChange,
  replaceable = true,
  plain = false,
  testID,
}: {
  label: string;
  value: Choice | null;
  onChange: (choice: Choice) => void;
  replaceable?: boolean | undefined;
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
      {CHOICES.filter((it) => replaceable || it.key !== 'replace').map(({ key, label: word }) => {
        const chosen = value === key;

        return (
          <PressableFeedback
            accessibilityLabel={`${word}, ${label}`}
            accessibilityRole="radio"
            accessibilityState={{ checked: chosen }}
            className={`h-11 items-center justify-center rounded-full ${plain ? 'px-3' : chosen ? 'bg-canvas' : ''}`}
            hitSlop={0}
            key={key}
            onPress={() => {
              onChange(key);
            }}
            stateLayerColor={colors.primary}
            style={plain ? undefined : { flex: 1 }}
            testID={`${testID}-${key}`}
            treatment="button"
          >
            <Text
              className={`text-[15px] ${chosen ? 'font-body-semibold text-ink' : 'font-body-medium text-ink-soft'}`}
            >
              {word}
            </Text>
          </PressableFeedback>
        );
      })}
    </View>
  );
}
