/**
 * Temporary: files mock for story #24. One round button that opens into everything that can be made.
 *
 * The plus turns into a cross and the choices rise over a dimmed page, the most made one nearest the
 * thumb.
 */

import { Plus } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { BackHandler, Pressable, Text, View } from 'react-native';
import {
  Easing,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import {
  AnimatedSurface,
  colors,
  createShadow,
  gutter,
  KindGlyph,
  PressableFeedback,
  useSnackbarLift,
} from '../../../../ui';
import { apricot, periwinkle } from '../../../../ui/illustration';

export type CreateKind = 'note' | 'file' | 'project' | 'area';

const SIZE = 60;
const ITEM_HEIGHT = 54;
const OPEN_MS = 200;
const CLOSE_MS = 130;
const STEP_MS = 28;
/** Top to bottom; what is made most is last, by the thumb. */
const KINDS: readonly CreateKind[] = ['area', 'project', 'file', 'note'];
const WORDS: Record<CreateKind, string> = {
  note: 'Note',
  file: 'Files',
  project: 'Project',
  area: 'Area',
};

export function CreateFab({ onCreate }: { onCreate: (kind: CreateKind) => void }) {
  const [open, setOpen] = useState(false);
  const insets = useSafeAreaInsets();
  const lift = useSnackbarLift();
  const reducedMotion = useReducedMotion();
  const progress = useSharedValue(0);

  useEffect(() => {
    progress.value = withTiming(open ? 1 : 0, {
      duration: reducedMotion ? 0 : open ? OPEN_MS : CLOSE_MS,
      easing: Easing.out(Easing.cubic),
    });
  }, [open, progress, reducedMotion]);

  useEffect(() => {
    if (!open) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setOpen(false);

      return true;
    });

    return () => {
      subscription.remove();
    };
  }, [open]);

  const scrim = useAnimatedStyle(() => ({ opacity: progress.value }));
  const cross = useAnimatedStyle(() => ({
    transform: [{ rotate: `${String(interpolate(progress.value, [0, 1], [0, 135]))}deg` }],
  }));
  const choose = (kind: CreateKind) => {
    setOpen(false);
    onCreate(kind);
  };

  return (
    <View className="absolute inset-0" pointerEvents="box-none">
      <AnimatedSurface
        className="absolute inset-0 bg-scrim"
        pointerEvents={open ? 'auto' : 'none'}
        style={scrim}
      >
        <Pressable
          accessibilityElementsHidden={!open}
          accessibilityLabel="Close"
          accessibilityRole="button"
          className="flex-1"
          onPress={() => {
            setOpen(false);
          }}
          style={{ flex: 1 }}
        />
      </AnimatedSurface>
      <View
        className="absolute right-0 items-end gap-3"
        pointerEvents="box-none"
        style={{ paddingRight: gutter, bottom: insets.bottom + 16 + lift }}
      >
        <View
          accessibilityElementsHidden={!open}
          className="items-end gap-2.5"
          importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
          pointerEvents={open ? 'box-none' : 'none'}
        >
          {KINDS.map((kind, index) => (
            <Choice
              key={kind}
              kind={kind}
              onPress={() => {
                choose(kind);
              }}
              open={open}
              order={KINDS.length - 1 - index}
            />
          ))}
        </View>
        <PressableFeedback
          accessibilityHint={open ? undefined : 'Offers a note, files, a project or an area'}
          accessibilityLabel={open ? 'Close' : 'Create'}
          accessibilityState={{ expanded: open }}
          className="items-center justify-center rounded-full bg-primary"
          onPress={() => {
            setOpen(!open);
          }}
          stateLayerColor={colors.onPrimary}
          style={{
            borderRadius: SIZE / 2,
            boxShadow: createShadow.primary,
          }}
          testID="mock-create"
          treatment="button"
        >
          <View
            className="items-center justify-center"
            style={{
              width: SIZE,
              height: SIZE,
            }}
          >
            <AnimatedSurface style={cross}>
              <Plus color={colors.onPrimary} size={30} strokeWidth={2.25} />
            </AnimatedSurface>
          </View>
        </PressableFeedback>
      </View>
    </View>
  );
}

/** One choice, rising a few pixels into place just after the one below it. */
function Choice({
  kind,
  open,
  order,
  onPress,
}: {
  kind: CreateKind;
  open: boolean;
  order: number;
  onPress: () => void;
}) {
  const reducedMotion = useReducedMotion();
  const shown = useSharedValue(0);

  useEffect(() => {
    const duration = reducedMotion ? 0 : open ? OPEN_MS : CLOSE_MS;

    shown.value = withDelay(
      open && !reducedMotion ? order * STEP_MS : 0,
      withTiming(open ? 1 : 0, { duration, easing: Easing.out(Easing.cubic) }),
    );
  }, [open, order, reducedMotion, shown]);

  const style = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ translateY: interpolate(shown.value, [0, 1], [14, 0]) }],
  }));

  return (
    <AnimatedSurface style={style}>
      <Pill filled={kind === 'note'} kind={kind} onPress={onPress} />
    </AnimatedSurface>
  );
}

function Pill({
  kind,
  filled,
  onPress,
}: {
  kind: CreateKind;
  filled: boolean;
  onPress: () => void;
}) {
  return (
    <PressableFeedback
      accessibilityLabel={kind === 'file' ? 'Add files' : `New ${kind}`}
      className={`rounded-full ${filled ? 'bg-primary' : 'border border-line bg-canvas'}`}
      hitSlop={0}
      onPress={onPress}
      stateLayerColor={filled ? colors.onPrimary : colors.primary}
      style={{
        borderRadius: ITEM_HEIGHT / 2,
        boxShadow: filled ? createShadow.primary : createShadow.quiet,
      }}
      testID={`mock-create-${kind}`}
      treatment="button"
    >
      <View className="flex-row items-center gap-2.5 pl-4 pr-5" style={{ height: ITEM_HEIGHT - 2 }}>
        {kind === 'file' ? <FilesGlyph /> : <KindGlyph kind={kind} />}
        <Text
          className={`font-body-semibold text-[16px] ${filled ? 'text-on-primary' : 'text-ink'}`}
          maxFontSizeMultiplier={1.4}
        >
          {WORDS[kind]}
        </Text>
      </View>
    </PressableFeedback>
  );
}

/** A picture in front of a page, in the flat tones of the other kinds' glyphs. */
function FilesGlyph() {
  return (
    <Svg height={26} viewBox="0 0 28 28" width={26}>
      <Rect fill={periwinkle.deep} height={18} rx={3.2} width={15} x={10.5} y={2.5} />
      <Path
        d="M14.5 7.5H21.5M14.5 11H21.5"
        stroke={periwinkle.paper}
        strokeLinecap="round"
        strokeWidth={1.8}
      />
      <Rect fill={apricot.glow} height={15} rx={3.2} width={18} x={2.5} y={10.5} />
      <Circle cx={7.6} cy={15} fill="#ffffff" r={1.9} />
      <Path
        d="M2.5 22.4 8 18.2 11.2 20.6 15 16.4 20.5 21.4V22.3A3.2 3.2 0 0 1 17.3 25.5H5.7A3.2 3.2 0 0 1 2.5 22.3Z"
        fill={apricot.deep}
      />
    </Svg>
  );
}
