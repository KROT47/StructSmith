import { describe, expect, test } from "bun:test";
import { createTestContext, createWorkspace } from "./helpers";

function setup() {
  const context = createTestContext();
  const { services } = context;
  const workspace = createWorkspace(services);
  const create = (name: string) =>
    services.views.create(workspace.id, { kind: "custom", name }).result;
  const [a, b, c] = [create("A"), create("B"), create("C")];
  const names = () => services.views.list(workspace.id).map((view) => view.name);
  const reorder = (...viewIds: string[]) =>
    services.model.applyOperations(workspace.id, {
      operations: [{ op: "reorderViews", viewIds }],
    });
  return { ...context, workspace, a, b, c, create, names, reorder };
}

describe("view order", () => {
  test("saves a manual order and appends views created afterwards", () => {
    const { a, b, c, create, names, reorder, close } = setup();
    try {
      reorder(c.id, a.id, b.id);
      expect(names()).toEqual(["C", "A", "B"]);
      create("D");
      expect(names()).toEqual(["C", "A", "B", "D"]);
    } finally {
      close();
    }
  });

  test("keeps the order in exported documents and restored snapshots", () => {
    const { services, workspace, a, b, c, names, reorder, close } = setup();
    try {
      reorder(b.id, c.id, a.id);
      const document = services.model.getDocument(workspace.id);
      expect(document.views.map((view) => view.name)).toEqual(["B", "C", "A"]);
      const snapshot = services.snapshots.create(workspace.id, "ordered");
      reorder(a.id, b.id, c.id);
      services.snapshots.restore(snapshot.id);
      expect(names()).toEqual(["B", "C", "A"]);
    } finally {
      close();
    }
  });

  test("rejects repeated and unknown views", () => {
    const { a, names, reorder, close } = setup();
    try {
      expect(() => reorder(a.id, a.id)).toThrow("distinct");
      expect(() => reorder("missing")).toThrow();
      expect(names()).toEqual(["A", "B", "C"]);
    } finally {
      close();
    }
  });
});
