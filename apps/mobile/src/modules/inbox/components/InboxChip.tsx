import { ChevronRight, Mailbox } from 'lucide-react-native';

import { Chip } from '../../../ui';
import { INBOX_CHIP_HINT, inboxChipLabel } from '../copy.ts';

/** Home's way into Inbox. Lilac, where Unfinished is peach: this is only waiting, not at risk. */
export function InboxChip({ count, onPress }: { count: number; onPress: () => void }) {
  return (
    <Chip
      accessibilityHint={INBOX_CHIP_HINT}
      icon={Mailbox}
      label={inboxChipLabel(count)}
      onPress={onPress}
      testID="home-inbox-chip"
      trailingIcon={ChevronRight}
    />
  );
}
