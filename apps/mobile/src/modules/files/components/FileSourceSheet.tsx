import { Camera, File, Images } from 'lucide-react-native';
import { useRef } from 'react';
import { View } from 'react-native';

import { ActionRow, Sheet, SheetHeader } from '../../../ui';
import { pickFiles } from '../client/pick';
import type { FileSource, NormalizedPickedFile } from '../normalize.ts';

export interface FileSourceSheetProps {
  visible: boolean;
  onClose: () => void;
  /** It has left the screen without a picker following it. */
  onClosed?: (() => void) | undefined;
  onPicked: (files: readonly NormalizedPickedFile[]) => void;
  /** Permission is off, a picker failed, or some of what was picked cannot be attached. */
  onProblem: (message: string) => void;
}

/**
 * Where a file comes from. The picker is a window of the system's own, and iOS shows one at a time, so
 * it opens only once this sheet is gone.
 */
export function FileSourceSheet({
  visible,
  onClose,
  onClosed,
  onPicked,
  onProblem,
}: FileSourceSheetProps) {
  const chosen = useRef<FileSource | null>(null);
  const choose = (source: FileSource) => {
    // A second tap while the sheet is leaving does not change the answer.
    if (chosen.current !== null) return;
    chosen.current = source;
    onClose();
  };

  const closed = () => {
    const source = chosen.current;

    chosen.current = null;
    onClosed?.();
    if (source === null) return;

    void pickFiles(source, { multiple: source !== 'camera' }).then((result) => {
      if (result.kind === 'cancelled') return;
      if (result.kind === 'error') {
        onProblem(result.message);

        return;
      }

      onPicked(result.files);
      if (result.skippedError !== null) onProblem(result.skippedError);
    });
  };

  return (
    <Sheet
      className="gap-3 px-5"
      label="the attach sheet"
      onClose={onClose}
      onClosed={closed}
      testID="file-source-sheet"
      visible={visible}
    >
      <SheetHeader onClose={onClose} title="Attach" />
      <View>
        <ActionRow
          detail="Take a photo now."
          icon={Camera}
          label="Camera"
          onPress={() => {
            choose('camera');
          }}
        />
        <ActionRow
          detail="Choose from your library."
          icon={Images}
          label="Photos"
          onPress={() => {
            choose('photos');
          }}
        />
        <ActionRow
          detail="PDFs, slides and anything else."
          icon={File}
          label="Files"
          onPress={() => {
            choose('files');
          }}
        />
      </View>
    </Sheet>
  );
}
