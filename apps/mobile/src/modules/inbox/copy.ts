/** What Inbox can hold. Never an area. */
export type InboxKind = 'project' | 'note' | 'file';

export const INBOX_TITLE = 'Inbox';
/** Over the list. */
export const INBOX_INTRO = 'Safely delivered. Forwarding address pending.';
export const INBOX_EMPTY_TITLE = 'Suspiciously tidy.';
export const INBOX_EMPTY_BODY =
  'Everything is filed. Your next bright idea should be along shortly.';
export const inboxChipLabel = (count: number, hasMore = false): string =>
  `${String(count)}${hasMore ? '+' : ''} in Inbox`;
export const inboxChipSpokenLabel = (count: number, hasMore = false): string =>
  hasMore ? `More than ${String(count)} in Inbox` : inboxChipLabel(count);
export const INBOX_CHIP_HINT = 'Opens everything not filed yet';

export const KIND_WORD: Record<InboxKind, string> = {
  project: 'Project',
  note: 'Note',
  file: 'File',
};
