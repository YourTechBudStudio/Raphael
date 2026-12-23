import { useEffect, type RefObject } from 'react';
import type { TextInput } from 'react-native';

/** Long enough for a sheet or a screen to arrive, so the keyboard does not interrupt it. */
const SETTLE_MS = 340;

/** Puts the cursor in a field once whatever holds it has arrived, each time `ready` turns true. */
export const useSettledFocus = (field: RefObject<TextInput | null>, ready: boolean): void => {
  useEffect(() => {
    if (!ready) return;

    const timer = setTimeout(() => {
      field.current?.focus();
    }, SETTLE_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [field, ready]);
};
