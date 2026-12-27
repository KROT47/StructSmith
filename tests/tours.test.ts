import { describe, expect, test } from "bun:test";
import { validateDocument } from "@structsmith/domain";
import { moveStep, toggled } from "../apps/web/src/features/tours/store";
import { createTestContext, createWorkspace } from "./helpers";

function setup() {
  const context = createTestContext();
  const { services } = context;
  const workspace = createWorkspace(services);
  const element = (name: string) =>
    services.elements.create(workspace.id, { kind: "softwareSystem", name }).result;
  const [a, b, c] = [element("A"), element("B"), element("C")];
  const link = (sourceElementId: string, targetElementId: string) =>
    services.relationships.create(workspace.id, { sourceElementId, targetElementId }).result;
  const ab = link(a.id, b.id);
  const bc = link(b.id, c.id);
  const view = services.views.create(workspace.id, {
    kind: "systemContext",
    name: "Context",
    elementIds: [a.id, b.id, c.id],
  }).result;
  return { ...context, workspace, a, b, c, ab, bc, view };
}

const steps = (...ids: string[][]) => ids.map((relationshipIds) => ({ relationshipIds }));

describe("view tours", () => {
  test("creates, updates and deletes an ordered tour of a view", () => {
    const { services, workspace, ab, bc, view, close } = setup();
    try {
      const tour = services.tours.create(workspace.id, view.id, {
        name: "Checkout",
        steps: [{ relationshipIds: [ab.id], label: "Order" }, ...steps([bc.id, ab.id])],
      }).result;
      expect(services.views.get(view.id).tours).toEqual([tour]);

      services.tours.update(workspace.id, view.id, tour.id, { steps: steps([bc.id]) });
      expect(services.tours.list(view.id)[0]?.steps).toEqual(steps([bc.id]));
      expect(services.tours.list(view.id)[0]?.name).toBe("Checkout");

      // Other view edits keep the tours.
      services.views.update(workspace.id, view.id, { name: "Renamed" });
      expect(services.tours.list(view.id)).toHaveLength(1);

      services.tours.delete(workspace.id, view.id, tour.id);
      expect(services.tours.list(view.id)).toEqual([]);
    } finally {
      close();
    }
  });

  test("rejects arrows that the view does not show", () => {
    const { services, workspace, c, ab, bc, view, close } = setup();
    try {
      services.views.setElements(workspace.id, view.id, [c.id], "remove");
      const create = (id: string) => () =>
        services.tours.create(workspace.id, view.id, { name: "T", steps: steps([id]) });
      expect(create(bc.id)).toThrow("not shown on this view");
      expect(create("missing")).toThrow("not shown on this view");
      expect(create(ab.id)).not.toThrow();
    } finally {
      close();
    }
  });

  test("keeps a saved step editable after its arrow left the view", () => {
    const { services, workspace, c, ab, bc, view, close } = setup();
    try {
      const tour = services.tours.create(workspace.id, view.id, {
        name: "T",
        steps: steps([bc.id]),
      }).result;
      services.views.setElements(workspace.id, view.id, [c.id], "remove");

      const issues = validateDocument(services.model.getDocument(workspace.id)).issues;
      expect(issues.map((issue) => issue.code)).toContain("TOUR_RELATIONSHIP_NOT_ON_VIEW");
      services.tours.update(workspace.id, view.id, tour.id, { steps: steps([bc.id], [ab.id]) });
      expect(services.tours.list(view.id)[0]?.steps).toHaveLength(2);
    } finally {
      close();
    }
  });

  test("drops deleted relationships from steps and removes emptied steps", () => {
    const { services, workspace, c, ab, bc, view, close } = setup();
    try {
      services.tours.create(workspace.id, view.id, {
        name: "T",
        steps: steps([ab.id, bc.id], [bc.id], [ab.id]),
      });
      services.elements.delete(workspace.id, c.id);
      expect(services.tours.list(view.id)[0]?.steps).toEqual(steps([ab.id], [ab.id]));
      services.relationships.delete(workspace.id, ab.id);
      expect(services.tours.list(view.id)[0]?.steps).toEqual([]);
    } finally {
      close();
    }
  });

  test("works in batches with references to new relationships", () => {
    const { services, workspace, a, c, view, close } = setup();
    try {
      const result = services.model.applyOperations(workspace.id, {
        operations: [
          {
            op: "createRelationship",
            ref: "ac",
            data: { sourceElementId: a.id, targetElementId: c.id, interactionStyle: "sync" },
          },
          {
            op: "createTour",
            ref: "tour",
            viewId: view.id,
            data: { name: "T", steps: steps(["@ac"]) },
          },
          { op: "updateTour", viewId: view.id, tourId: "@tour", data: { name: "Renamed" } },
        ],
      });
      const [tour] = services.tours.list(view.id);
      expect(tour?.name).toBe("Renamed");
      expect(tour?.steps[0]?.relationshipIds).toEqual([result.appliedOperations[0]?.id ?? ""]);

      services.model.applyOperations(workspace.id, {
        operations: [{ op: "deleteTour", viewId: view.id, tourId: tour?.id ?? "" }],
      });
      expect(services.tours.list(view.id)).toEqual([]);
    } finally {
      close();
    }
  });

  test("survives export, import as a copy and snapshot restore", () => {
    const { services, workspace, ab, view, close } = setup();
    try {
      services.tours.create(workspace.id, view.id, { name: "T", steps: steps([ab.id]) });
      const document = services.model.getDocument(workspace.id);

      const copy = services.imports.importDocument(document, { name: "Copy" });
      const imported = services.model.getDocument(copy.id);
      const [tour] = imported.views[0]?.tours ?? [];
      const relationshipId = tour?.steps[0]?.relationshipIds[0];
      expect(relationshipId).not.toBe(ab.id);
      expect(imported.relationships.map((item) => item.id)).toContain(relationshipId ?? "");

      const snapshot = services.snapshots.create(workspace.id, "with tour");
      services.tours.delete(workspace.id, view.id, document.views[0]?.tours?.[0]?.id ?? "");
      services.snapshots.restore(snapshot.id);
      expect(services.tours.list(view.id)).toHaveLength(1);
    } finally {
      close();
    }
  });
});

describe("tour step navigation", () => {
  test("enters from composing and stops at both ends", () => {
    expect(moveStep(null, 1, 3)).toBe(0);
    expect(moveStep(null, -1, 3)).toBe(2);
    expect(moveStep(2, 1, 3)).toBe(2);
    expect(moveStep(0, -1, 3)).toBe(0);
    expect(moveStep(null, 1, 0)).toBeNull();
  });

  test("picks and drops a merged arrow as one", () => {
    expect(toggled(["a"], ["a", "b"])).toEqual(["a", "b"]);
    expect(toggled(["a", "b", "c"], ["a", "b"])).toEqual(["c"]);
  });
});
