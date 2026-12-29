import { useEffect, useId, useRef, useState } from 'react';
import { Animated, Easing, Text, View, type LayoutChangeEvent } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PressableFeedback } from './PressableFeedback';
import { reportSnackbar } from './snackbar-lift';
import { SNACKBAR_HOLD_MS, SNACKBAR_IN_MS, SNACKBAR_OUT_MS } from './snackbar-motion';

/** How far above the safe-area edge it sits. */
const BOTTOM_INSET = 16;

/** Default hold time when the snackbar offers an action button. */
const SNACKBAR_ACTION_HOLD_MS = 5_000;

export interface SnackbarAction {
  readonly label: string;
  readonly onPress: () => void;
}

export interface SnackbarProps {
  /** The sentence, or null when there is nothing to say. Changing it restarts the appearance. */
  message: string | null;
  /** Optional ghost-button action (e.g. "Open in…"). Makes the snackbar accept touches and stay longer. */
  action?: SnackbarAction | undefined;
  /** How long the snackbar stays visible before leaving. Defaults to 2 s, or 5 s with an action. */
  holdMs?: number | undefined;
  /** Called once the message has actually been on screen. Never on mount or on dismissal. */
  onShown?: (() => void) | undefined;
  /** Called after it has held its time and left, so the host can clear what it was showing. */
  onHidden?: (() => void) | undefined;
  /**
   * `window` pins it to the bottom of its screen. `inline` puts it in the flow, for a sheet or a bar
   * whose controls it would otherwise cover, or a keyboard that would cover it.
   */
  placement?: 'window' | 'inline' | undefined;
  testID?: string | undefined;
}

/**
 * A deep ink notice that says one thing and leaves.
 *
 * Without an action it ignores touches and leaves after two seconds. When an `action` is provided,
 * the snackbar accepts touches on its bar (passing touches through everywhere else) and holds
 * longer so someone has time to press the action.
 *
 * `onShown` is the important seam. The caller uses it to spend the receipt that made this appear,
 * and it fires when the message has been rendered - not when the component mounted, and not when it
 * left - so a success nobody was shown survives to be shown later instead of being quietly spent.
 */
export function Snackbar({
  message,
  action,
  holdMs,
  onShown,
  onHidden,
  placement = 'window',
  testID,
}: SnackbarProps) {
  const inline = placement === 'inline';
  const progress = useRef(new Animated.Value(0)).current;
  const reducedMotion = useReducedMotion();
  const shown = useRef<string | null>(null);
  // Read fresh, so a host that re-creates its callbacks cannot strand a stale one inside a timer.
  const callbacks = useRef({ onShown, onHidden });
  callbacks.current = { onShown, onHidden };

  const effectiveHoldMs =
    holdMs ?? (action === undefined ? SNACKBAR_HOLD_MS : SNACKBAR_ACTION_HOLD_MS);

  useEffect(() => {
    if (message === null) {
      shown.current = null;
      Animated.timing(progress, {
        toValue: 0,
        duration: reducedMotion ? 0 : SNACKBAR_OUT_MS,
        easing: Easing.in(Easing.ease),
        useNativeDriver: true,
      }).start();

      return;
    }

    Animated.timing(progress, {
      toValue: 1,
      duration: reducedMotion ? 0 : SNACKBAR_IN_MS,
      easing: Easing.out(Easing.ease),
      useNativeDriver: true,
    }).start();

    // Reported once per message. The animation starting is what makes this true: the view is
    // mounted, laid out and on its way in, so the thing it reports has been told.
    if (shown.current !== message) {
      shown.current = message;
      callbacks.current.onShown?.();
    }

    const timer = setTimeout(() => {
      Animated.timing(progress, {
        toValue: 0,
        duration: reducedMotion ? 0 : SNACKBAR_OUT_MS,
        easing: Easing.in(Easing.ease),
        useNativeDriver: true,
      }).start(() => {
        callbacks.current.onHidden?.();
      });
    }, effectiveHoldMs);

    return () => {
      clearTimeout(timer);
    };
  }, [effectiveHoldMs, message, progress, reducedMotion]);

  const id = useId();
  const [height, setHeight] = useState(0);
  const speaking = message !== null;

  // What it would cover rises for as long as it is up.
  useEffect(() => {
    if (!speaking || inline) return;

    reportSnackbar(id, height);

    return () => {
      reportSnackbar(id, null);
    };
  }, [id, inline, speaking, height]);

  const insets = useSafeAreaInsets();
  const interactive = speaking && action !== undefined;

  return (
    <View
      className={inline ? '' : 'absolute inset-x-0 bottom-0 px-5'}
      pointerEvents={interactive ? 'box-none' : 'none'}
      style={inline ? undefined : { paddingBottom: insets.bottom + BOTTOM_INSET }}
      testID={testID}
    >
      <Animated.View
        className="flex-row items-center justify-between gap-3 rounded-card bg-ink px-4 py-3"
        onLayout={(event: LayoutChangeEvent) => {
          setHeight(event.nativeEvent.layout.height);
        }}
        pointerEvents={interactive ? 'auto' : 'none'}
        style={{
          opacity: progress,
          transform: [
            { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) },
          ],
        }}
      >
        {/* Assertive, because it is the only report of something that has finished happening. */}
        <Text
          accessibilityLiveRegion="assertive"
          className="flex-1 font-body text-[15px] leading-[22px] text-canvas"
        >
          {message ?? ''}
        </Text>
        {action === undefined || !speaking ? null : (
          <PressableFeedback
            accessibilityLabel={action.label}
            accessibilityRole="button"
            className="min-h-11 justify-center rounded-pill px-2.5"
            onPress={action.onPress}
            testID="snackbar-action"
            treatment="button"
          >
            <Text className="font-body-semibold text-[15px] leading-[22px] text-canvas">
              {action.label}
            </Text>
          </PressableFeedback>
        )}
      </Animated.View>
    </View>
  );
}
