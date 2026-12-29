import { Image } from 'expo-image';
import { RotateCcw, TriangleAlert, X } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import Svg, { G, Path, Rect } from 'react-native-svg';

import {
  BusyRing,
  Card,
  colors,
  ParentPill,
  PressableFeedback,
  TOUCH_TARGET,
  type ParentPillProps,
} from '../../../ui';
import { apricot, periwinkle, rose, type Tones } from '../../../ui/illustration';
import {
  CANCEL_DOWNLOAD_HINT,
  FILE_TYPE_WORD,
  fileTypeOf,
  formatFileSize,
  NAME_TAKEN_TEXT,
  OPEN_FILE_HINT,
  RESOLVE_NAME_HINT,
  UPLOAD_FAILED_TEXT,
  uploadingText,
  useFilePicture,
  type FileType,
  type PictureSource,
} from '../../files';
import { selectAction } from './select-action';

const TONES: Record<FileType, Tones> = {
  photo: periwinkle,
  pdf: rose,
  slides: apricot,
  other: periwinkle,
};

/** The drawn art's height, which the words above it keep clear. */
const ART_HEIGHT = 116;
/** The room the corner buttons take, so a failed file's name starts below them. */
const CORNER_ROOM = 48;

export type FileCardState =
  | { readonly kind: 'stored' }
  /** `progress` is 0..1, or null while nothing has been reported. */
  | { readonly kind: 'uploading'; readonly progress: number | null }
  | {
      readonly kind: 'failed';
      /** Why, in a sentence. Left out, only that it did not upload is said. */
      readonly message?: string | undefined;
      readonly canRetry: boolean;
    }
  /** The server refused its name. Pressing it opens the choices; there is nothing to try again. */
  | { readonly kind: 'name_taken' };

export interface FileCardProps extends PictureSource {
  /** What it is opened and drawn by, whatever it is titled. */
  fileName: string;
  /** What it is called on the server, once it is there. Left out, its file name. */
  title?: string | undefined;
  sizeBytes: number;
  state: FileCardState;
  /** Left out on the place's own page. */
  parent?: ParentPillProps['parent'] | undefined;
  /**
   * On a page of files from different places: say where it is even while its state is shown, and name a
   * photo that went wrong.
   */
  alwaysNameParent?: boolean | undefined;
  /** It is being downloaded, and pressing it again cancels that. */
  opening?: boolean | undefined;
  /** Opens it, cancels its download, or opens the name choices, by its state. */
  onPress: () => void;
  onLongPress?: (() => void) | undefined;
  selected?: boolean | undefined;
  /** For a failed file. */
  onRetry?: (() => void) | undefined;
  onRemove?: (() => void) | undefined;
  testID?: string | undefined;
}

/** Tall and short pictures side by side, the way a phone's own are. Fixed by the file name, which
 *  is the same before and after it uploads. */
const photoHeight = (fileName: string): number =>
  [...fileName].reduce((sum, char) => sum + (char.codePointAt(0) ?? 0), 0) % 2 === 0 ? 176 : 212;

const stateWords = (state: FileCardState): string | null => {
  switch (state.kind) {
    case 'stored':
      return null;
    case 'uploading':
      return uploadingText(state.progress);
    case 'failed':
      return UPLOAD_FAILED_TEXT;
    case 'name_taken':
      return NAME_TAKEN_TEXT;
  }
};

/**
 * A file beside the note cards it shares a grid with. A photo is its picture alone; anything else is
 * its name, type and size over drawn paper. What is happening to it outranks where it is, and why it
 * was refused is said under a picture rather than over it.
 */
