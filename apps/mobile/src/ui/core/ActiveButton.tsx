import { Pressable, View } from 'react-native';

import { BloomIcon } from './BloomIcon';
import { BusyRing } from './BusyRing';
import { ACTIVE_MARK } from './toggle-marks';

/** The mark's box, which is also the touch target and what the ring is sized to. */
const TARGET = 44;

export interface ActiveButtonProps {
  active: boolean;
  /** A write is in flight: the ring turns and nothing can be pressed. */
  busy?: boolean | undefined;
  /** Why it cannot be pressed right now, when it cannot. The mark keeps showing the saved state. */
  unavailable?: string | undefined;
  /** Name of the project, so the spoken label stays specific. */
  label: string;
  onToggle: () => void;
}

/** Whether a project is active: the bolt alone, the favorite star's partner in the top bar. */
export function ActiveButton({
  active,
  busy = false,
  unavailable,
  label,
  onToggle,
}: ActiveButtonProps) {
  const disabled = busy || unavailable !== undefined;

  return (
    <Pressable
      accessibilityHint={unavailable ?? 'Active projects are shown first on Home'}
      accessibilityLabel={active ? `Mark ${label} as inactive` : `Mark ${label} as active`}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled, selected: active }}
      className={disabled ? 'opacity-60' : ''}
      disabled={disabled}
      hitSlop={4}
      onPress={onToggle}
      testID="project-active"
    >
      <View className="items-center justify-center" style={{ height: TARGET, width: TARGET }}>
        <BloomIcon
          dropColor={ACTIVE_MARK.dropColor}
          inactiveColor={ACTIVE_MARK.inactiveColor}
          path={ACTIVE_MARK.path}
          selected={active}
          size={24}
        />
        {busy ? <BusyRing size={TARGET} /> : null}
      </View>
    </Pressable>
  );
}
