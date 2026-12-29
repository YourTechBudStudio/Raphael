import { Platform, type ViewStyle } from 'react-native';

const SIZE = Platform.OS === 'android' ? 48 : 44;

/**
 * The least a control may measure: 44 points on iOS, 48 dp on Android. For a pressable's outer style,
 * so a control drawn smaller still takes, and reports to a screen reader, the full target.
 */
export const TOUCH_TARGET = {
  minWidth: SIZE,
  minHeight: SIZE,
  alignItems: 'center',
  justifyContent: 'center',
} as const satisfies ViewStyle;
