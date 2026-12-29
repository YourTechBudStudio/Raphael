import { Check } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useAnimatedStyle } from 'react-native-reanimated';

import { AnimatedSurface, colors, radii } from '../../../ui';
import { useAppear } from './use-appear';

/** `barred`: cannot be selected, because something of it is still to be sent. */
export type SelectionState = 'plain' | 'chosen' | 'barred';

/**
 * Draws a card's place in the selection over it. The card itself takes the presses. One tree for every
 * state, so a card keeps its picture as the selection starts and ends.
 */
export function SelectionMark({ state, children }: { state: SelectionState; children: ReactNode }) {
  const barred = state === 'barred';

  return (
    <View
      accessibilityElementsHidden={barred}
      importantForAccessibility={barred ? 'no-hide-descendants' : 'auto'}
      pointerEvents={barred ? 'none' : 'auto'}
      style={{ opacity: barred ? 0.4 : 1 }}
    >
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
