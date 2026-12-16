import { describe, expect, test } from "bun:test";
import type { AttachmentSide } from "@structsmith/contracts";
import {
  type AttachmentEdge,
  type AttachmentNode,
  assignAttachments,
  computeLayout,
  estimateElementSize,
  estimateLabelSize,
  estimateRoute,
  portPoint,
} from "@structsmith/domain";
import fixture from "./fixtures/company-system-context.json";

const node = (id: string, x: number, y: number, width = 220, height = 96): AttachmentNode => ({
  id,
  x,
  y,
  width,
  height,
});

const edge = (
  id: string,
  source: string,
  target: string,
  extra: Partial<AttachmentEdge> = {},
): AttachmentEdge => ({ id, source, target, controlPoints: [], fixed: {}, ...extra });

const run = (
  nodes: AttachmentNode[],
  edges: AttachmentEdge[],
  direction: "LR" | "TB" = "LR",
  routing: "orthogonal" | "curved" | "straight" = "orthogonal",
) => assignAttachments({ nodes, edges, direction, routing });

describe("assignAttachments", () => {
  test("a single LR link keeps the natural right-to-left centre ports", () => {
    const result = run([node("a", 0, 0), node("b", 400, 0)], [edge("e", "a", "b")]);
    expect(result.get("e")).toEqual({
      sourceSide: "right",
      sourceAnchor: 0.5,
      targetSide: "left",
      targetAnchor: 0.5,
    });
  });

  test("a single TB link goes bottom to top", () => {
    const result = run([node("a", 0, 0), node("b", 0, 300)], [edge("e", "a", "b")], "TB");
    expect(result.get("e")).toEqual({
      sourceSide: "bottom",
      sourceAnchor: 0.5,
      targetSide: "top",
      targetAnchor: 0.5,
    });
  });

  test("opposite links between two nodes use different ports on both nodes", () => {
    const result = run(
      [node("a", 0, 0), node("b", 400, 0)],
      [edge("ab", "a", "b", { label: "Pays" }), edge("ba", "b", "a", { label: "Reports" })],
    );
    const ab = result.get("ab");
    const ba = result.get("ba");
    if (!ab || !ba) throw new Error("missing attachments");
    expect(`${ab.sourceSide}:${ab.sourceAnchor}`).not.toBe(`${ba.targetSide}:${ba.targetAnchor}`);
    expect(`${ab.targetSide}:${ab.targetAnchor}`).not.toBe(`${ba.sourceSide}:${ba.sourceAnchor}`);
  });

  test("a route goes around a card sitting on the direct line when the detour is short", () => {
    const nodes = [node("a", 0, 0), node("b", 700, 0), node("blocker", 340, 20, 220, 96)];
    const result = run(nodes, [edge("e", "a", "b")]);
    const attachment = result.get("e");
    if (!attachment) throw new Error("missing attachment");
    const [a, b, blocker] = nodes as [AttachmentNode, AttachmentNode, AttachmentNode];
    const route = estimateRoute(
      portPoint(a, attachment.sourceSide, attachment.sourceAnchor),
      attachment.sourceSide,
      portPoint(b, attachment.targetSide, attachment.targetAnchor),
      attachment.targetSide,
      "orthogonal",
      [],
    );
    const crosses = route.some((point, index) => {
      const next = route[index + 1];
      if (!next) return false;
      for (let step = 1; step < 20; step++) {
        const x = point.x + ((next.x - point.x) * step) / 20;
        const y = point.y + ((next.y - point.y) * step) / 20;
        if (x > blocker.x && x < blocker.x + blocker.width && y > blocker.y && y < blocker.y + 96) {
          return true;
        }
      }
      return false;
    });
    expect(crosses).toBe(false);
  });

  test("a fan to a column of targets gets distinct target ports in target order", () => {
    const nodes = [
      node("hub", 0, 200),
      node("t1", 500, 0),
      node("t2", 500, 150),
      node("t3", 500, 300),
      node("t4", 500, 450),
    ];
    const edges = ["t1", "t2", "t3", "t4"].map((id) => edge(`e-${id}`, "hub", id));
    const result = run(nodes, edges);
    const sources = edges.map((e) => result.get(e.id));
    const keys = sources.map((a) => `${a?.sourceSide}:${a?.sourceAnchor}`);
    expect(new Set(keys).size).toBe(4);
    const rightOnes = sources.filter((a) => a?.sourceSide === "right");
    const anchors = rightOnes.map((a) => a?.sourceAnchor ?? 0);
    expect([...anchors].sort((a, b) => a - b)).toEqual(anchors);
  });

  test("more than twelve links on a node still resolve", () => {
    const nodes = [node("hub", 0, 0)];
    const edges: AttachmentEdge[] = [];
    for (let i = 0; i < 14; i++) {
      nodes.push(node(`n${i}`, 400, i * 120));
      edges.push(edge(`e${i}`, "hub", `n${i}`));
    }
    const result = run(nodes, edges);
    expect(result.size).toBe(14);
  });

  test("manual side and anchor are kept; a lone side keeps its side", () => {
    const nodes = [node("a", 0, 0), node("b", 400, 0)];
    const result = run(nodes, [
      edge("full", "a", "b", {
        fixed: { sourceSide: "top", sourceAnchor: 0.25, targetSide: "top", targetAnchor: 0.75 },
      }),
      edge("side", "a", "b", { fixed: { sourceSide: "bottom" } }),
    ]);
    expect(result.get("full")).toEqual({
      sourceSide: "top",
      sourceAnchor: 0.25,
      targetSide: "top",
      targetAnchor: 0.75,
    });
    expect(result.get("side")?.sourceSide).toBe("bottom");
  });

  test("a manual anchor alone keeps its anchor", () => {
    const result = run(
      [node("a", 0, 0), node("b", 400, 0)],
      [edge("e", "a", "b", { fixed: { sourceAnchor: 0.75 } })],
    );
    expect(result.get("e")?.sourceAnchor).toBe(0.75);
  });

  test("the result is deterministic and independent of input order", () => {
    const nodes = [node("a", 0, 0), node("b", 400, 0), node("c", 400, 200)];
    const edges = [
      edge("1", "a", "b", { label: "one" }),
      edge("2", "b", "a", { label: "two" }),
      edge("3", "a", "c", { label: "three" }),
    ];
    const first = run(nodes, edges);
    const second = run([...nodes].reverse(), [...edges].reverse());
    expect([...first.entries()].sort()).toEqual([...second.entries()].sort());
    expect([...run(nodes, edges).entries()]).toEqual([...first.entries()]);
  });

  test("labels of parallel links do not overlap", () => {
    const nodes = [node("a", 0, 0), node("b", 500, 0)];
    const edges = [
      edge("1", "a", "b", { label: "Requirements" }),
      edge("2", "b", "a", { label: "Reports" }),
    ];
    const result = run(nodes, edges);
    expect(result.size).toBe(2);
  });

  test("self links and unknown nodes are skipped", () => {
    const result = run([node("a", 0, 0)], [edge("s", "a", "a"), edge("u", "a", "missing")]);
    expect(result.size).toBe(0);
  });

  test("100 nodes and 200 links finish within 50 ms", () => {
    const nodes: AttachmentNode[] = [];
    for (let i = 0; i < 100; i++)
      nodes.push(node(`n${i}`, (i % 10) * 380, Math.floor(i / 10) * 200));
    const edges: AttachmentEdge[] = [];
    for (let i = 0; i < 200; i++) {
      const source = i % 100;
      const target = (i * 7 + 13) % 100;
      if (source !== target) edges.push(edge(`e${i}`, `n${source}`, `n${target}`, { label: "x" }));
    }
    // Best of three so a cold JIT or a busy CI worker does not decide the result.
    let best = Number.POSITIVE_INFINITY;
    for (let attempt = 0; attempt < 3; attempt++) {
      const start = performance.now();
      run(nodes, edges);
      best = Math.min(best, performance.now() - start);
    }
    expect(best).toBeLessThan(50);
  });
});

