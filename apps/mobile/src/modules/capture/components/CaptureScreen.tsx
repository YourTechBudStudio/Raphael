import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler } from 'react-native';

import type { ContainerRef } from '../../../infrastructure/api/contracts';
import type { EditorPort, EditorSelectionState } from '../../editor';
import { goBack, openHome } from '../../navigation';
import { useKnownTags } from '../../resources';
import {
  announce,
  createProblem,
  leaveDraft,
  saveDraft,
  stopSaving,
  usePendingFiles,
  useUnsentRow,
  useUploadProgress,
  writeDraft,
  type UnsentRow,
} from '../../unsent';
import { createStanding, isSavingFiles } from '../attachments.ts';
import { useDestinationName, useInboxRef, usePlaceMark } from '../client/destinations.ts';
import { useNoteFiles } from '../client/note-files.ts';
import { useRowWriting } from '../client/writing.ts';
import {
  COPYING_STATUS,
  FILES_NEED_ATTENTION,
  KEPT_DRAFT_NOTICE,
  KEPT_RETRYING_NOTICE,
  NOT_KEPT_STATUS,
  STOP_SAVING_HINT,
  STOP_SAVING_LABEL,
  STOPPING_HINT,
  UPLOADING_NOTICE,
  createStatus,
  destinationEyebrow,
  detailsChip,
  saveLabel,
  savedIn,
} from '../copy.ts';
import { CaptureView } from './CaptureView';
import { DestinationSheet } from './DestinationSheet';
import { DetailsSheet } from './DetailsSheet';
import { EntityUnavailable } from './EntityUnavailable';
import { AttachTrigger, FilesChip, FilesNoticeBar, NoteFilesSheets } from './NoteFiles';

/** How long Save waits for the server before saying it will keep trying. */
const SAVE_WAIT_MS = 10_000;

export interface CaptureScreenProps {
  draftId: string;
}

const placeOf = (row: UnsentRow): ContainerRef | null =>
  row.destination === null || 'root' in row.destination ? null : row.destination;

/** The composer over one `unsent` create row. */
export function CaptureScreen({ draftId }: CaptureScreenProps) {
  const row = useUnsentRow(draftId);
  const fileCount = usePendingFiles({ draftId }).length;
  const nameOf = useDestinationName();
  const last = useRef<UnsentRow | null>(null);
  const draft = row !== undefined && row.op === 'create' ? row : null;
  /** This composer pressed Save, so what the row becomes meanwhile does not change what is open. */
  const [saving, setSaving] = useState(false);
  const left = useRef(false);

  /** Once: a save can close the composer both when it is handed over and when it lands. */
  const leave = useCallback((notice: string | null) => {
    if (left.current) return;
    left.current = true;
    if (notice !== null) announce(notice);
    goBack();
  }, []);

  // A pending row goes (or becomes an edit of what it created) when the server has it: this is where
  // a save that landed, even in the background while the composer stayed open, closes it.
  useEffect(() => {
    const before = last.current;

    last.current = draft;
    if (draft !== null || before?.status !== 'pending') return;

    const place = placeOf(before);

    leave(savedIn(place === null ? null : nameOf(place).leaf));
  }, [draft, leave, nameOf]);

  if (draft === null)
    return last.current === null ? <EntityUnavailable onClose={openHome} reason="gone" /> : null;

  const sending = !saving && isSavingFiles(draft, fileCount);

  return (
    <Composer
      // The renderer reads whether it is editable once, so stopping the save remounts it.
      key={`${draftId}:${sending ? 'sending' : 'editable'}`}
      leave={leave}
      onSaving={setSaving}
      row={draft}
      saving={saving}
      sending={sending}
    />
  );
}

