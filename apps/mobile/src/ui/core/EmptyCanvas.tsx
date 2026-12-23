import { Text, View } from 'react-native';

export interface EmptyCanvasProps {
  title: string;
  body: string;
  testID?: string | undefined;
}

/**
 * What an empty screen says, set high in the open sky of the scene behind it. The scene is the
 * screen's `backdrop`, so it reaches the edges while the words keep to the gutter.
 */
export function EmptyCanvas({ title, body, testID }: EmptyCanvasProps) {
  return (
    <View className="flex-1 items-center gap-2 px-4 pt-14" testID={testID}>
      <Text className="max-w-[280px] text-center font-heading text-[28px] leading-[34px] text-ink">
        {title}
      </Text>
      <Text className="max-w-[320px] text-center font-body text-[17px] leading-[25px] text-ink-soft">
        {body}
      </Text>
    </View>
  );
}
