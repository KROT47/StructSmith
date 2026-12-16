import type {
  ArchitectureElement,
  ArchitectureRelationship,
  ArchitectureView,
  ViewKind,
} from "@structsmith/contracts";

export function detailViewKind(element: Pick<ArchitectureElement, "kind">): ViewKind | null {
  if (element.kind === "softwareSystem") return "container";
  if (element.kind === "container") return "component";
  return null;
}

/** Scope alone is insufficient: a system context is not a system's interior. */
export function detailViewsFor<
  T extends Pick<ArchitectureView, "id" | "name" | "kind" | "scopeElementId">,
>(
  element: Pick<ArchitectureElement, "id" | "kind">,
  views: readonly T[],
  currentViewId: string | null = null,
): T[] {
  const kind = detailViewKind(element);
  if (!kind) return [];
  return views
    .filter(
      (view) =>
        view.id !== currentViewId && view.scopeElementId === element.id && view.kind === kind,
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

type NestedView = Pick<ArchitectureView, "id" | "name" | "kind" | "scopeElementId"> & {
  elements?: readonly { elementId: string; hidden?: boolean }[];
};

type NestedElement = Pick<ArchitectureElement, "id" | "parentId">;

const byViewName = (a: NestedView, b: NestedView): number =>
  a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** The element itself, then each owner above it. Stops on a cycle or a missing owner. */
function elementAndOwnerIds(elementId: string, elements: readonly NestedElement[]): string[] {
  const byId = new Map(elements.map((element) => [element.id, element]));
  const ids: string[] = [];
  const seen = new Set<string>();
  let current = byId.get(elementId);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    ids.push(current.id);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return ids;
}

/**
 * The view that links to this one. A view is entered through an element drawn
 * in another view, so that view is the parent: it shows this view's scope
 * element. View kinds play no part. When no view shows the scope element
 * itself, the nearest owner of it that some view shows stands in.
 *
 * A view whose own scope lies inside this view's scope is below it, however it
 * happens to draw the outer element for context, so it is never the parent.
 */
export function parentView<T extends NestedView>(
  view: T,
  views: readonly T[],
  elements: readonly NestedElement[],
  preferredParentId: string | null = null,
): T | null {
  const scopeId = view.scopeElementId;
  if (!scopeId) return null;
  const scopeDepth = new Map<string, number>();
  const depthOf = (view: T): number => {
    if (!view.scopeElementId) return 0;
    const cached = scopeDepth.get(view.scopeElementId);
    if (cached !== undefined) return cached;
    const depth = elementAndOwnerIds(view.scopeElementId, elements).length;
    scopeDepth.set(view.scopeElementId, depth);
    return depth;
  };
  const isBelow = (candidate: T): boolean =>
    candidate.scopeElementId !== null &&
    candidate.scopeElementId !== scopeId &&
    elementAndOwnerIds(candidate.scopeElementId, elements).includes(scopeId);

  for (const elementId of elementAndOwnerIds(scopeId, elements)) {
    const [chosen] = views
      .filter(
        (candidate) =>
          candidate.id !== view.id &&
          !isBelow(candidate) &&
          candidate.elements?.some((entry) => entry.elementId === elementId && !entry.hidden),
      )
      .sort(
        (a, b) =>
          Number(b.id === preferredParentId) - Number(a.id === preferredParentId) ||
          depthOf(a) - depthOf(b) ||
          byViewName(a, b),
      );
    if (chosen) return chosen;
  }
  return null;
}

/** Ancestors from the outermost view to the immediate parent. */
export function ancestorViews<T extends NestedView>(
  view: T,
  views: readonly T[],
  elements: readonly NestedElement[],
  enteredFrom: Readonly<Record<string, string>> = {},
): T[] {
  const trail: T[] = [];
  const seen = new Set<string>([view.id]);
  let current: T | null = view;
  while (current) {
    const parent: T | null = parentView(current, views, elements, enteredFrom[current.id] ?? null);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    trail.unshift(parent);
    current = parent;
  }
  return trail;
}

/** One level of children and their connected context, using existing model IDs. */
export function detailViewElementIds(
  scope: ArchitectureElement,
  elements: readonly ArchitectureElement[],
  relationships: readonly ArchitectureRelationship[],
): string[] {
  if (!detailViewKind(scope)) return [];
  const byId = new Map(elements.map((element) => [element.id, element]));
  const children = new Set(
    elements.filter((element) => element.parentId === scope.id).map((element) => element.id),
  );
  const visible = new Set(children);
  const childOfScope = (id: string): string | null => {
    const seen = new Set<string>();
    let element = byId.get(id);
    while (element && !seen.has(element.id)) {
      if (children.has(element.id)) return element.id;
      seen.add(element.id);
      element = element.parentId ? byId.get(element.parentId) : undefined;
    }
    return null;
  };
  const contextObject = (id: string): string | null => {
    const seen = new Set<string>([scope.id]);
    let element = byId.get(id);
    while (element && !seen.has(element.id)) {
      seen.add(element.id);
      if (!element.parentId || (scope.kind === "container" && element.parentId === scope.parentId))
        return element.id;
      element = byId.get(element.parentId);
    }
    return null;
  };
  for (const relationship of relationships) {
    const source = childOfScope(relationship.sourceElementId);
    const target = childOfScope(relationship.targetElementId);
    if (Boolean(source) === Boolean(target)) continue;
    const contextId = contextObject(
      source ? relationship.targetElementId : relationship.sourceElementId,
    );
    if (contextId) visible.add(contextId);
  }
  return elements.filter((element) => visible.has(element.id)).map((element) => element.id);
}
