import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Chip } from '../../../ui';
import { gutter } from '../../../ui/theme';
import { useConnectionStore } from '../state/connection';
import { Lighthouse } from './Lighthouse';
import { SkyWords } from './SkyWords';

export interface StoredConnectionProblemProps {
  message: string;
}

/**
 * There is something in the keychain, and it cannot be used.
 *
 * Its own screen, rather than being folded into first-run setup, because the two say opposite
 * things. Setup says "this device has never had a server"; this says "this device has one written
 * down and something is wrong with it". Sending someone through the first when the second is true
 * makes a stored connection look as though it had silently evaporated, and hides the one fact that
 * would explain it.
 *
 * The way out deletes the stored record, so it says that plainly rather than calling itself
 * "start again". Nothing on the server is touched, and the address and key can be entered again.
 */
export function StoredConnectionProblem({ message }: StoredConnectionProblemProps) {
  const insets = useSafeAreaInsets();
  const disconnect = useConnectionStore((state) => state.disconnect);

  return (
    <View className="flex-1 bg-canvas">
      <Lighthouse fog lamp="out" />
      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: gutter,
          paddingTop: insets.top + 48,
          paddingBottom: insets.bottom + 24,
        }}
      >
        <View className="w-full max-w-[420px] self-center">
          <SkyWords long>
            <Text
              accessibilityRole="header"
              className="font-heading text-[28px] leading-[34px] text-ink"
            >
              The saved connection cannot be read.
            </Text>
            <Text
              accessibilityLiveRegion="polite"
              className="font-body text-[16px] leading-[23px] text-ink-soft"
            >
              {message}
            </Text>
            <Text className="font-body text-[16px] leading-[23px] text-ink-soft">
              Nothing on your server is affected. Clearing what is saved here lets you enter the
              address and key again.
            </Text>
            <View className="flex-row pt-1">
              <Chip
                accessibilityHint="Deletes the unreadable connection from this device and returns to setup"
                label="Clear it and set up again"
                onPress={() => {
                  void disconnect();
                }}
              />
            </View>
          </SkyWords>
        </View>
      </ScrollView>
    </View>
  );
}
