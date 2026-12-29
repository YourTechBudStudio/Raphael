/**
 * Temporary: files mock for story #24. The snackbar's look with something to press on it, in the flow
 * above the bar rather than pinned to the window, so the keyboard never covers it.
 */

import { useEffect, useRef } from 'react';
import { Text, View } from 'react-native';

import { colors, PressableFeedback } from '../../../../ui';
import type { Notice } from './mock-files.ts';

export function NoticeBar({ notice, onDone }: { notice: Notice | null; onDone: () => void }) {
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => {
      done.current();
    }, notice.holdMs);

    return () => {
      clearTimeout(timer);
    };
  }, [notice]);

  if (notice === null) return null;

  return (
    <View className="min-h-12 flex-row items-center rounded-card bg-ink py-0.5 pl-4 pr-1">
      <Text
        accessibilityLiveRegion="assertive"
        className="flex-1 py-2.5 font-body text-[15px] leading-[22px] text-canvas"
      >
        {notice.message}
      </Text>
      {notice.action === undefined ? null : (
        <PressableFeedback
          accessibilityLabel={notice.action.label}
          className="h-11 justify-center rounded-full px-4"
          hitSlop={0}
          onPress={notice.action.onPress}
          stateLayerColor={colors.canvas}
          treatment="button"
        >
          <Text className="font-body-semibold text-[15px] text-peach">{notice.action.label}</Text>
        </PressableFeedback>
      )}
    </View>
  );
}
