import { RotateCcw, X } from 'lucide-react-native';
import { Text, View } from 'react-native';

import { colors, IconButton, PressableFeedback, TOUCH_TARGET } from '../../../ui';
import type { AttachmentItem } from '../attachment.ts';
import {
  CANCEL_DOWNLOAD_HINT,
  NAME_TAKEN_TEXT,
  OPEN_FILE_HINT,
  RESOLVE_NAME_HINT,
  SAVING_FILE_TEXT,
  UPLOAD_FAILED_TEXT,
  uploadingText,
} from '../copy.ts';
import { formatFileSize } from '../normalize.ts';
import { RingedFace } from './FileFace';

const FACE = 44;

/** The state in words, or null when the file is just there. */
const stateOf = (item: AttachmentItem): string | null => {
  if (item.kind === 'server') return null;

  switch (item.state) {
    case 'staged':
      return null;
    case 'uploading':
      return uploadingText(item.progress);
    case 'saving':
      return SAVING_FILE_TEXT;
    case 'failed':
    case 'refused':
      return item.nameTaken ? NAME_TAKEN_TEXT : (item.error ?? UPLOAD_FAILED_TEXT);
  }
};

export interface FileRowsProps {
  items: readonly AttachmentItem[];
  /** Nothing can be removed or tried again; opening still works. */
  readOnly: boolean;
  /** Why Remove is unavailable, for the files where it is. */
  removeUnavailableHint: string;
  /** Opens it, cancels its download while that runs, or opens the name choices when its name is taken. */
  onPress: (item: AttachmentItem) => void;
  onRetry: (item: AttachmentItem) => void;
  onRemove: (item: AttachmentItem) => void;
}

/** A row each, with room for the whole name, the state in words, and each control on its own. */
export function FileRows({
  items,
  readOnly,
  removeUnavailableHint,
  onPress,
  onRetry,
  onRemove,
}: FileRowsProps) {
  return (
    <View>
      {items.map((item) => {
        const pending = item.kind === 'pending';
        const state = stateOf(item);
        const problem = pending && (item.state === 'failed' || item.state === 'refused');
        const nameTaken = pending && item.nameTaken;
        const removable = !pending || item.canRemove;
        const size = formatFileSize(item.sizeBytes);

        return (
          <View className="flex-row items-center" key={item.key} testID={`file-row-${item.key}`}>
            <PressableFeedback
              accessibilityHint={
                nameTaken
                  ? RESOLVE_NAME_HINT
                  : item.opening && !pending
                    ? CANCEL_DOWNLOAD_HINT
                    : OPEN_FILE_HINT
              }
              accessibilityLabel={[item.fileName, size, state].filter(Boolean).join(', ')}
              accessibilityState={{ busy: item.opening }}
              className="flex-row items-center gap-3 rounded-card py-2 pr-2"
              hitSlop={0}
              onPress={() => {
                onPress(item);
              }}
              style={{ flex: 1 }}
            >
              <RingedFace
                busy={
                  item.opening ||
                  (pending && (item.state === 'uploading' || item.state === 'saving'))
                }
                file={
                  pending
                    ? { mediaType: item.mediaType, stagingKey: item.stagingKey }
                    : { mediaType: item.mediaType, fileNodeId: item.fileNodeId }
                }
                problem={problem}
                size={FACE}
              />
              <View className="flex-1">
                <Text
                  className="font-body-semibold text-[16px] leading-[21px] text-ink"
                  ellipsizeMode="middle"
                  numberOfLines={2}
                >
                  {item.fileName}
                </Text>
                <Text
                  className={`font-body text-[14px] leading-[19px] ${problem ? 'text-danger' : 'text-ink-soft'}`}
                >
                  {state ?? size}
                </Text>
              </View>
            </PressableFeedback>
            {pending && problem && item.canRetry && !readOnly ? (
              <IconButton
                color={colors.primary}
                icon={RotateCcw}
                iconSize={20}
                label={`Try ${item.fileName} again`}
                onPress={() => {
                  onRetry(item);
                }}
                style={TOUCH_TARGET}
              />
            ) : null}
            {readOnly ? null : (
              <IconButton
                accessibilityHint={removable ? undefined : removeUnavailableHint}
                color={colors.inkSoft}
                disabled={!removable}
                icon={X}
                iconSize={20}
                label={`Remove ${item.fileName}`}
                onPress={() => {
                  onRemove(item);
                }}
                style={TOUCH_TARGET}
              />
            )}
          </View>
        );
      })}
    </View>
  );
}
