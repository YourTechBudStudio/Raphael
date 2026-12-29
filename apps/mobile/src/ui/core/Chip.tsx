import type { LucideIcon } from 'lucide-react-native';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { NodeMark, type MarkKind } from '../marks';
import { colors } from '../theme';
import { PressableFeedback } from './PressableFeedback';
import { TOUCH_TARGET } from './touch-target';

export type ChipVariant = 'default' | 'warm';

export interface ChipProps {
  label: string;
  /** Leading icon, such as the layers mark on the Browse and location chips. */
  icon?: LucideIcon | undefined;
  /** An area's or project's own mark, in place of an icon. */
  mark?: { readonly kind: MarkKind; readonly id: number } | undefined;
  /** Trailing icon, usually a chevron that says the chip opens something. */
  trailingIcon?: LucideIcon | undefined;
  /** `warm`: peach, for the one thing on a page that wants attention without being wrong. */
  variant?: ChipVariant | undefined;
  onPress?: (() => void) | undefined;
  /** Keeps the chip a button, announced and drawn as unavailable, e.g. while a retry runs. */
  disabled?: boolean | undefined;
  /** Spoken name when the label alone is not enough, such as a truncated path. */
  accessibilityLabel?: string | undefined;
  accessibilityHint?: string | undefined;
  /** Marks the chip as the current selection: darker surface, `selected` state. */
  selected?: boolean | undefined;
  className?: string | undefined;
  style?: StyleProp<ViewStyle> | undefined;
  testID?: string | undefined;
}

/** A pale pill with an icon and a label. */
export function Chip({
  label,
  icon: Icon,
  mark,
  trailingIcon: TrailingIcon,
  variant = 'default',
  onPress,
  disabled = false,
  accessibilityLabel,
  accessibilityHint,
  selected = false,
  className,
  style,
  testID,
}: ChipProps) {
  const warm = variant === 'warm';
  const surfaceClassName = [
    'h-11 flex-row items-center rounded-full border',
    mark === undefined ? 'gap-2 px-4' : 'gap-1.5 pl-2 pr-3.5',
    warm
      ? 'border-peach bg-card-warm'
      : selected
        ? 'border-primary bg-wave'
        : 'border-line bg-card',
    disabled ? 'opacity-60' : '',
    className ?? '',
  ].join(' ');

  const content = (
    <>
      {mark === undefined ? null : <NodeMark {...mark} size={30} />}
      {Icon === undefined ? null : <Icon color={colors.primary} size={18} strokeWidth={2} />}
      <Text
        className={[
          warm ? 'font-body-semibold' : 'font-body-medium',
          'shrink text-[15px] text-ink',
        ].join(' ')}
        // The pill keeps its height, so its text stops growing where it would be cut off.
        maxFontSizeMultiplier={1.6}
        numberOfLines={1}
      >
        {label}
      </Text>
      {TrailingIcon === undefined ? null : (
        <TrailingIcon color={colors.inkSoft} size={18} strokeWidth={2} />
      )}
    </>
  );

  // A chip that does nothing is a label. It stays a plain view rather than squishing under a
  // finger while announcing itself as text.
  if (onPress === undefined) {
    return (
      <View
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityRole="text"
        className={surfaceClassName}
        style={style}
        testID={testID}
      >
        {content}
      </View>
    );
  }

  return (
    <PressableFeedback
      accessibilityHint={accessibilityHint}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      className={surfaceClassName}
      disabled={disabled}
      onPress={onPress}
      style={[{ minHeight: TOUCH_TARGET.minHeight }, style]}
      testID={testID}
    >
      {content}
    </PressableFeedback>
  );
}
