import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  Modal,
  Platform,
  Pressable,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AnimatedSurface } from '../core/animated-surface';
import { useKeyboardClearance } from '../core/keyboard-clearance';
import { radii, sheetShadow } from '../theme';

/**
 * One light settle on the way up. The spring travels the full sheet height, so the damping is
 * set for an overshoot of a few logical pixels rather than the ~7% of the height a softer
 * spring would give: the sheet eases through the clamp instead of parking against it.
 */
const ENTER_SPRING = { damping: 24, stiffness: 220, mass: 0.9 } as const;
/** Dismissal is calm: no bounce on the way out. */
const CLOSE_DURATION = 220;
const SCRIM_DURATION = 200;
const REDUCED_MOTION_DURATION = 150;
/** A ceiling on the overshoot, so an unusually tall sheet still travels only a few pixels past. */
const OVERSHOOT_LIMIT = 6;
/** Drag past a quarter of the sheet, or flick it, and it closes. */
const DISMISS_FRACTION = 0.25;
const DISMISS_VELOCITY = 900;
/** Downward travel before the handle takes over, so a tap on it is still a tap. */
const DRAG_ACTIVATION = 8;
/**
 * A sheet never covers more than this share of the screen. The surface clips at that cap, so a
 * host whose content can outgrow it puts that content in a `SheetBody` and pins the rest.
 */
const MAX_HEIGHT_FRACTION = 0.88;

/** The drag handle's row, across the top of the sheet. */
const HANDLE_HEIGHT = 28;

export interface SheetProps {
  /** The host owns the open state; the sheet animates itself in and out around it. */
  visible: boolean;
  onClose: () => void;
  /**
   * The sheet has left the screen and its window is gone, however it was closed.
   *
   * iOS presents one modal at a time, so whatever comes after a sheet - another sheet, a system
   * picker, the file viewer - starts from here rather than from `onClose`, which only asks.
   */
  onClosed?: (() => void) | undefined;
  children: ReactNode;
  /** Fixed height in logical pixels. Left out, the sheet sizes to its content. */
  snapHeight?: number | undefined;
  /** Classes for the sheet surface, usually padding. */
  className?: string | undefined;
  /** Spoken name of the sheet, for the scrim's close action. */
  label?: string | undefined;
  /**
   * Why the sheet cannot be closed right now, when it cannot.
   *
   * While set, the handle does not drag, the scrim is a disabled control that says this, and Android
   * back is held. The host is expected to disable its own close control with the same sentence, so
   * no way out silently does nothing.
   */
  closeUnavailable?: string | undefined;
  testID?: string | undefined;
}

/**
 * A bottom sheet: scrim, drag handle, spring entry, and four ways out (handle drag, scrim tap,
 * the host's own close control, and Android back).
 *
 * It renders in a `Modal` rather than an absolute overlay so it also covers stack screens that
 * the platform presents in their own window, such as the Search modal route, and so Android back
 * arrives as `onRequestClose` instead of a global handler that would have to guess who owns it.
 * Gesture handler needs its own root inside that window, so one is mounted here.
 */
