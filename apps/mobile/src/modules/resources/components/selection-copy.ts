/** What selecting cards says. */
export const CLEAR_SELECTION_LABEL = 'Clear selection';
export const MOVE_SELECTION_HINT = 'Chooses another area or project for them';
export const ARCHIVE_SELECTION_HINT = 'Archives everything selected';
/** Holding a card is hard to discover without sight, so a screen reader is offered it by name. */
export const SELECT_ACTION = { name: 'select', label: 'Select' } as const;
export const selectedCount = (count: number): string => `${String(count)} selected`;
