import { expect, test } from "bun:test";
import type { AttachmentSide } from "@structsmith/contracts";
import {
  AttachmentAnchorSchema,
  ViewRelationshipPatchSchema,
  WorkspaceDocumentSchema,
} from "@structsmith/contracts";
import { estimateRoute, portPoint } from "@structsmith/domain";
import { getBezierPath, getSmoothStepPath, getStraightPath, Position } from "@xyflow/react";
import { createTestContext, createWorkspace } from "../../../../../tests/helpers";
import { buildGraph } from "./graph";
import {
  ATTACHMENT_ANCHORS,
  attachmentFromHandles,
  handleId,
  pathThroughControlPoints,
  pointOnRelationshipPath,
  sideForHandle,
} from "./relationshipGeometry";

test("each side exposes center and quarter attachment points", () => {
  for (const anchor of ATTACHMENT_ANCHORS) {
    expect(AttachmentAnchorSchema.safeParse(anchor).success).toBe(true);
  }
  expect(handleId("top", null)).toBe("t");
  expect(handleId("left", 0.5)).toBe("l");
  expect(handleId("right", 0.25)).toBe("r-25");
  expect(handleId("bottom", 0.75)).toBe("b-75");
  expect(sideForHandle("l-25")).toBe("left");
  expect(sideForHandle("t-10")).toBeNull();
  expect(attachmentFromHandles("r-75", "t")).toEqual({
    sourceSide: "right",
    sourceAnchor: 0.75,
    targetSide: "top",
    targetAnchor: 0.5,
  });
  expect(attachmentFromHandles(null, undefined)).toEqual({
    sourceSide: null,
    sourceAnchor: null,
    targetSide: null,
    targetAnchor: null,
  });
});

test("normalized label positions follow rendered path length, including orthogonal elbows and curves", () => {
  const path = "M0,0 L100,0 L100,300";
  expect(pointOnRelationshipPath(path, 0.22)).toEqual({ x: 88, y: 0 });
  expect(pointOnRelationshipPath(path, 0.78)).toEqual({ x: 100, y: 212 });
  expect(pointOnRelationshipPath(path, 0)).toEqual({ x: 0, y: 0 });
  expect(pointOnRelationshipPath(path, 1)).toEqual({ x: 100, y: 300 });
  const options = {
    sourceX: 20,
    sourceY: 40,
    targetX: 400,
    targetY: 300,
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
  };
  for (const [rendered] of [getSmoothStepPath(options), getBezierPath(options)]) {
    expect(pointOnRelationshipPath(rendered, 0)).toEqual({ x: 20, y: 40 });
    expect(pointOnRelationshipPath(rendered, 1).x).toBeCloseTo(400);
    expect(pointOnRelationshipPath(rendered, 1).y).toBeCloseTo(300);
    expect(pointOnRelationshipPath(rendered, 0.22)).not.toEqual(
      pointOnRelationshipPath(rendered, 0.78),
    );
  }
  const manual = pathThroughControlPoints(
    { x: 0, y: 0 },
    { x: 200, y: 100 },
    Position.Right,
    Position.Top,
    [{ x: 80, y: 60 }],
    true,
  );
  expect(manual).toStartWith("M0,0 L24,0");
  expect(manual).toEndWith("L200,76 L200,100");
  expect(manual).toContain("L80,60");
});

