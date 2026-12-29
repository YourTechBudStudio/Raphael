import { useRef, type ReactNode } from 'react';
import {
  RefreshControl,
  ScrollView,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, gutter } from '../theme';
import { useViewport, ViewportContext } from './use-near-viewport';

/**
 * Clearance under the scroll content so the create dock never covers the last card:
 * the buttons plus the space they float in.
 */
const CREATE_DOCK_CLEARANCE = 120;
/** Enough for a scene to stay whole, with the create dock over its foreground. */
const FOOT_MIN_HEIGHT = 320;
/** How far the page moves before what is near the screen is worked out again. */
const NEAR_STEP = 160;
/** How close to the bottom, in logical pixels, counts as reaching the end. */
const END_THRESHOLD = 480;

export interface ScreenProps {
  children: ReactNode;
  /** Top bar, drawn inside the safe area and above the scrolling content. */
  header?: ReactNode | undefined;
  /** Decoration filling the screen behind everything else. It does not scroll. */
  backdrop?: ReactNode | undefined;
  /**
   * Decoration after the content, edge to edge. It takes whatever height the content leaves, and
   * scrolls with it, so it is never behind anything.
   */
  foot?: ReactNode | undefined;
  /** Extra bottom padding on top of the create dock clearance. */
  extraBottomPadding?: number | undefined;
  /** Set false on screens with no create dock, to drop its clearance. */
  createDock?: boolean | undefined;
  /** Called as the scroll nears the end, for a body that can load more. */
  onEndReached?: (() => void) | undefined;
  /** Called when the scroll passes `scrollMark`, either way. */
  onPassMark?: ((past: boolean) => void) | undefined;
  scrollMark?: number | undefined;
  /** Pull down to reload what the screen shows. `refreshing` keeps the indicator up meanwhile. */
  onRefresh?: (() => void) | undefined;
  refreshing?: boolean | undefined;
  className?: string | undefined;
  contentContainerStyle?: StyleProp<ViewStyle> | undefined;
  testID?: string | undefined;
}

/**
 * The screen frame: canvas background, safe-area aware, a fixed header slot and a scrolling
 * body on the 20px gutter. Taps reach buttons while the keyboard is up, and scrolling the
 * body puts the keyboard away.
 */
export function Screen({
  children,
  header,
  backdrop,
  foot,
  extraBottomPadding = 0,
  createDock = true,
  onEndReached,
  onPassMark,
  scrollMark = 0,
  onRefresh,
  refreshing = false,
  className,
  contentContainerStyle,
  testID,
}: ScreenProps) {
  const insets = useSafeAreaInsets();
  const wasPast = useRef(false);
  const viewport = useViewport();
  const lastNear = useRef(0);
  const bottomClearance = createDock ? CREATE_DOCK_CLEARANCE : 24;

  return (
    <View className={['flex-1 bg-canvas', className ?? ''].join(' ')} testID={testID}>
      {backdrop}
      {header === undefined ? null : (
        <View style={{ paddingHorizontal: gutter, paddingTop: insets.top + 8 }}>{header}</View>
      )}
      <ScrollView
        contentContainerStyle={[
          {
            paddingHorizontal: gutter,
            paddingTop: header === undefined ? insets.top + 8 : 16,
            paddingBottom: insets.bottom + bottomClearance + extraBottomPadding,
          },
          foot === undefined ? undefined : { flexGrow: 1, paddingBottom: 0 },
          contentContainerStyle,
        ]}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) => {
          const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
          const past = contentOffset.y > scrollMark;

          if (past !== wasPast.current) {
            wasPast.current = past;
            onPassMark?.(past);
          }
          if (Math.abs(contentOffset.y - lastNear.current) >= NEAR_STEP) {
            lastNear.current = contentOffset.y;
            viewport.moved();
          }
          if (contentOffset.y + layoutMeasurement.height >= contentSize.height - END_THRESHOLD) {
            onEndReached?.();
          }
        }}
        onContentSizeChange={viewport.moved}
        refreshControl={
          onRefresh === undefined ? undefined : (
            <RefreshControl
              colors={[colors.primary]}
              onRefresh={onRefresh}
              refreshing={refreshing}
              tintColor={colors.primary}
            />
          )
        }
        scrollEventThrottle={64}
        showsVerticalScrollIndicator={false}
      >
        <ViewportContext value={viewport}>{children}</ViewportContext>
        {foot === undefined ? null : (
          <View style={{ flex: 1, minHeight: FOOT_MIN_HEIGHT, marginHorizontal: -gutter }}>
            {foot}
          </View>
        )}
      </ScrollView>
    </View>
  );
}
