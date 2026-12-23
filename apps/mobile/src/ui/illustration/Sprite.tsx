import type { ReactNode } from 'react';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import Svg from 'react-native-svg';

import { BACKDROP } from './backdrop-frame';
import type { Motion } from './motion';
import { useStage } from './stage';

export interface SpriteProps {
  /** The part of the scene this piece covers, in scene units. Its children draw in scene units too. */
  box: readonly [x: number, y: number, width: number, height: number];
  /** The point it turns around, in scene units. The middle of the box unless given. */
  pivot?: readonly [x: number, y: number] | undefined;
  motion: Motion;
  children: ReactNode;
}

/**
 * One moving piece of a backdrop. The drawing is painted once and only its transform and opacity
 * change, so nothing is redrawn while it moves.
 */
export function Sprite({ box: [x, y, width, height], pivot, motion, children }: SpriteProps) {
  const stage = useStage();
  const { clock, scale, reach } = stage;
  const [px, py] = pivot ?? [x + width / 2, y + height / 2];

  const moving = useAnimatedStyle(() => {
    const pose = motion(clock.value, reach);

    return {
      opacity: pose.opacity ?? 1,
      transform: [
        { translateX: (pose.x ?? 0) * scale },
        { translateY: (pose.y ?? 0) * scale },
        { rotate: `${String(pose.turn ?? 0)}deg` },
        { scaleY: pose.flip ?? 1 },
      ],
    };
  });

  return (
    <Animated.View
      style={[
        {
          position: 'absolute',
          left: stage.width / 2 + (x - BACKDROP.center) * scale,
          top: stage.height - (BACKDROP.height - y) * scale,
          width: width * scale,
          height: height * scale,
          transformOrigin: [(px - x) * scale, (py - y) * scale, 0],
        },
        moving,
      ]}
    >
      <Svg
        height="100%"
        viewBox={`${String(x)} ${String(y)} ${String(width)} ${String(height)}`}
        width="100%"
      >
        {children}
      </Svg>
    </Animated.View>
  );
}
