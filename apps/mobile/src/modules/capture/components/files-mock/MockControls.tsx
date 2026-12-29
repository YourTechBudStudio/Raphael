/** Temporary: files mock for story #24. The floating "Mock" pill and the state picker behind it. */

import { SlidersHorizontal } from 'lucide-react-native';
import { useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  Chip,
  SectionHeading,
  Sheet,
  SheetBody,
  SheetHeader,
  useSnackbarLift,
} from '../../../../ui';

export interface MockControlGroup {
  readonly title: string;
  readonly options: readonly { readonly key: string; readonly label: string }[];
  readonly value: string;
  readonly onChange: (key: string) => void;
}

export function MockControls({
  groups,
  corner = 'right',
}: {
  groups: readonly MockControlGroup[];
  /** `left` where the create button has the right. */
  corner?: 'left' | 'right' | undefined;
}) {
  const [open, setOpen] = useState(false);
  const insets = useSafeAreaInsets();
  const lift = useSnackbarLift();
  const close = () => {
    setOpen(false);
  };

  return (
    <>
      <View
        pointerEvents="box-none"
        style={{
          position: 'absolute',
          ...(corner === 'right'
            ? { right: 12, bottom: insets.bottom + 150 }
            : { left: 16, bottom: insets.bottom + 24 + lift }),
        }}
      >
        <Chip
          icon={SlidersHorizontal}
          label="Mock"
          onPress={() => {
            setOpen(true);
          }}
          selected
          testID="mock-controls"
        />
      </View>
      <Sheet className="gap-4 px-5" label="the mock controls" onClose={close} visible={open}>
        <SheetHeader
          onClose={close}
          subtitle="Invented data. Nothing is sent to your server."
          title="Mock"
        />
        <SheetBody contentContainerStyle={{ gap: 18 }}>
          {groups.map((group) => (
            <View className="gap-2" key={group.title}>
              <SectionHeading>{group.title}</SectionHeading>
              <View className="flex-row flex-wrap gap-2">
                {group.options.map((option) => (
                  <Chip
                    key={option.key}
                    label={option.label}
                    onPress={() => {
                      group.onChange(option.key);
                    }}
                    selected={group.value === option.key}
                    testID={`mock-${group.title}-${option.key}`}
                  />
                ))}
              </View>
            </View>
          ))}
        </SheetBody>
      </Sheet>
    </>
  );
}
