import type { CardProps } from '../../../ui';
import { SELECT_ACTION } from './selection-copy';

/** Selecting by name for a screen reader, until something is selected and a tap does it. */
export const selectAction = (
  onSelect: (() => void) | undefined,
  selected: boolean | undefined,
): Pick<CardProps, 'accessibilityActions' | 'onAccessibilityAction'> =>
  onSelect === undefined || selected !== undefined
    ? {}
    : {
        accessibilityActions: [SELECT_ACTION],
        onAccessibilityAction: ({ nativeEvent }) => {
          if (nativeEvent.actionName === SELECT_ACTION.name) onSelect();
        },
      };
