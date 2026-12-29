/**
 * The Add files page's work: what was picked, whose names are free, and when it is over.
 *
 * Files are only handed to `unsent` on Add, once their names were checked against the place they are
 * going to. One whose name is taken waits here for an answer, and one that cannot be copied stays with
 * the reason, while the rest go.
 */

import { useEffect, useRef, useState } from 'react';

import type { ContainerRef } from '../../../infrastructure/api/contracts';
import {
  detectNameClashes,
  fileSlug as slugFor,
  pickFiles,
  type FileSource,
  type KnownName,
  type NameTakenAnswer,
  type NameTakenItem,
} from '../../files';
import { addFiles, announce, type StagedFileInput } from '../../unsent';
import { addingSentence } from '../components/files-copy.ts';
import { namesInUse } from './names-in-use.ts';

export interface ChosenFile {
  readonly key: string;
  readonly fileName: string;
  readonly mediaType: string;
  readonly sourceUri: string;
  /** Why it could not be added. */
  readonly error: string | null;
}

interface Sending {
  readonly file: ChosenFile;
  readonly input: StagedFileInput;
}

export interface AddFilesInput {
  readonly place: ContainerRef | null;
  readonly placeName: string;
  /** Everything chosen has gone. */
  readonly onDone: () => void;
}

let picks = 0;

export const useAddFiles = ({ place, placeName, onDone }: AddFilesInput) => {
  const [files, setFiles] = useState<readonly ChosenFile[]>([]);
  const [phase, setPhase] = useState<'idle' | 'checking' | 'copying'>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [names, setNames] = useState<readonly KnownName[]>([]);
  const [items, setItems] = useState<readonly NameTakenItem[]>([]);
  const [others, setOthers] = useState(0);
  const checking = useRef<AbortController | null>(null);
  /** What was answered, until its sheet has gone: iOS strands a page dismissed together with one. */
  const answered = useRef<readonly NameTakenAnswer[] | null>(null);
  const added = useRef(0);
  const picking = useRef(false);
  const left = useRef(files);
  left.current = files;

  useEffect(
    () => () => {
      checking.current?.abort();
    },
    [],
  );

  /** Stops reading names, so nothing goes until Add is pressed again. */
  const cancel = () => {
    if (checking.current === null) return;
    checking.current.abort();
    checking.current = null;
    setPhase('idle');
  };

  /** Answers how many are still on the page. */
  const send = async (sending: readonly Sending[]): Promise<number> => {
    if (place === null) return left.current.length;

    const { failed } = await addFiles(
      { parent: place },
      sending.map(({ input }) => input),
    );
    const errors = new Map(
      failed.flatMap(({ index, error }) => {
        const file = sending[index]?.file;

        return file === undefined ? [] : [[file.key, error] as const];
      }),
    );
    const went = new Set(sending.map(({ file }) => file.key).filter((key) => !errors.has(key)));

    added.current += went.size;
    left.current = left.current
      .filter((file) => !went.has(file.key))
      .map((file) => ({ ...file, error: errors.get(file.key) ?? file.error }));
    setFiles(left.current);

    return left.current.length;
  };

  const finishIfEmpty = (remaining: number) => {
    if (remaining > 0) return;
    if (added.current > 0) announce(addingSentence(added.current, placeName));
    onDone();
  };

  const inputOf = (file: ChosenFile, fileName: string): StagedFileInput => ({
    sourceUri: file.sourceUri,
    mediaType: file.mediaType,
    fileName,
  });

  const add = async () => {
    if (place === null || phase !== 'idle' || files.length === 0) return;

    const controller = new AbortController();

    checking.current = controller;
    setPhase('checking');
    const inUse = await namesInUse(place.id, { signal: controller.signal });

    // Closing was asked for: nothing was kept, and nothing is now.
    if (controller.signal.aborted) return;
    checking.current = null;

    const { clashes, resolvedNames } = detectNameClashes(
      files.map((file) => file.fileName),
      inUse.names,
    );
    const clashing = new Set(clashes.map((it) => it.index));

    setPhase('copying');
    const before = added.current;
    const remaining = await send(
      files.flatMap((file, index) =>
        clashing.has(index)
          ? []
          : [{ file, input: inputOf(file, resolvedNames[index] ?? file.fileName) }],
      ),
    );

    setPhase('idle');
    if (clashes.length === 0) {
      finishIfEmpty(remaining);

      return;
    }
    setOthers(added.current - before);
    setNames([
      ...inUse.names,
      // Those that just went took theirs.
      ...resolvedNames.flatMap((fileName, index): KnownName[] => {
        const slug = clashing.has(index) ? null : slugFor(fileName);

        return slug === null ? [] : [{ slug, holder: { kind: 'unknown' } }];
      }),
    ]);
    setItems(
      clashes.flatMap(({ index, clash }) => {
        const file = files[index];

        return file === undefined
          ? []
          : [
              {
                key: file.key,
                fileName: clash.fileName,
                file: { mediaType: file.mediaType, pickedUri: file.sourceUri },
                holder: clash.holder,
              },
            ];
      }),
    );
    answered.current = null;
    setAsking(true);
  };

  const settle = async (answers: readonly NameTakenAnswer[]) => {
    const skipped = new Set(answers.filter((it) => it.choice === 'skip').map((it) => it.key));

    left.current = left.current.filter((file) => !skipped.has(file.key));
    setFiles(left.current);
    setPhase('copying');
    const remaining = await send(
      answers.flatMap(({ key, choice, fileName, holder }): Sending[] => {
        const file = left.current.find((it) => it.key === key);

        if (file === undefined || choice === 'skip') return [];

        const input = inputOf(file, fileName);

        if (choice === 'both') return [{ file, input }];
        if (holder.kind === 'file') return [{ file, input: { ...input, replaces: holder.id } }];

        return holder.kind === 'pending'
          ? [{ file, input: { ...input, replacesPending: holder.id } }]
          : [];
      }),
    );

    setPhase('idle');
    finishIfEmpty(remaining);
  };

  return {
    files,
    phase,
    message,
    dismiss: () => {
      setMessage(null);
    },
    cancel,
    pick: (source: FileSource) => {
      if (picking.current || phase !== 'idle') return;
      picking.current = true;
      void pickFiles(source, { multiple: true })
        .then((result) => {
          if (result.kind === 'cancelled') return;
          if (result.kind === 'error') {
            setMessage(result.message);

            return;
          }
          setMessage(result.skippedError);
          setFiles((now) => [
            ...now,
            ...result.files.map((file): ChosenFile => {
              picks += 1;

              return {
                key: `pick-${String(picks)}`,
                fileName: file.fileName,
                mediaType: file.mediaType,
                sourceUri: file.sourceUri,
                error: null,
              };
            }),
          ]);
        })
        .finally(() => {
          picking.current = false;
        });
    },
    remove: (key: string) => {
      setFiles((now) => now.filter((file) => file.key !== key));
    },
    add: () => {
      void add();
    },
    names: {
      visible: asking,
      items,
      taken: new Set(names.map((it) => it.slug)),
      others,
      /** Decides nothing: they stay on the page. */
      onClose: () => {
        setAsking(false);
      },
      onDone: (answers: readonly NameTakenAnswer[]) => {
        answered.current = answers;
        setAsking(false);
      },
      onClosed: () => {
        const answers = answered.current;

        answered.current = null;
        if (answers !== null) void settle(answers);
      },
    },
  };
};
