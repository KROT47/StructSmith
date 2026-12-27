import type {
  ArchitectureOperationInput,
  ResetViewPresentationScope,
} from "@structsmith/contracts";
import {
  ancestorViews,
  type DerivedRelationshipSource,
  detailViewKind,
  detailViewsFor,
} from "@structsmith/domain";
import { ReactFlowProvider, useReactFlow } from "@xyflow/react";
import {
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import { toast } from "sonner";
import { Canvas, notifyDiagramResize } from "@/features/canvas/Canvas";
import { useChatStore } from "@/features/chat/store";
import { CommandPalette } from "@/features/command/CommandPalette";
import { ElementPalette } from "@/features/command/ElementPalette";
import { KeyboardShortcutsDialog } from "@/features/command/KeyboardShortcutsDialog";
import { Explorer } from "@/features/explorer/Explorer";
import { Inspector } from "@/features/inspector/Inspector";
import {
  createDiagramDeleteGuard,
  shouldGoBackOnDeleteKey,
  shouldGoForwardOnDeleteKey,
} from "@/features/navigation/backShortcut";
import { DetailNavigationContext } from "@/features/navigation/DetailNavigation";
import { DetailViewDialog } from "@/features/navigation/DetailViewDialog";
import {
  emptyNavigation,
  hasNextView,
  hasPreviousView,
  leaveForView,
  returnToNextView,
  returnToPreviousView,
  type ViewNavigation,
} from "@/features/navigation/history";
import { ViewNavigationBar } from "@/features/navigation/ViewNavigationBar";
import { BottomPanel } from "@/features/panels/BottomPanel";
import { StatusBar } from "@/features/panels/StatusBar";
import { TopBar } from "@/features/topbar/TopBar";
import {
  useApplyOperations,
  useModel,
  useRecords,
  useSettings,
  useValidation,
  useView,
  useViews,
  useWorkspace,
  useWorkspaces,
} from "@/hooks/useApi";
import { useHistory } from "@/hooks/useHistory";
import { useWorkspaceEvents } from "@/hooks/useWorkspaceEvents";
import { parseReferenceSearchValue } from "@/lib/agentReference";
import { matchesLayoutKey } from "@/lib/keyboardLayout";
import { hasPrimaryModifier } from "@/lib/platform";
import { useEditorStore } from "@/store/editor";
import { useHistoryStore } from "@/store/history";

interface StudioPageProps {
  workspaceId: string;
  viewId: string | null;
  reference?: string;
  onNavigate: (workspaceId: string, viewId: string | null) => void;
  onOpenMcp: () => void;
  onGoHome: () => void;
}

function useCollapsiblePanel(defaultSize: string) {
  const panelRef = usePanelRef();
  const expandedSize = useRef(defaultSize);
  const [collapsed, setCollapsed] = useState(false);
  const syncCollapsed = (): void => {
    const panel = panelRef.current;
    if (!panel) return;
    const next = panel.isCollapsed();
    if (!next) {
      const { asPercentage } = panel.getSize();
      if (asPercentage > 0) expandedSize.current = `${asPercentage}%`;
    }
    setCollapsed((current) => (current === next ? current : next));
    // The canvas grows and shrinks with these panels. Tell the minimap after
    // layout, including a drag that does not change the collapsed flag.
    notifyDiagramResize();
  };
  const applyCollapsed = (next: boolean): void => {
    const panel = panelRef.current;
    if (!panel || panel.isCollapsed() === next) return;
    if (next) {
      const { asPercentage } = panel.getSize();
      if (asPercentage > 0) expandedSize.current = `${asPercentage}%`;
      panel.collapse();
    } else {
      panel.resize(expandedSize.current);
    }
    syncCollapsed();
  };
  const toggle = (): void => {
    const panel = panelRef.current;
    if (!panel) return;
    applyCollapsed(!panel.isCollapsed());
  };
  return { panelRef, collapsed, syncCollapsed, toggle, applyCollapsed };
}

type FlowApi = ReturnType<typeof useReactFlow>;

function DiagramHost({
  flowRef,
  children,
}: {
  flowRef: RefObject<FlowApi | null>;
  children: ReactNode;
}) {
  const flow = useReactFlow();
  useLayoutEffect(() => {
    flowRef.current = flow;
    return () => {
      flowRef.current = null;
    };
  }, [flow, flowRef]);
  return children;
}

export function StudioPage(props: StudioPageProps) {
  return <WorkspaceStudio key={props.workspaceId} {...props} />;
}

function WorkspaceStudio(props: StudioPageProps) {
  const [navigation, setNavigation] = useState(emptyNavigation);
  const resetHistory = useHistoryStore((state) => state.reset);
  const clearSelection = useEditorStore((state) => state.clearSelection);
  const setNewViewOpen = useEditorStore((state) => state.setNewViewOpen);
  useEffect(() => {
    resetHistory();
    clearSelection();
    setNewViewOpen(false);
  }, [resetHistory, clearSelection, setNewViewOpen]);
  return <StudioContent {...props} navigation={navigation} setNavigation={setNavigation} />;
}

function StudioContent({
  workspaceId,
  viewId,
  reference,
  onNavigate,
  onOpenMcp,
  onGoHome,
  navigation,
  setNavigation,
}: StudioPageProps & {
  navigation: ViewNavigation;
  setNavigation: Dispatch<SetStateAction<ViewNavigation>>;
}) {
  const { t } = useTranslation();
  const flowRef = useRef<FlowApi | null>(null);
  // The Delete/Backspace press that steps back or forward is still down when the other
  // view restores its selection. Hold diagram deletion until that key is released.
  const diagramDeleteGuard = useRef(createDiagramDeleteGuard());

  const settings = useSettings();
  const workspaces = useWorkspaces();
  const workspace = useWorkspace(workspaceId);
  const setChatProject = useChatStore((state) => state.setProject);
  useEffect(() => {
    if (workspace.data) setChatProject({ id: workspace.data.id, name: workspace.data.name });
    return () => setChatProject(null);
  }, [workspace.data, setChatProject]);
  const model = useModel(workspaceId);
  const views = useViews(workspaceId);
  const records = useRecords(workspaceId);
  const validation = useValidation(workspaceId);

  const activeViewId = viewId ?? views.data?.[0]?.id ?? null;
  const view = useView(activeViewId);
  const applyOperations = useApplyOperations(workspaceId);
  const history = useHistory(workspaceId);
  const explorerPanel = useCollapsiblePanel("19%");
  const inspectorPanel = useCollapsiblePanel("22%");

  const clearSelection = useEditorStore((state) => state.clearSelection);
  const selection = useEditorStore((state) => state.selection);
  const select = useEditorStore((state) => state.select);
  const requestFocus = useEditorStore((state) => state.requestFocus);
  const setExplorerTab = useEditorStore((state) => state.setExplorerTab);
  const setCommandOpen = useEditorStore((state) => state.setCommandOpen);
  const setShortcutsOpen = useEditorStore((state) => state.setShortcutsOpen);
  const handledReference = useRef<string | null>(null);
  const [detailElementId, setDetailElementId] = useState<string | null>(null);
  const [restoreViewport, setRestoreViewport] = useState(false);
  const [pendingRelationshipFocus, setPendingRelationshipFocus] =
    useState<DerivedRelationshipSource | null>(null);
  const connectFrom = useEditorStore((state) => state.connectFrom);

  useWorkspaceEvents(workspaceId);

  useEffect(() => {
    if (!viewId && activeViewId) onNavigate(workspaceId, activeViewId);
  }, [viewId, activeViewId, workspaceId, onNavigate]);

  useEffect(() => {
    setPendingRelationshipFocus((current) =>
      current && current.viewId !== activeViewId ? null : current,
    );
  }, [activeViewId]);

  useEffect(() => {
    if (!reference || handledReference.current === reference) return;
    const parsed = parseReferenceSearchValue(reference);
    if (!parsed) return;

    handledReference.current = reference;
    if (parsed.type === "workspace") return;
    select({ type: parsed.type, id: parsed.targetId });
    if (parsed.type === "element" || parsed.type === "boundary") {
      setExplorerTab("model");
      if (parsed.type === "element") requestFocus(parsed.targetId);
    } else if (parsed.type === "view") {
      setExplorerTab("views");
    } else if (parsed.type === "record") {
      setExplorerTab("presales");
    }
  }, [reference, requestFocus, select, setExplorerTab]);

  const elements = useMemo(() => model.data?.elements ?? [], [model.data]);
  const boundaries = useMemo(() => view.data?.boundaries ?? [], [view.data]);
  const relationships = useMemo(() => model.data?.relationships ?? [], [model.data]);
  const recordList = useMemo(() => records.data ?? [], [records.data]);
  const viewList = useMemo(() => views.data ?? [], [views.data]);
  const activeView = view.data ?? viewList.find((item) => item.id === activeViewId) ?? null;
  const ancestors = useMemo(
    () => (activeView ? ancestorViews(activeView, viewList, elements, navigation.enteredFrom) : []),
    [activeView, viewList, elements, navigation.enteredFrom],
  );
  const availableViewIds = useMemo(() => new Set(viewList.map((view) => view.id)), [viewList]);
  const canGoBack = hasPreviousView(navigation, activeViewId, availableViewIds);

  const canGoForward = hasNextView(navigation, activeViewId, availableViewIds);

  const currentLocation = () => {
    const viewport = flowRef.current?.getViewport();
    return activeViewId && viewport
      ? {
          viewId: activeViewId,
          viewport,
          selection: useEditorStore.getState().selection,
        }
      : null;
  };
  /** Every move between views goes through here: the camera of a view seen before comes back. */
  const showView = (targetId: string, state: ViewNavigation): void => {
    setNavigation(state);
    setRestoreViewport(Boolean(state.saved[targetId]));
    clearSelection();
    setDetailElementId(null);
    onNavigate(workspaceId, targetId);
  };
  const openView = (nextViewId: string, descend: boolean): void => {
    if (nextViewId === activeViewId) return;
    showView(
      nextViewId,
      leaveForView(navigation, activeViewId, currentLocation(), nextViewId, descend),
    );
  };
  const selectView = (nextViewId: string): void => openView(nextViewId, false);
  const descendTo = (nextViewId: string): void => openView(nextViewId, true);
  const openDerivedRelationship = (source: DerivedRelationshipSource): void => {
    setPendingRelationshipFocus(source);
    descendTo(source.viewId);
  };
  const deleteActiveView = (): void => {
    if (!activeViewId) return;
    const index = viewList.findIndex((item) => item.id === activeViewId);
    const next = viewList[index + 1] ?? viewList[index - 1] ?? null;
    applyOperations.mutate(
      {
        label: t("views.deleteTitle"),
        operations: [{ op: "deleteView", viewId: activeViewId }],
      },
      {
        onSuccess: () => {
          setNavigation(emptyNavigation());
          setRestoreViewport(false);
          clearSelection();
          setDetailElementId(null);
          onNavigate(workspaceId, next?.id ?? null);
        },
      },
    );
  };
  const goUp = (targetId: string): void => {
    if (!ancestors.some((view) => view.id === targetId)) return;
    showView(targetId, leaveForView(navigation, activeViewId, currentLocation(), targetId, false));
  };
  const up = (): void => {
    const parent = ancestors.at(-1);
    if (parent) goUp(parent.id);
  };
  const travel = (move: typeof returnToPreviousView): void => {
    const returned = move(navigation, activeViewId, currentLocation(), availableViewIds);
    if (!returned.viewId) {
      if (returned.state !== navigation) setNavigation(returned.state);
      return;
    }
    showView(returned.viewId, returned.state);
  };
  const back = (): void => travel(returnToPreviousView);
  const forward = (): void => travel(returnToNextView);
  const openDetails = (elementId: string): void => {
    if (connectFrom) return;
    const element = elements.find((item) => item.id === elementId);
    if (!element || !detailViewKind(element)) return;
    select({ type: "element", id: element.id });
    const candidates = detailViewsFor(element, viewList, activeViewId);
    if (candidates.length === 1 && candidates[0]) descendTo(candidates[0].id);
    else if (
      candidates.length > 0 ||
      activeView?.scopeElementId !== element.id ||
      activeView.kind !== detailViewKind(element)
    )
      setDetailElementId(elementId);
  };
  const canOpenDetails = (elementId: string): boolean => {
    const element = elements.find((item) => item.id === elementId);
    return Boolean(
      element &&
        detailViewKind(element) &&
        (activeView?.scopeElementId !== element.id ||
          activeView.kind !== detailViewKind(element) ||
          detailViewsFor(element, viewList, activeViewId).length > 0),
    );
  };
  const detailElement = elements.find((element) => element.id === detailElementId);

  const layoutOperations = (
    algorithm: "dagre" | "force" | "radial" | "grid",
  ): ArchitectureOperationInput[] => {
    if (!view.data) return [];
    const rootElementId = selection.type === "element" ? selection.id : undefined;
    const settingsChanged = algorithm !== view.data.settings.autoLayoutAlgorithm;
    return [
      ...(settingsChanged
        ? [
            {
              op: "updateView" as const,
              viewId: view.data.id,
              data: { settings: { autoLayoutAlgorithm: algorithm } },
            },
          ]
        : []),
      {
        op: "autoLayoutView" as const,
        viewId: view.data.id,
        direction: view.data.settings.autoLayoutDirection,
        algorithm,
        rootElementId,
      },
    ];
  };

  const autoLayout = (
    algorithm: "dagre" | "force" | "radial" | "grid" = view.data?.settings.autoLayoutAlgorithm ??
      "dagre",
  ): void => {
    if (!view.data) return;
    applyOperations.mutate({
      label: t("topbar.autoLayout"),
      operations: layoutOperations(algorithm),
    });
  };

  /** Clears manual arrow settings, then lays out again: one revision, one undo step. */
  const forceLayout = (scope: ResetViewPresentationScope): void => {
    if (!view.data) return;
    applyOperations.mutate({
      label: t("topbar.forceLayout"),
      operations: [
        { op: "resetViewPresentation", viewId: view.data.id, scope },
        ...layoutOperations(view.data.settings.autoLayoutAlgorithm),
      ],
    });
  };

  const fitView = (): void => {
    void flowRef.current?.fitView({ duration: 300, padding: 0.2 });
  };

  const showExplorerTab = (tab: "model" | "views"): void => {
    const panel = explorerPanel.panelRef.current;
    if (panel?.isCollapsed()) {
      setExplorerTab(tab);
      explorerPanel.toggle();
      return;
    }
    if (useEditorStore.getState().explorerTab === tab) {
      explorerPanel.toggle();
      return;
    }
    setExplorerTab(tab);
  };

  const toggleSidePanels = (): void => {
    const explorer = explorerPanel.panelRef.current;
    const inspector = inspectorPanel.panelRef.current;
    if (!explorer || !inspector) return;
    const hide = !(explorer.isCollapsed() && inspector.isCollapsed());
    explorerPanel.applyCollapsed(hide);
    inspectorPanel.applyCollapsed(hide);
    // Panel layout and React Flow's container size settle on the next frames.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => fitView());
    });
  };

  /* ------------------------------- shortcuts ------------------------------- */

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable === true;
      const primary = hasPrimaryModifier(event);

      if (primary && matchesLayoutKey(event, "k")) {
        event.preventDefault();
        setCommandOpen(true);
        return;
      }
      if (primary && matchesLayoutKey(event, "/")) {
        event.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      // Backspace/Delete remove the diagram selection. With nothing selected
      // for deletion, the same keys step back through view history, and
      // Shift+Backspace steps forward again.
      if (
        !typing &&
        !target?.closest("[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox']")
      ) {
        const flow = flowRef.current;
        const nodes = flow?.getNodes() ?? [];
        const edges = flow?.getEdges() ?? [];
        const move = shouldGoBackOnDeleteKey(event, nodes, edges)
          ? back
          : shouldGoForwardOnDeleteKey(event, nodes, edges)
            ? forward
            : null;
        if (move) {
          event.preventDefault();
          diagramDeleteGuard.current.hold();
          move();
          return;
        }
      }
      if (typing) return;
      if (primary && matchesLayoutKey(event, "z")) {
        event.preventDefault();
        void (event.shiftKey ? history.redo() : history.undo());
        return;
      }
      if (primary && matchesLayoutKey(event, "s")) {
        event.preventDefault();
        toast.success(t("status.saved"));
        return;
      }
      if (matchesLayoutKey(event, "Escape")) clearSelection();
      if (matchesLayoutKey(event, "f")) fitView();
      if (!event.metaKey && !event.ctrlKey && !event.altKey) {
        if (matchesLayoutKey(event, "i")) {
          event.preventDefault();
          inspectorPanel.toggle();
        } else if (matchesLayoutKey(event, "h")) {
          event.preventDefault();
          toggleSidePanels();
        } else if (matchesLayoutKey(event, "m")) {
          event.preventDefault();
          showExplorerTab("model");
        } else if (matchesLayoutKey(event, "v")) {
          event.preventDefault();
          showExplorerTab("views");
        } else if (matchesLayoutKey(event, "-")) {
          event.preventDefault();
          void flowRef.current?.zoomOut();
        } else if (matchesLayoutKey(event, "=", "+")) {
          event.preventDefault();
          void flowRef.current?.zoomIn();
        }
      }
    };

    const releaseDiagramDelete = (event: KeyboardEvent): void => {
      diagramDeleteGuard.current.release(event.key);
    };
    const releaseDiagramDeleteOnBlur = (): void => {
      diagramDeleteGuard.current.release();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", releaseDiagramDelete);
    window.addEventListener("blur", releaseDiagramDeleteOnBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", releaseDiagramDelete);
      window.removeEventListener("blur", releaseDiagramDeleteOnBlur);
    };
  });

  if (!workspace.data || !model.data) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
        {t("common.loading")}
      </div>
    );
  }

  return (
    <DetailNavigationContext.Provider
      value={{
        elements,
        views: viewList,
        currentViewId: activeViewId,
        enabled: !connectFrom,
        openDetails,
      }}
    >
      <div className="flex h-full flex-col">
        <TopBar
          productName={settings.data?.productName ?? "StructSmith"}
          workspace={workspace.data}
          workspaces={workspaces.data ?? []}
          views={viewList}
          activeView={activeView}
          canUndo={history.canUndo}
          canRedo={history.canRedo}
          mcpReadOnly={settings.data?.mcpReadOnly ?? false}
          onSelectWorkspace={(id) => onNavigate(id, null)}
          onSelectView={selectView}
          onDeleteView={deleteActiveView}
          onAutoLayout={autoLayout}
          onForceLayout={forceLayout}
          onFitView={fitView}
          onUndo={() => void history.undo()}
          onRedo={() => void history.redo()}
          onOpenMcp={onOpenMcp}
          onGoHome={onGoHome}
        />

        <div className="min-h-0 flex-1">
          <Group orientation="horizontal">
            <Panel
              panelRef={explorerPanel.panelRef}
              collapsible
              collapsedSize={40}
              defaultSize="19%"
              minSize="12%"
              maxSize="34%"
              onResize={explorerPanel.syncCollapsed}
            >
              <Explorer
                workspaceId={workspaceId}
                elements={elements}
                boundaries={boundaries}
                views={viewList}
                records={recordList}
                view={view.data ?? null}
                activeViewId={activeViewId}
                onSelectView={selectView}
                collapsed={explorerPanel.collapsed}
                onToggleCollapse={explorerPanel.toggle}
              />
            </Panel>
            <Separator className="w-px bg-border transition-colors hover:bg-primary/40" />

            <Panel minSize="30%">
              <div className="flex h-full flex-col">
                <ViewNavigationBar
                  current={activeView}
                  elements={elements}
                  ancestors={ancestors}
                  canGoBack={canGoBack}
                  onBack={back}
                  canGoForward={canGoForward}
                  onForward={forward}
                  onUp={goUp}
                  onEditView={() => {
                    flowRef.current?.setNodes((nodes) =>
                      nodes.map((node) => (node.selected ? { ...node, selected: false } : node)),
                    );
                    flowRef.current?.setEdges((edges) =>
                      edges.map((edge) => (edge.selected ? { ...edge, selected: false } : edge)),
                    );
                    useEditorStore.getState().clearSelection();
                  }}
                />
                <div className="min-h-0 flex-1 bg-canvas">
                  <ReactFlowProvider key={activeViewId ?? "initial"}>
                    <DiagramHost flowRef={flowRef}>
                      {view.data ? (
                        <Canvas
                          key={view.data.id}
                          workspaceId={workspaceId}
                          view={view.data}
                          views={viewList}
                          elements={elements}
                          boundaries={boundaries}
                          relationships={relationships}
                          records={recordList}
                          initialLocation={
                            restoreViewport ? navigation.saved[view.data.id] : undefined
                          }
                          onOpenDetails={openDetails}
                          canOpenDetails={canOpenDetails}
                          onUp={up}
                          allowDelete={() => diagramDeleteGuard.current.allow()}
                          onOpenDerivedRelationship={openDerivedRelationship}
                          focusRelationshipId={
                            pendingRelationshipFocus?.viewId === view.data.id
                              ? pendingRelationshipFocus.relationshipId
                              : undefined
                          }
                        />
                      ) : (
                        <div
                          className="flex h-full flex-col items-center justify-center gap-1 text-center"
                          role="status"
                        >
                          <p className="text-sm font-medium">
                            {t(
                              activeViewId && view.isPending
                                ? "common.loading"
                                : "explorer.emptyViews",
                            )}
                          </p>
                          {!(activeViewId && view.isPending) && (
                            <p className="max-w-xs text-xs text-muted-foreground">
                              {t("canvas.emptyHint")}
                            </p>
                          )}
                        </div>
                      )}
                    </DiagramHost>
                  </ReactFlowProvider>
                </div>
                <BottomPanel workspaceId={workspaceId} />
              </div>
            </Panel>

            <Separator className="w-px bg-border transition-colors hover:bg-primary/40" />
            <Panel
              panelRef={inspectorPanel.panelRef}
              collapsible
              collapsedSize={40}
              defaultSize="22%"
              minSize="14%"
              maxSize="40%"
              onResize={inspectorPanel.syncCollapsed}
            >
              <Inspector
                workspaceId={workspaceId}
                elements={elements}
                boundaries={boundaries}
                relationships={relationships}
                records={recordList}
                views={viewList}
                view={view.data ?? null}
                collapsed={inspectorPanel.collapsed}
                onToggleCollapse={inspectorPanel.toggle}
              />
            </Panel>
          </Group>
        </div>

        <StatusBar
          revision={model.data.revision}
          elementCount={elements.length}
          boundaryCount={boundaries.length}
          relationshipCount={relationships.length}
          validation={validation.data}
          mcpReady
          mcpReadOnly={settings.data?.mcpReadOnly ?? false}
        />

        <ElementPalette workspaceId={workspaceId} view={view.data ?? null} />
        <KeyboardShortcutsDialog />
        {detailElement && (
          <DetailViewDialog
            key={detailElement.id}
            workspaceId={workspaceId}
            element={detailElement}
            elements={elements}
            relationships={relationships}
            views={viewList}
            currentViewId={activeViewId}
            onClose={() => setDetailElementId(null)}
            onOpenView={descendTo}
          />
        )}
        <CommandPalette
          elements={elements}
          relationships={relationships}
          views={viewList}
          records={recordList}
          activeViewId={activeViewId}
          onSelectView={selectView}
          viewContains={(elementId) =>
            (view.data?.elements ?? []).some(
              (entry) => entry.elementId === elementId && !entry.hidden,
            )
          }
          findViewWith={(elementId) =>
            viewList.find((candidate) =>
              candidate.elements.some((entry) => entry.elementId === elementId && !entry.hidden),
            )?.id ?? null
          }
        />
      </div>
    </DetailNavigationContext.Provider>
  );
}
