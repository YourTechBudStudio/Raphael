import { Archive, FolderInput, X } from 'lucide-react-native';
import { Text } from 'react-native';
import { interpolate, useAnimatedStyle } from 'react-native-reanimated';

import { AnimatedSurface, IconButton } from '../../../ui';
import {
  ARCHIVE_SELECTION_HINT,
  CLEAR_SELECTION_LABEL,
  MOVE_SELECTION_HINT,
  selectedCount,
} from './selection-copy';
import { useAppear } from './use-appear';

export interface SelectionBarProps {
  count: number;
  onClear: () => void;
  onMove: () => void;
  onArchive: () => void;
  /** Something is being done to them already. */
  busy?: boolean | undefined;
}

/** The top bar while something is selected. It takes the place and the height of the page's own. */
export function SelectionBar({ count, onClear, onMove, onArchive, busy }: SelectionBarProps) {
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
      <IconButton icon={X} label={CLEAR_SELECTION_LABEL} onPress={onClear} testID="select-clear" />
      <Text
        accessibilityLiveRegion="polite"
        className="flex-1 px-1 font-heading text-[18px] leading-[24px] text-ink"
        maxFontSizeMultiplier={1.3}
        numberOfLines={1}
        testID="select-count"
      >
        {selectedCount(count)}
      </Text>
      <IconButton
        accessibilityHint={MOVE_SELECTION_HINT}
        disabled={busy}
        icon={FolderInput}
        label="Move"
        onPress={onMove}
        testID="select-move"
      />
      <IconButton
        accessibilityHint={ARCHIVE_SELECTION_HINT}
        disabled={busy}
        icon={Archive}
        label="Archive"
        onPress={onArchive}
        testID="select-archive"
      />
    </AnimatedSurface>
  );
}