test("relationship presentation is view-owned, guarded, previewable, portable and undoable", () => {
  const { services, close } = createTestContext();
  try {
    const workspace = createWorkspace(services);
    const source = services.elements.create(workspace.id, {
      name: "Portal",
      kind: "softwareSystem",
    }).result;
    const target = services.elements.create(workspace.id, {
      name: "Review",
      kind: "softwareSystem",
    }).result;
    const relationship = services.relationships.create(workspace.id, {
      sourceElementId: source.id,
      targetElementId: target.id,
      description: "Yes",
      interactionStyle: "sync",
    }).result;
    const views = ["Workflow", "Runtime"].map(
      (name) =>
        services.views.create(workspace.id, {
          name,
          kind: "custom",
          elementIds: [source.id, target.id],
        }).result,
    );
    const view = views[0];
    const other = views[1];
    if (!view || !other) throw new Error("Missing views");
    const originalDocument = services.model.getDocument(workspace.id);
    const revision = services.workspaces.get(workspace.id).revision;
    const presentation = {
      sourceSide: "right" as const,
      targetSide: "left" as const,
      sourceAnchor: 0.25 as const,
      targetAnchor: 0.75 as const,
      color: "#22c55e",
      strokeWidth: 3,
      lineStyle: "dashed" as const,
      startArrow: "open" as const,
      endArrow: "closed" as const,
      legendLabel: "Success",
      labelPosition: 0.22,
      labelOffset: { x: -40, y: 20 },
      controlPoints: [{ x: 300, y: 160 }],
    };
    const command = {
      expectedRevision: revision,
      operations: [
        {
          op: "setViewRelationships" as const,
          viewId: view.id,
          relationships: [{ relationshipId: relationship.id, ...presentation }],
        },
      ],
    };
    expect(services.model.previewOperations(workspace.id, command).persisted).toBe(false);
    expect(services.model.getDocument(workspace.id)).toEqual(originalDocument);
    const applied = services.model.applyOperations(workspace.id, command, "mcp");
    expect(() => services.model.applyOperations(workspace.id, command, "mcp")).toThrow(
      "modified by someone else",
    );
    expect(services.views.get(view.id).relationships[0]).toMatchObject(presentation);
    expect(services.views.get(view.id).elements).toEqual(view.elements);
    expect(services.model.get(workspace.id).relationships).toEqual([relationship]);
    expect(services.views.get(other.id).relationships).toEqual([]);
    const graph = buildGraph({
      view: services.views.get(view.id),
      elements: [source, target],
      relationships: [relationship],
      records: [],
    });
    expect(graph.edges[0]).toMatchObject({
      sourceHandle: "r-25",
      targetHandle: "l-75",
      reconnectable: true,
      data: { placement: presentation },
    });

    const document = WorkspaceDocumentSchema.parse(services.model.getDocument(workspace.id));
    const imported = services.imports.importDocument(document, { name: "Imported" });
    const importedView = services.views
      .listDetailed(imported.id)
      .find((candidate) => candidate.key === view.key);
    expect(importedView?.relationships[0]).toMatchObject(presentation);
    services.views.autoLayout(workspace.id, view.id, "TB");
    expect(services.views.get(view.id).relationships[0]).toMatchObject(presentation);
    if (!applied.snapshotId) throw new Error("Missing snapshot");
    services.snapshots.restore(applied.snapshotId);
    expect(services.views.get(view.id).relationships).toEqual([]);
    expect(services.model.get(workspace.id).relationships).toEqual([relationship]);

    services.views.saveLayout(
      workspace.id,
      view.id,
      [],
      [
        { relationshipId: relationship.id, color: "#ff0000" },
        { relationshipId: relationship.id, labelPosition: 0.78 },
      ],
    );
    expect(services.views.get(view.id).relationships[0]).toMatchObject({
      color: "#ff0000",
      labelPosition: 0.78,
    });
    services.views.saveLayout(
      workspace.id,
      view.id,
      [],
      [{ relationshipId: relationship.id, color: null, labelPosition: null }],
    );
    expect(services.views.get(view.id).relationships[0]).toMatchObject({
      color: null,
      labelPosition: null,
    });
    // Old documents contain only the original relationship-placement fields.
    const legacy = services.model.getDocument(workspace.id);
    legacy.views = legacy.views.map((candidate) => ({
      ...candidate,
      relationships: candidate.relationships.map(
        ({ viewId, relationshipId, hidden, labelPosition, controlPoints }) => ({
          viewId,
          relationshipId,
          hidden,
          labelPosition,
          controlPoints,
        }),
      ),
    }));
    expect(() =>
      services.imports.importDocument(WorkspaceDocumentSchema.parse(legacy), { name: "Legacy" }),
    ).not.toThrow();
  } finally {
    close();
  }
});

test("invalid presentation and cross-workspace references do not write partial changes", () => {
  const { services, close } = createTestContext();
  try {
    const workspace = createWorkspace(services);
    const other = createWorkspace(services, "Other");
    const source = services.elements.create(other.id, { name: "A", kind: "custom" }).result;
    const target = services.elements.create(other.id, { name: "B", kind: "custom" }).result;
    const relationship = services.relationships.create(other.id, {
      sourceElementId: source.id,
      targetElementId: target.id,
    }).result;
    const view = services.views.create(workspace.id, { name: "View", kind: "custom" }).result;
    const original = services.model.getDocument(workspace.id);
    expect(() =>
      services.views.saveLayout(
        workspace.id,
        view.id,
        [],
        [{ relationshipId: relationship.id, color: "#22c55e" }],
      ),
    ).toThrow("does not exist");
    expect(services.model.getDocument(workspace.id)).toEqual(original);
    for (const patch of [
      { labelPosition: -0.1 },
      { labelPosition: 1.1 },
      { color: "red" },
      { strokeWidth: 0 },
      { strokeWidth: 9 },
      { sourceSide: "center" },
      { sourceAnchor: 0.2 },
      { targetAnchor: 1 },
    ]) {
      expect(
        ViewRelationshipPatchSchema.safeParse({ relationshipId: relationship.id, ...patch })
          .success,
      ).toBe(false);
    }
  } finally {
    close();
  }
});

