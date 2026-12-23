import { useId, useState, type ComponentType, type ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import Svg, { Defs, Rect } from 'react-native-svg';

import { colors } from '../theme';
import { BACKDROP } from './backdrop-frame';
import type { PlateProps } from './plate';
import { StageContext, useSceneClock } from './stage';
import type { Tones } from './tones';
import { Wash } from './Wash';

/** How much of the screen a scene behind it covers, from the foot up. */
const SHARE = 0.66;
/** What a scene at the end of the content gets, until layout says how much room is left. */
const FOOT_HEIGHT = 320;

export interface BackdropProps {
  /** The still part of the scene, painted once. */
  Art: ComponentType<PlateProps>;
  tones: Tones;
  /** False while the screen is covered, so nothing moves where nobody can see it. */
  playing: boolean;
  /**
   * `screen` sits at the foot of the screen, behind everything. `slot` fills the parent, for a scene
   * that follows content of unknown length and so must never end up behind it.
   */
  fit?: 'screen' | 'slot' | undefined;
  /** The moving part: `Sprite`s, drawn over the still one. */
  children?: ReactNode | undefined;
}

/**
 * A landscape across the foot of an otherwise empty screen, its sky dissolving up into the canvas.
 * Decorative, and kept out of the accessibility tree.
 */
export function Backdrop({ Art, tones, playing, fit = 'screen', children }: BackdropProps) {
  const clock = useSceneClock(playing);
  // The window is the right size, or very nearly, until layout reports the real one. Starting from
  // it means the moving pieces are there in the first frame.
  const window = useWindowDimensions();
  const [measured, setMeasured] = useState<{ width: number; height: number } | null>(null);
  const { width, height } = measured ?? {
    width: window.width,
    height: fit === 'screen' ? window.height * SHARE : FOOT_HEIGHT,
  };
  const scale = Math.max(width / BACKDROP.width, height / BACKDROP.height);
  // React's ids contain characters that are not valid inside `url(#...)`.
  const id = useId().replaceAll(/[^a-zA-Z0-9]/g, '');

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={({ nativeEvent: { layout } }) => {
        setMeasured({ width: layout.width, height: layout.height });
      }}
      pointerEvents="none"
      style={[styles.foot, { height: fit === 'screen' ? `${SHARE * 100}%` : '100%' }]}
    >
      <Svg
        height="100%"
        preserveAspectRatio="xMidYMax slice"
        viewBox={`0 0 ${String(BACKDROP.width)} ${String(BACKDROP.height)}`}
        width="100%"
      >
        <Art id={id} tones={tones} />
      </Svg>
      <StageContext value={{ clock, scale, width, height, reach: width / scale }}>
        {children}
      </StageContext>
      <Svg height="50%" style={styles.fade} width="100%">
        <Defs>
          <Wash
            id={`${id}-fade`}
            stops={[
              [0, colors.canvas],
              [0.35, colors.canvas, 0.75],
              [1, colors.canvas, 0],
            ]}
          />
        </Defs>
        <Rect fill={`url(#${id}-fade)`} height="100%" width="100%" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  foot: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    overflow: 'hidden',
  },
  fade: { position: 'absolute', top: 0, left: 0, right: 0 },
});
