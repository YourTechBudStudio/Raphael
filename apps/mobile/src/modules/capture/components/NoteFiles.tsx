import { Paperclip, TriangleAlert } from 'lucide-react-native';
import { Text, View } from 'react-native';

import {
  Chip,
  colors,
  floatingPillShadow,
  IconButton,
  PrimaryButton,
  Sheet,
  SheetBody,
  SheetHeader,
  Snackbar,
  TOUCH_TARGET,
} from '../../../ui';
import { FileRows, FileSourceSheet, NameTakenSheet } from '../../files';
import type { NoteFiles } from '../client/note-files.ts';
import {
  ATTACH_HINT,
  ATTACH_LABEL,
  FILES_CHIP_HINT,
  FILES_TITLE,
  filesChip,
  namesSubtitle,
  NO_FILES_YET,
  REMOVE_UNRESOLVED_HINT,
  STOP_SAVING_FIRST_HINT,
} from '../copy.ts';

/**
 * A note's files beside its tags: a paperclip and how many, or a warning and how many went wrong.
 * With none, it is the button that attaches the first.
 */
export function FilesChip({ files }: { files: NoteFiles }) {
  if (files.items.length === 0) {
    return files.readOnly ? null : (
      <AttachButton
        className="border border-line bg-card"
        disabled={files.saving}
        files={files}
        iconSize={18}
        testID="files-chip"
      />
    );
  }

  const chip = filesChip(files.items.length, files.problems);

  return (
    <Chip
      accessibilityHint={FILES_CHIP_HINT}
      accessibilityLabel={chip.spoken}
      icon={chip.warning ? TriangleAlert : Paperclip}
      label={chip.count}
      onPress={() => {
        files.open('files');
      }}
      testID="files-chip"
      variant={chip.warning ? 'warm' : 'default'}
    />
  );
}

/** The same button, floating beside the formatting controls while the body is being written. */
export function AttachTrigger({ files }: { files: NoteFiles }) {
  return (
    <View
      className="rounded-full border border-line bg-canvas"
      style={{ boxShadow: floatingPillShadow }}
    >
      <AttachButton disabled={files.saving} files={files} testID="attach-trigger" />
    </View>
  );
}

function AttachButton({
  files,
  disabled,
  className,
  iconSize,
  testID,
}: {
  files: NoteFiles;
  disabled: boolean;
  className?: string | undefined;
  iconSize?: number | undefined;
  testID: string;
}) {
  return (
    <IconButton
      accessibilityHint={ATTACH_HINT}
      className={className}
      color={colors.primary}
      disabled={disabled}
      icon={Paperclip}
      iconSize={iconSize}
      label={ATTACH_LABEL}
      onPress={() => {
        files.open('source');
      }}
      style={TOUCH_TARGET}
      testID={testID}
    />
  );
}

/** What just happened to a file: in the files sheet, or above the bar once no sheet covers it. */
export function FilesNoticeBar({ files, inSheet }: { files: NoteFiles; inSheet: boolean }) {
  return files.sheet === (inSheet ? 'files' : null) && files.notice !== null ? (
    <Snackbar
      action={files.notice.action}
      holdMs={files.notice.holdMs}
      message={files.notice.message}
      onHidden={files.onNoticeHidden}
      placement="inline"
      testID="files-notice"
    />
  ) : null;
}

/** The sheets behind the chip: the list, where a file comes from, and names that are taken. */
export function NoteFilesSheets({ files }: { files: NoteFiles }) {
  return (
    <>
      <Sheet
        className="gap-3 px-5"
        label="the files"
        onClose={files.close}
        onClosed={files.closed}
        testID="files-sheet"
        visible={files.sheet === 'files'}
      >
        <SheetHeader onClose={files.close} title={FILES_TITLE} />
        <SheetBody>
          {files.items.length === 0 ? (
            <Text className="py-3 font-body text-[16px] leading-[22px] text-ink-soft">
              {NO_FILES_YET}
            </Text>
          ) : (
            <FileRows
              items={files.items}
              onPress={files.onPress}
              onRemove={files.onRemove}
              onRetry={files.onRetry}
              readOnly={files.readOnly}
              removeUnavailableHint={files.saving ? STOP_SAVING_FIRST_HINT : REMOVE_UNRESOLVED_HINT}
            />
          )}
        </SheetBody>
        <FilesNoticeBar files={files} inSheet />
        {files.readOnly ? null : (
          <PrimaryButton
            accessibilityHint={files.saving ? STOP_SAVING_FIRST_HINT : ATTACH_HINT}
            disabled={files.saving}
            label={ATTACH_LABEL}
            onPress={() => {
              files.open('source');
            }}
            testID="files-attach"
          />
        )}
      </Sheet>

      <FileSourceSheet
        onClose={files.close}
        onClosed={files.closed}
        onPicked={files.onPicked}
        onProblem={files.onProblem}
        visible={files.sheet === 'source'}
      />

      <NameTakenSheet
        items={files.names.items}
        onClose={files.close}
        onClosed={files.closed}
        onDone={files.onNamesDone}
        subtitle={namesSubtitle({
          late: files.names.late,
          place: null,
          others: files.names.others,
        })}
        taken={files.names.taken}
        visible={files.sheet === 'names'}
      />
    </>
  );
}
