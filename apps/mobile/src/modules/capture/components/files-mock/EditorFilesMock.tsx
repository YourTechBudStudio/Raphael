/**
 * Temporary: files mock for story #24. The real `ComposerShell` with a note's files counted beside its tags.
 * Nothing here reaches the outbox or a server; every file and every outcome is invented.
 */

import { Camera, File, Images, Paperclip, Tag, TriangleAlert } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { Keyboard, View } from 'react-native';

import {
  ActionRow,
  Chip,
  colors,
  floatingPillShadow,
  IconButton,
  PrimaryButton,
  SavePill,
  Sheet,
  SheetBody,
  SheetHeader,
} from '../../../../ui';
import type { EditorPort, EditorSelectionState } from '../../../editor';
import { ArchiveIconToggle, lifecycleView } from '../../../lifecycle';
import { goBack } from '../../../navigation';
import { ComposerShell } from '../ComposerShell';
import { FileRows } from './FileRows';
import { isProblem, useMockFiles, type FileSet, type Source } from './mock-files.ts';
import { MockControls } from './MockControls';
import { NoticeBar } from './NoticeBar';

type NoteKind = 'new' | 'saved' | 'archived';

const NOTES = [
  { key: 'saved', label: 'Saved note' },
  { key: 'new', label: 'New note' },
  { key: 'archived', label: 'Archived' },
] as const;
const SETS = [
  { key: 'none', label: 'None' },
  { key: 'mixed', label: 'A few' },
  { key: 'uploading', label: 'Uploading' },
  { key: 'problems', label: 'Problems' },
] as const;

const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const BODY = {
  type: 'doc',
  content: [
    paragraph(
      'Viewing went well. The light in the front room is better than the listing suggests.',
    ),
    paragraph('Ask about the damp patch by the back door, and whether the shelves stay.'),
    paragraph('Landlord wants an answer by Friday. Read clause 14 again before signing.'),
    paragraph('Measure the hallway: the sofa is 92 cm deep.'),
  ],
};
const NODE_ID = 24;
const TAG_COUNT = 2;
const PLACE = { kind: 'project', id: 7 } as const;

export function EditorFilesMock() {
  const [note, setNote] = useState<NoteKind>('saved');
  const [set, setSet] = useState<FileSet>('mixed');

  return (
    <View className="flex-1 bg-canvas">
      <MockNote
        // A new choice is a new note: its files, its renderer and its timers all start over.
        key={`${note}:${set}`}
        note={note}
        set={set}
      />
      <MockControls
        groups={[
          {
            title: 'Files',
            options: SETS,
            value: set,
            onChange: (key) => {
              setSet(key as FileSet);
            },
          },
          {
            title: 'Note',
            options: NOTES,
            value: note,
            onChange: (key) => {
              setNote(key as NoteKind);
            },
          },
        ]}
      />
    </View>
  );
}

