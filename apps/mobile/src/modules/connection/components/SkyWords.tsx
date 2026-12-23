import type { ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { floatingPillShadow } from '../../../ui';

/** Below this many logical pixels of height, at normal text size, words reach down into the scene. */
const ROOM = 600;

export interface SkyWordsProps {
  children: ReactNode;
  /** For words that are long at any size. */
  long?: boolean | undefined;
}

/**
 * Words set in the sky over the coast. Large text or a short screen brings them down onto the
 * picture, and then they get a surface of their own, because nothing readable sits on artwork.
 */
export function SkyWords({ children, long = false }: SkyWordsProps) {
  const { height, fontScale } = useWindowDimensions();
  const crowded = long || height / fontScale < ROOM;

  return (
    <View
      className={crowded ? 'gap-3 rounded-sheet bg-canvas px-4 py-5' : 'gap-3'}
      style={crowded ? { boxShadow: floatingPillShadow } : undefined}
    >
      {children}
    </View>
  );
}
