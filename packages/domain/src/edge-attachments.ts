import type { AttachmentSide, ControlPoint } from "@structsmith/contracts";
import { estimateLabelSize } from "./layout";

/**
 * Chooses where every relationship arrow leaves and enters its cards. Pure
 * geometry: no React Flow, no persistence. The result is recomputed from the
 * current node positions whenever the canvas is drawn.
 */

export type AttachmentPoint = 0.25 | 0.5 | 0.75;
export type AttachmentRouting = "orthogonal" | "curved" | "straight";
export type AttachmentDirection = "LR" | "TB";

export interface AttachmentNode {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AttachmentEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  /** True when the label carries the derived-description marker. */
  marker?: boolean;
  controlPoints: readonly ControlPoint[];
  /** Manual choices; anything left out is chosen automatically. */
  fixed: {
    sourceSide?: AttachmentSide | null;
    sourceAnchor?: number | null;
    targetSide?: AttachmentSide | null;
    targetAnchor?: number | null;
  };
}

export interface Attachment {
  sourceSide: AttachmentSide;
  sourceAnchor: AttachmentPoint;
  targetSide: AttachmentSide;
  targetAnchor: AttachmentPoint;
}

export interface AssignAttachmentsInput {
  nodes: readonly AttachmentNode[];
  edges: readonly AttachmentEdge[];
  direction: AttachmentDirection;
  routing: AttachmentRouting;
  /** Upper bound on improvement passes. The first, greedy pass always runs. */
  maxPasses?: number;
  /** Time allowed for improvement passes, in milliseconds. */
  budgetMs?: number;
}

/** Weights of the route cost. Tests pin behavior, not these numbers. */
export const ATTACHMENT_COSTS = {
  crossedNode: 250,
  insideLength: 1,
  wrapsOwnNode: 600,
  portShare: 400,
  oppositeShare: 300,
  collinearOverlap: 2,
  crossing: 90,
  /** Two links between the same cards leave one card by different sides. */
  splitSides: 200,
  labelOverlap: 120,
  nonDefaultSide: 4,
  offCenterAnchor: 2,
  inversion: 60,
} as const;

const ANCHORS: readonly AttachmentPoint[] = [0.25, 0.5, 0.75];
const SIDES: readonly AttachmentSide[] = ["right", "left", "bottom", "top"];
const STUB = 24;
const GRID_CELL = 200;
/** A box spanning more cells than this is kept apart instead of indexed. */
const MAX_GRID_CELLS = 1024;
/** Above this many free links the search narrows so huge diagrams stay responsive. */
const FAST_EDGES = 1200;
const FAST_CANDIDATES = 3;
/** Coordinates beyond this are treated as invalid input. */
const MAX_COORDINATE = 1e7;
const SAMPLES = 16;
const FACING_AWAY_PENALTY = 200;
const COMBO_CANDIDATES = 6;
const COMBO_VARIANTS = 3;
const PAIR_CANDIDATES = 6;
const PAIR_KEEP = 5;
/** Small diagrams can afford a wider search; the limits keep large ones fast. */
const THOROUGH_GROUPS = 24;
const THOROUGH_PAIR_KEEP = 12;
const THOROUGH_PAIR_VARIANTS = 20;
const PAIR_VARIANTS = 6;

interface Point {
  x: number;
  y: number;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where a handle sits on a card: the same coordinates the canvas uses. */
export function portPoint(
  node: Rect,
  side: AttachmentSide,
  anchor: number | null | undefined,
): Point {
  const fraction = anchor ?? 0.5;
  switch (side) {
    case "top":
      return { x: node.x + node.width * fraction, y: node.y };
    case "bottom":
      return { x: node.x + node.width * fraction, y: node.y + node.height };
    case "left":
      return { x: node.x, y: node.y + node.height * fraction };
    case "right":
      return { x: node.x + node.width, y: node.y + node.height * fraction };
  }
}

const DIRECTIONS: Record<AttachmentSide, Point> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
};

function direction(source: Point, side: AttachmentSide, target: Point): Point {
  if (side === "left" || side === "right")
    return source.x < target.x ? DIRECTIONS.right : DIRECTIONS.left;
  return source.y < target.y ? DIRECTIONS.bottom : DIRECTIONS.top;
}

