import type { Tour, ViewDetail } from "@structsmith/contracts";
import { create } from "zustand";
import { persist } from "zustand/middleware";

/** Which tour of a view is open, and the step being shown (null for no particular step). */
interface OpenTour {
  tourId: string;
  step: number | null;
  /** The tour form takes over the right panel. Otherwise the tour is only played. */
  editing?: boolean;
}

/** The step being composed. It is not saved until the user confirms it. */
export interface TourDraft {
  relationshipIds: string[];
  label: string;
  /** Index of the saved step being edited, or null for a new step. */
  editing: number | null;
}

export const emptyDraft: TourDraft = { relationshipIds: [], label: "", editing: null };

interface TourState {
  open: Record<string, OpenTour>;
  draft: TourDraft;
  openTour: (viewId: string, tourId: string, editing?: boolean) => void;
  closeTour: (viewId: string) => void;
  setStep: (viewId: string, step: number | null) => void;
  setDraft: (draft: TourDraft) => void;
  toggleArrow: (relationshipIds: readonly string[]) => void;
}

export const useTourStore = create<TourState>()(
  persist(
    (set) => ({
      open: {},
      draft: emptyDraft,
      openTour: (viewId, tourId, editing = false) =>
        set((state) => ({
          open: { ...state.open, [viewId]: { tourId, step: null, editing } },
          draft: emptyDraft,
        })),
      closeTour: (viewId) =>
        set((state) => {
          const { [viewId]: _closed, ...open } = state.open;
          return { open, draft: emptyDraft };
        }),
      setStep: (viewId, step) =>
        set((state) => {
          const current = state.open[viewId];
          if (!current) return state;
          return { open: { ...state.open, [viewId]: { ...current, step } } };
        }),
      setDraft: (draft) => set({ draft }),
      toggleArrow: (relationshipIds) =>
        set((state) => ({
          draft: {
            ...state.draft,
            relationshipIds: toggled(state.draft.relationshipIds, relationshipIds),
          },
        })),
    }),
    { name: "structsmith.tours", partialize: (state) => ({ open: state.open }) },
  ),
);

/** A merged arrow carries several relationships; they are picked and dropped together. */
export function toggled(current: readonly string[], arrow: readonly string[]): string[] {
  if (arrow.every((id) => current.includes(id))) {
    return current.filter((id) => !arrow.includes(id));
  }
  return [...new Set([...current, ...arrow])];
}

/** The next step for an arrow key. Composing enters the tour at its first step. */
export function moveStep(step: number | null, delta: 1 | -1, count: number): number | null {
  if (count === 0) return null;
  if (step === null) return delta > 0 ? 0 : count - 1;
  return Math.min(count - 1, Math.max(0, step + delta));
}

/** The open tour of a view; a deleted tour or step falls back quietly. */
export function useOpenTour(
  view: ViewDetail | null,
): { tour: Tour; step: number | null; editing: boolean } | null {
  const open = useTourStore((state) => (view ? state.open[view.id] : undefined));
  const tour = view?.tours?.find((item) => item.id === open?.tourId);
  if (!open || !tour) return null;
  const step = open.step !== null && open.step < tour.steps.length ? open.step : null;
  return { tour, step, editing: open.editing === true };
}
