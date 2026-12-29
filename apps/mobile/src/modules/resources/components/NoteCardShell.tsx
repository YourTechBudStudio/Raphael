import type { ReactNode } from 'react';
import { Text, View } from 'react-native';

import { Card, colors, type CardVariant } from '../../../ui';
import { selectAction } from './select-action';

/** The `p-4` around the content, which the artwork runs underneath. */
const CARD_PADDING = 16;

export interface NoteCardShellProps {
  /** Metadata footer below the title: location, archived pill, or kind label. */
  footer: ReactNode;
  title: string;
  /** Short plain-text body preview shown under the title when non-empty. */
  excerpt?: string | undefined;
  /** Optional tags rendered as frosted pills above the footer. */
  tags?: readonly string[] | undefined;
  /** Optional artwork behind the content, clipped cleanly to the card corners. */
  background?: ReactNode | undefined;
  /** Height the artwork fills from the card's foot. The title and excerpt stay above it. */
  backgroundHeight?: number | undefined;
  /** Spoken as one sentence, because a card is one control rather than separate pieces of text. */
  accessibilityLabel: string;
  /** A draft's dotted edge. Plain otherwise. */
  className?: string | undefined;
  variant?: CardVariant | undefined;
  onPress?: (() => void) | undefined;
  /** Holding it selects it. */
  onLongPress?: (() => void) | undefined;
  /** Said while cards are being selected. */
  selected?: boolean | undefined;
  testID?: string | undefined;
}

/**
 * The shape of a note card: title at top, frosted tag pills and location footer anchored below,
 * with optional artwork behind the foot of the card.
 */
export function NoteCardShell({
  footer,
  title,
  excerpt,
  tags = [],
  background,
  backgroundHeight = 0,
  accessibilityLabel,
  className,
  variant = 'lilac',
  onPress,
  onLongPress,
  selected,
  testID,
}: NoteCardShellProps) {
  return (
    <Card
      {...selectAction(onLongPress, selected)}
      accessibilityLabel={accessibilityLabel}
      className={className}
      onLongPress={onLongPress}
      onPress={onPress}
      selected={selected}
      testID={testID}
      variant={variant}
    >
      {background}
      <View className="justify-between p-4">
        <View>
          <Text className="font-heading text-[16px] leading-[22px] text-ink">{title}</Text>
          {excerpt !== undefined && excerpt !== '' ? (
            <Text
              className="mt-1.5 font-body text-[14px] leading-[20px] text-ink-soft"
              numberOfLines={3}
            >
              {excerpt}
            </Text>
          ) : null}
        </View>
        <View
          className="mt-4 justify-end gap-2"
          style={{ minHeight: Math.max(0, backgroundHeight - CARD_PADDING) }}
        >
          {tags.length > 0 ? (
            <View className="flex-row flex-wrap gap-1.5">
              {tags.map((tag) => (
                <View
                  className="rounded-full px-2.5 py-0.5"
                  key={tag}
                  style={{ backgroundColor: colors.tagPill }}
                >
                  <Text className="font-body-semibold text-[12px] text-primary">#{tag}</Text>
                </View>
              ))}
            </View>
          ) : null}
          {footer}
        </View>
      </View>
    </Card>
  );
}
