import { ChevronRight, Mailbox } from 'lucide-react-native';

import { Chip } from '../../../ui';
import { INBOX_CHIP_HINT, inboxChipLabel, inboxChipSpokenLabel } from '../copy.ts';

/** Home's way into Inbox. Lilac, where Unfinished is peach: this is only waiting, not at risk. */
export function InboxChip({
  count,
  hasMore = false,
  onPress,
}: {
  count: number;
  hasMore?: boolean | undefined;
  onPress: () => void;
}) {
  return (
    <Chip
      accessibilityHint={INBOX_CHIP_HINT}
      accessibilityLabel={inboxChipSpokenLabel(count, hasMore)}
      icon={Mailbox}
      label={inboxChipLabel(count, hasMore)}
      onPress={onPress}
      testID="home-inbox-chip"
      trailingIcon={ChevronRight}
    />
  );
}