export function Sheet({
  visible,
  onClose,
  onClosed,
  children,
  snapHeight,
  className,
  label,
  closeUnavailable,
  testID,
}: SheetProps) {
  const closable = closeUnavailable === undefined;
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const [mounted, setMounted] = useState(visible);
  const closed = useRef(onClosed);
  closed.current = onClosed;
  const wasMounted = useRef(visible);

  // iOS reports its own dismissal, which finishes after this unmounts; elsewhere the window goes with
  // the content.
  useEffect(() => {
    const left = wasMounted.current && !mounted;

    wasMounted.current = mounted;
    if (left && Platform.OS !== 'ios') closed.current?.();
  }, [mounted]);

  const translateY = useSharedValue(windowHeight);
  const opacity = useSharedValue(0);
  const scrimOpacity = useSharedValue(0);
  const sheetHeight = useSharedValue(windowHeight);

  useEffect(() => {
    if (visible) {
      setMounted(true);
    }
  }, [visible]);

  useEffect(() => {
    if (!mounted) {
      return;
    }

    if (visible) {
      scrimOpacity.value = withTiming(1, { duration: SCRIM_DURATION });
      if (reducedMotion) {
        translateY.value = 0;
        opacity.value = withTiming(1, { duration: REDUCED_MOTION_DURATION });
        return;
      }
      opacity.value = 1;
      translateY.value = sheetHeight.value;
      translateY.value = withSpring(0, ENTER_SPRING);
      return;
    }

    const finish = (finished?: boolean) => {
      'worklet';
      if (finished === true) {
        runOnJS(setMounted)(false);
      }
    };

    scrimOpacity.value = withTiming(0, {
      duration: reducedMotion ? REDUCED_MOTION_DURATION : CLOSE_DURATION,
    });

    if (reducedMotion) {
      opacity.value = withTiming(0, { duration: REDUCED_MOTION_DURATION }, finish);
      return;
    }

    translateY.value = withTiming(
      sheetHeight.value + insets.bottom,
      { duration: CLOSE_DURATION, easing: Easing.out(Easing.cubic) },
      finish,
    );
  }, [
    mounted,
    visible,
    reducedMotion,
    insets.bottom,
    opacity,
    scrimOpacity,
    sheetHeight,
    translateY,
  ]);

  // Android stops the animation where it is when something covers the app, such as a permission
  // question, and afterwards takes taps where the sheet was rather than where it is drawn.
  useEffect(() => {
    if (Platform.OS !== 'android' || !mounted || !visible) return undefined;

    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      // From just short of the end, because an animation to the value it already holds draws nothing.
      scrimOpacity.value = 0.9;
      scrimOpacity.value = withTiming(1, { duration: SCRIM_DURATION });
      opacity.value = 1;
      translateY.value = 1;
      translateY.value = withTiming(0, { duration: REDUCED_MOTION_DURATION });
    });

    return () => {
      subscription.remove();
    };
  }, [mounted, visible, opacity, scrimOpacity, translateY]);

  const dragGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(closable)
        .activeOffsetY(DRAG_ACTIVATION)
        .onUpdate((event) => {
          translateY.value = Math.max(0, event.translationY);
        })
        .onEnd((event) => {
          const past = translateY.value > sheetHeight.value * DISMISS_FRACTION;
          // The drag asks to close; it does not decide. A host that wants to confirm first
          // keeps `visible` true, so the sheet springs back to rest and waits for the answer
          // instead of parking at the offset the finger left it at. When the host does close,
          // the exit animation takes over from wherever this spring has got to.
          if (past || event.velocityY > DISMISS_VELOCITY) {
            runOnJS(onClose)();
          }
          translateY.value = withSpring(0, ENTER_SPRING);
        }),
    [closable, onClose, sheetHeight, translateY],
  );

  const sheetStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: Math.max(translateY.value, -OVERSHOOT_LIMIT) }],
  }));

  const scrimStyle = useAnimatedStyle(() => ({ opacity: scrimOpacity.value }));
  const clearance = useKeyboardClearance(
    insets.bottom + 16 + OVERSHOOT_LIMIT,
    16 + OVERSHOOT_LIMIT,
  );

  const handleLayout = (event: LayoutChangeEvent) => {
    sheetHeight.value = event.nativeEvent.layout.height;
  };

  const surface = (
    <AnimatedSurface
      className={['bg-card', className ?? ''].join(' ')}
      onLayout={handleLayout}
      style={[
        sheetStyle,
        clearance,
        {
          borderTopLeftRadius: radii.sheet,
          borderTopRightRadius: radii.sheet,
          boxShadow: sheetShadow,
          maxHeight: windowHeight * MAX_HEIGHT_FRACTION,
          paddingTop: HANDLE_HEIGHT,
          // With the keyboard up there is less room than the cap allows. Shrinking rather than
          // overflowing keeps the surface inside the window, and a `SheetBody` inside it gives
          // up the space; without one, tall content still runs past the bottom edge.
          flexShrink: 1,
          ...(snapHeight === undefined ? {} : { height: snapHeight }),
        },
      ]}
    >
      {/* Out of the flow, so a sheet's own spacing starts at its header, at one height everywhere. */}
      <GestureDetector gesture={dragGesture}>
        <View accessible={false} className="absolute inset-x-0 top-0 z-10 items-center py-3">
          <View className="h-1 w-10 rounded-full bg-line" />
        </View>
      </GestureDetector>
      {children}
    </AnimatedSurface>
  );

  return (
    <Modal
      animationType="none"
      navigationBarTranslucent
      onDismiss={() => {
        if (Platform.OS === 'ios') closed.current?.();
      }}
      onRequestClose={() => {
        if (closable) onClose();
      }}
      statusBarTranslucent
      testID={testID}
      transparent
      visible={mounted}
    >
      <GestureHandlerRootView style={{ flex: 1 }}>
        <View className="flex-1 justify-end">
          <AnimatedSurface className="absolute inset-0 bg-scrim" style={scrimStyle}>
            <Pressable
              accessibilityHint={
                closeUnavailable ?? (label === undefined ? undefined : `Closes ${label}`)
              }
              accessibilityLabel="Close"
              accessibilityRole="button"
              accessibilityState={{ disabled: !closable }}
              className="flex-1"
              disabled={!closable}
              onPress={onClose}
            />
          </AnimatedSurface>
          {/* Every sheet makes room for the keyboard: one with no field never raises it, and one
            with a field cannot forget to. */}
          <KeyboardAvoidingView behavior="padding" style={{ flexShrink: 1 }}>
            {surface}
          </KeyboardAvoidingView>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}
