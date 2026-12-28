/** A node or edge as far as the keyboard shortcuts needs to see it. */
export interface DiagramDeleteTarget {
  selected?: boolean;
  /** React Flow treats a missing flag as deletable. */
  deletable?: boolean;
}

export interface DeleteKeyEvent {
  key: string;
  repeat?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

function hasNoModifier(event: DeleteKeyEvent): boolean {
  return !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
}

/** What Delete or the primary modifier with Backspace would remove from the diagram. */
export function deletableDiagramSelection<
  Node extends DiagramDeleteTarget,
  Edge extends DiagramDeleteTarget,
>(nodes: readonly Node[], edges: readonly Edge[]): { nodes: Node[]; edges: Edge[] } {
  const selectedAndDeletable = (item: DiagramDeleteTarget): boolean =>
    Boolean(item.selected) && item.deletable !== false;
  return {
    nodes: nodes.filter(selectedAndDeletable),
    edges: edges.filter(selectedAndDeletable),
  };
}

/**
 * Delete, or Backspace with the primary modifier (Cmd on Apple, Ctrl elsewhere).
 * Key repeat is ignored, so a held key cannot go on deleting.
 */
export function isDiagramDeleteKey(event: DeleteKeyEvent, primary: boolean): boolean {
  if (event.repeat || event.altKey || event.shiftKey) return false;
  if (event.key === "Delete") return !event.metaKey && !event.ctrlKey;
  return event.key === "Backspace" && primary && !(event.metaKey && event.ctrlKey);
}

/**
 * Plain Backspace always steps back through view history. Plain Delete does so
 * only when there is nothing for it to remove.
 */
export function shouldGoBackOnKey(
  event: DeleteKeyEvent,
  nodes: readonly DiagramDeleteTarget[],
  edges: readonly DiagramDeleteTarget[],
): boolean {
  if (event.repeat || !hasNoModifier(event)) return false;
  if (event.key === "Backspace") return true;
  if (event.key !== "Delete") return false;
  const selection = deletableDiagramSelection(nodes, edges);
  return selection.nodes.length === 0 && selection.edges.length === 0;
}

/** Shift+Backspace steps forward again, whatever is selected. */
export function shouldGoForwardOnKey(event: DeleteKeyEvent): boolean {
  return (
    event.key === "Backspace" &&
    Boolean(event.shiftKey) &&
    !event.repeat &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey
  );
}