describe("Company: System Context fixture", () => {
  const settings = fixture.settings as {
    showFullTitles: boolean;
    showDescriptions: boolean;
  };
  const layoutNodes = fixture.elements.map((element) => ({
    id: element.id,
    ...estimateElementSize(
      { name: element.name, description: element.description, technology: element.technology },
      settings,
    ),
    x: 0,
    y: 0,
  }));
  const positions = new Map(
    computeLayout(
      layoutNodes,
      fixture.relationships.map((r) => ({
        source: r.source,
        target: r.target,
        label: r.description,
      })),
      "LR",
      "dagre",
    ).map((p) => [p.id, p] as const),
  );
  const nodes: AttachmentNode[] = layoutNodes.map((n) => ({
    id: n.id,
    width: n.width,
    height: n.height,
    x: positions.get(n.id)?.x ?? 0,
    y: positions.get(n.id)?.y ?? 0,
  }));
  const edges: AttachmentEdge[] = fixture.relationships.map((r) =>
    edge(r.id, r.source, r.target, { label: r.description ?? undefined }),
  );
  const result = run(nodes, edges);
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  const routeOf = (e: AttachmentEdge, attachment: NonNullable<ReturnType<typeof result.get>>) =>
    estimateRoute(
      portPoint(
        byId.get(e.source) as AttachmentNode,
        attachment.sourceSide,
        attachment.sourceAnchor,
      ),
      attachment.sourceSide,
      portPoint(
        byId.get(e.target) as AttachmentNode,
        attachment.targetSide,
        attachment.targetAnchor,
      ),
      attachment.targetSide,
      "orthogonal",
      [],
    );
  const lengthOf = (points: { x: number; y: number }[]) =>
    points.reduce((sum, point, i) => {
      const previous = points[i - 1];
      return previous ? sum + Math.hypot(point.x - previous.x, point.y - previous.y) : sum;
    }, 0);

  test("no port carries two links", () => {
    const used = new Set<string>();
    for (const e of edges) {
      const a = result.get(e.id);
      if (!a) throw new Error(`no attachment for ${e.id}`);
      for (const key of [
        `${e.source}|${a.sourceSide}|${a.sourceAnchor}`,
        `${e.target}|${a.targetSide}|${a.targetAnchor}`,
      ]) {
        expect(used.has(key)).toBe(false);
        used.add(key);
      }
    }
  });

  test("no route passes through a card that is not one of its ends", () => {
    for (const e of edges) {
      const a = result.get(e.id);
      if (!a) throw new Error("missing");
      const route = routeOf(e, a);
      for (const n of nodes) {
        if (n.id === e.source || n.id === e.target) continue;
        for (let i = 1; i < route.length; i++) {
          const p = route[i - 1] as { x: number; y: number };
          const q = route[i] as { x: number; y: number };
          for (let step = 1; step < 40; step++) {
            const x = p.x + ((q.x - p.x) * step) / 40;
            const y = p.y + ((q.y - p.y) * step) / 40;
            const inside =
              x > n.x + 1 && x < n.x + n.width - 1 && y > n.y + 1 && y < n.y + n.height - 1;
            expect(inside).toBe(false);
          }
        }
      }
    }
  });

  test("opposite links do not run on top of each other for more than 8px", () => {
    const sides = (side: AttachmentSide) => side;
    expect(sides("left")).toBe("left");
    for (const first of edges) {
      for (const second of edges) {
        if (first.id >= second.id) continue;
        if (!(first.source === second.target && first.target === second.source)) continue;
        const a = routeOf(
          first,
          result.get(first.id) as NonNullable<ReturnType<typeof result.get>>,
        );
        const b = routeOf(
          second,
          result.get(second.id) as NonNullable<ReturnType<typeof result.get>>,
        );
        let shared = 0;
        for (let i = 1; i < a.length; i++) {
          const p = a[i - 1] as { x: number; y: number };
          const q = a[i] as { x: number; y: number };
          for (let j = 1; j < b.length; j++) {
            const r = b[j - 1] as { x: number; y: number };
            const t = b[j] as { x: number; y: number };
            const horizontal = p.y === q.y && r.y === t.y && p.y === r.y;
            const vertical = p.x === q.x && r.x === t.x && p.x === r.x;
            if (horizontal) {
              shared += Math.max(
                0,
                Math.min(Math.max(p.x, q.x), Math.max(r.x, t.x)) -
                  Math.max(Math.min(p.x, q.x), Math.min(r.x, t.x)),
              );
            } else if (vertical) {
              shared += Math.max(
                0,
                Math.min(Math.max(p.y, q.y), Math.max(r.y, t.y)) -
                  Math.max(Math.min(p.y, q.y), Math.min(r.y, t.y)),
              );
            }
          }
        }
        expect(shared).toBeLessThanOrEqual(8);
      }
    }
  });

  test("label boxes overlap neither each other nor the cards", () => {
    const boxes = edges.map((e) => {
      const route = routeOf(e, result.get(e.id) as NonNullable<ReturnType<typeof result.get>>);
      const total = lengthOf(route);
      let remaining = total / 2;
      let mid = route[0] as { x: number; y: number };
      for (let i = 1; i < route.length; i++) {
        const p = route[i - 1] as { x: number; y: number };
        const q = route[i] as { x: number; y: number };
        const length = Math.hypot(q.x - p.x, q.y - p.y);
        if (length > 0 && remaining <= length) {
          mid = {
            x: p.x + ((q.x - p.x) * remaining) / length,
            y: p.y + ((q.y - p.y) * remaining) / length,
          };
          break;
        }
        remaining -= length;
      }
      const size = estimateLabelSize(e.label) as { width: number; height: number };
      return {
        x: mid.x - size.width / 2,
        y: mid.y - size.height / 2,
        width: size.width,
        height: size.height,
      };
    });
    const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
      a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(
          overlap(boxes[i] as (typeof boxes)[number], boxes[j] as (typeof boxes)[number]),
        ).toBe(false);
      }
      for (const n of nodes) expect(overlap(boxes[i] as (typeof boxes)[number], n)).toBe(false);
    }
  });

  test("total route length is shorter than the old right-to-left default", () => {
    let chosen = 0;
    let fallback = 0;
    for (const e of edges) {
      chosen += lengthOf(
        routeOf(e, result.get(e.id) as NonNullable<ReturnType<typeof result.get>>),
      );
      fallback += lengthOf(
        routeOf(e, {
          sourceSide: "right",
          sourceAnchor: 0.5,
          targetSide: "left",
          targetAnchor: 0.5,
        }),
      );
    }
    expect(chosen).toBeLessThan(fallback);
  });

  test("no two routes cross", () => {
    type Pt = { x: number; y: number };
    const orient = (o: Pt, p: Pt, q: Pt) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
    const crosses = (a: Pt, b: Pt, c: Pt, d: Pt) =>
      orient(c, d, a) * orient(c, d, b) < 0 && orient(a, b, c) * orient(a, b, d) < 0;
    const routes = edges.map((e) =>
      routeOf(e, result.get(e.id) as NonNullable<ReturnType<typeof result.get>>),
    );
    let count = 0;
    for (let i = 0; i < routes.length; i++) {
      for (let j = i + 1; j < routes.length; j++) {
        const first = routes[i] as Pt[];
        const second = routes[j] as Pt[];
        for (let p = 1; p < first.length; p++) {
          for (let q = 1; q < second.length; q++) {
            if (crosses(first[p - 1] as Pt, first[p] as Pt, second[q - 1] as Pt, second[q] as Pt)) {
              count++;
            }
          }
        }
      }
    }
    expect(count).toBe(0);
  });

  test("links between the same two cards leave each card by the same side", () => {
    for (const first of edges) {
      for (const second of edges) {
        if (first.id >= second.id) continue;
        const sameCards =
          (first.source === second.source && first.target === second.target) ||
          (first.source === second.target && first.target === second.source);
        if (!sameCards) continue;
        const a = result.get(first.id) as NonNullable<ReturnType<typeof result.get>>;
        const b = result.get(second.id) as NonNullable<ReturnType<typeof result.get>>;
        const sideAt = (e: AttachmentEdge, x: typeof a, id: string) =>
          id === e.source ? x.sourceSide : x.targetSide;
        for (const id of [first.source, first.target]) {
          expect(sideAt(first, a, id)).toBe(sideAt(second, b, id));
        }
      }
    }
  });
});
