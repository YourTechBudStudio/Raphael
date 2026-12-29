import {
  createContext,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { useWindowDimensions, type View } from 'react-native';

type Listener = () => void;

/** Lets what is on a scrolling page hear that it moved, without rendering the page again. */
export interface Viewport {
  readonly moved: () => void;
  readonly subscribe: (listener: Listener) => () => void;
}

export const ViewportContext = createContext<Viewport | null>(null);

export const useViewport = (): Viewport => {
  const [viewport] = useState<Viewport>(() => {
    const listeners = new Set<Listener>();

    return {
      moved: () => {
        for (const listener of listeners) listener();
      },
      subscribe: (listener) => {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    };
  });

  return viewport;
};

/** How far beyond the screen, in screens, still counts as near it. */
const NEAR_SCREENS = 1;

/**
 * Whether a view is on screen or about to be, for what is too costly to hold for a whole long page.
 * Everything is near on a page that does not say how it scrolls.
 */
export const useNearViewport = (
  ref: RefObject<View | null>,
): { readonly near: boolean; readonly onLayout: () => void } => {
  const viewport = use(ViewportContext);
  const { height } = useWindowDimensions();
  const [near, setNear] = useState(viewport === null);
  const mounted = useRef(true);

  const measure = useCallback(() => {
    if (viewport === null) return;
    ref.current?.measureInWindow((_x, y, _width, viewHeight) => {
      if (!mounted.current) return;
      const margin = height * NEAR_SCREENS;

      setNear(y + viewHeight > -margin && y < height + margin);
    });
  }, [height, ref, viewport]);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    measure();

    return viewport?.subscribe(measure);
  }, [measure, viewport]);

  return { near, onLayout: measure };
};
