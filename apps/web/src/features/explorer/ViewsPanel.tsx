import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  type Modifier,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type {
  ArchitectureElement,
  ArchitectureView,
  ViewDetail,
  ViewKind,
} from "@structsmith/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Layers, Plus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { useApplyOperations } from "@/hooks/useApi";
import { queryKeys } from "@/lib/query";
import { cn } from "@/lib/utils";
import { useEditorStore } from "@/store/editor";
import { AskAgentButton } from "../chat/AskAgentButton";
import { initialViewElementIds } from "./viewSeed";

const VIEW_KINDS: ViewKind[] = [
  "systemContext",
  "container",
  "component",
  "landscape",
  "deployment",
  "custom",
];

const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 });

function SortableView({
  workspaceId,
  view,
  active,
  disabled,
  onSelectView,
}: {
  workspaceId: string;
  view: ArchitectureView;
  active: boolean;
  disabled: boolean;
  onSelectView: (viewId: string) => void;
}) {
  const { t } = useTranslation();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: view.id, disabled: { draggable: disabled } });
  return (
    <div
      ref={(node) => {
        setNodeRef(node);
        setActivatorNodeRef(node);
      }}
      {...attributes}
      {...listeners}
      role="button"
      tabIndex={0}
      aria-disabled={false}
      aria-roledescription={t("views.sortableView")}
      title={t("views.reorderHint")}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      onClick={() => onSelectView(view.id)}
      onKeyDown={(event) => {
        listeners?.onKeyDown?.(event);
        // While a view is picked up, Enter drops it instead of opening it.
        if (event.key === "Enter" && !isDragging) onSelectView(view.id);
      }}
      className={cn(
        "relative flex h-8 cursor-pointer touch-pan-y select-none items-center gap-2 rounded px-2 text-[12.5px] transition-colors hover:bg-accent",
        active && "bg-accent",
        isDragging && "z-10 cursor-grabbing bg-accent shadow-lg ring-1 ring-primary",
      )}
    >
      <Layers className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="truncate">{view.name}</div>
        <div className="truncate text-[10px] uppercase tracking-wide text-muted-foreground">
          {t(`viewKinds.${view.kind}`)}
        </div>
      </div>
      <AskAgentButton
        reference={{
          type: "view",
          workspaceId,
          targetId: view.id,
          label: view.name,
          viewId: view.id,
        }}
      />
    </div>
  );
}

interface ViewsPanelProps {
  workspaceId: string;
  views: readonly ArchitectureView[];
  elements: readonly ArchitectureElement[];
  activeViewId: string | null;
  onSelectView: (viewId: string) => void;
}

