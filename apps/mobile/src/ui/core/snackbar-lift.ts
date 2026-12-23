import { create } from 'zustand';

import { SNACKBAR_GAP } from './snackbar-motion';

interface SnackbarLiftState {
  /** The space each snackbar on screen takes. One leaving must not drop the dock onto another. */
  readonly lifts: ReadonlyMap<string, number>;
}

const useStore = create<SnackbarLiftState>(() => ({ lifts: new Map() }));

/** A snackbar is owned by its screen and the create dock by the app, so they meet here. */
export const reportSnackbar = (id: string, height: number | null): void => {
  useStore.setState(({ lifts }) => {
    const next = new Map(lifts);
    if (height === null) next.delete(id);
    else next.set(id, height + SNACKBAR_GAP);

    return { lifts: next };
  });
};

/** How far something at the bottom of the screen has to rise to stay clear of a snackbar. */
export const useSnackbarLift = (): number =>
  useStore((state) => Math.max(0, ...state.lifts.values()));
