import type { ReactNode, Ref } from 'react';

import type {
  EditorCommand,
  EditorPort,
  EditorProblem,
  EditorSelectionState,
  EditorSnapshot,
} from '../../editor';
import { ArchiveIconToggle, READ_ONLY_DETAILS_HINT, type LifecycleView } from '../../lifecycle';
import type { DetailsChip, StatusLine } from '../copy.ts';
import { ComposerShell, type ComposerEyebrow, type ComposerPlace } from './ComposerShell';
import { ConflictBand } from './ConflictBand';
import { DetailsChipButton } from './DetailsChipButton';
import type { WritingSubject } from './WritingScene';

export interface EditViewProps {
  /** What is being edited, for the landscape over it. */
  subject: WritingSubject;
  title: string;
  /** Identity of the document under edit. Changing it replaces the renderer. */
  documentId: string;
  document: unknown;
  status: StatusLine;
  /** Where this is filed, deepest last. Empty draws no eyebrow rather than implying the top level. */
  location: readonly string[];
  /** The mark of the last of them. The top level has none. */
  locationMark?: ComposerPlace | undefined;
  details: DetailsChip;
  /** The Move control in the eyebrow. Null keeps the eyebrow a label. */
  move: { readonly onPress: () => void; readonly disabled: boolean; readonly hint: string } | null;
  /** The entity is archived: the fields and the renderer take no writing. */
  readOnly: boolean;
  archive: {
    readonly view: LifecycleView;
    readonly busy: boolean;
    readonly unavailable: string | undefined;
    readonly noun: string;
    readonly onArchive: () => void;
    readonly onRestore: () => void;
  };
  /** The conflict band's two ways out, or null when there is no conflict. */
  conflict: { readonly onTakeServers: () => void; readonly onKeepMine: () => void } | null;
  /** A note's files, after the tags. An area or project has none of its own to show here. */
  filesChip?: ReactNode | undefined;
  attachTrigger?: ReactNode | undefined;
  /** What just happened to a file, above the bar. */
  notice?: ReactNode | undefined;
  editorRef?: Ref<EditorPort> | undefined;
  onCommand: (command: EditorCommand) => void;
  selection: EditorSelectionState;
  onSelectionChange: (state: EditorSelectionState) => void;
  onTitleChange: (value: string) => void;
  onSnapshot: (snapshot: EditorSnapshot) => void;
  onProblem?: ((problem: EditorProblem) => void) | undefined;
  onDetails: () => void;
  onClose: () => void;
  testID?: string | undefined;
}

/**
 * Editing something the server already holds. There is no Save: it autosaves, and the status line
 * beside Close says where the writing stands. The eyebrow names where it is filed and is the Move
 * control; the conflict band sits above the bar.
 */
export function EditView({
  subject,
  title,
  documentId,
  document,
  status,
  location,
  locationMark,
  details,
  move,
  readOnly,
  archive,
  conflict,
  filesChip,
  attachTrigger,
  notice,
  editorRef,
  onCommand,
  selection,
  onSelectionChange,
  onTitleChange,
  onSnapshot,
  onProblem,
  onDetails,
  onClose,
  testID,
}: EditViewProps) {
  // The mark says which kind of place it is, so its own name is enough to read; the way there is spoken.
  const segments =
    locationMark !== undefined
      ? location.slice(-1)
      : location.length > 2
        ? ['…', ...location.slice(-2)]
        : location;
  const spoken = `Filed in ${location.join(', ')}`;
  const eyebrow: ComposerEyebrow =
    segments.length === 0
      ? { kind: 'absent' }
      : move === null
        ? { kind: 'label', label: segments.join(' / '), spoken, mark: locationMark }
        : {
            kind: 'button',
            label: segments.join(' / '),
            spoken,
            hint: move.hint,
            mark: locationMark,
            disabled: move.disabled,
            onPress: move.onPress,
          };

  return (
    <ComposerShell
      attachTrigger={attachTrigger}
      barAbove={
        <>
          {conflict === null ? null : (
            <ConflictBand onKeepMine={conflict.onKeepMine} onTakeServers={conflict.onTakeServers} />
          )}
          {notice}
        </>
      }
      details={
        <>
          <DetailsChipButton
            details={details}
            // Still available while archived: the sheet opens read-only, and says so.
            hint={readOnly ? READ_ONLY_DETAILS_HINT : details.hint}
            onPress={onDetails}
            testID="edit-details"
          />
          {filesChip}
        </>
      }
      closeDisabled={false}
      document={document}
      documentId={documentId}
      editorRef={editorRef}
      eyebrow={eyebrow}
      locked={false}
      namespace="edit"
      onClose={onClose}
      onCommand={onCommand}
      onProblem={onProblem}
      onSelectionChange={onSelectionChange}
      onSnapshot={onSnapshot}
      onTitleChange={onTitleChange}
      readOnly={readOnly}
      selection={selection}
      status={status}
      subject={subject}
      statusTrailing={
        <ArchiveIconToggle
          busy={archive.busy}
          noun={archive.noun}
          onArchive={archive.onArchive}
          onRestore={archive.onRestore}
          testID="edit-archive"
          unavailable={archive.unavailable}
          view={archive.view}
        />
      }
      testID={testID}
      title={title}
      titleLabel="Title"
    />
  );
}
