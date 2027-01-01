/**
 * Starting a note: a draft row first, then the composer over it, so there is never a composer with
 * nowhere to keep what is typed.
 */

import { useCallback, useRef, useState } from 'react';

import type { ContainerRef } from '../../../infrastructure/api/contracts';
import { openCapture } from '../../navigation';
import { startDraft } from '../../unsent';
import { NOT_KEPT_STATUS } from '../copy.ts';
import { useInboxRef } from './destinations.ts';

export interface NewNote {
  /** `from` is the area or project it was started on, and where it goes unless that is changed. */
  readonly start: (from?: ContainerRef | null) => void;
  /** True while the draft is being created. A second press cannot start a second note. */
  readonly busy: boolean;
  readonly problem: string | null;
  /** The problem has been said. */
  readonly dismiss: () => void;
}

export const useNewNote = (): NewNote => {
  // A ref, so two taps in one frame cannot both start a note.
  const starting = useRef(false);
  const inbox = useInboxRef();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const start = useCallback(
    (from: ContainerRef | null = null) => {
      if (starting.current) return;

      starting.current = true;
      setBusy(true);
      setProblem(null);

      void startDraft({ nodeType: 'resource', kind: 'note', destination: from ?? inbox })
        .then((id) => {
          if (id === null) setProblem(`${NOT_KEPT_STATUS.text}.`);
          else openCapture(id);
        })
        .finally(() => {
          starting.current = false;
          setBusy(false);
        });
    },
    [inbox],
  );

  const dismiss = useCallback(() => {
    setProblem(null);
  }, []);

  return { start, busy, problem, dismiss };
};
