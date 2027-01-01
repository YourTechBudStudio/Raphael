import { useCallback, useEffect, useRef, useState } from 'react';

import { asClientFailure } from '../../../infrastructure/query/failure';
import { invalidateActivation } from '../../../infrastructure/query/invalidate';
import { queryClient } from '../../../infrastructure/query/query-client';
import { useConnectionSession } from '../../connection';
import {
  fileSlug,
  NameTakenSheet,
  type NameTakenAnswer,
  type NameHolder,
  type NameTakenItem,
} from '../../files';
import { useSheetsStore, type OpenSheet } from '../../navigation';
import { announce, retryFile, useUnsentFile, type PendingFile } from '../../unsent';
import { lateClash } from '../attachments.ts';
import { useDestinationName } from '../client/destinations.ts';
import { settleLateClash } from '../client/late-clash.ts';
import {
  moveAnswered,
  moveMany,
  type MoveAnswer,
  type MoveOutcome,
  type SendMove,
} from '../client/move-many.ts';
import { namesInUse } from '../client/names-in-use.ts';
import { sendMove, useNodeFacts } from '../client/node.ts';
import { namesSubtitle, NOT_KEPT_STATUS } from '../copy.ts';
import { AddFilesScreen } from './AddFilesScreen';
import { moveNamesSubtitle, movedSentence } from './files-copy.ts';
import { MoveSheet } from './MoveSheet';

/**
 * What a page asks for by a navigation request because its own module may not reach here: adding files,
 * moving a selection, and choosing for a file whose name was refused. Mounted once, above the screens,
 * so leaving the page that asked does not take the sheet or its work with it.
 */
export function RequestHost() {
  const open = useSheetsStore((state) => state.open);
  const session = useSheetsStore((state) => state.session);

  return (
    <>
      <AddFilesHost open={open} session={session} />
      <MoveHost open={open} session={session} />
      <LateClashHost open={open} session={session} />
    </>
  );
}

interface HostProps {
  open: OpenSheet | null;
  session: number;
}

/** What was asked for, kept while its sheet leaves. */
const useRequest = <K extends OpenSheet['kind']>(
  { open, session }: HostProps,
  kind: K,
): { readonly request: Extract<OpenSheet, { kind: K }> | null; readonly key: number } => {
  type Request = Extract<OpenSheet, { kind: K }>;
  const last = useRef<{ request: Request | null; key: number }>({ request: null, key: 0 });

  if (open?.kind === kind) last.current = { request: open as Request, key: session };

  return last.current;
};

function AddFilesHost(props: HostProps) {
  const { request, key } = useRequest(props, 'add-files');
  const close = useSheetsStore((state) => state.close);

  return request === null ? null : (
    <AddFilesScreen
      // Each opening is its own page.
      key={key}
      onClose={close}
      startIn={request.container}
      visible={props.open?.kind === 'add-files'}
    />
  );
}

const NO_NAMES: ReadonlySet<string> = new Set();

