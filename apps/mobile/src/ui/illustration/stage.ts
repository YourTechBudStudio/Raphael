import { createContext, use, useEffect } from 'react';
import {
  useFrameCallback,
  useReducedMotion,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated';

/** Where a backdrop's moving pieces are placed, so they land exactly on the painted scene. */
export interface Stage {
  /** Seconds the scene has been playing. Every movement in it is a function of this one value. */
  readonly clock: SharedValue<number>;
  /** Logical pixels per scene unit. */
  readonly scale: number;
  /** The visible area, in logical pixels. */
  readonly width: number;
  readonly height: number;
  /** How many scene units are visible across. */
  readonly reach: number;
}

export const StageContext = createContext<Stage | null>(null);

export function useStage(): Stage {
  const stage = use(StageContext);
  if (stage === null) throw new Error('A sprite belongs inside a Backdrop.');

  return stage;
}

/** A long frame, such as the first one after a pause, must not make the scene jump. */
const LONGEST_STEP = 0.05;

/**
 * Scenes move too slowly to need every display frame, and each step repaints the screen. Thirty steps
 * a second halves that work on a 60 Hz display and quarters it at 120 Hz. The margin keeps a frame
 * that arrives slightly early from being put off to the next one.
 */
const SHORTEST_STEP = 1 / 30 - 0.004;

/**
 * Counts seconds while `playing`. It holds still for reduced motion, so a scene is then a picture:
 * every movement has to look right at zero.
 */
export function useSceneClock(playing: boolean): SharedValue<number> {
  const reducedMotion = useReducedMotion();
  const clock = useSharedValue(0);
  const running = playing && !reducedMotion;
  const waited = useSharedValue(0);
  const { setActive } = useFrameCallback(({ timeSincePreviousFrame }) => {
    waited.value += (timeSincePreviousFrame ?? 0) / 1000;
    if (waited.value < SHORTEST_STEP) return;

    clock.value += Math.min(waited.value, LONGEST_STEP);
    waited.value = 0;
  }, false);

  useEffect(() => {
    setActive(running);

    return () => {
      setActive(false);
    };
  }, [running, setActive]);

  return clock;
}
