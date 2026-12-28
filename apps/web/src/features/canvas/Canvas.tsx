import type {
  ArchitectureBoundary,
  ArchitectureElement,
  ArchitectureRecord,
  ArchitectureRelationship,
  ViewDetail,
} from "@structsmith/contracts";
import type { DerivedRelationshipSource } from "@structsmith/domain";
import {
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  BackgroundVariant,
  type Connection,
  ConnectionMode,
  Controls,
  type EdgeChange,
  MiniMap,
  type NodeChange,
  type NodeMouseHandler,
  type OnNodeDrag,
  type OnSelectionChangeParams,
  PanOnScrollMode,
  ReactFlow,
  SelectionMode,
  useNodesInitialized,
  useReactFlow,
  useStoreApi,
} from "@xyflow/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useChatStore } from "@/features/chat/store";
import { useApiErrorHandler, useApplyOperations } from "@/hooks/useApi";
import { api } from "@/lib/api";
import { matchesLayoutKey } from "@/lib/keyboardLayout";
import { hasPrimaryModifier } from "@/lib/platform";
import { invalidateWorkspace } from "@/lib/query";
import { useEditorStore } from "@/store/editor";
import { useHistoryStore } from "@/store/history";
import type { ViewLocation } from "../navigation/history";
import { useCopyAgentReference } from "../reference/useCopyAgentReference";
import { type TourHighlight, TourHighlightContext } from "../tours/highlight";
import { moveStep, useOpenTour, useTourStore } from "../tours/store";
import { TourBar } from "../tours/TourBar";
import { BoundaryNode } from "./BoundaryNode";
import { buildPasteOperations, createDiagramClipboard, type DiagramCopyMode } from "./clipboard";
import { ElementNode } from "./ElementNode";
import {
  boundaryElementId,
  buildGraph,
  computeCanvasBoundaries,
  type FlowEdge,
  type FlowNode,
  isBoundaryId,
  NODE_HEIGHT,
  NODE_WIDTH,
  type RelationshipEdgeData,
} from "./graph";
import { type BoundaryDrag, boundaryDragPositions, startBoundaryDrag } from "./movement";
import { type ContextMenuItem, NodeContextMenu } from "./NodeContextMenu";
import { OpenDerivedRelationshipContext, RelationshipEdge } from "./RelationshipEdge";
import { RelationshipLegend } from "./RelationshipLegend";
import { attachmentFromHandles } from "./relationshipGeometry";
import { modelDeletionRoots, selectionFromCanvas } from "./selection";
import { NO_ATTACHMENTS, useAutomaticAttachments } from "./useAutomaticAttachments";

/** An implied edge carries a derived id, so always resolve the real one. */
const relationshipIdOf = (edge: { id: string; data?: Record<string, unknown> }): string =>
  (edge.data as RelationshipEdgeData | undefined)?.relationship.id ?? edge.id;

const nodeTypes = { element: ElementNode, boundary: BoundaryNode };
const edgeTypes = { relationship: RelationshipEdge };
const LAYOUT_DEBOUNCE_MS = 500;
const SELECTION_KEYS = ["Meta", "Control"];
/** Kept in step with the minimap frame in `index.css`. Numbers, not "170px": the map divides by them. */
const MINIMAP_WIDTH = 170;
const MINIMAP_HEIGHT = 110;

/**
 * React Flow only learns the pane size from its own ResizeObserver and from
 * window resize. A side panel changes the canvas through flex-grow, and that
 * observer does not run, so the minimap keeps the previous viewport rectangle.
 * Panel resize notifies this event after the new layout is on screen.
 */
export const DIAGRAM_RESIZE_EVENT = "structsmith:diagram-resize";

export function notifyDiagramResize(): void {
  requestAnimationFrame(() => {
    window.dispatchEvent(new Event(DIAGRAM_RESIZE_EVENT));
  });
}

/**
 * Command/Ctrl+A is also the browser's Select All. That highlight sometimes
 * appears only after React Flow focuses the selection rectangle, which is
 * later than the keydown event. Hold the block until the modifier key is released.
 */
let releasePageSelection: (() => void) | null = null;

function suppressPageTextSelection(): void {
  releasePageSelection?.();
  document.documentElement.classList.add("suppress-page-selection");
  const blockSelectStart = (selectEvent: Event) => {
    selectEvent.preventDefault();
  };
  const clearTextSelection = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;
    const anchor = selection.anchorNode;
    const element = anchor instanceof Element ? anchor : anchor?.parentElement;
    if (element?.closest("input, textarea, [contenteditable='true']")) return;
    selection.removeAllRanges();
  };
  document.addEventListener("selectstart", blockSelectStart, true);
  document.addEventListener("selectionchange", clearTextSelection);
  clearTextSelection();

  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    if (releasePageSelection === end) releasePageSelection = null;
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", end);
    document.removeEventListener("selectstart", blockSelectStart, true);
    document.removeEventListener("selectionchange", clearTextSelection);
    document.documentElement.classList.remove("suppress-page-selection");
    clearTextSelection();
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key !== "Meta" && event.key !== "Control") return;
    window.removeEventListener("keyup", onKeyUp, true);
    requestAnimationFrame(() => requestAnimationFrame(end));
  };
  releasePageSelection = end;
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", end);
}

export const DRAG_MIME = "application/x-architecture-element";

interface CanvasProps {
  workspaceId: string;
  view: ViewDetail;
  views: readonly ViewDetail[];
  elements: readonly ArchitectureElement[];
  boundaries: readonly ArchitectureBoundary[];
  relationships: readonly ArchitectureRelationship[];
  records: readonly ArchitectureRecord[];
  initialLocation?: ViewLocation;
  onOpenDetails: (elementId: string) => void;
  canOpenDetails: (elementId: string) => boolean;
  onUp: () => void;
  /**
   * When false, Backspace/Delete must not remove the current selection.
   * Used while that key is still held after it navigated back.
   */
  allowDelete?: () => boolean;
  /** Double-click on a derived relationship opens this view and focuses the source. */
  onOpenDerivedRelationship?: (source: DerivedRelationshipSource) => void;
  /** Relationship to select and frame after this view opens. */
  focusRelationshipId?: string;
}

