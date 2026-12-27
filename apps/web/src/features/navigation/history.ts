import type { Viewport } from "@xyflow/react";
import type { Selection } from "@/store/editor";

export interface ViewLocation {
  viewId: string;
  viewport: Viewport;
  selection: Selection;
}

/**
 * Cameras left behind while moving between views, which view a descent started
 * from, and the visits Back and Forward move through. The visit lists are not rendered.
 */
export interface ViewNavigation {
  saved: Record<string, ViewLocation>;
  enteredFrom: Record<string, string>;
  /** View ids left behind, oldest first. */
  history: string[];
  /** View ids Back returned from, the next one Forward opens last. */
  future: string[];
}

export const emptyNavigation = (): ViewNavigation => ({
  saved: {},
  enteredFrom: {},
  history: [],
  future: [],
});

export function rememberLocation(state: ViewNavigation, location: ViewLocation): ViewNavigation {
  return { ...state, saved: { ...state.saved, [location.viewId]: location } };
}

export function rememberDescent(
  state: ViewNavigation,
  fromId: string,
  toId: string,
): ViewNavigation {
  if (fromId === toId) return state;
  return { ...state, enteredFrom: { ...state.enteredFrom, [toId]: fromId } };
}

/** Append the view being left. Repeating the latest visit does not add another item. */
export function rememberVisit(state: ViewNavigation, viewId: string): ViewNavigation {
  if (!viewId || state.history.at(-1) === viewId) return state;
  return { ...state, history: [...state.history, viewId] };
}

/**
 * Record a departure to another view. Back later returns along these visits, and
 * Forward has nothing left to retrace.
 */
export function leaveForView(
  state: ViewNavigation,
  fromId: string | null,
  location: ViewLocation | null,
  toViewId: string,
  descend: boolean,
): ViewNavigation {
  if (!fromId || fromId === toViewId) return state;
  const saved = location ? rememberLocation(state, location) : state;
  const next = descend ? rememberDescent(saved, fromId, toViewId) : saved;
  return { ...rememberVisit(next, fromId), future: [] };
}

function hasOtherView(
  visits: readonly string[],
  currentViewId: string | null,
  available: ReadonlySet<string>,
): boolean {
  return visits.some((viewId) => viewId !== currentViewId && available.has(viewId));
}

export function hasPreviousView(
  state: ViewNavigation,
  currentViewId: string | null,
  available: ReadonlySet<string>,
): boolean {
  return hasOtherView(state.history, currentViewId, available);
}

export function hasNextView(
  state: ViewNavigation,
  currentViewId: string | null,
  available: ReadonlySet<string>,
): boolean {
  return hasOtherView(state.future, currentViewId, available);
}

/**
 * Take the latest visit off one list and put the view being left on the other.
 * The view being left keeps its camera. Visits that no longer exist, and the
 * view already on screen, are dropped.
 */
function step(
  state: ViewNavigation,
  from: "history" | "future",
  currentViewId: string | null,
  location: ViewLocation | null,
  available: ReadonlySet<string>,
): { state: ViewNavigation; viewId: string | null } {
  const visits = [...state[from]];
  let viewId: string | null = null;
  while (visits.length > 0) {
    const candidate = visits.pop();
    if (candidate && candidate !== currentViewId && available.has(candidate)) {
      viewId = candidate;
      break;
    }
  }
  const trimmed = visits.length === state[from].length ? state : { ...state, [from]: visits };
  if (!viewId) return { state: trimmed, viewId: null };
  const to = from === "history" ? "future" : "history";
  const moved = currentViewId ? { ...trimmed, [to]: [...trimmed[to], currentViewId] } : trimmed;
  return {
    state: location ? rememberLocation(moved, location) : moved,
    viewId,
  };
}

/** Step back to the previous visit. */
export function returnToPreviousView(
  state: ViewNavigation,
  currentViewId: string | null,
  location: ViewLocation | null,
  available: ReadonlySet<string>,
): { state: ViewNavigation; viewId: string | null } {
  return step(state, "history", currentViewId, location, available);
}

/** Step forward again to the view Back last returned from. */
export function returnToNextView(
  state: ViewNavigation,
  currentViewId: string | null,
  location: ViewLocation | null,
  available: ReadonlySet<string>,
): { state: ViewNavigation; viewId: string | null } {
  return step(state, "future", currentViewId, location, available);
}