export function ViewsPanel({
  workspaceId,
  views,
  elements,
  activeViewId,
  onSelectView,
}: ViewsPanelProps) {
  const { t } = useTranslation();
  const applyOperations = useApplyOperations(workspaceId);
  const open = useEditorStore((state) => state.newViewOpen);
  const setOpen = useEditorStore((state) => state.setNewViewOpen);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ViewKind>("container");
  const [scope, setScope] = useState<string>("none");
  const [seed, setSeed] = useState<"empty" | "all">("empty");
  const queryClient = useQueryClient();
  // Press and hold picks a view up, so a plain click still opens it.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { delay: 250, tolerance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      // Enter keeps opening the view; only Space picks it up.
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] },
    }),
  );

  const viewName = (id: string | number) => views.find((view) => view.id === id)?.name ?? "";
  const position = (id: string | number) => views.findIndex((view) => view.id === id) + 1;

  const reorder = ({ active, over }: DragEndEvent): void => {
    if (!over || active.id === over.id) return;
    const from = views.findIndex((view) => view.id === active.id);
    const to = views.findIndex((view) => view.id === over.id);
    if (from < 0 || to < 0) return;
    const viewIds = arrayMove([...views], from, to).map((view) => view.id);
    // Show the new order at once; the refetch after saving confirms or reverts it.
    const key = queryKeys.views(workspaceId);
    const previous = queryClient.getQueryData<ViewDetail[]>(key);
    queryClient.setQueryData<ViewDetail[]>(key, (cached) => cached && arrayMove(cached, from, to));
    applyOperations.mutate(
      { label: t("views.reorder"), operations: [{ op: "reorderViews", viewIds }] },
      { onError: () => queryClient.setQueryData(key, previous) },
    );
  };

  const create = (): void => {
    if (!name.trim()) return;
    const scopeElementId = scope === "none" ? null : scope;
    applyOperations.mutate(
      {
        label: t("views.create"),
        operations: [
          {
            op: "createView",
            ref: "view",
            data: {
              name: name.trim(),
              kind,
              scopeElementId,
              elementIds: seed === "all" ? initialViewElementIds(elements, scopeElementId) : [],
            },
          },
          { op: "autoLayoutView", viewId: "@view", direction: "LR" },
        ],
      },
      {
        onSuccess: (result) => {
          const created = result.appliedOperations.find((operation) => operation.ref === "view");
          if (created?.id) onSelectView(created.id);
          setOpen(false);
          setName("");
        },
      },
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between border-b border-border px-2 py-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t("explorer.views")}
        </span>
        <Tooltip label={t("views.create")}>
          <Button size="iconSm" variant="ghost" onClick={() => setOpen(true)}>
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </Tooltip>
      </div>

      <ScrollArea className="flex-1">
        <div className="p-1">
          {views.length === 0 && (
            <p className="px-2 py-4 text-xs text-muted-foreground">{t("explorer.emptyViews")}</p>
          )}
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={[verticalOnly]}
            onDragEnd={reorder}
            accessibility={{
              screenReaderInstructions: { draggable: t("views.reorderInstructions") },
              announcements: {
                onDragStart: ({ active }) =>
                  t("views.reorderStarted", { name: viewName(active.id) }),
                onDragOver: ({ active, over }) =>
                  over
                    ? t("views.reorderMoved", {
                        name: viewName(active.id),
                        position: position(over.id),
                        total: views.length,
                      })
                    : undefined,
                onDragEnd: ({ active, over }) =>
                  over
                    ? t("views.reorderDropped", {
                        name: viewName(active.id),
                        position: position(over.id),
                        total: views.length,
                      })
                    : t("views.reorderCancelled", { name: viewName(active.id) }),
                onDragCancel: ({ active }) =>
                  t("views.reorderCancelled", { name: viewName(active.id) }),
              },
            }}
          >
            <SortableContext
              items={views.map((view) => view.id)}
              strategy={verticalListSortingStrategy}
            >
              {views.map((view) => (
                <SortableView
                  key={view.id}
                  workspaceId={workspaceId}
                  view={view}
                  active={view.id === activeViewId}
                  disabled={applyOperations.isPending}
                  onSelectView={onSelectView}
                />
              ))}
            </SortableContext>
          </DndContext>
        </div>
      </ScrollArea>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("views.create")}</DialogTitle>
            <DialogDescription>{t("inspector.hint")}</DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="view-name">{t("views.name")}</Label>
              <Input
                id="view-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                autoFocus
              />
            </div>

            <div className="space-y-1">
              <Label>{t("views.kind")}</Label>
              <Select value={kind} onValueChange={(value) => setKind(value as ViewKind)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {VIEW_KINDS.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t(`viewKinds.${value}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label>{t("views.scope")}</Label>
              <Select value={scope} onValueChange={setScope}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{t("common.none")}</SelectItem>
                  {elements
                    .filter(
                      (element) =>
                        element.kind === "softwareSystem" || element.kind === "container",
                    )
                    .map((element) => (
                      <SelectItem key={element.id} value={element.id}>
                        {element.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label>{t("views.seed")}</Label>
              <Select value={seed} onValueChange={(value) => setSeed(value as "empty" | "all")}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="empty">{t("views.seedEmpty")}</SelectItem>
                  <SelectItem value="all">{t("views.seedAll")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button onClick={create} disabled={!name.trim()}>
              {t("common.create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