/** The points of React Flow's `getSmoothStepPath` (offset 24, centered step). */
function smoothStepPoints(
  source: Point,
  sourceSide: AttachmentSide,
  target: Point,
  targetSide: AttachmentSide,
  offset: number,
): Point[] {
  const sourceDir = DIRECTIONS[sourceSide];
  const targetDir = DIRECTIONS[targetSide];
  const sourceGapped = { x: source.x + sourceDir.x * offset, y: source.y + sourceDir.y * offset };
  const targetGapped = { x: target.x + targetDir.x * offset, y: target.y + targetDir.y * offset };
  const dir = direction(sourceGapped, sourceSide, targetGapped);
  const axis: "x" | "y" = dir.x !== 0 ? "x" : "y";
  const opposite: "x" | "y" = axis === "x" ? "y" : "x";
  const currDir = dir[axis];
  let points: Point[];
  const sourceGapOffset = { x: 0, y: 0 };
  const targetGapOffset = { x: 0, y: 0 };

  if (sourceDir[axis] * targetDir[axis] === -1) {
    const centerX =
      axis === "x"
        ? sourceGapped.x + (targetGapped.x - sourceGapped.x) * 0.5
        : (sourceGapped.x + targetGapped.x) / 2;
    const centerY =
      axis === "x"
        ? (sourceGapped.y + targetGapped.y) / 2
        : sourceGapped.y + (targetGapped.y - sourceGapped.y) * 0.5;
    const verticalSplit = [
      { x: centerX, y: sourceGapped.y },
      { x: centerX, y: targetGapped.y },
    ];
    const horizontalSplit = [
      { x: sourceGapped.x, y: centerY },
      { x: targetGapped.x, y: centerY },
    ];
    points =
      sourceDir[axis] === currDir
        ? axis === "x"
          ? verticalSplit
          : horizontalSplit
        : axis === "x"
          ? horizontalSplit
          : verticalSplit;
  } else {
    const sourceTarget = [{ x: sourceGapped.x, y: targetGapped.y }];
    const targetSource = [{ x: targetGapped.x, y: sourceGapped.y }];
    if (axis === "x") points = sourceDir.x === currDir ? targetSource : sourceTarget;
    else points = sourceDir.y === currDir ? sourceTarget : targetSource;

    if (sourceSide === targetSide) {
      const diff = Math.abs(source[axis] - target[axis]);
      if (diff <= offset) {
        const gapOffset = Math.min(offset - 1, offset - diff);
        if (sourceDir[axis] === currDir) {
          sourceGapOffset[axis] = (sourceGapped[axis] > source[axis] ? -1 : 1) * gapOffset;
        } else {
          targetGapOffset[axis] = (targetGapped[axis] > target[axis] ? -1 : 1) * gapOffset;
        }
      }
    }
    if (sourceSide !== targetSide) {
      const isSameDir = sourceDir[axis] === targetDir[opposite];
      const sourceGt = sourceGapped[opposite] > targetGapped[opposite];
      const sourceLt = sourceGapped[opposite] < targetGapped[opposite];
      const flip =
        (sourceDir[axis] === 1 && ((!isSameDir && sourceGt) || (isSameDir && sourceLt))) ||
        (sourceDir[axis] !== 1 && ((!isSameDir && sourceLt) || (isSameDir && sourceGt)));
      if (flip) points = axis === "x" ? sourceTarget : targetSource;
    }
  }

  const gappedSource = {
    x: sourceGapped.x + sourceGapOffset.x,
    y: sourceGapped.y + sourceGapOffset.y,
  };
  const gappedTarget = {
    x: targetGapped.x + targetGapOffset.x,
    y: targetGapped.y + targetGapOffset.y,
  };
  const first = points[0] as Point;
  const last = points[points.length - 1] as Point;
  return [
    source,
    ...(gappedSource.x !== first.x || gappedSource.y !== first.y ? [gappedSource] : []),
    ...points,
    ...(gappedTarget.x !== last.x || gappedTarget.y !== last.y ? [gappedTarget] : []),
    target,
  ];
}

function bezierControl(side: AttachmentSide, from: Point, to: Point, curvature: number): Point {
  const offset = (distance: number) =>
    distance >= 0 ? 0.5 * distance : curvature * 25 * Math.sqrt(-distance);
  switch (side) {
    case "left":
      return { x: from.x - offset(from.x - to.x), y: from.y };
    case "right":
      return { x: from.x + offset(to.x - from.x), y: from.y };
    case "top":
      return { x: from.x, y: from.y - offset(from.y - to.y) };
    case "bottom":
      return { x: from.x, y: from.y + offset(to.y - from.y) };
  }
}

function bezierPoints(
  source: Point,
  sourceSide: AttachmentSide,
  target: Point,
  targetSide: AttachmentSide,
): Point[] {
  const c1 = bezierControl(sourceSide, source, target, 0.25);
  const c2 = bezierControl(targetSide, target, source, 0.25);
  const points: Point[] = [source];
  for (let step = 1; step <= SAMPLES; step++) {
    const t = step / SAMPLES;
    const u = 1 - t;
    points.push({
      x: u ** 3 * source.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t ** 3 * target.x,
      y: u ** 3 * source.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t ** 3 * target.y,
    });
  }
  return points;
}

/**
 * Manual bends keep a short outward segment at each attachment. Shared by the
 * canvas (which draws it) and the attachment search (which scores it).
 */