export function Canvas({
  workspaceId,
  view,
  views,
  elements,
  boundaries,
  relationships,
  records,
  initialLocation,
  onOpenDetails,
  canOpenDetails,
  onUp,
  allowDelete,
  onOpenDerivedRelationship,
  focusRelationshipId,
}: CanvasProps) {
  const { t } = useTranslation();
  const flow = useReactFlow();
  const onError = useApiErrorHandler();
  const applyOperations = useApplyOperations(workspaceId);
  const copyReference = useCopyAgentReference();
  const askAgent = useChatStore((state) => state.ask);
  const pushHistory = useHistoryStore((state) => state.push);

  const select = useEditorStore((state) => state.select);
  const clearSelection = useEditorStore((state) => state.clearSelection);
  const selection = useEditorStore((state) => state.selection);
  const connectFrom = useEditorStore((state) => state.connectFrom);
  const setConnectFrom = useEditorStore((state) => state.setConnectFrom);
  const focusRequest = useEditorStore((state) => state.focusRequest);
  const beginSave = useEditorStore((state) => state.beginSave);
  const endSave = useEditorStore((state) => state.endSave);
  const clipboard = useEditorStore((state) => state.clipboard);
  const setClipboard = useEditorStore((state) => state.setClipboard);

  // Node geometry does not depend on other views. Rebuilding nodes when the
  // view list arrives replaces React Flow internals and leaves edges unmeasured.
  const structure = useMemo(
    () => buildGraph({ view, elements, relationships, records, attachments: NO_ATTACHMENTS }),
    [view, elements, relationships, records],
  );
  const attachments = useAutomaticAttachments({ view, views, elements, relationships });
  const edgesForViews = useMemo(
    () => buildGraph({ view, views, elements, relationships, records, attachments }).edges,
    [view, views, elements, relationships, records, attachments],
  );
  const graph = useMemo(() => ({ ...structure, edges: edgesForViews }), [structure, edgesForViews]);
  const elementsById = useMemo(
    () => new Map(elements.map((element) => [element.id, element])),
    [elements],
  );

  const restoredSelection = useRef(initialLocation?.selection);
  const [nodes, setNodes] = useState<FlowNode[]>(() =>
    graph.nodes.map((node) => ({
      ...node,
      selected:
        initialLocation?.selection.type === "element"
          ? initialLocation.selection.id === node.id
          : initialLocation?.selection.type === "elements" &&
            initialLocation.selection.ids.includes(node.id),
    })),
  );
  // React Flow keeps selection *inside* the elements array, so edges must be
  // state with an onEdgesChange handler — a plain prop can never be selected.
  const [edges, setEdges] = useState<FlowEdge[]>(() =>
    graph.edges.map((edge) => ({
      ...edge,
      selected:
        (initialLocation?.selection.type === "relationship" &&
          initialLocation.selection.id === relationshipIdOf(edge)) ||
        focusRelationshipId === relationshipIdOf(edge),
    })),
  );
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const openTour = useOpenTour(view);
  const draftIds = useTourStore((state) => state.draft.relationshipIds);
  const toggleArrow = useTourStore((state) => state.toggleArrow);
  const setTourStep = useTourStore((state) => state.setStep);
  const tour = openTour?.tour;
  const editingTour = openTour?.editing ?? false;
  const tourStep = openTour?.step ?? null;
  const tourHighlight = useMemo<TourHighlight | null>(() => {
    if (!tour) return null;
    const step = tourStep === null ? null : tour.steps[tourStep];
    // With no step shown and nothing picked yet, the whole path of the tour stands out.
    // Picking arrows for a new step brings the rest of the diagram back.
    const picking = editingTour && !step ? draftIds : [];
    const overview = !step && picking.length === 0;
    const ids = new Set(
      step
        ? step.relationshipIds
        : overview
          ? tour.steps.flatMap((item) => item.relationshipIds)
          : picking,
    );
    return {
      mode: !editingTour ? "view" : step ? "play" : "compose",
      ids,
      picked: new Set(picking),
      dim: Boolean(step) || (overview && ids.size > 0),
      toggle: toggleArrow,
    };
  }, [tour, editingTour, tourStep, draftIds, toggleArrow]);
  const touring = tourHighlight !== null;
  const tourLength = tour?.steps.length ?? 0;

  const deselectAll = useCallback(() => {
    clearSelection();
    setMenu(null);
    setNodes((current) =>
      current.map((node) => (node.selected ? { ...node, selected: false } : node)),
    );
    setEdges((current) =>
      current.map((edge) => (edge.selected ? { ...edge, selected: false } : edge)),
    );
  }, [clearSelection]);

  // Editing a tour drops the selection: the panel shows the tour, and no key
  // press may delete something that is no longer visibly selected.
  useEffect(() => {
    if (editingTour) deselectAll();
  }, [editingTour, deselectAll]);

  // An unsaved step asks for a second Escape; changing it asks again.
  const draft = useTourStore((state) => state.draft);
  const closeTour = useTourStore((state) => state.closeTour);
  const warnedDraft = useRef<typeof draft | null>(null);

  // Arrow keys walk the tour. The capture phase keeps them from moving cards.
  useEffect(() => {
    if (!touring) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        target?.closest(
          "input, textarea, [contenteditable='true'], [role='dialog'], [role='menu'], [role='listbox'], [role='combobox']",
        )
      )
        return;
      const delta =
        event.key === "ArrowRight" || event.key === "ArrowDown"
          ? 1
          : event.key === "ArrowLeft" || event.key === "ArrowUp"
            ? -1
            : null;
      const isEscape = event.key === "Escape";
      // An open context menu takes Escape for itself.
      if (delta === null && !(isEscape && !menu)) return;
      event.preventDefault();
      event.stopPropagation();
      if (delta !== null) setTourStep(view.id, moveStep(tourStep, delta, tourLength));
      // Something selected for the inspector is let go of before the tour is.
      else if (useEditorStore.getState().selection.type !== "none") deselectAll();
      else if (tourStep !== null) setTourStep(view.id, null);
      else {
        const unsaved =
          draft.relationshipIds.length > 0 || draft.label !== "" || draft.editing !== null;
        if (unsaved && warnedDraft.current !== draft) {
          warnedDraft.current = draft;
          toast.warning(t("tours.unsavedStep"));
        } else closeTour(view.id);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [touring, tourStep, tourLength, setTourStep, closeTour, deselectAll, draft, menu, t, view.id]);

  // Overlapping paths must not intercept a selected connector's reconnect
  // handles. Keep it above other edges while staying below the cards (20+).
  const layeredEdges = useMemo(
    () =>
      edges.map((edge) => {
        const lit = edge.data?.relationshipIds.some((id) => tourHighlight?.ids.has(id));
        const raised = edge.selected || lit ? { ...edge, zIndex: 11 } : edge;
        return tourHighlight && editingTour
          ? { ...raised, selectable: false, deletable: false, reconnectable: false }
          : raised;
      }),
    [edges, tourHighlight, editingTour],
  );
  const pendingLayout = useRef(new Map<string, { x: number; y: number }>());
  const layoutTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragOrigins = useRef(new Map<string, { x: number; y: number }>());
  const boundaryDrag = useRef<BoundaryDrag | null>(null);
  const layoutSaveQueue = useRef<Promise<void>>(Promise.resolve());
  const ignoreDetailsUntil = useRef(0);
  const reconnectingEdge = useRef<FlowEdge | null>(null);
  const canvasSelectionKey = useRef("");

  // A rebuild happens after every mutation; carry the current selection over so
  // the highlight does not blink off while the inspector still shows the item.
  // Replacing node objects when nothing semantic changed drops React Flow's
  // handle bounds, and the arrows disappear until the next resize.
  useEffect(() => {
    setNodes((current) => {
      const selected = new Set(current.filter((node) => node.selected).map((node) => node.id));
      const previous = new Map(current.map((node) => [node.id, node]));
      let unchanged = current.length === graph.nodes.length;
      const next = graph.nodes.map((node, index) => {
        const prev = previous.get(node.id);
        const isSelected = selected.has(node.id);
        if (
          prev &&
          current[index]?.id === node.id &&
          prev.position === node.position &&
          prev.data === node.data &&
          prev.draggable === node.draggable &&
          prev.width === node.width &&
          prev.height === node.height &&
          prev.style === node.style &&
          prev.zIndex === node.zIndex &&
          prev.type === node.type &&
          Boolean(prev.selected) === isSelected
        ) {
          return prev;
        }
        unchanged = false;
        // Keep measurements during presentation saves. Dropping them briefly
        // removes edges and their focused label buttons while cards are measured.
        return {
          ...node,
          measured: prev?.measured,
          selected: isSelected,
        };
      });
      return unchanged ? current : next;
    });
  }, [graph.nodes]);

  useEffect(() => {
    setEdges((current) => {
      const selected = new Set(current.filter((edge) => edge.selected).map((edge) => edge.id));
      return selected.size === 0
        ? graph.edges
        : graph.edges.map((edge) => (selected.has(edge.id) ? { ...edge, selected: true } : edge));
    });
  }, [graph.edges]);

  /**
   * Frame a newly opened view once React Flow has measured its nodes. Returning
   * to a view passes the viewport saved on the way out, and that camera is
   * restored instead. The `fitView` prop alone runs before the panel layout
   * has settled and before the model query resolves.
   */
  const nodesInitialized = useNodesInitialized();
  const store = useStoreApi();
  const frameRef = useRef<HTMLDivElement>(null);
  const fittedViewId = useRef<string | null>(null);
  const initialViewport = useRef(initialLocation?.viewport);

  // The first measure can run before the cards have a size. Handle bounds stay
  // empty, and connectors are not drawn. Measure again once each card has a box.
  useEffect(() => {
    if (nodesInitialized || nodes.length === 0) return;
    const root = frameRef.current;
    if (!root) return;
    let attempts = 0;
    const refresh = () => {
      const updates = new Map<string, { id: string; nodeElement: HTMLDivElement; force: true }>();
      for (const element of root.querySelectorAll<HTMLDivElement>(".react-flow__node")) {
        const id = element.getAttribute("data-id");
        if (!id || element.offsetWidth === 0 || element.offsetHeight === 0) continue;
        updates.set(id, { id, nodeElement: element, force: true });
      }
      if (updates.size > 0) store.getState().updateNodeInternals(updates);
    };
    refresh();
    const observer = new ResizeObserver(() => refresh());
    observer.observe(root);
    const timer = window.setInterval(() => {
      attempts += 1;
      refresh();
      if (attempts >= 10) window.clearInterval(timer);
    }, 100);
    return () => {
      observer.disconnect();
      window.clearInterval(timer);
    };
  }, [nodesInitialized, nodes.length, store]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    let frameId = 0;
    const measure = () => {
      const pane = frame.querySelector<HTMLElement>(".react-flow__renderer");
      if (!pane || pane.checkVisibility?.() === false) return;
      const width = pane.offsetWidth;
      const height = pane.offsetHeight;
      if (width === 0 || height === 0) return;
      const state = store.getState();
      if (state.width === width && state.height === height) return;
      store.setState({ width, height });
    };
    const schedule = () => {
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(measure);
    };
    measure();
    const resizeObserver = new ResizeObserver(schedule);
    resizeObserver.observe(frame);
    const panel = frame.closest("[data-panel]");
    const column = frame.closest(".flex-col");
    const mutationObserver = new MutationObserver(schedule);
    if (panel) mutationObserver.observe(panel, { attributes: true, attributeFilter: ["style"] });
    if (column) mutationObserver.observe(column, { childList: true });
    // The notifier already waits a frame, so the pane size is current.
    window.addEventListener(DIAGRAM_RESIZE_EVENT, measure);
    return () => {
      cancelAnimationFrame(frameId);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      window.removeEventListener(DIAGRAM_RESIZE_EVENT, measure);
    };
  }, [store]);

  const appliedRelationshipFocus = useRef<string | null>(null);
  const onOpenDerivedRef = useRef(onOpenDerivedRelationship);
  onOpenDerivedRef.current = onOpenDerivedRelationship;
  const openDerivedRelationship = useCallback((source: DerivedRelationshipSource) => {
    onOpenDerivedRef.current?.(source);
  }, []);

  useEffect(() => {
    if (!flow.viewportInitialized || (nodes.length > 0 && !nodesInitialized)) return;
    if (fittedViewId.current === view.id) return;
    fittedViewId.current = view.id;
    if (initialViewport.current) void flow.setViewport(initialViewport.current);
    else if (nodes.length > 0) void flow.fitView({ duration: 300, padding: 0.2 });
    if (restoredSelection.current) select(restoredSelection.current);
  }, [nodesInitialized, nodes.length, view.id, flow, select]);

  useEffect(() => {
    if (!focusRelationshipId) return;
    if (!flow.viewportInitialized || (nodes.length > 0 && !nodesInitialized)) return;
    const key = `${view.id}:${focusRelationshipId}`;
    if (appliedRelationshipFocus.current === key) return;
    const edge = edges.find((item) => relationshipIdOf(item) === focusRelationshipId);
    if (!edge) return;
    appliedRelationshipFocus.current = key;
    select({ type: "relationship", id: focusRelationshipId });
    setNodes((current) =>
      current.map((node) => (node.selected ? { ...node, selected: false } : node)),
    );
    setEdges((current) =>
      current.map((item) => {
        const shouldSelect = relationshipIdOf(item) === focusRelationshipId;
        return item.selected === shouldSelect ? item : { ...item, selected: shouldSelect };
      }),
    );
  }, [
    focusRelationshipId,
    nodesInitialized,
    nodes.length,
    view.id,
    select,
    edges,
    flow.viewportInitialized,
  ]);

  /**
   * Selecting an element outside the canvas (model tree, command palette) has
   * to move the camera *and* mark the node as selected — React Flow keeps
   * `selected` inside the elements array, so the store alone cannot show it.
   */
  useEffect(() => {
    if (!focusRequest) return;
    const { elementId } = focusRequest;

    const node = flow.getNode(elementId);
    if (node) void flow.fitView({ nodes: [{ id: node.id }], duration: 350, maxZoom: 1.2 });

    setNodes((current) =>
      current.map((candidate) => {
        const shouldSelect = candidate.id === elementId;
        return candidate.selected === shouldSelect
          ? candidate
          : { ...candidate, selected: shouldSelect };
      }),
    );
    setEdges((current) =>
      current.map((edge) => (edge.selected ? { ...edge, selected: false } : edge)),
    );
  }, [focusRequest, flow]);

  useEffect(() => {
    // A navigation restore in the fit effect above can replace this render's
    // selection. Let that next render synchronize the requested highlights.
    if (selection !== useEditorStore.getState().selection) return;
    const currentSelection = selection;
    const requestedElementIds = new Set(
      currentSelection.type === "element"
        ? [currentSelection.id]
        : currentSelection.type === "elements"
          ? currentSelection.ids
          : [],
    );
    const elementIds = new Set(
      graph.nodes.filter((node) => requestedElementIds.has(node.id)).map((node) => node.id),
    );
    const edgeIds = new Set(
      graph.edges
        .filter(
          (edge) =>
            currentSelection.type === "relationship" &&
            relationshipIdOf(edge) === currentSelection.id,
        )
        .map((edge) => edge.id),
    );
    setNodes((current) =>
      current.map((node) => {
        const shouldSelect = elementIds.has(node.id);
        return !!node.selected === shouldSelect ? node : { ...node, selected: shouldSelect };
      }),
    );
    setEdges((current) =>
      current.map((edge) => {
        const shouldSelect = edgeIds.has(edge.id);
        return !!edge.selected === shouldSelect ? edge : { ...edge, selected: shouldSelect };
      }),
    );
  }, [selection, graph.nodes, graph.edges]);

  /* --------------------------- layout persistence --------------------------- */

  const persistLayout = useCallback(
    (
      entries: { elementId: string; x: number; y: number }[],
      previous: { elementId: string; x: number; y: number }[],
    ) => {
      if (entries.length === 0) return;
      beginSave();
      const request = layoutSaveQueue.current.then(() => api.saveLayout(view.id, { entries }));
      // Keep gestures ordered. A slower earlier response must never overwrite a
      // newer position when somebody drags the same card several times quickly.
      layoutSaveQueue.current = request.then(
        () => undefined,
        () => undefined,
      );
      void request
        .then(() => {
          pushHistory({
            kind: "layout",
            viewId: view.id,
            entries: previous,
            label: t("toast.layoutSaved"),
          });
          invalidateWorkspace(workspaceId);
        })
        .catch(onError)
        .finally(endSave);
    },
    [beginSave, endSave, onError, pushHistory, t, view.id, workspaceId],
  );

  const flushLayout = useCallback(() => {
    const pending = [...pendingLayout.current.entries()];
    pendingLayout.current.clear();
    const entries = pending.map(([elementId, position]) => ({
      elementId,
      x: Math.round(position.x),
      y: Math.round(position.y),
    }));
    if (entries.length === 0) return;

    const previous = entries.map(({ elementId }) => {
      const stored = view.elements.find((entry) => entry.elementId === elementId);
      return { elementId, x: stored?.x ?? 0, y: stored?.y ?? 0 };
    });
    persistLayout(entries, previous);
  }, [persistLayout, view.elements]);

  const flushLayoutRef = useRef(flushLayout);
  flushLayoutRef.current = flushLayout;

  // A view switch unmounts this canvas. Commit a pending keyboard move rather
  // than discarding it together with the debounce timer.
  useEffect(
    () => () => {
      if (layoutTimer.current) clearTimeout(layoutTimer.current);
      flushLayoutRef.current();
    },
    [],
  );

  const scheduleLayoutSave = useCallback(() => {
    if (layoutTimer.current) clearTimeout(layoutTimer.current);
    layoutTimer.current = setTimeout(flushLayout, LAYOUT_DEBOUNCE_MS);
  }, [flushLayout]);

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      const relevant = changes.filter(
        (change) =>
          (!("id" in change) || !isBoundaryId(change.id)) &&
          !(change.type === "position" && boundaryDrag.current),
      );
      setNodes((current) => applyNodeChanges(relevant, current) as FlowNode[]);

      for (const change of relevant) {
        if (
          change.type === "position" &&
          change.position &&
          !change.dragging &&
          !dragOrigins.current.has(change.id)
        ) {
          pendingLayout.current.set(change.id, change.position);
        }
      }
      if (
        relevant.some(
          (change) =>
            change.type === "position" && !change.dragging && !dragOrigins.current.has(change.id),
        )
      ) {
        scheduleLayoutSave();
      }
    },
    [scheduleLayoutSave],
  );

  const onNodeDragStart = useCallback<OnNodeDrag<FlowNode>>(
    (_event, node, draggedNodes) => {
      // Finish a preceding keyboard move before starting a separate gesture.
      if (layoutTimer.current) clearTimeout(layoutTimer.current);
      flushLayout();
      dragOrigins.current.clear();
      boundaryDrag.current = startBoundaryDrag(node, flow.getNodes() as FlowNode[]);
      if (boundaryDrag.current) {
        for (const [id, position] of boundaryDrag.current.members) {
          dragOrigins.current.set(id, position);
        }
        return;
      }
      for (const dragged of draggedNodes.length > 0 ? draggedNodes : [node]) {
        if (isBoundaryId(dragged.id)) continue;
        dragOrigins.current.set(dragged.id, {
          x: dragged.position.x,
          y: dragged.position.y,
        });
      }
    },
    [flushLayout, flow],
  );

  const onNodeDrag = useCallback<OnNodeDrag<FlowNode>>((_event, node) => {
    const drag = boundaryDrag.current;
    if (!drag || drag.id !== node.id) return;
    const positions = boundaryDragPositions(drag, node.position);
    setNodes((current) =>
      current.map((member) => {
        const position = positions.get(member.id);
        return position ? { ...member, position } : member;
      }),
    );
  }, []);

  const onNodeDragStop = useCallback<OnNodeDrag<FlowNode>>(
    (_event, node, draggedNodes) => {
      const drag = boundaryDrag.current;
      const positions = drag
        ? boundaryDragPositions(drag, node.position)
        : new Map(
            (draggedNodes.length > 0 ? draggedNodes : [node])
              .filter((dragged) => !isBoundaryId(dragged.id))
              .map((dragged) => [dragged.id, dragged.position]),
          );
      if (drag) {
        setNodes((current) =>
          current.map((member) => {
            const position = positions.get(member.id);
            return position ? { ...member, position } : member;
          }),
        );
      }
      const changes = [...positions].flatMap(([elementId, position]) => {
        const before = dragOrigins.current.get(elementId);
        const after = {
          x: Math.round(position.x),
          y: Math.round(position.y),
        };
        if (!before || (Math.round(before.x) === after.x && Math.round(before.y) === after.y)) {
          return [];
        }
        return [{ elementId, before, after }];
      });
      boundaryDrag.current = null;
      dragOrigins.current.clear();
      persistLayout(
        changes.map(({ elementId, after }) => ({ elementId, ...after })),
        changes.map(({ elementId, before }) => ({ elementId, ...before })),
      );
    },
    [persistLayout],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) =>
      setEdges((current) => applyEdgeChanges(changes, current) as FlowEdge[]),
    [],
  );

  /* ------------------------------- interactions ----------------------------- */

  const createRelationship = useCallback(
    (sourceElementId: string, targetElementId: string, connection?: Connection) => {
      if (sourceElementId === targetElementId) return;
      const source = elementsById.get(sourceElementId)?.name ?? sourceElementId;
      const target = elementsById.get(targetElementId)?.name ?? targetElementId;
      applyOperations.mutate(
        {
          label: `Connected ${source} → ${target}`,
          operations: [
            {
              op: "createRelationship",
              ref: "relationship",
              data: { sourceElementId, targetElementId, interactionStyle: "sync" },
            },
            ...(connection
              ? [
                  {
                    op: "setViewRelationships" as const,
                    viewId: view.id,
                    relationships: [
                      {
                        relationshipId: "@relationship",
                        ...attachmentFromHandles(connection.sourceHandle, connection.targetHandle),
                      },
                    ],
                  },
                ]
              : []),
          ],
        },
        {
          onSuccess: (result) => {
            const created = result.appliedOperations.find(
              (operation) => operation.ref === "relationship",
            );
            if (created?.id) select({ type: "relationship", id: created.id });
          },
        },
      );
    },
    [applyOperations, elementsById, select, view.id],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target || reconnectingEdge.current) return;
      createRelationship(connection.source, connection.target, connection);
    },
    [createRelationship],
  );

  const onSelectionChange = useCallback(
    ({ nodes: selectedNodes, edges: selectedEdges }: OnSelectionChangeParams) => {
      if (fittedViewId.current !== view.id) return;
      const elementIds = selectedNodes
        .filter((node) => node.type === "element")
        .map((node) => node.id)
        .sort();
      const relationshipIds = selectedEdges.map(relationshipIdOf);
      const key = JSON.stringify([elementIds, [...relationshipIds].sort()]);
      // Selecting a derived frame changes React Flow's selected-node list
      // before the old card highlights are cleared. Ignore that frame-only
      // notification so it cannot replace the requested boundary inspector.
      if (key === canvasSelectionKey.current) return;
      canvasSelectionKey.current = key;
      const next = selectionFromCanvas(
        elementIds,
        relationshipIds,
        useEditorStore.getState().selection,
      );
      if (next.type === "none") clearSelection();
      else select(next);
    },
    [clearSelection, select, view.id],
  );

  const onNodeClick = useCallback<NodeMouseHandler>(
    (_event, node) => {
      if (node.type === "boundary") {
        if (node.data?.boundaryId) {
          select({ type: "boundary", id: String(node.data.boundaryId) });
        } else if (node.data?.elementId) {
          select({ type: "element", id: String(node.data.elementId) });
        }
        return;
      }
      if (!connectFrom) return;
      ignoreDetailsUntil.current = Date.now() + 600;
      createRelationship(connectFrom, node.id);
      setConnectFrom(null);
    },
    [connectFrom, createRelationship, select, setConnectFrom],
  );

  const removeFromView = useCallback(
    (elementIds: string[]) =>
      applyOperations.mutate({
        label: t("contextMenu.removeFromView"),
        operations: [{ op: "setViewElements", viewId: view.id, elementIds, mode: "remove" }],
      }),
    [applyOperations, t, view.id],
  );

  const hideInView = useCallback(
    (elementIds: string[]) =>
      applyOperations.mutate({
        label: t("contextMenu.hideFromView"),
        operations: [
          {
            op: "setLayout",
            viewId: view.id,
            entries: elementIds.map((elementId) => ({ elementId, hidden: true })),
          },
        ],
      }),
    [applyOperations, t, view.id],
  );

  const deleteRelationships = useCallback(
    (relationshipIds: readonly string[]) => {
      const ids = [...new Set(relationshipIds.filter((id) => !id.startsWith("implied:")))];
      if (ids.length === 0) return;
      applyOperations.mutate({
        label: t("contextMenu.deleteRelationship"),
        operations: ids.map((relationshipId) => ({
          op: "deleteRelationship" as const,
          relationshipId,
        })),
      });
    },
    [applyOperations, t],
  );

  const deleteSelection = useCallback(
    ({ nodes: deletedNodes, edges: deletedEdges }: { nodes: FlowNode[]; edges: FlowEdge[] }) => {
      const elementIds = deletedNodes
        .filter((node) => node.type === "element")
        .map((node) => node.id);
      // React Flow also reports edges connected to a deleted node. Only remove
      // a semantic relationship when the edge itself was explicitly selected.
      const relationshipIds = [
        ...new Set(
          deletedEdges
            .filter((edge) => edge.selected)
            .map(relationshipIdOf)
            .filter((id) => !id.startsWith("implied:")),
        ),
      ];
      if (elementIds.length === 0 && relationshipIds.length === 0) return;

      applyOperations.mutate({
        label: t("canvas.deletedSelection"),
        operations: [
          ...(elementIds.length > 0
            ? [
                {
                  op: "setViewElements" as const,
                  viewId: view.id,
                  elementIds,
                  mode: "remove" as const,
                },
              ]
            : []),
          ...relationshipIds.map((relationshipId) => ({
            op: "deleteRelationship" as const,
            relationshipId,
          })),
        ],
      });
      clearSelection();
    },
    [applyOperations, clearSelection, t, view.id],
  );

  const deleteFromModel = useCallback(
    (elementIds: string[]) => {
      const roots = modelDeletionRoots(elementIds, elementsById);
      if (roots.length === 0) return;
      applyOperations.mutate({
        label: t("contextMenu.deleteFromModel"),
        operations: roots.map((elementId) => ({ op: "deleteElement", elementId, cascade: true })),
      });
    },
    [applyOperations, elementsById, t],
  );

  const duplicateElement = useCallback(
    (elementId: string) => {
      const element = elementsById.get(elementId);
      if (!element) return;
      const placement = view.elements.find((entry) => entry.elementId === elementId);
      applyOperations.mutate({
        label: `Duplicated ${element.name}`,
        operations: [
          {
            op: "createElement",
            ref: "copy",
            data: {
              kind: element.kind,
              role: element.role,
              parentId: element.parentId,
              name: `${element.name} (copy)`,
              description: element.description,
              technology: element.technology,
              external: element.external,
              tags: element.tags,
              properties: element.properties,
            },
          },
          { op: "setViewElements", viewId: view.id, elementIds: ["@copy"], mode: "add" },
          {
            op: "setLayout",
            viewId: view.id,
            entries: [
              { elementId: "@copy", x: (placement?.x ?? 0) + 40, y: (placement?.y ?? 0) + 40 },
            ],
          },
        ],
      });
    },
    [applyOperations, elementsById, view.elements, view.id],
  );

  const copyElementsToClipboard = useCallback(
    (elementIds: readonly string[], mode: DiagramCopyMode = "with-connections") => {
      const nextClipboard = createDiagramClipboard(
        workspaceId,
        view,
        elements,
        relationships,
        elementIds,
        mode,
      );
      if (!nextClipboard) return false;
      setClipboard(nextClipboard);
      toast.success(t("canvas.copiedElements", { count: elementIds.length }));
      return true;
    },
    [elements, relationships, setClipboard, t, view, workspaceId],
  );

  const onNodeContextMenu = useCallback<NodeMouseHandler>(
    (event, node) => {
      event.preventDefault();
      // Right-click and right-button panning must never activate a boundary.
      // Boundaries remain selectable with an intentional left click.
      if (node.type === "boundary") {
        const elementId = node.data.elementId;
        const element = elementId ? elementsById.get(String(elementId)) : undefined;
        setMenu(
          element && canOpenDetails(element.id) && !connectFrom
            ? {
                x: event.clientX,
                y: event.clientY,
                items: [
                  { label: t("navigation.openDetails"), onSelect: () => onOpenDetails(element.id) },
                ],
              }
            : null,
        );
        return;
      }
      const elementId = node.id;
      const element = elementsById.get(elementId);
      const selectedElementIds = nodes
        .filter((candidate) => candidate.type === "element" && candidate.selected)
        .map((candidate) => candidate.id);
      const contextElementIds =
        node.selected && selectedElementIds.length > 1 ? selectedElementIds : [elementId];
      const multiple = contextElementIds.length > 1;
      if (!node.selected) {
        setNodes((current) =>
          current.map((candidate) => ({ ...candidate, selected: candidate.id === elementId })),
        );
        setEdges((current) =>
          current.map((edge) => (edge.selected ? { ...edge, selected: false } : edge)),
        );
        select({ type: "element", id: elementId });
      }
      setMenu({
        x: event.clientX,
        y: event.clientY,
        items: [
          ...(element && canOpenDetails(element.id) && !connectFrom
            ? [{ label: t("navigation.openDetails"), onSelect: () => onOpenDetails(elementId) }]
            : []),
          {
            label: t("contextMenu.edit"),
            onSelect: () => select({ type: "element", id: elementId }),
          },
          {
            label: t("chat.askAbout"),
            onSelect: () =>
              askAgent({
                type: "element",
                workspaceId,
                targetId: elementId,
                label: elementsById.get(elementId)?.name,
                viewId: view.id,
              }),
          },
          {
            label: t("contextMenu.copyWithConnections"),
            onSelect: () => copyElementsToClipboard(contextElementIds),
          },
          {
            label: t("contextMenu.copyElementsOnly"),
            onSelect: () => copyElementsToClipboard(contextElementIds, "elements-only"),
          },
          {
            label: t("reference.copy"),
            separatorBefore: true,
            onSelect: () =>
              void copyReference({
                type: "element",
                workspaceId,
                targetId: elementId,
                label: elementsById.get(elementId)?.name,
                viewId: view.id,
              }),
          },
          { label: t("contextMenu.duplicate"), onSelect: () => duplicateElement(elementId) },
          { label: t("contextMenu.connect"), onSelect: () => setConnectFrom(elementId) },
          {
            label: t(multiple ? "contextMenu.hideSelectionFromView" : "contextMenu.hideFromView"),
            onSelect: () => hideInView(contextElementIds),
            separatorBefore: true,
          },
          {
            label: t(
              multiple ? "contextMenu.removeSelectionFromView" : "contextMenu.removeFromView",
            ),
            onSelect: () => removeFromView(contextElementIds),
          },
          {
            label: t(
              multiple ? "contextMenu.deleteSelectionFromModel" : "contextMenu.deleteFromModel",
            ),
            onSelect: () => deleteFromModel(contextElementIds),
            destructive: true,
            separatorBefore: true,
          },
        ],
      });
    },
    [
      askAgent,
      connectFrom,
      canOpenDetails,
      onOpenDetails,
      copyReference,
      copyElementsToClipboard,
      deleteFromModel,
      duplicateElement,
      elementsById,
      hideInView,
      nodes,
      removeFromView,
      select,
      setConnectFrom,
      t,
      view.id,
      workspaceId,
    ],
  );

  const onEdgeContextMenu = useCallback(
    (event: React.MouseEvent, edge: FlowEdge) => {
      event.preventDefault();
      const relationshipId = relationshipIdOf(edge);
      const relationship = relationships.find((item) => item.id === relationshipId);
      select({ type: "relationship", id: relationshipId });
      setMenu({
        x: event.clientX,
        y: event.clientY,
        items: [
          {
            label: t("chat.askAbout"),
            onSelect: () =>
              askAgent({
                type: "relationship",
                workspaceId,
                targetId: relationshipId,
                label: relationship?.description ?? undefined,
                viewId: view.id,
              }),
          },
          {
            label: t("reference.copy"),
            onSelect: () =>
              void copyReference({
                type: "relationship",
                workspaceId,
                targetId: relationshipId,
                label: relationship
                  ? `${elementsById.get(relationship.sourceElementId)?.name ?? relationship.sourceElementId} → ${elementsById.get(relationship.targetElementId)?.name ?? relationship.targetElementId}`
                  : relationshipId,
                viewId: view.id,
              }),
          },
          {
            label: t("contextMenu.deleteRelationship"),
            destructive: true,
            separatorBefore: true,
            onSelect: () => deleteRelationships([relationshipId]),
          },
        ],
      });
    },
    [
      askAgent,
      copyReference,
      deleteRelationships,
      elementsById,
      relationships,
      select,
      t,
      view.id,
      workspaceId,
    ],
  );

  /* ------------------------------ drag and drop ----------------------------- */

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      const elementId = event.dataTransfer.getData(DRAG_MIME);
      if (!elementId) return;
      const targetNode = (event.target as Element | null)?.closest<HTMLElement>(
        ".react-flow__node-boundary",
      );
      const candidateBoundaryId = targetNode?.dataset.id?.startsWith("boundary:")
        ? boundaryElementId(targetNode.dataset.id)
        : null;
      const targetBoundaryId = boundaries.some((boundary) => boundary.id === candidateBoundaryId)
        ? candidateBoundaryId
        : null;
      const alreadyVisible = view.elements.some(
        (entry) => entry.elementId === elementId && !entry.hidden,
      );
      if (alreadyVisible && !targetBoundaryId) {
        toast.message(t("explorer.inView"));
        return;
      }
      const position = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      applyOperations.mutate({
        label: targetBoundaryId ? t("boundaries.membershipChanged") : t("explorer.addToView"),
        operations: [
          { op: "setViewElements", viewId: view.id, elementIds: [elementId], mode: "add" },
          ...(!alreadyVisible
            ? [
                {
                  op: "setLayout" as const,
                  viewId: view.id,
                  entries: [
                    {
                      elementId,
                      x: Math.round(position.x - NODE_WIDTH / 2),
                      y: Math.round(position.y - NODE_HEIGHT / 2),
                      hidden: false,
                    },
                  ],
                },
              ]
            : []),
          ...(targetBoundaryId
            ? [
                {
                  op: "setBoundaryMembers" as const,
                  boundaryId: targetBoundaryId,
                  elementIds: [elementId],
                  mode: "add" as const,
                },
              ]
            : []),
        ],
      });
    },
    [applyOperations, boundaries, flow, t, view.elements, view.id],
  );

  /* ------------------------------- shortcuts ------------------------------- */

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable === true;
      if (typing || !hasPrimaryModifier(event)) return;

      if (matchesLayoutKey(event, "a")) {
        event.preventDefault();
        suppressPageTextSelection();
        const ids = nodes.filter((node) => node.type === "element").map((node) => node.id);
        setNodes((current) =>
          current.map((node) => ({ ...node, selected: node.type === "element" })),
        );
        setEdges((current) =>
          current.map((edge) => (edge.selected ? { ...edge, selected: false } : edge)),
        );
        if (ids.length === 1) select({ type: "element", id: ids[0] as string });
        else if (ids.length > 1) select({ type: "elements", ids: ids.sort() });
        else clearSelection();
        return;
      }

      if (matchesLayoutKey(event, "c")) {
        const ids = nodes
          .filter((node) => node.type === "element" && node.selected)
          .map((node) => node.id);
        if (!copyElementsToClipboard(ids)) return;
        event.preventDefault();
        return;
      }

      if (matchesLayoutKey(event, "v") && clipboard && !applyOperations.isPending) {
        event.preventDefault();
        applyOperations.mutate({
          label: t("canvas.pastedElements", { count: clipboard.elements.length }),
          operations: buildPasteOperations(clipboard, workspaceId, view.id),
        });
        setClipboard({ ...clipboard, pasteCount: clipboard.pasteCount + 1 });
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    applyOperations,
    clearSelection,
    clipboard,
    copyElementsToClipboard,
    nodes,
    select,
    setClipboard,
    t,
    view,
    workspaceId,
  ]);

  /* --------------------------------- render --------------------------------- */

  const allNodes = useMemo(() => {
    const sources = nodes
      .filter((node) => node.type === "element")
      .map((node) => ({
        id: node.id,
        x: node.position.x,
        y: node.position.y,
        width: node.measured?.width ?? node.width ?? NODE_WIDTH,
        height: node.measured?.height ?? node.height ?? NODE_HEIGHT,
      }));
    const computedBoundaries = computeCanvasBoundaries(
      sources,
      elementsById,
      boundaries,
      view.settings.boundaryLayer,
      view.settings.showBoundaries,
    );
    // A parent shown as a boundary has no entry in `nodes`, so mirror the
    // selection onto it here.
    const legacyBoundaries = computedBoundaries.parentBoundaries.map((boundary) => ({
      ...boundary,
      selected:
        (selection.type === "element" && selection.id === boundaryElementId(boundary.id)) ||
        (selection.type === "elements" && selection.ids.includes(boundaryElementId(boundary.id))),
    }));
    const semanticBoundaries = computedBoundaries.semanticBoundaries.map((boundary) => ({
      ...boundary,
      selected: selection.type === "boundary" && selection.id === boundary.data.boundaryId,
    }));
    return [...legacyBoundaries, ...semanticBoundaries, ...nodes];
  }, [
    nodes,
    elementsById,
    boundaries,
    view.settings.showBoundaries,
    view.settings.boundaryLayer,
    selection,
  ]);

  // Everything but the highlighted arrows and their ends steps back.
  const shownNodes = useMemo(() => {
    if (!tourHighlight?.dim) return allNodes;
    const ends = new Set(
      edges
        .filter((edge) => edge.data?.relationshipIds.some((id) => tourHighlight.ids.has(id)))
        .flatMap((edge) => [edge.source, edge.target]),
    );
    return allNodes.map((node) =>
      ends.has(node.id) || node.selected ? node : { ...node, className: "tour-dimmed" },
    );
  }, [allNodes, edges, tourHighlight]);

  return (
    <div
      ref={frameRef}
      data-diagram-canvas
      className="relative h-full w-full"
      onDrop={onDrop}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
    >
      <TourHighlightContext.Provider value={tourHighlight}>
        <OpenDerivedRelationshipContext.Provider value={openDerivedRelationship}>
          <ReactFlow
            nodes={shownNodes}
            nodesConnectable={!editingTour}
            onEdgeClick={(_event, edge) => {
              if (tourHighlight?.mode !== "compose") return;
              toggleArrow((edge.data as RelationshipEdgeData).relationshipIds);
            }}
            edges={layeredEdges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onNodeDragStart={onNodeDragStart}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={onNodeDragStop}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            connectionMode={ConnectionMode.Loose}
            onReconnectStart={(_event, edge) => {
              reconnectingEdge.current = edge as FlowEdge;
            }}
            onReconnectEnd={() => {
              reconnectingEdge.current = null;
            }}
            isValidConnection={(connection) => {
              const edge = reconnectingEdge.current;
              return edge
                ? connection.source === edge.source && connection.target === edge.target
                : connection.source !== connection.target;
            }}
            onReconnect={(edge, connection) => {
              if (connection.source !== edge.source || connection.target !== edge.target) return;
              applyOperations.mutate({
                label: t("relationshipPresentation.updated"),
                operations: [
                  {
                    op: "setViewRelationships",
                    viewId: view.id,
                    relationships: [
                      {
                        relationshipId: relationshipIdOf(edge),
                        ...attachmentFromHandles(connection.sourceHandle, connection.targetHandle),
                      },
                    ],
                  },
                ],
              });
            }}
            reconnectRadius={14}
            onSelectionChange={onSelectionChange}
            onNodeClick={onNodeClick}
            onNodeDoubleClick={(event, node) => {
              if (
                connectFrom ||
                Date.now() < ignoreDetailsUntil.current ||
                event.ctrlKey ||
                event.metaKey ||
                event.altKey ||
                event.shiftKey ||
                (event.target as HTMLElement).closest(
                  "button, input, textarea, a, .react-flow__handle",
                )
              )
                return;
              const elementId = node.type === "boundary" ? node.data.elementId : node.id;
              if (elementId) onOpenDetails(String(elementId));
            }}
            zoomOnDoubleClick={false}
            // Two-finger trackpad and mouse-wheel movement pans on both axes, in
            // step with the gesture. Pinch, and the primary modifier plus scroll,
            // still change the scale.
            zoomOnScroll={false}
            zoomOnPinch
            panOnScroll
            panOnScrollMode={PanOnScrollMode.Free}
            panOnScrollSpeed={1}
            onNodeContextMenu={onNodeContextMenu}
            onEdgeContextMenu={(event, edge) => {
              if (editingTour) event.preventDefault();
              else onEdgeContextMenu(event, edge);
            }}
            onEdgeDoubleClick={(event, edge) => {
              const source = (edge.data as RelationshipEdgeData | undefined)?.derivedFrom;
              if (!source || editingTour) return;
              if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
              event.preventDefault();
              event.stopPropagation();
              openDerivedRelationship(source);
            }}
            onPaneClick={(event) => {
              setMenu(null);
              clearSelection();
              setNodes((current) =>
                current.map((node) => (node.selected ? { ...node, selected: false } : node)),
              );
              setEdges((current) =>
                current.map((edge) => (edge.selected ? { ...edge, selected: false } : edge)),
              );
              if (
                event.detail === 2 &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey &&
                !event.shiftKey
              )
                onUp();
            }}
            onBeforeDelete={() => Promise.resolve(allowDelete?.() ?? true)}
            onDelete={deleteSelection}
            selectionMode={SelectionMode.Partial}
            panOnDrag
            selectionKeyCode={SELECTION_KEYS}
            multiSelectionKeyCode={SELECTION_KEYS}
            // A selected boundary covers a large area. Keep the explicit graph
            // layering (boundaries < edges < elements) so cards remain clickable.
            elevateNodesOnSelect={false}
            snapToGrid={view.settings.snapToGrid}
            snapGrid={[16, 16]}
            minZoom={0.15}
            maxZoom={2.5}
            defaultViewport={initialViewport.current}
            fitView={!initialViewport.current}
            fitViewOptions={{ padding: 0.2 }}
            proOptions={{ hideAttribution: false }}
            deleteKeyCode={editingTour ? null : ["Delete", "Backspace"]}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={18}
              size={1}
              color="var(--canvas-dot)"
            />
            <Controls showInteractive={false} position="bottom-left" />
            <MiniMap
              pannable
              zoomable
              position="bottom-right"
              nodeStrokeWidth={2}
              style={{ width: MINIMAP_WIDTH, height: MINIMAP_HEIGHT }}
              maskColor="color-mix(in oklch, var(--foreground) 16%, transparent)"
              maskStrokeColor="var(--foreground)"
              maskStrokeWidth={1}
            />
          </ReactFlow>
        </OpenDerivedRelationshipContext.Provider>
      </TourHighlightContext.Provider>

      {selection.type === "elements" && selection.ids.length > 1 && (
        <div className="absolute left-1/2 top-14 flex w-max max-w-[calc(100%_-_1.5rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-md border border-border bg-card/95 p-2 shadow-lg backdrop-blur-sm">
          <Badge>{t("canvas.selectionCount", { count: selection.ids.length })}</Badge>
          <Button
            variant="outline"
            size="sm"
            className="h-auto min-h-7 max-w-full whitespace-normal text-center"
            disabled={applyOperations.isPending}
            onClick={() => removeFromView(selection.ids)}
          >
            {t("contextMenu.removeSelectionFromView")}
          </Button>
        </div>
      )}

      {graph.nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 text-center">
          <p className="text-sm font-medium">{t("canvas.empty")}</p>
          <p className="max-w-xs text-xs text-muted-foreground">{t("canvas.emptyHint")}</p>
        </div>
      )}

      {graph.hiddenCount > 0 && (
        <div className="pointer-events-none absolute right-3 top-3 rounded border border-border bg-background/80 px-2 py-1 text-[11px] text-muted-foreground">
          {t("canvas.hiddenElements", { count: graph.hiddenCount })}
        </div>
      )}

      {graph.nodes.length > 0 && (
        <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2 rounded-md border border-border bg-card/90 px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider shadow-sm backdrop-blur-sm">
          <span className="text-muted-foreground">{t("canvas.legend")}</span>
          <span className="flex items-center gap-1 text-ownership-internal">
            <span className="h-2 w-2 rounded-sm bg-ownership-internal" />
            {t("inspector.internal")}
          </span>
          <span className="flex items-center gap-1 text-ownership-external">
            <span className="h-2 w-2 rounded-sm border border-dashed border-ownership-external bg-ownership-external/15" />
            {t("inspector.external")}
          </span>
        </div>
      )}

      {connectFrom && (
        <div className="pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 rounded border border-primary/40 bg-primary/10 px-2.5 py-1 text-[11px] text-primary">
          {t("contextMenu.connect")}: {elementsById.get(connectFrom)?.name}
        </div>
      )}

      {menu && <NodeContextMenu {...menu} onClose={() => setMenu(null)} />}
      <RelationshipLegend edges={edges} raised={touring} />
      {tour && <TourBar viewId={view.id} tour={tour} step={tourStep} />}
    </div>
  );
}
