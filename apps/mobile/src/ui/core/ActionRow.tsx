import type { LucideIcon } from 'lucide-react-native';
import { Text, View } from 'react-native';

import { colors } from '../theme';
import { PressableFeedback } from './PressableFeedback';

export interface ActionRowProps {
  icon: LucideIcon;
  label: string;
  /** What it does, in one line. Also the spoken hint. */
  detail: string;
  onPress: () => void;
  /** Takes something away: its icon and its words say so. */
  danger?: boolean | undefined;
  unavailable?: boolean | undefined;
  testID?: string | undefined;
}

/** One thing that can be done, named and explained: a menu's row, and a settings page's. */
export function ActionRow({
  icon: Icon,
  label,
  detail,
  onPress,
  danger = false,
  unavailable = false,
  testID,
}: ActionRowProps) {
  return (
    <PressableFeedback
      accessibilityHint={detail}
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled: unavailable }}
      className={['flex-row items-center gap-4 rounded-card', unavailable ? 'opacity-40' : ''].join(
        ' ',
      )}
      disabled={unavailable}
      onPress={onPress}
      style={{ minHeight: 60 }}
      testID={testID}
    >
      <View
        className={[
          'h-11 w-11 items-center justify-center rounded-full',
          danger ? 'border border-peach bg-card-warm' : 'bg-primary-soft',
        ].join(' ')}
      >
        <Icon color={danger ? colors.danger : colors.primary} size={21} strokeWidth={2} />
      </View>
      <View className="flex-1 py-2">
        <Text
          className={[
            'font-body-semibold text-[16px] leading-[22px]',
            danger ? 'text-danger' : 'text-ink',
          ].join(' ')}
        >
          {label}
        </Text>
        <Text className="font-body text-[14px] leading-[19px] text-ink-soft">{detail}</Text>
      </View>
    </PressableFeedback>
  );
}