export function controlPointRoute(
  source: Point,
  target: Point,
  sourceSide: AttachmentSide,
  targetSide: AttachmentSide,
  controlPoints: readonly ControlPoint[],
  orthogonal: boolean,
): Point[] {
  const outward = (point: Point, side: AttachmentSide): Point => ({
    x: point.x + (side === "left" ? -STUB : side === "right" ? STUB : 0),
    y: point.y + (side === "top" ? -STUB : side === "bottom" ? STUB : 0),
  });
  const points = [
    source,
    outward(source, sourceSide),
    ...controlPoints,
    outward(target, targetSide),
    target,
  ];
  const route: Point[] = [source];
  for (let index = 1; index < points.length; index++) {
    const point = points[index];
    const previous = points[index - 1];
    if (!point || !previous) continue;
    if (orthogonal && previous.x !== point.x && previous.y !== point.y) {
      // Approach the target stub from the perpendicular axis.
      const vertical =
        index === points.length - 2
          ? targetSide === "left" || targetSide === "right"
          : sourceSide === "top" || sourceSide === "bottom";
      route.push(vertical ? { x: previous.x, y: point.y } : { x: point.x, y: previous.y });
    }
    route.push({ x: point.x, y: point.y });
  }
  return route;
}

export function pathThroughControlPoints(
  source: Point,
  target: Point,
  sourceSide: AttachmentSide,
  targetSide: AttachmentSide,
  controlPoints: readonly ControlPoint[],
  orthogonal: boolean,
): string {
  const route = controlPointRoute(
    source,
    target,
    sourceSide,
    targetSide,
    controlPoints,
    orthogonal,
  );
  return route.map((point, index) => `${index === 0 ? "M" : "L"}${point.x},${point.y}`).join(" ");
}

/** A polyline that follows what `RelationshipEdge` draws for these ports. */
export function estimateRoute(
  source: Point,
  sourceSide: AttachmentSide,
  target: Point,
  targetSide: AttachmentSide,
  routing: AttachmentRouting,
  controlPoints: readonly ControlPoint[],
): Point[] {
  if (controlPoints.length > 0) {
    return controlPointRoute(
      source,
      target,
      sourceSide,
      targetSide,
      controlPoints,
      routing === "orthogonal",
    );
  }
  if (routing === "straight") return [source, target];
  if (routing === "curved") return bezierPoints(source, sourceSide, target, targetSide);
  return smoothStepPoints(source, sourceSide, target, targetSide, STUB);
}

// ---------------------------------------------------------------------------
// Geometry helpers

function polylineLength(points: readonly Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Point;
    const b = points[i] as Point;
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

function pointAtHalf(points: readonly Point[]): Point {
  const half = polylineLength(points) / 2;
  let remaining = half;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Point;
    const b = points[i] as Point;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length > 0 && remaining <= length) {
      const ratio = remaining / length;
      return { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio };
    }
    remaining -= length;
  }
  return points[points.length - 1] ?? { x: 0, y: 0 };
}

/** Length of segment a→b inside the rectangle (Liang–Barsky). */
function lengthInside(a: Point, b: Point, rect: Rect): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (
    clip(-dx, a.x - rect.x) &&
    clip(dx, rect.x + rect.width - a.x) &&
    clip(-dy, a.y - rect.y) &&
    clip(dy, rect.y + rect.height - a.y)
  ) {
    return Math.max(0, t1 - t0) * Math.hypot(dx, dy);
  }
  return 0;
}

function shrink(rect: Rect, by: number): Rect {
  return {
    x: rect.x + by,
    y: rect.y + by,
    width: Math.max(0, rect.width - by * 2),
    height: Math.max(0, rect.height - by * 2),
  };
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

const cross = (o: Point, a: Point, b: Point) =>
  (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

function properlyIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Length over which two segments run on top of one another. */
function collinearOverlap(a: Point, b: Point, c: Point, d: Point): number {
  // Orthogonal routes are all axis-aligned, which makes this the common case.
  if (a.x === b.x && c.x === d.x) {
    if (Math.abs(a.x - c.x) > 2) return 0;
    const lo = Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y));
    const hi = Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y));
    return hi > lo ? hi - lo : 0;
  }
  if (a.y === b.y && c.y === d.y) {
    if (Math.abs(a.y - c.y) > 2) return 0;
    const lo = Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x));
    const hi = Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x));
    return hi > lo ? hi - lo : 0;
  }
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length === 0) return 0;
  const ux = (b.x - a.x) / length;
  const uy = (b.y - a.y) / length;
  const distance = (p: Point) => Math.abs((p.x - a.x) * uy - (p.y - a.y) * ux);
  if (distance(c) > 2 || distance(d) > 2) return 0;
  const project = (p: Point) => (p.x - a.x) * ux + (p.y - a.y) * uy;
  const lo = Math.max(0, Math.min(project(c), project(d)));
  const hi = Math.min(length, Math.max(project(c), project(d)));
  return Math.max(0, hi - lo);
}

