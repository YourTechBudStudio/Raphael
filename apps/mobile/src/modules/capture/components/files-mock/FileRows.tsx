/** Temporary: files mock for story #24. A note's files, as listed in the files sheet. */

import { RotateCcw, X } from 'lucide-react-native';
import { Text, View } from 'react-native';

import { colors, IconButton, PressableFeedback } from '../../../../ui';
import { RingedFace } from './FileFace';
import { isProblem, stateText, type MockFile, type MockFiles } from './mock-files.ts';

const spoken = (file: MockFile) => `${file.name}, ${stateText(file)}`;
const isBusy = (mock: MockFiles, file: MockFile) =>
  file.state === 'uploading' || mock.openingId === file.id;

/** A row each, with room for the whole name, the state in words, and both controls. */
export function FileRows({ mock, readOnly }: { mock: MockFiles; readOnly: boolean }) {
  return (
    <View>
      {mock.files.map((file) => (
        <View className="flex-row items-center" key={file.id}>
          <PressableFeedback
            accessibilityHint="Opens this file"
            accessibilityLabel={spoken(file)}
            className="flex-row items-center gap-3 rounded-card py-2 pr-2"
            hitSlop={0}
            onPress={() => {
              mock.open(file);
            }}
            style={{ flex: 1 }}
          >
            <RingedFace busy={isBusy(mock, file)} file={file} size={44} />
            <View className="flex-1">
              <Text
                className="font-body-semibold text-[16px] leading-[21px] text-ink"
                ellipsizeMode="middle"
                numberOfLines={2}
              >
                {file.name}
              </Text>
              <Text
                className={`font-body text-[14px] leading-[19px] ${isProblem(file) ? 'text-danger' : 'text-ink-soft'}`}
              >
                {stateText(file)}
              </Text>
            </View>
          </PressableFeedback>
          {file.state === 'failed' ? (
            <IconButton
              color={colors.primary}
              icon={RotateCcw}
              iconSize={20}
              label={`Try ${file.name} again`}
              onPress={() => {
                mock.retry(file);
              }}
            />
          ) : null}
          {readOnly ? null : (
            <IconButton
              color={colors.inkSoft}
              icon={X}
              iconSize={20}
              label={`Remove ${file.name}`}
              onPress={() => {
                mock.remove(file);
              }}
            />
          )}
        </View>
      ))}
    </View>
  );
}
