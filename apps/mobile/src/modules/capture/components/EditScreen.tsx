import { retryable } from '@raphael/client';
import type { NodeEntity } from '@raphael/contracts/nodes';
import { X } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, View } from 'react-native';

import { asClientFailure, isNotFound } from '../../../infrastructure/query/failure';
import {
  ComposerFrame,
  ComposerStatus,
  IconButton,
  SkeletonBlock,
  SkeletonGroup,
  Snackbar,
} from '../../../ui';
import {
  ancestorsOf,
  pathSegments,
  TOP_LEVEL,
  useContainerPath,
  useHierarchy,
} from '../../collections/hierarchy';
import { useReachability } from '../../connection';
import type { EditorPort, EditorProblem, EditorSelectionState } from '../../editor';
import {
  archivedAlongside,
  failedActionSentence,
  lifecycleView,
  readOnlyDetailsSubtitle,
  statusSentence,
  useLifecycleAction,
  type LifecycleVerb,
} from '../../lifecycle';
import { goBack, openHome } from '../../navigation';
import { useKnownTags } from '../../resources';
import {
  discardUnsent,
  keepMine,
  outboxWrites,
  settleBeforeOpen,
  useNodeUnsent,
  useNotice,
  writeEdit,
  type UnsentRow,
} from '../../unsent';
import { useMoveNode, useNode } from '../client/node.ts';
import { useNoteFiles } from '../client/note-files.ts';
import { useRowWriting } from '../client/writing.ts';
import {
  MOVE_EYEBROW_HINT,
  NOT_KEPT_STATUS,
  UNAVAILABLE_UNTIL_FILES_HINT,
  UNAVAILABLE_UNTIL_SAVED_HINT,
  detailsChip,
  editKindWord,
  editStatus,
  idLabelOf,
  type EditStanding,
  type StatusLine,
} from '../copy.ts';
import { DetailsSheet } from './DetailsSheet';
import { EditView } from './EditView';
import { EntityUnavailable } from './EntityUnavailable';
import { MoveSheet } from './MoveSheet';
import { AttachTrigger, FilesChip, FilesNoticeBar, NoteFilesSheets } from './NoteFiles';

export interface EditScreenProps {
  /** Null when the route parameter did not name an entity. */
  id: number | null;
}

/**
 * Opening something is editing it: one screen for notes, areas and projects alike.
 *
 * The entity comes from a fresh read; writing kept on the phone for it, when there is some, is what
 * the editor opens instead. Every change goes to that `unsent` row and the runner sends it.
 */
export function EditScreen({ id }: EditScreenProps) {
  return id === null ? (
    <EntityUnavailable onClose={openHome} reason="missing" />
  ) : (
    <SettledFirst id={id} key={id} />
  );
}

/**
 * A new note whose save was never answered may already be on the server, and this may be it. Opening
 * it before that is known would let writing here race the save, so every unanswered save is settled
 * before the node is read, and one that cannot be settled opens nothing.
 *
 * A node with writing of its own on this phone skips that: it has been here before, so it is not what
 * an unanswered save made, and its writing must open offline too.
 */
function SettledFirst({ id }: { id: number }) {
  const row = useNodeUnsent(id);
  const [gate, setGate] = useState<'settling' | 'open' | 'closed'>(
    row === undefined ? 'settling' : 'open',
  );
  const started = useRef(false);

  useEffect(() => {
    if (gate !== 'settling' || started.current) return;
    started.current = true;

    void settleBeforeOpen().then(
      (settled) => {
        setGate(settled ? 'open' : 'closed');
      },
      () => {
        setGate('closed');
      },
    );
  }, [gate]);

  if (gate === 'settling') return <Opening />;
  if (gate === 'closed') return <EntityUnavailable onClose={openHome} reason="retryable" />;

  return <OpenedNode id={id} />;
}

