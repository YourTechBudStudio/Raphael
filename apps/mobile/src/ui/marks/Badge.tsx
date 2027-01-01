import { useId } from 'react';
import { View } from 'react-native';
import Svg, { ClipPath, Defs, G, LinearGradient, Path, Stop } from 'react-native-svg';

import type { Tones } from '../illustration';
import type { Landmark } from './landmarks/plate';

/** Everything above the outline's middle, so a subject may rise out of it but never spill below. */
const ABOVE = 'M-10 -10H110V54H-10Z';
/** Below this the far scenery is finer than the screen can show, so it is left out. */
const DETAILED_FROM = 40;

export interface BadgeProps extends Landmark {
  outline: string;
  tones: Tones;
  size: number;
  /** Night skies start from the deepest ink; the rest are dusk. */
  night?: boolean | undefined;
  testID?: string | undefined;
}

/** A small landscape cut to an outline, with its subject rising out of the top. Decorative. */
export function Badge({
  outline,
  tones,
  size,
  night = false,
  Scene,
  Subject,
  Foreground,
  testID,
}: BadgeProps) {
  // React's ids contain characters that are not valid inside `url(#...)`.
  const id = useId().replaceAll(/[^a-zA-Z0-9]/g, '');

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={{ height: size, width: size }}
      testID={testID}
    >
      <Svg height={size} viewBox="0 0 100 100" width={size}>
        <Defs>
          <ClipPath id={`${id}-in`}>
            <Path d={outline} />
          </ClipPath>
          <ClipPath id={`${id}-rise`}>
            <Path d={outline + ABOVE} />
          </ClipPath>
          <LinearGradient id={`${id}-sky`} x1={0} x2={0} y1={0} y2={1}>
            <Stop offset={0} stopColor={night ? tones.shade : tones.mid} />
            <Stop offset={0.45} stopColor={night ? tones.deep : tones.light} />
            <Stop offset={0.8} stopColor={night ? tones.mid : tones.glow} />
          </LinearGradient>
        </Defs>
        <Path d={outline} fill={`url(#${id}-sky)`} />
        {size < DETAILED_FROM ? null : (
          <G clipPath={`url(#${id}-in)`}>
            <Scene id={id} tones={tones} />
          </G>
        )}
        {/* The two shapes overlap. Android cuts the overlap out unless told to keep it. */}
        <G clipPath={`url(#${id}-rise)`} clipRule="nonzero">
          <Subject id={id} tones={tones} />
        </G>
        <G clipPath={`url(#${id}-in)`}>
          <Foreground id={id} tones={tones} />
        </G>
      </Svg>
    </View>
  );
}
