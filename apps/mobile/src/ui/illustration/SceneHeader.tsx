import type { ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';

/** The scene is laid wider than the screen, which moves its subject from the middle to the right. */
const SPREAD = 1.6;
/** Past this a scene would be stretched rather than shifted, so wide screens keep it centered. */
const SCENE_MAX = 700;
/** Ground under the scene, seen only while a pull stretches the content down off it. */
const GROUND = 160;

export interface SceneHeaderProps {
  height: number;
  /** The scene's nearest color, carried on below it. */
  ground: string;
  /** A `Backdrop` with `fit="slot"`, its subject near the center of its frame. */
  children: ReactNode;
}

/** A backdrop behind the top of a page, clear on the left for the title. */
export function SceneHeader({ height, ground, children }: SceneHeaderProps) {
  const { width } = useWindowDimensions();
  const scene = Math.max(width, Math.min(width * SPREAD, SCENE_MAX));

  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        height: height + GROUND,
        overflow: 'hidden',
        backgroundColor: ground,
      }}
      testID="page-scene"
    >
      <View style={{ height, width: scene }}>{children}</View>
    </View>
  );
}