class Grid<T extends { box: Rect; mark: number }> {
  private stamp = 0;
  private cells = new Map<number, Set<T>>();
  private all = new Set<T>();
  /** Items too large to index cell by cell; every query sees them. */
  private oversize = new Set<T>();

  /** Cell keys of a box, or null when it is not finite or spans too many cells. */
  private keys(box: Rect): number[] | null {
    const x0 = Math.floor(box.x / GRID_CELL);
    const x1 = Math.floor((box.x + box.width) / GRID_CELL);
    const y0 = Math.floor(box.y / GRID_CELL);
    const y1 = Math.floor((box.y + box.height) / GRID_CELL);
    if (![x0, x1, y0, y1].every(Number.isFinite)) return null;
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_GRID_CELLS) return null;
    if (Math.max(Math.abs(x0), Math.abs(x1), Math.abs(y0), Math.abs(y1)) > 30000) return null;
    const keys: number[] = [];
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) keys.push((x + 32768) * 65536 + (y + 32768));
    }
    return keys;
  }

  insert(item: T) {
    this.all.add(item);
    const keys = this.keys(item.box);
    if (!keys) {
      this.oversize.add(item);
      return;
    }
    for (const key of keys) {
      const cell = this.cells.get(key);
      if (cell) cell.add(item);
      else this.cells.set(key, new Set([item]));
    }
  }

  remove(item: T) {
    this.all.delete(item);
    const keys = this.keys(item.box);
    if (!keys) {
      this.oversize.delete(item);
      return;
    }
    for (const key of keys) this.cells.get(key)?.delete(item);
  }

  query(box: Rect): T[] {
    const keys = this.keys(box);
    // A box this large may touch anything: fall back to a full scan.
    if (!keys) return [...this.all];
    const found: T[] = [];
    const stamp = ++this.stamp;
    for (const key of keys) {
      const cell = this.cells.get(key);
      if (!cell) continue;
      for (const item of cell) {
        if (item.mark === stamp) continue;
        item.mark = stamp;
        found.push(item);
      }
    }
    for (const item of this.oversize) {
      if (item.mark === stamp) continue;
      item.mark = stamp;
      found.push(item);
    }
    return found;
  }
}

