import { useEffect } from 'react';
import { Easing, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';

const APPEAR_MS = 180;

/** Runs 0 to 1 once, as the thing using it arrives. */
export const useAppear = () => {
  const reducedMotion = useReducedMotion();
  const shown = useSharedValue(reducedMotion ? 1 : 0);

  useEffect(() => {
    shown.value = withTiming(1, {
      duration: reducedMotion ? 0 : APPEAR_MS,
      easing: Easing.out(Easing.cubic),
    });
  }, [reducedMotion, shown]);

  return shown;
};