const POSITIONS: Record<AttachmentSide, Position> = {
  top: Position.Top,
  right: Position.Right,
  bottom: Position.Bottom,
  left: Position.Left,
};

function renderedLength(path: string): number {
  let previous = pointOnRelationshipPath(path, 0);
  let total = 0;
  for (let step = 1; step <= 400; step++) {
    const point = pointOnRelationshipPath(path, step / 400);
    total += Math.hypot(point.x - previous.x, point.y - previous.y);
    previous = point;
  }
  return total;
}

test("the attachment search scores the routes React Flow renders", () => {
  const sides: AttachmentSide[] = ["top", "right", "bottom", "left"];
  const source = { x: 40, y: 60, width: 220, height: 96 };
  const targets = [
    { x: 500, y: 40, width: 220, height: 96 },
    { x: 420, y: 340, width: 180, height: 120 },
    { x: -300, y: 260, width: 220, height: 96 },
  ];
  for (const target of targets) {
    for (const sourceSide of sides) {
      for (const targetSide of sides) {
        const from = portPoint(source, sourceSide, 0.25);
        const to = portPoint(target, targetSide, 0.75);
        const options = {
          sourceX: from.x,
          sourceY: from.y,
          sourcePosition: POSITIONS[sourceSide],
          targetX: to.x,
          targetY: to.y,
          targetPosition: POSITIONS[targetSide],
        };
        const cases = [
          ["orthogonal", getSmoothStepPath({ ...options, borderRadius: 0, offset: 24 })[0]],
          ["curved", getBezierPath(options)[0]],
          ["straight", getStraightPath(options)[0]],
        ] as const;
        for (const [routing, rendered] of cases) {
          const route = estimateRoute(from, sourceSide, to, targetSide, routing, []);
          expect(route[0]).toEqual(from);
          expect(route.at(-1)).toEqual(to);
          let estimated = 0;
          route.forEach((point, index) => {
            const previous = route[index - 1];
            if (previous) estimated += Math.hypot(point.x - previous.x, point.y - previous.y);
          });
          const actual = renderedLength(rendered);
          expect(Math.abs(estimated - actual)).toBeLessThanOrEqual(actual * 0.02 + 0.5);
        }
      }
    }
  }
});

test("every layout algorithm picks attachment points and manual choices win", () => {
  const { services, close } = createTestContext();
  try {
    const workspace = createWorkspace(services);
    const a = services.elements.create(workspace.id, { kind: "container", name: "A" }).result;
    const b = services.elements.create(workspace.id, { kind: "container", name: "B" }).result;
    const forward = services.relationships.create(workspace.id, {
      sourceElementId: a.id,
      targetElementId: b.id,
      description: "Pays",
    }).result;
    const back = services.relationships.create(workspace.id, {
      sourceElementId: b.id,
      targetElementId: a.id,
      description: "Reports",
    }).result;
    const view = services.views.create(workspace.id, {
      name: "Pair",
      kind: "container",
      elementIds: [a.id, b.id],
      settings: { autoLayoutAlgorithm: "dagre" },
    }).result;
    services.views.autoLayout(workspace.id, view.id, "LR");
    const model = services.model.get(workspace.id);
    const build = (id: string) =>
      buildGraph({
        view: services.views.get(id),
        elements: model.elements,
        relationships: model.relationships,
        records: [],
      });

    const edges = build(view.id).edges;
    const handles = edges.flatMap((edge) => [
      `${edge.source}:${edge.sourceHandle}`,
      `${edge.target}:${edge.targetHandle}`,
    ]);
    expect(new Set(handles).size).toBe(4);

    services.views.saveLayout(
      workspace.id,
      view.id,
      [],
      [{ relationshipId: forward.id, sourceSide: "bottom", sourceAnchor: 0.5 }],
    );
    const manual = build(view.id).edges.find((edge) => edge.id === forward.id);
    expect(manual?.sourceHandle).toBe("b");
    expect(back.id).not.toBe(forward.id);

    // Every layout algorithm gets the automatic choice, not only hierarchical.
    for (const algorithm of ["grid", "force", "radial"] as const) {
      services.views.update(workspace.id, view.id, {
        settings: { autoLayoutAlgorithm: algorithm },
      });
      const others = build(view.id).edges.filter((edge) => edge.id !== forward.id);
      const used = build(view.id).edges.flatMap((edge) => [
        `${edge.source}:${edge.sourceHandle}`,
        `${edge.target}:${edge.targetHandle}`,
      ]);
      expect(others.length).toBe(1);
      expect(new Set(used).size).toBe(used.length);
    }
  } finally {
    close();
  }
});