export function FileCard({
  fileName,
  title = fileName,
  mediaType,
  sizeBytes,
  fileNodeId,
  stagingKey,
  near,
  state,
  parent,
  alwaysNameParent = false,
  opening = false,
  onPress,
  onLongPress,
  selected,
  onRetry,
  onRemove,
  testID,
}: FileCardProps) {
  const { uri, loading, onError } = useFilePicture({ mediaType, fileNodeId, stagingKey, near });
  const type = fileTypeOf(mediaType);
  const word = FILE_TYPE_WORD[type];
  const size = formatFileSize(sizeBytes);
  const words = stateWords(state);
  const problem = state.kind === 'failed' || state.kind === 'name_taken';
  const message = state.kind === 'failed' ? state.message : undefined;
  const showParent = parent !== undefined && (words === null || alwaysNameParent);
  const captionName = problem && alwaysNameParent ? title : null;
  const spoken = [
    word,
    title,
    size,
    message ?? words,
    parent === undefined ? null : `In ${parent.title}`,
  ]
    .filter((part) => part !== null)
    .join('. ');

  const foot = (
    <View className="items-start gap-1.5">
      {words === null ? null : (
        <FootPill>
          {problem ? (
            <TriangleAlert color={colors.danger} size={14} strokeWidth={2.25} />
          ) : (
            <ActivityIndicator
              color={colors.primary}
              size="small"
              style={{ transform: [{ scale: 0.7 }] }}
            />
          )}
          <Text
            className={`shrink font-body-medium text-[13px] ${problem ? 'text-danger' : 'text-ink'}`}
          >
            {words}
          </Text>
        </FootPill>
      )}
      {showParent ? (
        <View className="max-w-full flex-row">
          <ParentPill frosted parent={parent} />
        </View>
      ) : null}
    </View>
  );

  return (
    <View>
      <Card
        {...selectAction(onLongPress, selected)}
        accessibilityHint={
          state.kind === 'name_taken'
            ? RESOLVE_NAME_HINT
            : opening
              ? CANCEL_DOWNLOAD_HINT
              : OPEN_FILE_HINT
        }
        accessibilityLabel={spoken}
        className={problem ? 'border-danger' : undefined}
        onLongPress={onLongPress}
        onPress={onPress}
        selected={selected}
        testID={testID}
      >
        {uri === null && !loading ? (
          <>
            <Paper slides={type === 'slides'} tones={TONES[type]} />
            <View className="p-4" style={problem ? { paddingTop: CORNER_ROOM } : undefined}>
              <Text className="font-heading text-[16px] leading-[22px] text-ink" numberOfLines={3}>
                {title}
              </Text>
              <Text className="mt-1 font-body text-[14px] leading-[20px] text-ink-soft">
                {`${word} · ${size}`}
              </Text>
              {message === undefined ? null : (
                <Text className="mt-1 font-body text-[14px] leading-[19px] text-danger">
                  {message}
                </Text>
              )}
              <View className="mt-4 justify-end" style={{ minHeight: 84 }}>
                {foot}
              </View>
            </View>
          </>
        ) : (
          <>
            <View>
              {uri === null ? (
                // Its room is kept, so nothing moves when the picture arrives.
                <View style={{ height: photoHeight(fileName), backgroundColor: periwinkle.haze }} />
              ) : (
                <Image
                  accessible={false}
                  contentFit="cover"
                  onError={onError}
                  recyclingKey={uri}
                  source={uri}
                  style={{
                    width: '100%',
                    height: photoHeight(fileName),
                    opacity: state.kind === 'uploading' ? 0.7 : 1,
                  }}
                />
              )}
              <View className="absolute bottom-3 left-3 right-3">{foot}</View>
            </View>
            {captionName === null && message === undefined ? null : (
              <View className="gap-1 p-4">
                {captionName === null ? null : (
                  <Text
                    className="font-heading text-[16px] leading-[22px] text-ink"
                    numberOfLines={3}
                  >
                    {captionName}
                  </Text>
                )}
                {message === undefined ? null : (
                  <Text className="font-body text-[14px] leading-[19px] text-danger">
                    {message}
                  </Text>
                )}
              </View>
            )}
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
      {/* Beside the card rather than inside it: each is a target of its own. */}
      {problem ? (
        <View className="absolute right-1 top-1 flex-row">
          {state.kind === 'failed' && state.canRetry && onRetry !== undefined ? (
            <CornerButton icon="retry" label={`Try ${fileName} again`} onPress={onRetry} />
          ) : null}
          {onRemove === undefined ? null : (
            <CornerButton icon="remove" label={`Remove ${fileName}`} onPress={onRemove} />
          )}
        </View>
      ) : null}
    </View>
  );
}

function FootPill({ children }: { children: ReactNode }) {
  return (
    <View
      className="max-w-full flex-row items-center gap-1 rounded-full px-2 py-0.5"
      style={{ backgroundColor: 'rgba(255, 255, 255, 0.92)' }}
    >
      {children}
    </View>
  );
}

/** Drawn 30 across so what is behind stays visible, inside a full target. */
function CornerButton({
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
      style={TOUCH_TARGET}
      treatment="icon"
    >
      <View className="h-[30px] w-[30px] items-center justify-center rounded-full border border-line bg-canvas">
        <Icon color={colors.ink} size={16} strokeWidth={2.25} />
      </View>
    </PressableFeedback>
  );
}

/** A document's art, where a note has a landscape: a sheet of paper leaning in the hills. */
function Paper({ tones, slides }: { tones: Tones; slides: boolean }) {
  return (
    <View
      className="absolute inset-x-0 bottom-0"
      pointerEvents="none"
      style={{ height: ART_HEIGHT }}
    >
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
          <Path
            d={
              slides
                ? 'M104 74V62M116 74V52M128 74V58M142 48H158M142 57H154'
                : 'M117 40H146M117 51H152M117 62H152M117 73H136'
            }
            stroke={tones.deep}
            strokeLinecap="round"
            strokeWidth={slides ? 5 : 4.5}
          />
        </G>
        <Path d="M0 92Q50 74 100 88Q146 100 180 82V116H0Z" fill={tones.mid} />
      </Svg>
    </View>
  );
}