function MoveHost(props: HostProps) {
  const { request, key } = useRequest(props, 'move-items');
  const close = useSheetsStore((state) => state.close);
  const session = useConnectionSession();
  const nameOf = useDestinationName();
  const [choosing, setChoosing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [outcome, setOutcome] = useState<{
    readonly result: MoveOutcome;
    readonly parentId: number;
    readonly place: string;
  } | null>(null);
  const answers = useRef<readonly NameTakenAnswer[] | null>(null);
  const opened = props.open?.kind === 'move-items';

  useEffect(() => {
    if (!opened) return;
    setOutcome(null);
    setChoosing(true);
  }, [key, opened]);

  if (request === null) return null;

  const { items } = request;
  const hasProject = items.some((item) => item.kind === 'project');
  const places = new Set(items.map((item) => item.parentId));
  const shared = places.size === 1 ? ([...places][0] ?? null) : null;

  const senderTo =
    (parentId: number): SendMove =>
    async (item, change) => {
      if (session === null) throw new Error('No connection');

      try {
        await sendMove(queryClient, session, {
          id: item.id,
          revision: item.revision,
          parentId,
          ...change,
        });

        return null;
      } catch (error) {
        return (
          asClientFailure(error) ?? {
            kind: 'network',
            effect: 'write',
            delivery: 'unknown',
            message: String(error),
          }
        );
      }
    };
  const refresh = () => {
    if (session !== null) void invalidateActivation(queryClient, session.activation);
  };
  /** Says how it went, and leaves chosen what is still where it was. */
  const finish = (
    done: Pick<MoveOutcome, 'moved' | 'failed'>,
    place: string,
    undecided: readonly number[],
  ) => {
    const message = movedSentence(
      done.moved.length,
      done.failed.map((it) => it.failure),
      place,
    );

    if (message !== null) announce(message);
    request.onSettled(new Set([...done.failed.map((it) => it.id), ...undecided]));
    // Something else may have been opened while the last of them went.
    if (useSheetsStore.getState().session === key) close();
  };

  const moveTo = async (parentId: number) => {
    const node = nameOf({ type: 'area', id: parentId });
    const place = node.leaf ?? 'the chosen place';
    const result = await moveMany({
      items,
      parentId,
      send: senderTo(parentId),
      readNames: () => namesInUse(parentId),
    });

    refresh();
    setChoosing(false);
    if (result.clashes.length === 0) finish(result, place, []);
    else setOutcome({ result, parentId, place });
  };

  const settle = async (given: readonly NameTakenAnswer[]) => {
    if (outcome === null) return;

    const { result, parentId, place } = outcome;
    const decided = given.flatMap(({ key: id, choice, fileName, holder }): MoveAnswer[] => {
      const item = result.clashes.find((clash) => String(clash.item.id) === id)?.item;

      if (item === undefined) return [];
      if (choice === 'both') {
        return [{ item, change: { slug: fileSlug(fileName) ?? item.slug } }];
      }

      return [
        {
          item,
          change: choice === 'replace' && holder.kind === 'file' ? { replaces: holder.id } : null,
        },
      ];
    });
    const rest = await moveAnswered(decided, senderTo(parentId));

    refresh();
    finish(
      { moved: [...result.moved, ...rest.moved], failed: [...result.failed, ...rest.failed] },
      place,
      [],
    );
  };

  return (
    <>
      <MoveSheet
        count={items.length}
        currentName=""
        entity={{ id: 0, type: hasProject ? 'project' : 'resource', kind: null }}
        onClose={() => {
          setChoosing(false);
          close();
        }}
        onClosed={() => {
          // iOS presents one sheet at a time.
          if (outcome !== null) setAsking(true);
        }}
        onMove={async ({ parentId }) => {
          if (parentId !== null) await moveTo(parentId);
        }}
        parentId={shared}
        sessionId={key}
        visible={opened && choosing}
      />
      <NameTakenSheet
        action="move"
        items={(outcome?.result.clashes ?? []).map(({ item, holder }): NameTakenItem => ({
          key: String(item.id),
          fileName: item.title,
          renames: item.slug,
          file: { mediaType: item.mediaType ?? '', fileNodeId: item.id },
          holder,
        }))}
        onClose={() => {
          answers.current = null;
          setAsking(false);
        }}
        onClosed={() => {
          const given = answers.current;

          answers.current = null;
          if (outcome === null) return;
          if (given !== null) void settle(given);
          else {
            finish(
              outcome.result,
              outcome.place,
              outcome.result.clashes.map(({ item }) => item.id),
            );
          }
        }}
        onDone={(given) => {
          answers.current = given;
          setAsking(false);
        }}
        subtitle={moveNamesSubtitle(outcome?.place ?? '', outcome?.result.moved.length ?? 0)}
        taken={outcome?.result.taken ?? NO_NAMES}
        visible={asking}
      />
    </>
  );
}

interface Asked {
  readonly file: PendingFile;
  /** What the place itself says has the name. Null when it could not be asked. */
  readonly holder: NameHolder | null;
  readonly taken: ReadonlySet<string>;
}

function LateClashHost(props: HostProps) {
  const { request, key } = useRequest(props, 'late-clash');
  const close = useSheetsStore((state) => state.close);
  const nameOf = useDestinationName();
  const [asked, setAsked] = useState<Asked | null>(null);
  const [visible, setVisible] = useState(false);
  const file = useUnsentFile(request?.fileId ?? null);
  const latest = useRef(file);
  latest.current = file;
  const parent = file !== undefined && 'parent' in file.owner ? file.owner.parent : null;
  // For when the names cannot be read: what the server said has it, if that at least can be.
  const holderId = file?.clashHolder?.kind === 'file' ? file.clashHolder.id : null;
  const facts = useNodeFacts(holderId === null ? [] : [holderId]);

  const opened = props.open?.kind === 'late-clash';

  const ask = useCallback(
    async (signal: AbortSignal) => {
      const asking = latest.current;

      if (asking === undefined || !('parent' in asking.owner)) {
        close();

        return;
      }
      const slug = fileSlug(asking.fileName);
      const { fresh, names } = await namesInUse(asking.owner.parent.id, {
        signal,
        except: asking.id,
      });

      if (signal.aborted) return;

      const holder = names.findLast((it) => it.slug === slug)?.holder;

      if (fresh && holder === undefined) {
        close();
        if (!(await retryFile(asking.id))) announce(`${NOT_KEPT_STATUS.text}.`);

        return;
      }
      setAsked({
        file: asking,
        holder: fresh ? (holder ?? null) : null,
        taken: new Set([...names.map((it) => it.slug), ...(slug === null ? [] : [slug])]),
      });
      setVisible(true);
    },
    [close],
  );

  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();

    setVisible(false);
    void ask(controller.signal);

    return () => {
      controller.abort();
    };
  }, [ask, key, opened]);

  const place =
    parent === null || parent.type === 'note'
      ? null
      : nameOf({ type: parent.type, id: parent.id }).leaf;

  const items: NameTakenItem[] = [];

  if (asked !== null) {
    const item = lateClash(
      asked.file,
      [],
      asked.file.clashHolder === null ? undefined : facts.get(asked.file.clashHolder.id),
    );

    items.push(asked.holder === null ? item : { ...item, holder: asked.holder });
  }

  return (
    <NameTakenSheet
      items={items}
      onClose={() => {
        setVisible(false);
        close();
      }}
      onDone={(given) => {
        const answer = given[0];

        setVisible(false);
        close();
        if (answer === undefined) return;
        void settleLateClash(answer).then((kept) => {
          if (!kept) announce(`${NOT_KEPT_STATUS.text}.`);
        });
      }}
      subtitle={namesSubtitle({ late: true, place, others: 0 })}
      taken={asked?.taken ?? NO_NAMES}
      visible={visible && opened}
    />
  );
}
