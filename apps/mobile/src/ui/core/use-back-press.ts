import { useEffect, useRef } from 'react';
import { BackHandler } from 'react-native';

/** Takes Android's back button while `active`, for something open on top of the page. */
export const useBackPress = (active: boolean, onBack: () => void): void => {
  const latest = useRef(onBack);
  latest.current = onBack;

  useEffect(() => {
    if (!active) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      latest.current();

      return true;
    });

    return () => {
      subscription.remove();
    };
  }, [active]);
};
