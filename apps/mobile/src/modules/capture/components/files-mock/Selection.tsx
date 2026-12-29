/**
 * Temporary: files mock for story #24. Holding a card selects it, and what can be done to a selection.
 */

import { Archive, Check, FolderInput, X } from 'lucide-react-native';
import { type ReactNode, useEffect } from 'react';
import { Text, View } from 'react-native';
import {
  Easing,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import { AnimatedSurface, colors, IconButton, radii } from '../../../../ui';

const APPEAR_MS = 180;

/** Runs 0 to 1 once, as the thing using it arrives. */
const useAppear = () => {
  const reducedMotion = useReducedMotion();
  const shown = useSharedValue(reducedMotion ? 1 : 0);

  useEffect(() => {
    shown.value = withTiming(1, {
      duration: reducedMotion ? 0 : APPEAR_MS,
      easing: Easing.out(Easing.cubic),
    });
  }, [reducedMotion, shown]);

  return shown;
};

/** The top bar while something is selected. It takes the place and the height of the page's own. */
export function SelectionBar({
  count,
  onClear,
  onMove,
  onArchive,
}: {
  count: number;
  onClear: () => void;
  onMove: () => void;
  onArchive: () => void;
}) {
  const shown = useAppear();
  const style = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ scaleX: interpolate(shown.value, [0, 1], [0.94, 1]) }],
  }));

  return (
    <AnimatedSurface
      className="-mx-2.5 h-14 flex-row items-center rounded-full border border-line bg-canvas px-1.5"
      style={style}
    >
      <IconButton icon={X} label="Clear selection" onPress={onClear} testID="mock-select-clear" />
      <Text
        accessibilityLiveRegion="polite"
        className="flex-1 px-1 font-heading text-[18px] leading-[24px] text-ink"
        maxFontSizeMultiplier={1.3}
        numberOfLines={1}
      >
        {`${String(count)} selected`}
      </Text>
      <IconButton
        accessibilityHint="Chooses another area or project for them"
        icon={FolderInput}
        label="Move"
        onPress={onMove}
        testID="mock-select-move"
      />
      <IconButton icon={Archive} label="Archive" onPress={onArchive} testID="mock-select-archive" />
    </AnimatedSurface>
  );
}

/** `barred`: cannot be selected, because it is not on the server yet. */
export type SelectionState = 'plain' | 'chosen' | 'barred';

/** Draws a card's place in the selection over it. The card itself takes the presses. */
export function SelectionMark({ state, children }: { state: SelectionState; children: ReactNode }) {
  if (state === 'barred') {
    return (
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
        style={{ opacity: 0.4 }}
      >
        {children}
      </View>
    );
  }

  return (
    <View>
      {children}
      {state === 'chosen' ? <Tick /> : null}
    </View>
  );
}

/** An edge round the card and a tick over its corner, clear of the title. */
function Tick() {
  const shown = useAppear();
  const style = useAnimatedStyle(() => ({ opacity: shown.value }));

  return (
    <AnimatedSurface className="absolute inset-0" pointerEvents="none" style={style}>
      <View
        className="absolute inset-0 border-primary"
        style={{ borderWidth: 2.5, borderRadius: radii.card }}
      />
      <View className="absolute -right-1.5 -top-1.5 h-[26px] w-[26px] items-center justify-center rounded-full border-2 border-canvas bg-primary">
        <Check color={colors.onPrimary} size={14} strokeWidth={3} />
      </View>
    </AnimatedSurface>
  );
}
