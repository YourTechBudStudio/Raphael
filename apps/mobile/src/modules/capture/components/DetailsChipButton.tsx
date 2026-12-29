import { Tag } from 'lucide-react-native';

import { Chip, colors, IconButton, TOUCH_TARGET } from '../../../ui';
import type { DetailsChip } from '../copy.ts';

export interface DetailsChipButtonProps {
  details: DetailsChip;
  hint: string;
  disabled?: boolean | undefined;
  onPress: () => void;
  testID: string;
}

/** Opens Details: a tag and how many there are, or the tag alone when there are none. */
export function DetailsChipButton({
  details,
  hint,
  disabled = false,
  onPress,
  testID,
}: DetailsChipButtonProps) {
  return details.count === null ? (
    <IconButton
      accessibilityHint={hint}
      className="border border-line bg-card"
      color={colors.primary}
      disabled={disabled}
      icon={Tag}
      iconSize={18}
      label={details.spoken}
      onPress={onPress}
      style={TOUCH_TARGET}
      testID={testID}
    />
  ) : (
    <Chip
      accessibilityHint={hint}
      accessibilityLabel={details.spoken}
      disabled={disabled}
      icon={Tag}
      label={details.count}
      onPress={onPress}
      testID={testID}
    />
  );
}