function boxOf(points: readonly Point[]): Rect {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

// ---------------------------------------------------------------------------
// Search

interface Candidate extends Attachment {
  /** Stable text key used to break ties deterministically. */
  key: string;
}

interface Placed {
  box: Rect;
  mark: number;
  edgeId: string;
  kind: "segment" | "label";
  a: Point;
  b: Point;
}

interface PortUse {
  edgeId: string;
  role: "source" | "target";
}

interface SideUse {
  edgeId: string;
  anchor: number;
  other: number;
}

interface Context {
  nodes: Map<string, AttachmentNode>;
  nodeGrid: Grid<{ box: Rect; mark: number; node: AttachmentNode }>;
  segments: Grid<Placed>;
  labels: Grid<Placed>;
  ports: Map<string, PortUse[]>;
  sides: Map<string, SideUse[]>;
  placed: Map<string, { items: Placed[]; portKeys: string[]; sideKeys: string[] }>;
  direction: AttachmentDirection;
  routing: AttachmentRouting;
  labelSizes: Map<string, ReturnType<typeof estimateLabelSize>>;
  thorough: boolean;
  fast: boolean;
}

const portKey = (nodeId: string, side: AttachmentSide, anchor: number) =>
  `${nodeId}|${side}|${anchor}`;
const sideKey = (nodeId: string, side: AttachmentSide) => `${nodeId}|${side}`;

function candidatePorts(
  fixedSide: AttachmentSide | null | undefined,
  fixedAnchor: number | null | undefined,
): { side: AttachmentSide; anchor: AttachmentPoint }[] {
  const ports: { side: AttachmentSide; anchor: AttachmentPoint }[] = [];
  for (const side of SIDES) {
    if (fixedSide && side !== fixedSide) continue;
    for (const anchor of ANCHORS) {
      if (fixedAnchor != null && anchor !== fixedAnchor) continue;
      ports.push({ side, anchor });
    }
  }
  if (ports.length === 0) {
    // An unsupported fixed anchor falls back to the centre of the chosen side.
    ports.push({ side: fixedSide ?? "right", anchor: 0.5 });
  }
  return ports;
}

const center = (node: Rect): Point => ({ x: node.x + node.width / 2, y: node.y + node.height / 2 });

function facingAway(node: Rect, side: AttachmentSide, other: Rect): boolean {
  const c = center(node);
  const o = center(other);
  const d = DIRECTIONS[side];
  return d.x * (o.x - c.x) + d.y * (o.y - c.y) < 0;
}

function roughScore(
  source: AttachmentNode,
  target: AttachmentNode,
  s: { side: AttachmentSide; anchor: AttachmentPoint },
  t: { side: AttachmentSide; anchor: AttachmentPoint },
): number {
  const a = portPoint(source, s.side, s.anchor);
  const b = portPoint(target, t.side, t.anchor);
  let score = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  if (facingAway(source, s.side, target)) score += FACING_AWAY_PENALTY;
  if (facingAway(target, t.side, source)) score += FACING_AWAY_PENALTY;
  return score;
}

function candidatesFor(
  context: Context,
  edge: AttachmentEdge,
  limit: number,
  variants: number,
): Candidate[] {
  const source = context.nodes.get(edge.source) as AttachmentNode;
  const target = context.nodes.get(edge.target) as AttachmentNode;
  const sources = candidatePorts(edge.fixed.sourceSide, edge.fixed.sourceAnchor);
  const targets = candidatePorts(edge.fixed.targetSide, edge.fixed.targetAnchor);
  const scored: { score: number; candidate: Candidate }[] = [];
  for (const s of sources) {
    for (const t of targets) {
      scored.push({
        score: roughScore(source, target, s, t),
        candidate: {
          sourceSide: s.side,
          sourceAnchor: s.anchor,
          targetSide: t.side,
          targetAnchor: t.anchor,
          key: `${s.side}${s.anchor}>${t.side}${t.anchor}`,
        },
      });
    }
  }
  scored.sort((x, y) => x.score - y.score || (x.candidate.key < y.candidate.key ? -1 : 1));

  // One candidate for every pair of sides keeps genuinely different routes in
  // play (for example a detour under a card); anchor variants come after.
  const away = (c: Candidate) =>
    facingAway(source, c.sourceSide, target) || facingAway(target, c.targetSide, source);
  const usable = scored.filter((entry) => !away(entry.candidate));
  const pool = usable.length >= 3 ? usable : scored;
  const buckets = new Map<string, Candidate[]>();
  for (const { candidate } of pool) {
    const pair = `${candidate.sourceSide}>${candidate.targetSide}`;
    const bucket = buckets.get(pair);
    if (bucket) bucket.push(candidate);
    else if (buckets.size < limit) buckets.set(pair, [candidate]);
  }
  const picked: Candidate[] = [];
  for (const bucket of buckets.values()) picked.push(bucket[0] as Candidate);
  // Extra anchor variants are shared out between the side pairs in turn, so a
  // promising pair cannot use them all up.
  for (let round = 1, added = 0; added < variants; round++) {
    let progressed = false;
    for (const bucket of buckets.values()) {
      const candidate = bucket[round];
      if (!candidate || added >= variants) continue;
      picked.push(candidate);
      added++;
      progressed = true;
    }
    if (!progressed) break;
  }
  return picked;
}

interface Evaluation {
  cost: number;
  items: Placed[];
}

function evaluate(
  context: Context,
  edge: AttachmentEdge,
  candidate: Candidate,
  bound = Number.POSITIVE_INFINITY,
): Evaluation {
  const source = context.nodes.get(edge.source) as AttachmentNode;
  const target = context.nodes.get(edge.target) as AttachmentNode;
  const route = estimateRoute(
    portPoint(source, candidate.sourceSide, candidate.sourceAnchor),
    candidate.sourceSide,
    portPoint(target, candidate.targetSide, candidate.targetAnchor),
    candidate.targetSide,
    context.routing,
    edge.controlPoints,
  );
  const costs = ATTACHMENT_COSTS;
  let cost = polylineLength(route);
  // Length is a lower bound of the cost: a longer route cannot beat the best.
  if (cost >= bound) return { cost: Number.POSITIVE_INFINITY, items: [] };
  const items: Placed[] = [];
  const own = new Set([edge.source, edge.target]);
  const crossedNodes = new Set<string>();

  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1] as Point;
    const b = route[i] as Point;
    const box = boxOf([a, b]);
    const item: Placed = { box, mark: 0, edgeId: edge.id, kind: "segment", a, b };
    items.push(item);

    const reach = { x: box.x - 1, y: box.y - 1, width: box.width + 2, height: box.height + 2 };
    for (const { node } of context.nodeGrid.query(reach)) {
      const inside = lengthInside(a, b, shrink(node, 1));
      if (inside <= 1) continue;
      if (own.has(node.id)) {
        cost += costs.wrapsOwnNode;
      } else {
        if (!crossedNodes.has(node.id)) cost += costs.crossedNode;
        crossedNodes.add(node.id);
        cost += costs.insideLength * inside;
      }
    }
    for (const other of context.segments.query(reach)) {
      if (other.edgeId === edge.id) continue;
      const near = other.box;
      if (
        near.x > box.x + box.width + 2 ||
        box.x > near.x + near.width + 2 ||
        near.y > box.y + box.height + 2 ||
        box.y > near.y + near.height + 2
      ) {
        continue;
      }
      cost += costs.collinearOverlap * collinearOverlap(a, b, other.a, other.b);
      if (properlyIntersect(a, b, other.a, other.b)) cost += costs.crossing;
    }
  }

  let size = context.labelSizes.get(edge.id);
  if (size === undefined) {
    size = estimateLabelSize(edge.label, { marker: edge.marker });
    context.labelSizes.set(edge.id, size);
  }
  if (size) {
    const mid = pointAtHalf(route);
    const box = {
      x: mid.x - size.width / 2,
      y: mid.y - size.height / 2,
      width: size.width,
      height: size.height,
    };
    items.push({ box, mark: 0, edgeId: edge.id, kind: "label", a: mid, b: mid });
    for (const { node } of context.nodeGrid.query(box)) {
      if (rectsOverlap(box, node)) cost += costs.labelOverlap;
    }
    for (const other of context.labels.query(box)) {
      if (other.edgeId !== edge.id && rectsOverlap(box, other.box)) cost += costs.labelOverlap;
    }
  }

  const ends = [
    { id: edge.source, side: candidate.sourceSide, anchor: candidate.sourceAnchor, role: "source" },
    { id: edge.target, side: candidate.targetSide, anchor: candidate.targetAnchor, role: "target" },
  ] as const;
  for (const end of ends) {
    const uses = context.ports.get(portKey(end.id, end.side, end.anchor)) ?? [];
    for (const use of uses) {
      if (use.edgeId === edge.id) continue;
      cost += costs.portShare + (use.role !== end.role ? costs.oppositeShare : 0);
    }
    if (end.anchor !== 0.5) cost += costs.offCenterAnchor;

    const otherNode = (end.role === "source" ? target : source) as AttachmentNode;
    const vertical = end.side === "left" || end.side === "right";
    const otherCoord = vertical ? center(otherNode).y : center(otherNode).x;
    for (const use of context.sides.get(sideKey(end.id, end.side)) ?? []) {
      if (use.edgeId === edge.id) continue;
      if ((end.anchor - use.anchor) * (otherCoord - use.other) < 0) cost += costs.inversion;
    }
  }

  const defaultSource = context.direction === "TB" ? "bottom" : "right";
  const defaultTarget = context.direction === "TB" ? "top" : "left";
  if (candidate.sourceSide !== defaultSource) cost += costs.nonDefaultSide;
  if (candidate.targetSide !== defaultTarget) cost += costs.nonDefaultSide;

  return { cost, items };
}

