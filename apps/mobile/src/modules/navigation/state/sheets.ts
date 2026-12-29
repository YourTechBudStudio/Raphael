import { create } from 'zustand';

import type { ContainerRef, ContainerType } from '../../../infrastructure/api/contracts';

/**
 * Which overlay is open, and - for the ones that act on something - what it is acting on.
 *
 * The voice sheet carries nothing. It used to be told where to write when it was opened, and from
 * Home that meant an invisible inbox area; a destination is now chosen inside the sheet, explicitly,
 * every time, so there is nothing to carry and no way to open one that quietly writes somewhere
 * nobody picked.
 *
 * **There is no text-capture sheet any more.** Writing a note is a route over a durable draft, not
 * an overlay whose state dies with it, so Phase 06 adds it to `routes.ts` rather than here. The
 * retired `new-note` sheet is not waiting to come back.
 *
 * **Container creation carries a destination:** the area it was started in, shown on the sheet and
 * changeable there before anything is saved. A note's starting place is on its draft instead.
 *
 * A container sheet can also reopen a draft kept in Unfinished, by its `unsent` row id.
 */

/** One thing being moved, as the list that showed it read it. */
export interface MovingItem {
  readonly id: number;
  readonly kind: 'note' | 'file';
  readonly title: string;
  readonly slug: string;
  readonly revision: number;
  readonly parentId: number;
  /** For a file. */
  readonly mediaType: string | null;
}

export type OpenSheet =
  | { readonly kind: 'voice-capture' }
  | {
      readonly kind: 'new-container';
      readonly containerType: ContainerType;
      /** Null is the root, which holds only areas. A project with null is asked where it goes. */
      readonly parentAreaId: number | null;
      /** A kept draft to reopen, or null for a new one. */
      readonly draftId: string | null;
    }
  /** Where the files go to begin with, or null to ask. */
  | { readonly kind: 'add-files'; readonly container: ContainerRef | null }
  | {
      readonly kind: 'move-items';
      readonly items: readonly MovingItem[];
      /** Told once, when it is over: which of them are still where they were. */
      readonly onSettled: (left: ReadonlySet<number>) => void;
    }
  /** A pending file whose name the server refused, by its ID. */
  | { readonly kind: 'late-clash'; readonly fileId: string };

interface SheetsState {
  /** Which sheet is open, or null when none is. One at a time, always. */
  open: OpenSheet | null;
  /**
   * Counts openings. A sheet stays mounted while closed, so without an identity that changes per
   * opening, opening it a second time would show the previous one's finished state instead of a
   * fresh form.
   */
  session: number;
  openVoiceCapture: () => void;
  openNewContainer: (containerType: ContainerType, parentAreaId: number | null) => void;
  openContainerDraft: (containerType: ContainerType, draftId: string) => void;
  openAddFiles: (container: ContainerRef | null) => void;
  openMove: (items: readonly MovingItem[], onSettled: (left: ReadonlySet<number>) => void) => void;
  openLateClash: (fileId: string) => void;
  close: () => void;
  /** Cards are being selected, so what floats above the page gets out of the way. */
  selecting: boolean;
  setSelecting: (selecting: boolean) => void;
}

export const useSheetsStore = create<SheetsState>((set) => {
  const show = (sheet: OpenSheet) => {
    set((state) => ({ open: sheet, session: state.session + 1 }));
  };

  return {
    open: null,
    session: 0,
    openVoiceCapture: () => {
      show({ kind: 'voice-capture' });
    },
    openNewContainer: (containerType, parentAreaId) => {
      show({ kind: 'new-container', containerType, parentAreaId, draftId: null });
    },
    openContainerDraft: (containerType, draftId) => {
      show({ kind: 'new-container', containerType, parentAreaId: null, draftId });
    },
    openAddFiles: (container) => {
      show({ kind: 'add-files', container });
    },
    openMove: (items, onSettled) => {
      show({ kind: 'move-items', items, onSettled });
    },
    openLateClash: (fileId) => {
      show({ kind: 'late-clash', fileId });
    },
    selecting: false,
    setSelecting: (selecting) => {
      set({ selecting });
    },
    close: () => {
      set({ open: null });
    },
  };
});