function OpenedNode({ id }: { id: number }) {
  const node = useNode(id);
  const row = useNodeUnsent(id);
  /** Bumped to remount the editor over what the server holds now. */
  const [epoch, setEpoch] = useState(0);
  const opened = useRef(false);
  const refetch = node.refetch;

  const reload = useCallback(() => {
    void refetch().then(() => {
      setEpoch((value) => value + 1);
    });
  }, [refetch]);

  const entity = node.data;

  if (entity === undefined) {
    if (!node.isError) return <Opening />;

    const failure = asClientFailure(node.error);

    return (
      <EntityUnavailable
        onClose={openHome}
        reason={
          failure !== null && isNotFound(failure)
            ? 'missing'
            : failure === null || retryable(failure)
              ? 'retryable'
              : 'unopenable'
        }
      />
    );
  }

  // A file has no text to edit, and the editor's close would queue a body the server refuses. A file
  // opens where it is listed instead, so an old link to one opens nothing.
  if (!outboxWrites(entity)) return <EntityUnavailable onClose={openHome} reason="unopenable" />;

  // Wait for the fresh read unless the phone's own writing is what opens.
  if (!opened.current && row === undefined && !node.isFetchedAfterMount && !node.isError) {
    return <Opening />;
  }
  opened.current = true;

  return (
    <Editor
      entity={entity}
      // The renderer reads whether it is editable once, so archiving remounts it.
      key={`${String(epoch)}:${entity.archived ? 'read-only' : 'editable'}`}
      onReload={reload}
      row={row}
    />
  );
}

/** The read is in the air. The same frame, so nothing jumps when the answer lands. */
function Opening() {
  return (
    <ComposerFrame
      leading={<IconButton icon={X} label="Close" onPress={goBack} />}
      status={<ComposerStatus>Opening…</ComposerStatus>}
    >
      <SkeletonGroup className="gap-3 px-5 pt-[84px]" label="Opening this">
        <SkeletonBlock height={32} width={240} />
        <SkeletonBlock height={20} width={180} />
        <SkeletonBlock height={220} />
      </SkeletonGroup>
    </ComposerFrame>
  );
}

/**
 * Where this is filed: from the hierarchy while that is a current reading, else the server's path.
 */
const useLocation = (parentId: number | null) => {
  const tree = useHierarchy();
  const ancestors = ancestorsOf(tree.hierarchy, parentId);
  const namedHere = ancestors.length > 0 && !tree.isStale;
  const canonical = useContainerPath(namedHere || parentId === null ? null : parentId);

  const parent = namedHere ? ancestors.at(-1) : undefined;

  if (parentId === null) return { segments: [TOP_LEVEL], mark: undefined };

  return {
    segments: namedHere ? ancestors.map((step) => step.title) : pathSegments(canonical.data),
    /** Known only from the hierarchy: a path names the parent but not what kind it is. */
    mark:
      parent === undefined ? undefined : { kind: parent.systemRole ?? parent.type, id: parent.id },
  };
};

const standingOf = (row: UnsentRow | undefined, online: boolean): EditStanding => {
  if (row === undefined) return { kind: 'saved' };
  if (row.status === 'conflict') return { kind: 'conflict' };
  if (row.status === 'refused') return { kind: 'refused', message: row.error ?? '' };
  if (!online) return { kind: 'offline' };

  return row.error === null ? { kind: 'saving' } : { kind: 'waiting' };
};

/** Fatal only before the editor has answered: then there is no document on screen at all. */
const isFatal = (problem: EditorProblem): boolean =>
  problem.stage === 'document' || problem.stage === 'handshake' || problem.stage === 'envelope';

const LIFECYCLE_ACTION: Record<LifecycleVerb, string> = {
  archive: 'Couldn’t archive',
  restore: 'Couldn’t restore',
};

