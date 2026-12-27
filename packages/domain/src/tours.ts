import type {
  ArchitectureView,
  CreateTourInput,
  Tour,
  TourStep,
  UpdateTourInput,
  ViewElement,
  ViewRelationship,
} from "@structsmith/contracts";
import { ERROR_CODES } from "@structsmith/contracts";
import { badRequest, DomainError } from "./errors";
import { createId, nowIso } from "./ids";
import { hidesLiftedRelationships, resolveRelationshipsForView } from "./implied";
import type { Repositories } from "./ports";

type ViewContents = Pick<ArchitectureView, "kind" | "settings"> & {
  elements: readonly ViewElement[];
  relationships: readonly ViewRelationship[];
};

/** Relationships that stand behind some arrow of the view. */
export function relationshipsShownOnView(
  view: ViewContents,
  elements: Parameters<typeof resolveRelationshipsForView>[0],
  relationships: Parameters<typeof resolveRelationshipsForView>[1],
): Set<string> {
  const visible = new Set(
    view.elements.filter((entry) => !entry.hidden).map((entry) => entry.elementId),
  );
  const hidden = new Set(
    view.relationships.filter((entry) => entry.hidden).map((entry) => entry.relationshipId),
  );
  return new Set(
    resolveRelationshipsForView(
      elements,
      relationships.filter((relationship) => !hidden.has(relationship.id)),
      visible,
    )
      .filter((edge) => !(hidesLiftedRelationships(view) && edge.implied))
      .flatMap((edge) => edge.relationships.map((relationship) => relationship.id)),
  );
}

function requireViewOf(repos: Repositories, workspaceId: string, viewId: string) {
  const view = repos.views.findById(viewId);
  if (!view || view.workspaceId !== workspaceId) {
    throw new DomainError(ERROR_CODES.VIEW_NOT_FOUND, `View "${viewId}" does not exist.`, 404);
  }
  return view;
}

function requireTour(view: ArchitectureView, tourId: string): Tour {
  const tour = view.tours?.find((item) => item.id === tourId);
  if (!tour)
    throw new DomainError(ERROR_CODES.TOUR_NOT_FOUND, `Tour "${tourId}" does not exist.`, 404);
  return tour;
}

/** Ids already saved in the tour stay allowed: the view may have changed since. */
function checkSteps(
  repos: Repositories,
  view: ArchitectureView,
  steps: readonly TourStep[],
  saved: readonly TourStep[] = [],
): TourStep[] {
  const known = new Set(saved.flatMap((step) => step.relationshipIds));
  const shown = relationshipsShownOnView(
    {
      ...view,
      elements: repos.views.listElements(view.id),
      relationships: repos.views.listRelationships(view.id),
    },
    repos.elements.listByWorkspace(view.workspaceId),
    repos.relationships.listByWorkspace(view.workspaceId),
  );
  return steps.map((step) => {
    for (const id of step.relationshipIds) {
      if (!shown.has(id) && !known.has(id)) {
        throw badRequest(`Relationship "${id}" is not shown on this view.`);
      }
    }
    return { ...step, relationshipIds: [...new Set(step.relationshipIds)] };
  });
}

function saveTours(repos: Repositories, view: ArchitectureView, tours: Tour[]): void {
  const { tours: _previous, ...rest } = view;
  repos.views.update({ ...rest, ...(tours.length ? { tours } : {}), updatedAt: nowIso() });
}

export function createTour(
  repos: Repositories,
  workspaceId: string,
  viewId: string,
  input: CreateTourInput,
): Tour {
  const view = requireViewOf(repos, workspaceId, viewId);
  const id = input.id ?? createId("tour");
  if (view.tours?.some((tour) => tour.id === id)) {
    throw badRequest(`Tour id "${id}" is already taken.`);
  }
  const tour: Tour = { id, name: input.name, steps: checkSteps(repos, view, input.steps ?? []) };
  saveTours(repos, view, [...(view.tours ?? []), tour]);
  return tour;
}

export function updateTour(
  repos: Repositories,
  workspaceId: string,
  viewId: string,
  tourId: string,
  input: UpdateTourInput,
): Tour {
  const view = requireViewOf(repos, workspaceId, viewId);
  const current = requireTour(view, tourId);
  const next: Tour = {
    id: tourId,
    name: input.name ?? current.name,
    steps: input.steps ? checkSteps(repos, view, input.steps, current.steps) : current.steps,
  };
  saveTours(
    repos,
    view,
    (view.tours ?? []).map((tour) => (tour.id === tourId ? next : tour)),
  );
  return next;
}

export function deleteTour(
  repos: Repositories,
  workspaceId: string,
  viewId: string,
  tourId: string,
): void {
  const view = requireViewOf(repos, workspaceId, viewId);
  requireTour(view, tourId);
  saveTours(
    repos,
    view,
    (view.tours ?? []).filter((tour) => tour.id !== tourId),
  );
}

/** Deleted relationships leave every tour. A step left without arrows goes too. */
export function removeRelationshipsFromTours(
  repos: Repositories,
  workspaceId: string,
  relationshipIds: readonly string[],
): void {
  const removed = new Set(relationshipIds);
  if (removed.size === 0) return;
  for (const view of repos.views.listByWorkspace(workspaceId)) {
    const uses = view.tours?.some((tour) =>
      tour.steps.some((step) => step.relationshipIds.some((id) => removed.has(id))),
    );
    if (!uses) continue;
    saveTours(
      repos,
      view,
      (view.tours ?? []).map((tour) => ({
        ...tour,
        steps: tour.steps.flatMap((step) => {
          const ids = step.relationshipIds.filter((id) => !removed.has(id));
          return ids.length ? [{ ...step, relationshipIds: ids }] : [];
        }),
      })),
    );
  }
}
