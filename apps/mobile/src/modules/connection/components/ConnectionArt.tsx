/**
 * The phone, the server and the thread between them, as Settings and the change-server screen draw
 * them: broken when the server is away, dotted while a new one is checked, solid once it answers.
 */

import { Server, ServerOff, Smartphone, type LucideIcon } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';

import { colors } from '../../../ui';

const MARK = 60;

/** Clear space around each tile, as a share of its box, which is where the thread meets it. */
const MARGIN = 0.085;

function Tile({
  icon: Icon,
  size,
  tint,
  color,
}: {
  icon: LucideIcon;
  size: number;
  tint: string;
  color: string;
}) {
  const side = size * (1 - MARGIN * 2);

  return (
    <View
      className="items-center justify-center"
      style={{
        margin: size * MARGIN,
        height: side,
        width: side,
        borderRadius: side * 0.3,
        backgroundColor: tint,
      }}
    >
      <Icon color={color} size={side * 0.54} strokeWidth={1.8} />
    </View>
  );
}

/** This phone. Also drawn, larger, by Settings' connection map. */
export function PhoneMark({ size = MARK }: { size?: number | undefined }) {
  return <Tile color={colors.primary} icon={Smartphone} size={size} tint={colors.primarySoft} />;
}

const SERVER_LOOK = {
  joined: { icon: Server, color: colors.onPrimary, tint: colors.primary },
  open: { icon: Server, color: colors.primary, tint: colors.primarySoft },
  broken: { icon: ServerOff, color: colors.inkSoft, tint: colors.wave },
} as const;

/** The server: filled once it answers, crossed out when it did not, and plain until it is asked. */
export function ServerMark({ mode, size = MARK }: { mode: ThreadMode; size?: number | undefined }) {
  return <Tile {...SERVER_LOOK[mode]} size={size} />;
}

function Dashes() {
  // Overlong on purpose: the canvas clips it to whatever length the thread is given.
  return (
    <Svg height={4} width="100%">
      <Path
        d="M2 2 H2000"
        stroke={colors.lilacDeep}
        strokeDasharray="1 7"
        strokeLinecap="round"
        strokeWidth={3}
      />
    </Svg>
  );
}

/** A dot that travels a segment while work is in flight, and is absent at rest. */
function useTravel(active: boolean, span: number) {
  const reducedMotion = useReducedMotion();
  const travel = useSharedValue(0);

  useEffect(() => {
    if (!active || reducedMotion || span === 0) {
      cancelAnimation(travel);
      travel.value = 0;
      return;
    }
    travel.value = 0;
    travel.value = withRepeat(
      withTiming(1, { duration: 900, easing: Easing.out(Easing.quad) }),
      -1,
      false,
    );
    return () => {
      cancelAnimation(travel);
    };
  }, [active, reducedMotion, span, travel]);

  return useAnimatedStyle(() => ({
    opacity: active ? 1 - travel.value ** 3 : 0,
    transform: [{ translateX: travel.value * Math.max(span - 8, 0) }],
  }));
}

/**
 * - `broken`: the server did not answer. Two loose ends in the middle.
 * - `open`: nothing is known yet. One faint dotted line.
 * - `joined`: the server answered. One solid violet line.
 */
export type ThreadMode = 'broken' | 'open' | 'joined';

function Thread({ mode, travelling }: { mode: ThreadMode; travelling: boolean }) {
  const [span, setSpan] = useState(0);
  const dot = useTravel(travelling && mode !== 'joined', span);

  if (mode === 'joined') {
    return (
      <View className="flex-1 px-1">
        <View className="h-[3px] rounded-full bg-primary" />
      </View>
    );
  }

  const travelled = (
    <View
      className="flex-1 justify-center"
      onLayout={(event) => {
        setSpan(event.nativeEvent.layout.width);
      }}
    >
      <Dashes />
      <Animated.View className="absolute left-0 h-2 w-2 rounded-full bg-primary" style={dot} />
    </View>
  );

  if (mode === 'open') return <View className="flex-1 flex-row items-center">{travelled}</View>;

  return (
    <View className="flex-1 flex-row items-center">
      {travelled}
      {/* The break: two loose ends, a little out of line with each other. */}
      <View className="w-7 flex-row items-center justify-between px-0.5">
        <View className="h-[7px] w-[7px] -translate-y-[3px] rounded-full bg-lilac-deep" />
        <View className="h-[7px] w-[7px] translate-y-[3px] rounded-full bg-lilac-deep" />
      </View>
      <View className="flex-1 justify-center opacity-50">
        <Dashes />
      </View>
    </View>
  );
}

export interface ConnectionArtProps {
  mode: ThreadMode;
  travelling: boolean;
}

/** Phone, thread, server: a small centred illustration. Decorative; the words carry the meaning. */
export function ConnectionArt({ mode, travelling }: ConnectionArtProps) {
  return (
    <View
      accessibilityElementsHidden
      className="flex-row items-center gap-2 self-center"
      importantForAccessibility="no-hide-descendants"
      style={{ width: 240 }}
    >
      <PhoneMark />
      <Thread mode={mode} travelling={travelling} />
      <ServerMark mode={mode} />
    </View>
  );
}
