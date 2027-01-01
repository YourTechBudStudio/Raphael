import { useNavigation } from 'expo-router';
import { useCallback } from 'react';

import { goBack, openContainer, openInbox } from './routes';

export interface ParentTarget {
  readonly kind: 'area' | 'project' | 'inbox';
  readonly id: number;
}

/**
 * Opens what a page sits in. When that is the page underneath this one it goes back to it, so moving
 * up and down between the two does not pile up copies.
 */
export const useOpenParent = (): ((parent: ParentTarget) => void) => {
  const navigation = useNavigation();

  return useCallback(
    (parent) => {
      const stack = navigation.getState();
      const under = stack?.routes[stack.index - 1];

      if (parent.kind === 'inbox') {
        if (under?.name === 'inbox') goBack();
        else openInbox();

        return;
      }

      const id = (under?.params as { readonly id?: unknown } | undefined)?.id;

      if (under?.name === `${parent.kind}/[id]` && id === String(parent.id)) goBack();
      else openContainer({ type: parent.kind, id: parent.id });
    },
    [navigation],
  );
};
