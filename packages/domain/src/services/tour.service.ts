import {
  type CreateTourInput,
  ERROR_CODES,
  type Tour,
  type UpdateTourInput,
} from "@structsmith/contracts";
import { type MutationOptions, mutate, type ServiceContext } from "../context";
import { DomainError } from "../errors";
import { createTour, deleteTour, updateTour } from "../tours";

export class TourService {
  constructor(private readonly ctx: ServiceContext) {}

  list(viewId: string): Tour[] {
    const view = this.ctx.store.views.findById(viewId);
    if (!view)
      throw new DomainError(ERROR_CODES.VIEW_NOT_FOUND, `View "${viewId}" does not exist.`, 404);
    return view.tours ?? [];
  }

  create(
    workspaceId: string,
    viewId: string,
    input: CreateTourInput,
    options: MutationOptions = {},
  ) {
    return mutate(this.ctx, workspaceId, options, (repos) => {
      const tour = createTour(repos, workspaceId, viewId, input);
      return { result: tour, message: `Added tour "${tour.name}"`, kind: "view" as const, viewId };
    });
  }

  update(
    workspaceId: string,
    viewId: string,
    tourId: string,
    input: UpdateTourInput,
    options: MutationOptions = {},
  ) {
    return mutate(this.ctx, workspaceId, options, (repos) => {
      const tour = updateTour(repos, workspaceId, viewId, tourId, input);
      return {
        result: tour,
        message: `Updated tour "${tour.name}"`,
        kind: "view" as const,
        viewId,
      };
    });
  }

  delete(workspaceId: string, viewId: string, tourId: string, options: MutationOptions = {}) {
    return mutate(this.ctx, workspaceId, options, (repos) => {
      deleteTour(repos, workspaceId, viewId, tourId);
      return { result: { id: tourId }, message: "Deleted tour", kind: "view" as const, viewId };
    });
  }
}