function Editor({
  entity,
  row,
  onReload,
}: {
  entity: NodeEntity;
  row: UnsentRow | undefined;
  onReload: () => void;
}) {
  const port = useRef<EditorPort>(null);
  const online = useReachability((state) => state.online);
  const lifecycle = useLifecycleAction();
  const moveNode = useMoveNode();
  const { segments: location, mark: locationMark } = useLocation(entity.parentId);

  // What opens: the phone's own writing when there is some, else the server's.
  const [title, setTitle] = useState(row?.title ?? entity.title);
  const description = row?.description ?? entity.description;
  // What Details committed is shown from here and flushed with the fields, so a write of it that did
  // not land is made again before Close rather than lost.
  const [slug, setSlug] = useState(row?.slug ?? entity.slug);
  const [tags, setTags] = useState(row?.tags ?? entity.tags);
  const writing = useRowWriting(
    (patch) => writeEdit(entity.id, patch),
    port,
    () => ({ title, description, slug, tags }),
  );
  const [document] = useState<unknown>(() => row?.body ?? entity.body.value);
  const [selection, setSelection] = useState<EditorSelectionState>({ active: [], available: [] });
  const [sheet, setSheet] = useState<'details' | 'move' | null>(null);
  const suggestions = useKnownTags(sheet === 'details');
  const [sheetSession, setSheetSession] = useState(0);
  const [snack, setSnack] = useState<string | null>(null);
  const [rendererFailed, setRendererFailed] = useState(false);
  const answered = useRef(false);

  const view = lifecycleView(entity.id, entity.archiveCauses);
  const readOnly = view.standing !== 'active';
  const files = useNoteFiles({
    owner: { parent: { id: entity.id, type: 'note' } },
    stored: entity.attachments,
    readOnly,
  });
  // Only a note holds files. Their state never changes what the status line says about the text.
  const isNote = entity.type === 'resource';
  const said = useNotice();
  const heard = said.message;

  // A removal the server refused is said with the note's other file news, in the files sheet while that
  // is up. It is taken over at once, because Home is still there underneath and would use it up.
  useEffect(() => {
    if (!isNote || heard === null) return;
    files.onProblem(heard);
    said.onHidden();
  });

  const saved = row === undefined;
  const unavailable = !saved
    ? UNAVAILABLE_UNTIL_SAVED_HINT
    : files.unsent
      ? UNAVAILABLE_UNTIL_FILES_HINT
      : undefined;
  // Restoring waits for the text alone: a file refused because the note is archived needs exactly that.
  const archiveUnavailable = saved && view.canRestore ? undefined : unavailable;
  const standing = standingOf(row, online);
  const pendingVerb: LifecycleVerb | null = lifecycle.pending
    ? view.canRestore
      ? 'restore'
      : 'archive'
    : null;

  const status = ((): StatusLine => {
    if (writing.failed) return NOT_KEPT_STATUS;

    const running = statusSentence(view, pendingVerb);
    const save = editStatus(standing);

    if (pendingVerb !== null && running !== null) return { text: running, tone: 'quiet' };
    if (!readOnly) return save;
    if (!saved) return { text: archivedAlongside(save.text), tone: save.tone };

    return { text: running ?? save.text, tone: 'quiet' };
  })();

  // Close waits for this phone, never for the server; writing that did not land here stays on screen.
  const close = () => {
    void writing.flush().then((ok) => {
      if (ok) goBack();
    });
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

  const runLifecycle = (verb: LifecycleVerb) => {
    void lifecycle.run({ id: entity.id, revision: entity.revision, verb }).then((failure) => {
      if (failure === null) return;

      setSnack(failedActionSentence(LIFECYCLE_ACTION[verb], failure));
      if (failure.code === 'revision_conflict') onReload();
    });
  };

  const move = async ({ parentId }: { readonly parentId: number | null }) => {
    try {
      await moveNode.mutateAsync({ id: entity.id, revision: entity.revision, parentId });
    } catch (error) {
      const failure = asClientFailure(error);

      setSnack(failedActionSentence('Couldn’t move', failure));
      if (failure?.code === 'revision_conflict') onReload();
    }
    setSheet(null);
  };

  if (rendererFailed) return <EntityUnavailable onClose={openHome} reason="unopenable" />;

  return (
    <View className="flex-1">
      <EditView
        archive={{
          view,
          busy: lifecycle.pending,
          unavailable: archiveUnavailable,
          noun: editKindWord(entity.type, entity.kind).toLowerCase(),
          onArchive: () => {
            runLifecycle('archive');
          },
          onRestore: () => {
            runLifecycle('restore');
          },
        }}
        conflict={
          row?.status === 'conflict'
            ? {
                onTakeServers: () => {
                  // This editor's writing is what was just discarded: nothing of it may be written
                  // again, including on its way out when the reload remounts it.
                  writing.abandon();
                  void discardUnsent(row.id).then(onReload);
                },
                onKeepMine: () => {
                  void keepMine(row.id).then((kept) => {
                    if (!kept) setSnack(failedActionSentence('Couldn’t keep yours', null));
                  });
                },
              }
            : null
        }
        details={detailsChip({
          nodeType: entity.type,
          kind: entity.kind,
          slug,
          tagCount: tags.length,
        })}
        attachTrigger={isNote ? <AttachTrigger files={files} /> : undefined}
        document={document}
        documentId={String(entity.id)}
        editorRef={port}
        filesChip={isNote ? <FilesChip files={files} /> : undefined}
        location={location}
        locationMark={locationMark}
        // Archived by a cause of its own, it cannot move until that is restored.
        move={
          view.standing === 'direct'
            ? null
            : {
                disabled: unavailable !== undefined,
                hint: unavailable ?? MOVE_EYEBROW_HINT,
                onPress: () => {
                  setSheetSession((value) => value + 1);
                  setSheet('move');
                },
              }
        }
        notice={isNote ? <FilesNoticeBar files={files} inSheet={false} /> : undefined}
        onClose={close}
        onCommand={(command) => {
          port.current?.send(command);
        }}
        onDetails={() => {
          setSheetSession((value) => value + 1);
          setSheet('details');
        }}
        onProblem={(problem) => {
          if (!answered.current && isFatal(problem)) setRendererFailed(true);
        }}
        onSelectionChange={setSelection}
        onSnapshot={(snapshot) => {
          answered.current = true;
          writing.onSnapshot(snapshot);
        }}
        onTitleChange={(value) => {
          setTitle(value);
          writing.write({ title: value });
        }}
        readOnly={readOnly}
        selection={selection}
        status={status}
        subject={{ kind: entity.type === 'resource' ? 'note' : entity.type, id: entity.id }}
        testID="edit-screen"
        title={title}
      />

      <DetailsSheet
        idLabel={idLabelOf(entity.type, entity.kind)}
        onClose={() => {
          setSheet(null);
        }}
        // Written once, on Done, so autosave never sends a half-typed ID.
        onDone={(details) => {
          if (details.slug !== null) setSlug(details.slug);
          setTags(details.tags);
          writing.write({
            ...(details.slug === null ? {} : { slug: details.slug }),
            tags: details.tags,
          });
          setSheet(null);
        }}
        readOnly={readOnly ? { subtitle: readOnlyDetailsSubtitle(view) } : null}
        sessionId={sheetSession}
        slug={slug}
        suggestions={suggestions}
        tags={tags}
        visible={sheet === 'details'}
      />

      <MoveSheet
        currentName={location.at(-1) ?? TOP_LEVEL}
        entity={{ id: entity.id, type: entity.type, kind: entity.kind }}
        onClose={() => {
          setSheet(null);
        }}
        onMove={move}
        parentId={entity.parentId}
        sessionId={sheetSession}
        visible={sheet === 'move'}
      />

      {isNote ? <NoteFilesSheets files={files} /> : null}

      <Snackbar
        message={snack ?? (isNote ? null : heard)}
        onHidden={() => {
          if (snack === null) said.onHidden();
          else setSnack(null);
        }}
      />
    </View>
  );
}
