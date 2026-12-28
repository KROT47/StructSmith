import type { ViewDetail } from "@structsmith/contracts";
import { Pencil, Plus, Route } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useApplyOperations } from "@/hooks/useApi";
import { useOpenTour, useTourStore } from "./store";

/** The tours of a view, listed under its settings. */
export function TourList({ view, workspaceId }: { view: ViewDetail; workspaceId: string }) {
  const { t } = useTranslation();
  const openTour = useTourStore((state) => state.openTour);
  const activeId = useOpenTour(view)?.tour.id;
  const applyOperations = useApplyOperations(workspaceId);
  const tours = view.tours ?? [];

  const create = () =>
    applyOperations.mutate(
      {
        label: t("tours.added"),
        operations: [
          {
            op: "createTour",
            viewId: view.id,
            data: { name: t("tours.defaultName", { number: tours.length + 1 }) },
          },
        ],
      },
      {
        onSuccess: (result) => {
          const id = result.appliedOperations[0]?.id;
          if (id) openTour(view.id, id, true);
        },
      },
    );

  return (
    <div className="flex flex-col items-start gap-2 border-t border-border pt-3">
      <Label>{t("tours.title")}</Label>
      {tours.map((tour) => (
        <div key={tour.id} className="flex w-full items-center gap-1">
          <Button
            type="button"
            variant={tour.id === activeId ? "secondary" : "outline"}
            aria-pressed={tour.id === activeId}
            className="min-w-0 flex-1 justify-start"
            onClick={() => openTour(view.id, tour.id)}
          >
            <Route className="h-3.5 w-3.5" />
            <span className="min-w-0 flex-1 truncate text-left">{tour.name}</span>
            <span className="text-[11px] text-muted-foreground">
              {t("tours.stepCount", { count: tour.steps.length })}
            </span>
          </Button>
          <Button
            type="button"
            size="iconSm"
            variant="ghost"
            aria-label={t("tours.edit", { name: tour.name })}
            title={t("tours.edit", { name: tour.name })}
            onClick={() => openTour(view.id, tour.id, true)}
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={applyOperations.isPending}
        onClick={create}
      >
        <Plus className="h-3.5 w-3.5" />
        {t("tours.new")}
      </Button>
    </div>
  );
}
