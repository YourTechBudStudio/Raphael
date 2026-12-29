/** Temporary: files mock for story #24. A file as a card, beside the note cards it shares a grid with. */

import { Image } from 'expo-image';
import { RotateCcw, TriangleAlert, X } from 'lucide-react-native';
import { ActivityIndicator, Text, View } from 'react-native';
import Svg, { G, Path, Rect } from 'react-native-svg';

import {
  BusyRing,
  Card,
  colors,
  ParentPill,
  PressableFeedback,
  type ListRowParent,
} from '../../../../ui';
import { apricot, periwinkle, rose, type Tones } from '../../../../ui/illustration';
import { isProblem, stateText, type MockFile } from './mock-files.ts';

const TYPES: Record<MockFile['type'], { readonly word: string; readonly tones: Tones }> = {
  image: { word: 'Photo', tones: periwinkle },
  pdf: { word: 'PDF', tones: rose },
  slides: { word: 'Slides', tones: apricot },
  other: { word: 'File', tones: periwinkle },
};

/** Tall and short pictures side by side, the way a phone's own are. */
const photoHeight = (file: MockFile) => (Number(file.id) % 2 === 0 ? 176 : 212);

export interface FileCardProps {
  file: MockFile;
  /** Left out on the place's own page. */
  parent?: ListRowParent | undefined;
  opening: boolean;
  onOpen: () => void;
  onLongPress?: (() => void) | undefined;
  selected?: boolean | undefined;
  onRetry: () => void;
  onRemove: () => void;
}

export function FileCard({
  file,
  parent,
  opening,
  onOpen,
  onLongPress,
  selected,
  onRetry,
  onRemove,
}: FileCardProps) {
  const problem = isProblem(file);
  const type = TYPES[file.type];
  const picture = file.photo !== undefined;
  const where =
    parent === undefined ? null : (
      <View className="flex-row">
        <ParentPill frosted parent={parent} />
      </View>
    );
  // What is happening to it outranks where it is.
  const foot =
    file.state === 'uploading' ? (
      <FootPill>
        <ActivityIndicator
          color={colors.primary}
          size="small"
          style={{ transform: [{ scale: 0.7 }] }}
        />
        <Text className="font-body-medium text-[13px] text-ink">Uploading…</Text>
      </FootPill>
    ) : problem ? (
      <FootPill>
        <TriangleAlert color={colors.danger} size={14} strokeWidth={2.25} />
        <Text className="font-body-medium text-[13px] text-danger">{stateText(file)}</Text>
      </FootPill>
    ) : (
      where
    );

  return (
    <View>
      <Card
        accessibilityHint={
          file.state === 'taken' ? 'Chooses what to do about its name' : 'Opens this file'
        }
        accessibilityLabel={`${type.word}. ${file.name}. ${stateText(file)}${parent === undefined ? '' : `. In ${parent.title}`}`}
        className={problem ? 'border-danger' : undefined}
        onLongPress={onLongPress}
        onPress={onOpen}
        selected={selected}
      >
        {picture ? (
          <>
            <Image
              contentFit="cover"
              source={file.photo}
              style={{
                width: '100%',
                height: photoHeight(file),
                opacity: file.state === 'uploading' ? 0.7 : 1,
              }}
            />
            <View className="absolute bottom-3 left-3 right-3">{foot}</View>
          </>
        ) : (
          <>
            <Paper tones={type.tones} word={type.word} />
            {/* A failed file's buttons sit in the corner, so its name starts below them. */}
            <View className="p-4" style={problem ? { paddingTop: 48 } : undefined}>
              <Text className="font-heading text-[16px] leading-[22px] text-ink" numberOfLines={3}>
                {file.name}
              </Text>
              <Text className="mt-1 font-body text-[14px] leading-[20px] text-ink-soft">
                {`${type.word} · ${file.size}`}
              </Text>
              <View className="mt-4 justify-end" style={{ minHeight: 84 }}>
                {foot}
              </View>
            </View>
          </>
        )}
        {opening ? (
          <View className="absolute inset-0 items-center justify-center" pointerEvents="none">
            <View className="rounded-full bg-canvas" style={{ width: 48, height: 48 }}>
              <BusyRing size={48} />
            </View>
          </View>
        ) : null}
      </Card>
      {problem ? (
        <View className="absolute right-1 top-1 flex-row">
          {file.state === 'taken' ? null : (
            <CornerButton icon="retry" label={`Try ${file.name} again`} onPress={onRetry} />
          )}
          <CornerButton icon="remove" label={`Remove ${file.name}`} onPress={onRemove} />
        </View>
      ) : null}
    </View>
  );
}

function FootPill({ children }: { children: React.ReactNode }) {
  return (
    <View
      className="flex-row items-center gap-1 self-start rounded-full px-2 py-0.5"
      style={{ backgroundColor: 'rgba(255, 255, 255, 0.92)' }}
    >
      {children}
    </View>
  );
}

/** Drawn 30 across so what is behind stays visible, inside a 44 target. */
export function CornerButton({
  icon,
  label,
  onPress,
}: {
  icon: 'remove' | 'retry';
  label: string;
  onPress: () => void;
}) {
  const Icon = icon === 'remove' ? X : RotateCcw;

  return (
    <PressableFeedback
      accessibilityLabel={label}
      className="h-11 w-11 items-center justify-center"
      hitSlop={0}
      onPress={onPress}
      treatment="icon"
    >
      <View className="h-[30px] w-[30px] items-center justify-center rounded-full border border-line bg-canvas">
        <Icon color={colors.ink} size={16} strokeWidth={2.25} />
      </View>
    </PressableFeedback>
  );
}

/** A document's art, where a note has a landscape: a sheet of paper leaning in the hills. */
function Paper({ tones, word }: { tones: Tones; word: string }) {
  const slides = word === 'Slides';

  return (
    <View className="absolute inset-x-0 bottom-0" pointerEvents="none" style={{ height: 116 }}>
      <Svg height="100%" preserveAspectRatio="xMidYMax slice" viewBox="0 0 180 116" width="100%">
        <Path d="M0 62Q44 36 92 54Q136 70 180 40V116H0Z" fill={tones.haze} />
        <G transform={slides ? 'rotate(6 132 70)' : 'rotate(8 136 66)'}>
          <Rect
            fill={tones.deep}
            height={slides ? 52 : 78}
            opacity={0.25}
            rx={7}
            width={slides ? 78 : 56}
            x={slides ? 95 : 110}
            y={slides ? 38 : 30}
          />
          <Rect
            fill="#ffffff"
            height={slides ? 52 : 78}
            rx={7}
            width={slides ? 78 : 56}
            x={slides ? 92 : 107}
            y={slides ? 34 : 26}
          />
          {slides ? (
            <Path
              d="M104 74V62M116 74V52M128 74V58M142 48H158M142 57H154"
              stroke={tones.deep}
              strokeLinecap="round"
              strokeWidth={5}
            />
          ) : (
            <Path
              d="M117 40H146M117 51H152M117 62H152M117 73H136"
              stroke={tones.deep}
              strokeLinecap="round"
              strokeWidth={4.5}
            />
          )}
        </G>
        <Path d="M0 92Q50 74 100 88Q146 100 180 82V116H0Z" fill={tones.mid} />
      </Svg>
    </View>
  );
}
