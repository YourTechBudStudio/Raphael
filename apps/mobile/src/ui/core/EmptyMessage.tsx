import { Text, View } from 'react-native';

export interface EmptyMessageProps {
  title: string;
  body: string;
  testID?: string | undefined;
}

/** What a list says when there is nothing in it yet, and what to do about it. */
export function EmptyMessage({ title, body, testID }: EmptyMessageProps) {
  return (
    <View className="items-start gap-2" testID={testID}>
      <Text accessibilityRole="header" className="font-heading text-[22px] leading-[28px] text-ink">
        {title}
      </Text>
      <Text className="max-w-[340px] font-body text-[17px] leading-[25px] text-ink-soft">
        {body}
      </Text>
    </View>
  );
}
