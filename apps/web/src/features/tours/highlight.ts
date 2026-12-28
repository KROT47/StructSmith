import { createContext, useContext } from "react";

export interface TourHighlight {
  /**
   * "view" only plays the tour and leaves the diagram editable. While the tour is
   * edited, "compose" picks arrows for a step and "play" shows a saved step.
   */
  mode: "view" | "compose" | "play";
  ids: ReadonlySet<string>;
  /** Arrows of the step being composed. */
  picked: ReadonlySet<string>;
  /** Fades everything that is not highlighted; faded arrows stay clickable. */
  dim: boolean;
  toggle: (relationshipIds: readonly string[]) => void;
}

export const TourHighlightContext = createContext<TourHighlight | null>(null);

export function useTourArrow(relationshipIds: readonly string[]) {
  const tour = useContext(TourHighlightContext);
  const lit = Boolean(tour && relationshipIds.some((id) => tour.ids.has(id)));
  return {
    tour,
    lit,
    picked: Boolean(tour && relationshipIds.some((id) => tour.picked.has(id))),
    dimmed: Boolean(tour?.dim) && !lit,
    pick: () => {
      if (tour?.mode === "compose") tour.toggle(relationshipIds);
    },
  };
}