function place(context: Context, edge: AttachmentEdge, candidate: Candidate, items: Placed[]) {
  const record = { items, portKeys: [] as string[], sideKeys: [] as string[] };
  for (const item of items) {
    (item.kind === "segment" ? context.segments : context.labels).insert(item);
  }
  const source = context.nodes.get(edge.source) as AttachmentNode;
  const target = context.nodes.get(edge.target) as AttachmentNode;
  const ends = [
    [edge.source, candidate.sourceSide, candidate.sourceAnchor, "source", target],
    [edge.target, candidate.targetSide, candidate.targetAnchor, "target", source],
  ] as const;
  for (const [id, side, anchor, role, other] of ends) {
    const key = portKey(id, side, anchor);
    const uses = context.ports.get(key);
    if (uses) uses.push({ edgeId: edge.id, role });
    else context.ports.set(key, [{ edgeId: edge.id, role }]);
    record.portKeys.push(key);

    const sKey = sideKey(id, side);
    const vertical = side === "left" || side === "right";
    const otherCoord = vertical ? center(other).y : center(other).x;
    const entry = { edgeId: edge.id, anchor, other: otherCoord };
    const list = context.sides.get(sKey);
    if (list) list.push(entry);
    else context.sides.set(sKey, [entry]);
    record.sideKeys.push(sKey);
  }
  context.placed.set(edge.id, record);
}

function unplace(context: Context, edgeId: string) {
  const record = context.placed.get(edgeId);
  if (!record) return;
  for (const item of record.items) {
    (item.kind === "segment" ? context.segments : context.labels).remove(item);
  }
  for (const key of record.portKeys) {
    const uses = context.ports.get(key);
    if (!uses) continue;
    const index = uses.findIndex((use) => use.edgeId === edgeId);
    if (index >= 0) uses.splice(index, 1);
  }
  for (const key of record.sideKeys) {
    const list = context.sides.get(key);
    if (!list) continue;
    const index = list.findIndex((use) => use.edgeId === edgeId);
    if (index >= 0) list.splice(index, 1);
  }
  context.placed.delete(edgeId);
}

function sideAt(edge: AttachmentEdge, candidate: Candidate, nodeId: string): AttachmentSide {
  return nodeId === edge.source ? candidate.sourceSide : candidate.targetSide;
}

/** Links between one pair of cards read best when they share a side of each card. */
function splitSidesPenalty(
  first: AttachmentEdge,
  firstCandidate: Candidate,
  edge: AttachmentEdge,
  candidate: Candidate,
): number {
  let penalty = 0;
  for (const nodeId of [first.source, first.target]) {
    if (sideAt(first, firstCandidate, nodeId) !== sideAt(edge, candidate, nodeId)) {
      penalty += ATTACHMENT_COSTS.splitSides;
    }
  }
  return penalty;
}

