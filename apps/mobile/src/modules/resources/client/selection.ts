import { useCallback, useMemo, useState } from 'react';

/** The chosen that can still be acted on, in the order they are on the page. */
export const stillChosen = <T extends { readonly id: number }>(
  chosen: ReadonlySet<number>,
  selectable: readonly T[],
): readonly T[] => selectable.filter((item) => chosen.has(item.id));

export interface Selection<T> {
  /** As the page last read them, so an action sends the latest revision. */
  readonly chosen: readonly T[];
  readonly has: (id: number) => boolean;
  readonly toggle: (id: number) => void;
  readonly clear: () => void;
  /** Leaves only these chosen, and never chooses any that were not. */
  readonly keep: (ids: ReadonlySet<number>) => void;
}

/**
 * Which cards are chosen, by ID. One that leaves the page leaves the selection with it, and with none
 * left there is no selection.
 */
export const useSelection = <T extends { readonly id: number }>(
  selectable: readonly T[],
): Selection<T> => {
  const [ids, setIds] = useState<ReadonlySet<number>>(() => new Set());
  const chosen = useMemo(() => stillChosen(ids, selectable), [ids, selectable]);
  const present = useMemo(() => new Set(chosen.map((item) => item.id)), [chosen]);

  return {
    chosen,
    has: useCallback((id) => present.has(id), [present]),
    toggle: useCallback(
      (id) => {
        // From what is present, so one that left the page does not come back chosen.
        const next = new Set(present);

        if (!next.delete(id)) next.add(id);
        setIds(next);
      },
      [present],
    ),
    clear: useCallback(() => {
      setIds((now) => (now.size === 0 ? now : new Set()));
    }, []),
    keep: useCallback((left) => {
      setIds((now) => new Set([...now].filter((id) => left.has(id))));
    }, []),
  };
};
