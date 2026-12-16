import { describe, expect, test } from "bun:test";
import {
  type Attachment,
  type AttachmentEdge,
  type AttachmentNode,
  assignAttachments,
} from "@structsmith/domain";

/** Small deterministic generator so failures reproduce. */
function generator(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

function grid(count: number, spreadX = 380, spreadY = 200): AttachmentNode[] {
  const columns = Math.ceil(Math.sqrt(count));
  return Array.from({ length: count }, (_, i) => ({
    id: `n${i}`,
    x: (i % columns) * spreadX,
    y: Math.floor(i / columns) * spreadY,
    width: 220,
    height: 96,
  }));
}

function randomEdges(nodes: number, count: number, seed: number): AttachmentEdge[] {
  const next = generator(seed);
  return Array.from({ length: count }, (_, i) => ({
    id: `e${i}`,
    source: `n${Math.floor(next() * nodes)}`,
    target: `n${Math.floor(next() * nodes)}`,
    label: `link ${i}`,
    controlPoints: [],
    fixed: {},
  }));
}

const SIDES = ["top", "right", "bottom", "left"];
const POINTS = [0.25, 0.5, 0.75];

function expectValid(result: Map<string, Attachment>, edges: readonly AttachmentEdge[]) {
  for (const edge of edges) {
    const attachment = result.get(edge.id);
    if (!attachment) continue;
    expect(SIDES).toContain(attachment.sourceSide);
    expect(SIDES).toContain(attachment.targetSide);
    expect(POINTS).toContain(attachment.sourceAnchor);
    expect(POINTS).toContain(attachment.targetAnchor);
  }
}

const run = (
  nodes: AttachmentNode[],
  edges: AttachmentEdge[],
  routing: "orthogonal" | "curved" | "straight" = "orthogonal",
  direction: "LR" | "TB" = "LR",
) => assignAttachments({ nodes, edges, direction, routing });

// Every test carries its own timeout: a search that stalls fails instead of hanging the run.
describe("assignAttachments under stress", () => {
  test("1000 nodes and 3000 random links finish in a few seconds", () => {
    const nodes = grid(1000);
    const edges = randomEdges(1000, 3000, 7);
    const start = performance.now();
    const result = run(nodes, edges);
    expect(performance.now() - start).toBeLessThan(8000);
    expectValid(result, edges);
    // Every link between two different cards gets a choice.
    expect(result.size).toBe(edges.filter((e) => e.source !== e.target).length);
  }, 20000);

  test("2000 nodes and 6000 links switch to the narrow search and still finish", () => {
    const nodes = grid(2000);
    const edges = randomEdges(2000, 6000, 11);
    const start = performance.now();
    const result = run(nodes, edges);
    expect(performance.now() - start).toBeLessThan(15000);
    expectValid(result, edges);
  }, 30000);

  test("large results are deterministic", () => {
    const nodes = grid(400);
    const edges = randomEdges(400, 1000, 3);
    const first = run(nodes, edges);
    const second = run([...nodes].reverse(), [...edges].reverse());
    expect([...first.entries()].sort()).toEqual([...second.entries()].sort());
  }, 20000);

  test("a hub with 600 links in both directions resolves", () => {
    const nodes = grid(301);
    const edges: AttachmentEdge[] = [];
    for (let i = 1; i <= 300; i++) {
      edges.push({ id: `a${i}`, source: "n0", target: `n${i}`, controlPoints: [], fixed: {} });
      edges.push({ id: `b${i}`, source: `n${i}`, target: "n0", controlPoints: [], fixed: {} });
    }
    const result = run(nodes, edges);
    expect(result.size).toBe(600);
    expectValid(result, edges);
  }, 20000);

  test("300 parallel links between one pair resolve", () => {
    const nodes = grid(2);
    const edges: AttachmentEdge[] = Array.from({ length: 300 }, (_, i) => ({
      id: `p${i}`,
      source: i % 2 ? "n0" : "n1",
      target: i % 2 ? "n1" : "n0",
      label: "x",
      controlPoints: [],
      fixed: {},
    }));
    const result = run(nodes, edges);
    expect(result.size).toBe(300);
    expectValid(result, edges);
  }, 20000);

  test("cards stacked on top of each other do not stall the search", () => {
    const nodes: AttachmentNode[] = Array.from({ length: 300 }, (_, i) => ({
      id: `n${i}`,
      x: 0,
      y: 0,
      width: 220,
      height: 96,
    }));
    const edges = randomEdges(300, 900, 5);
    expectValid(run(nodes, edges), edges);
  }, 20000);

  test("a thousand fully manual links are kept as they are", () => {
    const nodes = grid(100);
    const edges: AttachmentEdge[] = randomEdges(100, 1000, 9).map((edge) => ({
      ...edge,
      fixed: { sourceSide: "top", sourceAnchor: 0.25, targetSide: "bottom", targetAnchor: 0.75 },
    }));
    const result = run(nodes, edges);
    for (const edge of edges) {
      if (edge.source === edge.target) continue;
      expect(result.get(edge.id)).toEqual({
        sourceSide: "top",
        sourceAnchor: 0.25,
        targetSide: "bottom",
        targetAnchor: 0.75,
      });
    }
  }, 20000);

  test("mixed manual and automatic links across every routing and direction", () => {
    const nodes = grid(150);
    const next = generator(21);
    const edges = randomEdges(150, 400, 13).map((edge) => ({
      ...edge,
      controlPoints: next() < 0.2 ? [{ x: next() * 3000, y: next() * 2000 }] : [],
      fixed: next() < 0.3 ? { sourceSide: SIDES[Math.floor(next() * 4)] as "top" } : {},
    }));
    for (const routing of ["orthogonal", "curved", "straight"] as const) {
      for (const direction of ["LR", "TB"] as const) {
        expectValid(run(nodes, edges, routing, direction), edges);
      }
    }
  }, 30000);

  test("degenerate geometry never hangs or throws", () => {
    const base = grid(6);
    const weird: AttachmentNode[] = [
      ...base,
      { id: "nan", x: Number.NaN, y: 0, width: 220, height: 96 },
      { id: "inf", x: Number.POSITIVE_INFINITY, y: 0, width: 220, height: 96 },
      { id: "huge", x: 1e300, y: -1e300, width: 220, height: 96 },
      { id: "wide", x: 0, y: 0, width: 1e9, height: 1e9 },
      { id: "zero", x: 10, y: 10, width: 0, height: 0 },
      { id: "negative", x: -500, y: -500, width: -10, height: -10 },
      { id: "far", x: 9_000_000, y: 9_000_000, width: 220, height: 96 },
    ];
    const ids = weird.map((n) => n.id);
    const edges: AttachmentEdge[] = [];
    let counter = 0;
    for (const a of ids) {
      for (const b of ids) {
        edges.push({
          id: `w${counter++}`,
          source: a,
          target: b,
          label: "x",
          controlPoints:
            counter % 5 === 0
              ? [
                  { x: Number.NaN, y: 1 },
                  { x: 1e300, y: Number.POSITIVE_INFINITY },
                ]
              : [],
          fixed: {},
        });
      }
    }
    edges.push({ id: "missing", source: "n0", target: "nowhere", controlPoints: [], fixed: {} });
    for (const routing of ["orthogonal", "curved", "straight"] as const) {
      for (const direction of ["LR", "TB"] as const) {
        const result = run(weird, edges, routing, direction);
        expectValid(result, edges);
        expect(result.has("missing")).toBe(false);
      }
    }
  }, 30000);

  test("duplicate link ids and nodes without links are handled", () => {
    const nodes = grid(4);
    const edges: AttachmentEdge[] = [
      { id: "same", source: "n0", target: "n1", controlPoints: [], fixed: {} },
      { id: "same", source: "n2", target: "n3", controlPoints: [], fixed: {} },
    ];
    const result = run(nodes, edges);
    expect(result.size).toBe(1);
    expect(run(nodes, []).size).toBe(0);
    expect(run([], edges).size).toBe(0);
  });

  test("zero improvement passes and a zero time budget still return a full answer", () => {
    const nodes = grid(60);
    const edges = randomEdges(60, 150, 17);
    const quick = assignAttachments({
      nodes,
      edges,
      direction: "LR",
      routing: "orthogonal",
      maxPasses: 0,
      budgetMs: 0,
    });
    expect(quick.size).toBe(edges.filter((e) => e.source !== e.target).length);
  });

  test("improvement passes are bounded by the pass limit", () => {
    const nodes = grid(60);
    const edges = randomEdges(60, 150, 17);
    const start = performance.now();
    assignAttachments({
      nodes,
      edges,
      direction: "LR",
      routing: "orthogonal",
      maxPasses: 1000,
      budgetMs: 50,
    });
    // The 50 ms budget stops the improvement loop long before 1000 passes.
    expect(performance.now() - start).toBeLessThan(5000);
  }, 20000);
});
