import { X } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { Text, View } from 'react-native';

import { IconButton } from '../core/IconButton';

export interface SheetHeaderProps {
  title: string;
  /** One quiet line under the title: the current path, or what the sheet holds. */
  subtitle?: string | undefined;
  /** Replaces the close button, such as a way back to the sheet's previous step. */
  leading?: ReactNode | undefined;
  /** Sits after the title block, such as a Save pill. */
  trailing?: ReactNode | undefined;
  /** Used by the default close button; ignored when `leading` is given. */
  onClose?: (() => void) | undefined;
  className?: string | undefined;
  testID?: string | undefined;
}

/**
 * The title row of a sheet: a way out on the left, always visible and always in the same place, then
 * the title, an optional subtitle and at most one action.
 */
export function SheetHeader({
  title,
  subtitle,
  leading,
  trailing,
  onClose,
  className,
  testID,
}: SheetHeaderProps) {
  return (
    <View className={['flex-row items-start gap-3', className ?? ''].join(' ')} testID={testID}>
      <View className="-ml-1">
        {leading ?? <IconButton icon={X} label="Close" onPress={onClose} />}
      </View>
      <View className="flex-1 gap-1 pt-[5px]">
        <Text
          accessibilityRole="header"
          className="font-heading text-[28px] leading-[34px] text-ink"
          // Beside the close button, a bigger title breaks inside its words.
          maxFontSizeMultiplier={2}
        >
          {title}
        </Text>
        {subtitle === undefined ? null : (
          <Text className="font-body text-[15px] leading-[22px] text-ink-soft">{subtitle}</Text>
        )}
      </View>
      {trailing}
    </View>
  );
}
