import { useGlobalSearchParams, usePathname } from 'expo-router';
import { useMemo } from 'react';

import { parseContainerRef, placeOf, type Place } from './refs';

/** Where the app is now, for what lives above the screens rather than in one of them. */
export const usePlace = (): Place => {
  const pathname = usePathname();

  const { currentType, currentId } = useGlobalSearchParams<{
    currentType?: string;
    currentId?: string;
  }>();

  return useMemo(() => {
    const place = placeOf(pathname);

    // Browse opened from an area or project marks it as current, so that is still where someone is.
    return place.screen === 'browse'
      ? { ...place, container: parseContainerRef(currentType, currentId) }
      : place;
  }, [pathname, currentType, currentId]);
};
