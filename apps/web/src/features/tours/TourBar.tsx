import type { Tour } from "@structsmith/contracts";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { moveStep, useTourStore } from "./store";

/** Playback controls under the diagram, with the caption of the shown step. */
export function TourBar({
  viewId,
  tour,
  step,
}: {
  viewId: string;
  tour: Tour;
  step: number | null;
}) {
  const { t } = useTranslation();
  const setStep = useTourStore((state) => state.setStep);
  const closeTour = useTourStore((state) => state.closeTour);
  const count = tour.steps.length;
  const caption = step === null ? null : tour.steps[step]?.label;
  const move = (delta: 1 | -1) => setStep(viewId, moveStep(step, delta, count));

  return (
    <div className="absolute bottom-3 left-1/2 z-10 flex w-max min-w-44 max-w-[min(360px,calc(100%_-_1.5rem))] -translate-x-1/2 flex-col items-center gap-2 rounded-md border border-border bg-card/95 p-2 shadow-lg backdrop-blur-sm">
      <div className="max-h-24 overflow-y-auto text-center [overflow-wrap:anywhere]" role="status">
        <p className="text-[11px] text-muted-foreground">
          {step === null
            ? t("tours.stepCount", { count })
            : t("tours.position", { number: step + 1, count })}
        </p>
        {caption && <p className="text-[13px]">{caption}</p>}
      </div>
      <div className="flex items-center gap-1">
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label={t("tours.previous")}
          title={t("tours.previous")}
          disabled={count === 0 || step === 0}
          onClick={() => move(-1)}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label={t("tours.close")}
          title={t("tours.close")}
          onClick={() => closeTour(viewId)}
        >
          <X className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label={t("tours.next")}
          title={t("tours.next")}
          disabled={count === 0 || step === count - 1}
          onClick={() => move(1)}
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
