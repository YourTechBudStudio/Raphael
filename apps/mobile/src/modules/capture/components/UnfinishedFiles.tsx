import { useWindowDimensions, View } from 'react-native';

import { SectionHeading, useScreenReader } from '../../../ui';
import { FileCard, shouldCollapseColumns, type FileCardState } from '../../resources';
import type { PendingFile } from '../../unsent';
import type { FilesToFix } from '../client/unfinished-files.ts';
import { UNFINISHED_FILES_HEADING } from '../copy.ts';

const stateOf = (file: PendingFile): FileCardState =>
  file.reason === 'name_taken'
    ? { kind: 'name_taken' }
    : {
        kind: 'failed',
        // A failure says it did not upload already; a refusal has the server's reason.
        message: file.status === 'refused' ? (file.error ?? undefined) : undefined,
        canRetry: file.reason !== 'missing_local',
      };

/** The files as the cards they are elsewhere: two columns, or one where that would be too tight. */
export function UnfinishedFiles({ toFix }: { toFix: FilesToFix }) {
  const { width, fontScale } = useWindowDimensions();
  const stacked = shouldCollapseColumns(width, fontScale, useScreenReader());

  if (toFix.files.length === 0) return null;

  const cards = toFix.files.map((file) => (
    <FileCard
      alwaysNameParent
      fileName={file.fileName}
      key={file.id}
      mediaType={file.mediaType}
      onPress={() => {
        toFix.press(file);
      }}
      onRemove={
        file.unresolved
          ? undefined
          : () => {
              toFix.remove(file);
            }
      }
      onRetry={() => {
        toFix.retry(file);
      }}
      opening={toFix.isOpening(file)}
      parent={toFix.placeOf(file)}
      sizeBytes={file.sizeBytes}
      stagingKey={file.stagingKey}
      state={stateOf(file)}
      testID={`unfinished-file-${file.id}`}
    />
  ));

  return (
    <View className="gap-3">
      <SectionHeading>{UNFINISHED_FILES_HEADING}</SectionHeading>
      {stacked ? (
        <View className="gap-4">{cards}</View>
      ) : (
        <View className="flex-row gap-4">
          <View className="flex-1 gap-4">{cards.filter((_, index) => index % 2 === 0)}</View>
          <View className="flex-1 gap-4">{cards.filter((_, index) => index % 2 === 1)}</View>
        </View>
      )}
    </View>
  );
}
