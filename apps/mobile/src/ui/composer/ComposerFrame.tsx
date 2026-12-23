import type { ReactNode } from 'react';
import { View } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AnimatedSurface } from '../core/animated-surface';
import { useKeyboardClearance } from '../core/keyboard-clearance';
import { colors } from '../theme';

export interface ComposerFrameProps {
  /** The control at the top left. A close cross on every screen that uses this so far. */
  leading: ReactNode;
  /** The quiet line beside it. `ComposerStatus` draws it; the frame only gives it room. */
  status: ReactNode;
  /** Drawn from the top of the window down, behind the header and the start of the writing. */
  backdrop?: ReactNode | undefined;
  /** The writing, filling the space between the header and the bar. */
  children: ReactNode;
  /** Pinned above the keyboard, on the page's own surface. What floats there draws itself. */
  bar?: ReactNode | undefined;
  testID?: string | undefined;
}

/**
 * The full-screen writing layout: a close control and a status line at the top, the writing filling
 * the space, and room for floating controls above the keyboard.
 *
 * It is the frame and nothing else. It holds no writing, knows no destination, owns no save and has
 * no opinion about whether what is inside it can be edited - a screen passes in what goes where.
 * That is what lets a note the server holds and a note being written share a layout without sharing
 * behavior, which is the point: they must look like the same screen, because to a person they are.
 *
 * Whether the content scrolls is the content's business. The read-only body is a renderer that
 * scrolls itself, and wrapping it in a scroll view would give it two.
 */
export function ComposerFrame({
  leading,
  status,
  backdrop,
  children,
  bar,
  testID,
}: ComposerFrameProps) {
  const insets = useSafeAreaInsets();
  const barClearance = useKeyboardClearance(insets.bottom + 8, 8);

  return (
    // A style rather than classes: this view is not a core component, so classes do not reach it.
    <KeyboardAvoidingView
      behavior="padding"
      style={{ flex: 1, backgroundColor: colors.canvas }}
      testID={testID}
    >
      <View className="flex-1">
        {backdrop}
        <View className="h-14 flex-row items-center px-2.5" style={{ marginTop: insets.top + 8 }}>
          {leading}
          <View className="ml-1 flex-1">{status}</View>
        </View>

        <View className="flex-1">{children}</View>

        {bar === undefined ? null : <AnimatedSurface style={barClearance}>{bar}</AnimatedSurface>}
      </View>
    </KeyboardAvoidingView>
  );
}
