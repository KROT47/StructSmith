import type {
  ArchitectureElement,
  ArchitectureRelationship,
  Tour,
  TourStep,
  ViewDetail,
} from "@structsmith/contracts";
import { relationshipsShownOnView } from "@structsmith/domain";
import { Pencil, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useApplyOperations } from "@/hooks/useApi";
import { cn } from "@/lib/utils";
import { emptyDraft, useTourStore } from "./store";

interface TourPanelProps {
  workspaceId: string;
  view: ViewDetail;
  tour: Tour;
  step: number | null;
  elements: readonly ArchitectureElement[];
  relationships: readonly ArchitectureRelationship[];
}

/** Takes over the whole right panel while a tour is open. */
export function TourPanel({
  workspaceId,
  view,
  tour,
  step,
  elements,
  relationships,
}: TourPanelProps) {
  const { t } = useTranslation();
  const applyOperations = useApplyOperations(workspaceId);
  const draft = useTourStore((state) => state.draft);
  const setDraft = useTourStore((state) => state.setDraft);
  const setStep = useTourStore((state) => state.setStep);
  const closeTour = useTourStore((state) => state.closeTour);
  const [name, setName] = useState(tour.name);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  useEffect(() => setName(tour.name), [tour.name]);

  const shown = useMemo(
    () => relationshipsShownOnView(view, elements, relationships),
    [view, elements, relationships],
  );
  const arrowName = useMemo(() => {
    const names = new Map(elements.map((element) => [element.id, element.name]));
    const byId = new Map(relationships.map((item) => [item.id, item]));
    return (id: string): string => {
      const item = byId.get(id);
      if (!item) return id;
      const ends = `${names.get(item.sourceElementId) ?? "?"} → ${names.get(item.targetElementId) ?? "?"}`;
      return item.description ? `${ends} · ${item.description}` : ends;
    };
  }, [elements, relationships]);
  const nameOf = (id: string): string =>
    shown.has(id) ? arrowName(id) : `${arrowName(id)} (${t("tours.notOnView")})`;

  const save = (steps: TourStep[], label: string, onSuccess?: () => void) =>
    applyOperations.mutate(
      {
        label,
        operations: [{ op: "updateTour", viewId: view.id, tourId: tour.id, data: { steps } }],
      },
      { onSuccess },
    );

  const confirmStep = () => {
    const next: TourStep = {
      relationshipIds: draft.relationshipIds,
      label: draft.label.trim() || null,
    };
    const steps =
      draft.editing === null
        ? [...tour.steps, next]
        : tour.steps.map((item, index) => (index === draft.editing ? next : item));
    save(steps, t("tours.stepSaved"), () => setDraft(emptyDraft));
  };

  const commitName = () => {
    const value = name.trim();
    setName(value || tour.name);
    if (!value || value === tour.name) return;
    applyOperations.mutate({
      label: t("tours.renamed"),
      operations: [{ op: "updateTour", viewId: view.id, tourId: tour.id, data: { name: value } }],
    });
  };

  const editStep = (index: number) => {
    const item = tour.steps[index];
    if (!item) return;
    setDraft({
      relationshipIds: [...item.relationshipIds],
      label: item.label ?? "",
      editing: index,
    });
    setStep(view.id, null);
  };

  const deleteStep = (index: number) =>
    save(
      tour.steps.filter((_, position) => position !== index),
      t("tours.stepDeleted"),
      () => {
        setStep(view.id, null);
        setDraft(emptyDraft);
      },
    );

  const deleteTour = () =>
    applyOperations.mutate(
      {
        label: t("tours.deleted"),
        operations: [{ op: "deleteTour", viewId: view.id, tourId: tour.id }],
      },
      { onSuccess: () => closeTour(view.id) },
    );

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Input
          aria-label={t("tours.name")}
          value={name}
          maxLength={200}
          onChange={(event) => setName(event.target.value)}
          onBlur={commitName}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
        <Button
          type="button"
          size="iconSm"
          variant="ghost"
          aria-label={t("tours.close")}
          title={t("tours.close")}
          onClick={() => closeTour(view.id)}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>

      {tour.steps.length > 0 && (
        <>
          <p className="text-xs text-muted-foreground">{t("tours.keysHint")}</p>
          <ol className="space-y-1.5">
            {tour.steps.map((item, index) => (
              <li
                // Steps have no identity of their own: their order is the identity.
                // biome-ignore lint/suspicious/noArrayIndexKey: see above
                key={index}
                className={cn(
                  "rounded-md border border-border",
                  step === index && "border-primary bg-primary/10",
                  draft.editing === index && "border-dashed border-primary",
                )}
              >
                <Button
                  type="button"
                  variant="ghost"
                  aria-current={step === index ? "step" : undefined}
                  className="h-auto w-full items-start justify-start gap-2 whitespace-normal px-2 py-1.5 text-left font-normal"
                  onClick={() => setStep(view.id, step === index ? null : index)}
                >
                  <span className="font-semibold">{index + 1}.</span>
                  <span className="min-w-0 flex-1 space-y-0.5 [overflow-wrap:anywhere]">
                    {item.label && <span className="block font-medium">{item.label}</span>}
                    {item.relationshipIds.map((id) => (
                      <span key={id} className="block text-[12px] text-muted-foreground">
                        {nameOf(id)}
                      </span>
                    ))}
                  </span>
                </Button>
                {step === index && (
                  <div className="flex gap-1 px-2 pb-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => editStep(index)}
                    >
                      <Pencil className="h-3 w-3" />
                      {t("tours.editStep")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={applyOperations.isPending}
                      onClick={() => deleteStep(index)}
                    >
                      <Trash2 className="h-3 w-3" />
                      {t("tours.deleteStep")}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ol>
        </>
      )}

      <div className="space-y-2 border-t border-border pt-3">
        {step !== null ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setStep(view.id, null)}>
            {t("tours.newStep")}
          </Button>
        ) : (
          <>
            <Label>
              {draft.editing === null
                ? t("tours.stepNumber", { number: tour.steps.length + 1 })
                : t("tours.editingStep", { number: draft.editing + 1 })}
            </Label>
            {draft.relationshipIds.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("tours.pickArrows")}</p>
            ) : (
              <ul className="space-y-1">
                {draft.relationshipIds.map((id) => (
                  <li key={id} className="flex items-start gap-1 text-[12px]">
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{nameOf(id)}</span>
                    <Button
                      type="button"
                      size="iconSm"
                      variant="ghost"
                      className="h-5 w-5"
                      aria-label={t("tours.removeArrow", { name: arrowName(id) })}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          relationshipIds: draft.relationshipIds.filter((item) => item !== id),
                        })
                      }
                    >
                      <X className="h-3 w-3" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <Input
              aria-label={t("tours.caption")}
              placeholder={t("tours.caption")}
              value={draft.label}
              maxLength={500}
              onChange={(event) => setDraft({ ...draft, label: event.target.value })}
            />
            <div className="flex gap-1">
              <Button
                type="button"
                size="sm"
                disabled={draft.relationshipIds.length === 0 || applyOperations.isPending}
                onClick={confirmStep}
              >
                {t(draft.editing === null ? "tours.confirmStep" : "tours.saveStep")}
              </Button>
              {draft.editing !== null && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setDraft(emptyDraft)}
                >
                  {t("common.cancel")}
                </Button>
              )}
            </div>
          </>
        )}
      </div>

      <div className="border-t border-border pt-3">
        <Button
          type="button"
          size="sm"
          variant={confirmingDelete ? "destructive" : "ghost"}
          disabled={applyOperations.isPending}
          onClick={() => (confirmingDelete ? deleteTour() : setConfirmingDelete(true))}
          onBlur={() => setConfirmingDelete(false)}
        >
          <Trash2 className="h-3 w-3" />
          {t(confirmingDelete ? "tours.confirmDelete" : "tours.delete")}
        </Button>
      </div>
    </div>
  );
}