function Composer({
  row,
  saving,
  onSaving,
  sending,
  leave,
}: {
  row: UnsentRow;
  saving: boolean;
  onSaving: (saving: boolean) => void;
  /** It is being saved with its files, and was opened from Unfinished. */
  sending: boolean;
  leave: (notice: string | null) => void;
}) {
  const id = row.id;
  const nameOf = useDestinationName();
  const markOf = usePlaceMark();
  const inbox = useInboxRef();
  const port = useRef<EditorPort>(null);
  const [title, setTitle] = useState(row.title);
  const description = row.description;
  // What the sheets committed is shown from here and flushed with the fields, so a sheet's write that
  // did not land is written again before Save or Close rather than lost.
  const [tags, setTags] = useState(row.tags);
  const [chosen, setChosen] = useState(row.destination);
  const pickedByUser = useRef(row.destination !== null);
  const writing = useRowWriting(
    // Nothing here can change while it is being sent, so nothing is written over what is on its way.
    (patch) => (sending ? Promise.resolve(true) : writeDraft(id, patch)),
    port,
    () => ({ title, description, tags, destination: chosen }),
  );

  // If the note opened before the hierarchy finished loading, default to Inbox once it arrives
  // without overwriting an explicit pick.
  useEffect(() => {
    if (sending || pickedByUser.current || chosen !== null || inbox === null) return;

    setChosen(inbox);
    writing.write({ destination: inbox });
  }, [chosen, inbox, sending, writing]);
  const [document] = useState<unknown>(() => row.body);
  const [selection, setSelection] = useState<EditorSelectionState>({ active: [], available: [] });
  const [unwritable, setUnwritable] = useState(false);
  const [sheet, setSheet] = useState<'destination' | 'details' | null>(null);
  const suggestions = useKnownTags(sheet === 'details');
  const [sheetSession, setSheetSession] = useState(0);
  const leaving = useRef(false);
  /** Close was pressed while files were still being copied, and is waiting for them. */
  const [waiting, setWaiting] = useState(false);
  const progress = useUploadProgress({ draftId: id });
  const files = useNoteFiles({ owner: { draftId: id }, saving: sending || saving });
  const { whenCopied } = files;
  const fileCount = files.items.length;
  const latest = useRef({ row, fileCount });

  latest.current = { row, fileCount };

  const shown = { ...row, title, description, tags, destination: chosen };
  const destination = placeOf(shown);
  const name = nameOf(destination);

  const choose = (place: ContainerRef) => {
    pickedByUser.current = true;
    setChosen(place);
    writing.write({ destination: place });
  };

  const problem = createProblem(shown);
  const standing = createStanding({
    row,
    problem,
    saving,
    fileCount,
    uploaded: Object.values(progress).filter((it) => it >= 1).length,
  });
  const stopping = standing.kind === 'stopping';

  const save = () => {
    if (saving || leaving.current) return;
    onSaving(true);

    void (async () => {
      // What is on screen is what gets saved, so it has to be on this phone first, files included.
      await whenCopied();
      if (!(await writing.flush())) {
        onSaving(false);

        return;
      }

      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        saveDraft(id),
        new Promise<null>((done) => {
          timer = setTimeout(() => done(null), SAVE_WAIT_MS);
        }),
      ]);

      clearTimeout(timer);

      // With files the note is on its way once that is stored, however long the server takes, so the
      // composer closes without its answer. Without them it closes when the save lands, through
      // `CaptureScreen`, which watches the row.
      const stored = latest.current.row.status === 'pending' && latest.current.fileCount > 0;

      if (result?.kind === 'handed_off' || (result === null && stored)) {
        leave(UPLOADING_NOTICE);

        return;
      }
      onSaving(false);
      setUnwritable(result?.kind === 'unwritable');
      if (result?.kind === 'blocked') files.onProblem(FILES_NEED_ATTENTION);
    })();
  };

  const close = () => {
    if (saving || leaving.current) return;
    if (sending) {
      leave(null);

      return;
    }
    leaving.current = true;

    void (async () => {
      setWaiting(true);
      await whenCopied();
      setWaiting(false);
      // Writing that did not reach this phone stays on screen, with the status saying so.
      if (!(await writing.flush())) {
        leaving.current = false;

        return;
      }

      const kept = await leaveDraft(id);

      leave(kept ? (row.status === 'pending' ? KEPT_RETRYING_NOTICE : KEPT_DRAFT_NOTICE) : null);
    })();
  };

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      close();

      return true;
    });

    return () => {
      subscription.remove();
    };
  });

  // A swipe back skips `close`; an empty draft still should not be kept. Files on their way in make
  // it not empty.
  const copied = useRef(whenCopied);
  copied.current = whenCopied;
  useEffect(
    () => () => {
      void copied.current().then(() => leaveDraft(id));
    },
    [id],
  );

  const openSheet = (which: 'destination' | 'details') => {
    setSheetSession((value) => value + 1);
    setSheet(which);
  };

  const closeSheet = () => {
    setSheet(null);
  };

  return (
    <>
      <CaptureView
        action={
          sending
            ? {
                label: stopping ? 'Stopping…' : STOP_SAVING_LABEL,
                enabled: !stopping,
                hint: stopping ? STOPPING_HINT : STOP_SAVING_HINT,
              }
            : {
                label: saveLabel(standing),
                enabled: !saving && !waiting && (problem === null || standing.kind === 'retrying'),
              }
        }
        attachTrigger={<AttachTrigger files={files} />}
        barAbove={<FilesNoticeBar files={files} inSheet={false} />}
        closeUnavailable={waiting ? COPYING_STATUS.text : undefined}
        // Its mark is beside it, so its own name is enough; the way there is spoken.
        destination={destinationEyebrow({ ...name, chip: name.leaf ?? name.chip })}
        destinationMark={markOf(destination)}
        details={detailsChip({
          nodeType: 'resource',
          kind: 'note',
          slug: null,
          tagCount: tags.length,
        })}
        document={document}
        documentId={id}
        editorRef={port}
        filesChip={<FilesChip files={files} />}
        onClose={close}
        onCommand={(command) => {
          port.current?.send(command);
        }}
        onDestination={() => {
          openSheet('destination');
        }}
        onDetails={() => {
          openSheet('details');
        }}
        onSave={() => {
          if (sending) void stopSaving(id, 'edit');
          else save();
        }}
        onSelectionChange={setSelection}
        onSnapshot={writing.onSnapshot}
        onTitleChange={(value) => {
          setTitle(value);
          writing.write({ title: value });
        }}
        saving={saving}
        selection={selection}
        sending={sending}
        status={
          writing.failed || unwritable
            ? NOT_KEPT_STATUS
            : waiting
              ? COPYING_STATUS
              : createStatus(standing)
        }
        testID="capture-screen"
        title={title}
      />

      <DestinationSheet
        onClose={closeSheet}
        onSelect={(place) => {
          choose(place);
          closeSheet();
        }}
        selected={destination}
        sessionId={sheetSession}
        visible={sheet === 'destination'}
      />

      <DetailsSheet
        idLabel="note ID"
        onClose={closeSheet}
        onDone={(details) => {
          setTags(details.tags);
          writing.write({ tags: details.tags });
          closeSheet();
        }}
        sessionId={sheetSession}
        slug={null}
        suggestions={suggestions}
        tags={tags}
        visible={sheet === 'details'}
      />

      <NoteFilesSheets files={files} />
    </>
  );
}
