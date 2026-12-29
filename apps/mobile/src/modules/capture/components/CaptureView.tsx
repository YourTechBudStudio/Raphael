import type { ReactNode, Ref } from 'react';

import { SavePill } from '../../../ui';
import type {
  EditorCommand,
  EditorPort,
  EditorProblem,
  EditorSelectionState,
  EditorSnapshot,
} from '../../editor';
import {
  AFTER_ANSWER_HINT,
  STOP_SAVING_FIRST_HINT,
  type DestinationEyebrow,
  type DetailsChip,
  type StatusLine,
} from '../copy.ts';
import { ComposerShell, type ComposerPlace } from './ComposerShell';
import { DetailsChipButton } from './DetailsChipButton';

export interface CaptureViewProps {
  title: string;
  /** Identity of the document under edit. Changing it replaces the renderer. */
  documentId: string;
  document: unknown;
  status: StatusLine;
  /** The pill: Save, Saving…, Try now, Retry, or Stop saving. */
  action: { readonly label: string; readonly enabled: boolean; readonly hint?: string | undefined };
  /** A Save is waiting for the server: the fields, the destination and Close wait with it. */
  saving: boolean;
  /**
   * It is being saved with its files, and was opened to look at or to stop. Nothing on it can change,
   * and Close still works. Flipping it remounts the shell (`ComposerShell.readOnly`).
   */
  sending?: boolean | undefined;
  /** Close is unavailable while files are still being copied onto this phone. */
  closeUnavailable?: string | undefined;
  /** The files chip, after the tags. */
  filesChip?: ReactNode | undefined;
  attachTrigger?: ReactNode | undefined;
  barAbove?: ReactNode | undefined;
  destination: DestinationEyebrow;
  /** The chosen place's mark. Nothing chosen has none. */
  destinationMark?: ComposerPlace | undefined;
  details: DetailsChip;
  editorRef?: Ref<EditorPort> | undefined;
  onCommand: (command: EditorCommand) => void;
  selection: EditorSelectionState;
  onSelectionChange: (state: EditorSelectionState) => void;
  onTitleChange: (value: string) => void;
  onSnapshot: (snapshot: EditorSnapshot) => void;
  onProblem?: ((problem: EditorProblem) => void) | undefined;
  onSave: () => void;
  onDestination: () => void;
  onDetails: () => void;
  onClose: () => void;
  testID?: string | undefined;
}

/**
 * Writing a new note: the editor's shape, plus the two things only a draft has - a destination that
 * can still be chosen, and a Save.
 */
export function CaptureView({
  title,
  documentId,
  document,
  status,
  action,
  saving,
  sending = false,
  closeUnavailable,
  filesChip,
  attachTrigger,
  barAbove,
  destination,
  destinationMark,
  details,
  editorRef,
  onCommand,
  selection,
  onSelectionChange,
  onTitleChange,
  onSnapshot,
  onProblem,
  onSave,
  onDestination,
  onDetails,
  onClose,
  testID,
}: CaptureViewProps) {
  // What a disabled control says instead of what it does.
  const lockedHint = sending ? STOP_SAVING_FIRST_HINT : saving ? AFTER_ANSWER_HINT : undefined;

  return (
    <ComposerShell
      attachTrigger={attachTrigger}
      barAbove={barAbove}
      details={
        <>
          <DetailsChipButton
            details={details}
            disabled={saving || sending}
            hint={lockedHint ?? details.hint}
            onPress={onDetails}
            testID="capture-details"
          />
          {filesChip}
        </>
      }
      statusTrailing={
        <SavePill
          accessibilityHint={action.hint ?? 'Creates this note on your server'}
          disabled={!action.enabled}
          label={action.label}
          onPress={onSave}
          testID="capture-action"
        />
      }
      closeDisabled={saving || closeUnavailable !== undefined}
      closeHint={saving ? AFTER_ANSWER_HINT : closeUnavailable}
      document={document}
      documentId={documentId}
      editorRef={editorRef}
      eyebrow={{
        kind: 'button',
        label: destination.label,
        spoken: destination.spoken,
        hint: lockedHint ?? destination.hint,
        mark: destinationMark,
        asking: destination.asking,
        disabled: saving || sending,
        onPress: onDestination,
      }}
      focusTitle={!sending}
      readOnly={sending}
      subject={{ kind: 'new', place: destinationMark }}
      locked={saving}
      namespace="capture"
      onClose={onClose}
      onCommand={onCommand}
      onProblem={onProblem}
      onSelectionChange={onSelectionChange}
      onSnapshot={onSnapshot}
      onTitleChange={onTitleChange}
      selection={selection}
      status={status}
      testID={testID}
      title={title}
      titleLabel="Note title"
    />
  );
}
