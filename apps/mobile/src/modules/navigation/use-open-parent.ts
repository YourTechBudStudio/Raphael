import { useNavigation } from 'expo-router';
import { useCallback } from 'react';

import type { ContainerRef } from '../../infrastructure/api/contracts';
import { goBack, openContainer } from './routes';

/**
 * Opens what a page sits in. When that is the page underneath this one it goes back to it, so moving
 * up and down between the two does not pile up copies.
 */
export const useOpenParent = (): ((parent: ContainerRef) => void) => {
  const navigation = useNavigation();

  return useCallback(
    (parent) => {
      const stack = navigation.getState();
      const under = stack?.routes[stack.index - 1];
      const id = (under?.params as { readonly id?: unknown } | undefined)?.id;

      if (under?.name === `${parent.type}/[id]` && id === String(parent.id)) goBack();
      else openContainer(parent);
    },
    [navigation],
  );
};