interface Choice {
  cost: number;
  candidates: Candidate[];
  items: Placed[][];
}

/** Best assignment for the group's edges, taken jointly for up to two edges. */
function chooseForGroup(context: Context, group: readonly AttachmentEdge[]): Choice {
  const edges = group;
  const limit = context.fast
    ? FAST_CANDIDATES
    : edges.length === 2
      ? PAIR_CANDIDATES
      : COMBO_CANDIDATES;
  const variants = context.fast
    ? 0
    : edges.length === 2
      ? context.thorough
        ? THOROUGH_PAIR_VARIANTS
        : PAIR_VARIANTS
      : COMBO_VARIANTS;
  const keep = context.thorough ? THOROUGH_PAIR_KEEP : PAIR_KEEP;

  if (edges.length <= 2) {
    // Score each edge on its own first; only the best few are combined.
    const lists = edges.map((edge) => {
      const options = candidatesFor(context, edge, limit, variants);
      if (edges.length < 2) return options;
      return options
        .map((candidate) => ({ candidate, cost: evaluate(context, edge, candidate).cost }))
        .sort((a, b) => a.cost - b.cost || (a.candidate.key < b.candidate.key ? -1 : 1))
        .slice(0, keep)
        .map((entry) => entry.candidate);
    });
    let best: Choice | null = null;
    const pick: Candidate[] = [];
    const picked: Placed[][] = [];
    const walk = (index: number, accumulated: number) => {
      if (index === edges.length) {
        if (!best || accumulated < best.cost) {
          best = { cost: accumulated, candidates: [...pick], items: [...picked] };
        }
        return;
      }
      const edge = edges[index] as AttachmentEdge;
      for (const candidate of lists[index] as Candidate[]) {
        const { cost, items } = evaluate(
          context,
          edge,
          candidate,
          best ? best.cost - accumulated : Number.POSITIVE_INFINITY,
        );
        const split =
          index > 0
            ? splitSidesPenalty(edges[0] as AttachmentEdge, pick[0] as Candidate, edge, candidate)
            : 0;
        const total = cost + split;
        if (best && accumulated + total >= best.cost) continue;
        place(context, edge, candidate, items);
        pick[index] = candidate;
        picked[index] = items;
        walk(index + 1, accumulated + total);
        unplace(context, edge.id);
      }
    };
    walk(0, 0);
    return best ?? { cost: Number.POSITIVE_INFINITY, candidates: [], items: [] };
  }

  // Large groups: one edge at a time, each seeing the ones already chosen.
  const chosen: Candidate[] = [];
  const chosenItems: Placed[][] = [];
  let total = 0;
  for (const edge of edges) {
    let bestCost = Number.POSITIVE_INFINITY;
    let bestCandidate: Candidate | null = null;
    let bestItems: Placed[] = [];
    for (const candidate of candidatesFor(context, edge, limit, variants)) {
      const evaluated = evaluate(context, edge, candidate, bestCost);
      const first = chosen[0];
      const cost =
        evaluated.cost +
        (first ? splitSidesPenalty(edges[0] as AttachmentEdge, first, edge, candidate) : 0);
      const items = evaluated.items;
      if (cost < bestCost) {
        bestCost = cost;
        bestCandidate = candidate;
        bestItems = items;
      }
    }
    if (!bestCandidate) continue;
    place(context, edge, bestCandidate, bestItems);
    chosen.push(bestCandidate);
    chosenItems.push(bestItems);
    total += bestCost;
  }
  for (const edge of edges) unplace(context, edge.id);
  return { cost: total, candidates: chosen, items: chosenItems };
}

function applyChoice(context: Context, group: readonly AttachmentEdge[], choice: Choice) {
  group.forEach((edge, index) => {
    const candidate = choice.candidates[index];
    const items = choice.items[index];
    if (!candidate || !items) return;
    place(context, edge, candidate, items);
  });
}

function sameChoice(a: Choice, b: Choice): boolean {
  return (
    a.candidates.length === b.candidates.length &&
    a.candidates.every((candidate, index) => candidate.key === b.candidates[index]?.key)
  );
}

const isFullyFixed = (edge: AttachmentEdge) =>
  Boolean(edge.fixed.sourceSide && edge.fixed.targetSide) &&
  edge.fixed.sourceAnchor != null &&
  edge.fixed.targetAnchor != null &&
  ANCHORS.includes(edge.fixed.sourceAnchor as AttachmentPoint) &&
  ANCHORS.includes(edge.fixed.targetAnchor as AttachmentPoint);

/**
 * Picks a side and a point (0.25, 0.5 or 0.75) for both ends of every
 * relationship. Manual choices are kept; free parts are searched so arrows are
 * short, avoid other cards and do not share ports or run on top of each other.
 */