function MockNote({ note, set }: { note: NoteKind; set: FileSet }) {
  const fresh = note === 'new';
  const readOnly = note === 'archived';
  const mock = useMockFiles(set, fresh);
  const port = useRef<EditorPort>(null);
  const [title, setTitle] = useState('Flat on Marlowe Street');
  const [selection, setSelection] = useState<EditorSelectionState>({ active: [], available: [] });
  const [picking, setPicking] = useState(false);
  const [listing, setListing] = useState(false);

  const count = mock.files.length;
  const problems = mock.files.filter(isProblem).length;
  const attach = () => {
    Keyboard.dismiss();
    setPicking(true);
  };
  // A new note has not been given a place yet.
  const placeName = fresh ? 'Choose a place' : 'Moving house';
  const notice = <NoticeBar notice={mock.notice} onDone={mock.dismiss} />;

  // An icon and a number each, so the place beside them keeps the rest of the width.
  const tagsChip = (
    <Chip
      accessibilityLabel={`Details: ${String(TAG_COUNT)} tags`}
      icon={Tag}
      label={String(TAG_COUNT)}
      onPress={() => {}}
    />
  );
  const filesChip =
    count > 0 ? (
      <Chip
        accessibilityHint="Lists the files"
        accessibilityLabel={
          problems > 0
            ? `${String(count)} files, ${String(problems)} not attached`
            : `${String(count)} ${count === 1 ? 'file' : 'files'}`
        }
        icon={problems > 0 ? TriangleAlert : Paperclip}
        // Beside the warning, a number is read as how many went wrong.
        label={String(problems > 0 ? problems : count)}
        onPress={() => {
          setListing(true);
        }}
        testID="mock-files-chip"
        variant={problems > 0 ? 'warm' : 'default'}
      />
    ) : readOnly ? null : (
      <IconButton
        accessibilityHint="Attach from camera, photos or files"
        className="border border-line bg-card"
        color={colors.primary}
        icon={Paperclip}
        iconSize={18}
        label="Attach file"
        onPress={attach}
        testID="mock-files-chip"
      />
    );

  return (
    <>
      <ComposerShell
        attachTrigger={(typing) =>
          typing ? (
            <View
              className="rounded-full border border-line bg-canvas"
              style={{ boxShadow: floatingPillShadow }}
            >
              <IconButton
                accessibilityHint="Attach from camera, photos or files"
                color={colors.primary}
                icon={Paperclip}
                label="Attach file"
                onPress={attach}
                testID="mock-attach"
              />
            </View>
          ) : null
        }
        barAbove={listing ? null : notice}
        closeDisabled={false}
        details={
          <>
            {tagsChip}
            {filesChip}
          </>
        }
        document={BODY}
        documentId={`files-mock-${note}`}
        editorRef={port}
        eyebrow={{
          kind: 'button',
          label: placeName,
          spoken: placeName,
          hint: 'Moves this somewhere else',
          asking: fresh,
          mark: fresh ? undefined : PLACE,
          disabled: false,
          onPress: () => {},
        }}
        locked={false}
        namespace="files-mock"
        onClose={goBack}
        onCommand={(command) => {
          port.current?.send(command);
        }}
        onSelectionChange={setSelection}
        onSnapshot={() => {}}
        onTitleChange={setTitle}
        readOnly={readOnly}
        selection={selection}
        status={{
          text: fresh ? 'Draft · on this phone' : readOnly ? 'Archived' : 'Saved',
          tone: 'quiet',
        }}
        statusTrailing={
          fresh ? (
            <SavePill label="Save" onPress={goBack} />
          ) : (
            <ArchiveIconToggle
              busy={false}
              noun="note"
              onArchive={() => {}}
              onRestore={() => {}}
              unavailable={undefined}
              view={lifecycleView(NODE_ID, [])}
            />
          )
        }
        subject={fresh ? { kind: 'new', place: undefined } : { kind: 'note', id: NODE_ID }}
        title={title}
        titleLabel="Note title"
      />
      <Sheet
        className="gap-3 px-5"
        label="the files"
        onClose={() => {
          setListing(false);
        }}
        visible={listing}
      >
        <SheetHeader
          onClose={() => {
            setListing(false);
          }}
          title="Files"
        />
        <SheetBody>
          <FileRows mock={mock} readOnly={readOnly} />
        </SheetBody>
        {notice}
        {readOnly ? null : (
          <PrimaryButton
            label="Attach file"
            onPress={() => {
              // One modal at a time: iOS will not present the second while the first is leaving.
              setListing(false);
              setTimeout(attach, 320);
            }}
          />
        )}
      </Sheet>
      <SourceSheet
        onClose={() => {
          setPicking(false);
        }}
        onPick={(source) => {
          setPicking(false);
          mock.add(source);
        }}
        visible={picking}
      />
    </>
  );
}

function SourceSheet({
  visible,
  onClose,
  onPick,
}: {
  visible: boolean;
  onClose: () => void;
  onPick: (source: Source) => void;
}) {
  return (
    <Sheet className="gap-3 px-5" label="the attach sheet" onClose={onClose} visible={visible}>
      <SheetHeader onClose={onClose} title="Attach" />
      <View>
        <ActionRow
          detail="Take a photo now."
          icon={Camera}
          label="Camera"
          onPress={() => {
            onPick('camera');
          }}
        />
        <ActionRow
          detail="Choose from your library."
          icon={Images}
          label="Photos"
          onPress={() => {
            onPick('photos');
          }}
        />
        <ActionRow
          detail="PDFs, slides and anything else."
          icon={File}
          label="Files"
          onPress={() => {
            onPick('files');
          }}
        />
      </View>
    </Sheet>
  );
}