export function assignAttachments(input: AssignAttachmentsInput): Map<string, Attachment> {
  const result = new Map<string, Attachment>();
  // Cards with unusable geometry cannot hold an attachment; links to them keep the default.
  const usable = input.nodes.filter((node) =>
    [node.x, node.y, node.width, node.height].every(
      (value) => Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE,
    ),
  );
  const nodes = new Map(usable.map((node) => [node.id, node] as const));
  const nodeGrid = new Grid<{ box: Rect; mark: number; node: AttachmentNode }>();
  for (const node of [...usable].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    nodeGrid.insert({ box: node, mark: 0, node });
  }
  const context: Context = {
    nodes,
    nodeGrid,
    segments: new Grid<Placed>(),
    labels: new Grid<Placed>(),
    ports: new Map(),
    sides: new Map(),
    placed: new Map(),
    direction: input.direction,
    routing: input.routing,
    labelSizes: new Map(),
    thorough: false,
    fast: false,
  };

  const seen = new Set<string>();
  const edges = input.edges
    .filter(
      (edge) => edge.source !== edge.target && nodes.has(edge.source) && nodes.has(edge.target),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    // A repeated id would corrupt the bookkeeping; the first one wins.
    .filter((edge) => !seen.has(edge.id) && seen.add(edge.id))
    .map((edge) =>
      edge.controlPoints.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
        ? edge
        : { ...edge, controlPoints: [] },
    );

  // Fully manual edges first: they occupy their ports and paths unchanged.
  const free: AttachmentEdge[] = [];
  for (const edge of edges) {
    if (!isFullyFixed(edge)) {
      free.push(edge);
      continue;
    }
    const candidate: Candidate = {
      sourceSide: edge.fixed.sourceSide as AttachmentSide,
      sourceAnchor: edge.fixed.sourceAnchor as AttachmentPoint,
      targetSide: edge.fixed.targetSide as AttachmentSide,
      targetAnchor: edge.fixed.targetAnchor as AttachmentPoint,
      key: "fixed",
    };
    place(context, edge, candidate, evaluate(context, edge, candidate).items);
    result.set(edge.id, {
      sourceSide: candidate.sourceSide,
      sourceAnchor: candidate.sourceAnchor,
      targetSide: candidate.targetSide,
      targetAnchor: candidate.targetAnchor,
    });
  }

  // Edges between the same two cards are decided together.
  const groups = new Map<string, AttachmentEdge[]>();
  for (const edge of free) {
    const key =
      edge.source < edge.target ? `${edge.source}|${edge.target}` : `${edge.target}|${edge.source}`;
    const bucket = groups.get(key);
    if (bucket) bucket.push(edge);
    else groups.set(key, [edge]);
  }
  const distance = (group: AttachmentEdge[]) => {
    const first = group[0] as AttachmentEdge;
    const a = center(nodes.get(first.source) as AttachmentNode);
    const b = center(nodes.get(first.target) as AttachmentNode);
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const ordered = [...groups.entries()]
    .map(([key, group]) => ({ key, group, bends: group.some((e) => e.controlPoints.length > 0) }))
    .sort(
      (a, b) =>
        Number(b.bends) - Number(a.bends) ||
        distance(a.group) - distance(b.group) ||
        (a.key < b.key ? -1 : 1),
    );

  context.thorough = ordered.length <= THOROUGH_GROUPS;
  context.fast = free.length > FAST_EDGES;
  const choices = new Map<string, Choice>();
  for (const { key, group } of ordered) {
    const choice = chooseForGroup(context, group);
    choices.set(key, choice);
    applyChoice(context, group, choice);
  }

  // Rip up each group in turn and route it again around the others.
  const deadline = performance.now() + (input.budgetMs ?? 8);
  const passes = context.fast ? 0 : (input.maxPasses ?? 3);
  for (let pass = 0; pass < passes; pass++) {
    let changed = false;
    for (const { key, group } of ordered) {
      if (performance.now() > deadline) break;
      const previous = choices.get(key) as Choice;
      for (const edge of group) unplace(context, edge.id);
      const next = chooseForGroup(context, group);
      const improved = next.cost < previous.cost - 1e-6 && !sameChoice(next, previous);
      const kept = improved ? next : previous;
      if (improved) {
        choices.set(key, next);
        changed = true;
      }
      applyChoice(context, group, kept);
    }
    if (!changed || performance.now() > deadline) break;
  }

  for (const { key, group } of ordered) {
    const choice = choices.get(key);
    group.forEach((edge, index) => {
      const candidate = choice?.candidates[index];
      if (!candidate) return;
      result.set(edge.id, {
        sourceSide: candidate.sourceSide,
        sourceAnchor: candidate.sourceAnchor,
        targetSide: candidate.targetSide,
        targetAnchor: candidate.targetAnchor,
      });
    });
  }
  return result;
}
