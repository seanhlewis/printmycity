"use client";

import { Check, type LucideIcon } from "lucide-react";

export type StepId = "select" | "review" | "tile";

type Step = { id: StepId; label: string; icon: LucideIcon };

const ORDER: StepId[] = ["select", "review", "tile"];

export default function Stepper({
  steps,
  current,
}: {
  steps: Step[];
  current: StepId;
}) {
  const curIdx = ORDER.indexOf(current);
  return (
    <div className="flex items-center gap-1">
      {steps.map((s, i) => {
        const idx = ORDER.indexOf(s.id);
        const done = idx < curIdx;
        const active = idx === curIdx;
        const Icon = s.icon;
        return (
          <div key={s.id} className="flex items-center">
            <div
              className={[
                "flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold transition",
                active
                  ? "bg-accent text-ink"
                  : done
                  ? "bg-accent/15 text-accent"
                  : "bg-edge/60 text-slate-400",
              ].join(" ")}
            >
              <span className="flex h-5 w-5 items-center justify-center">
                {done ? <Check size={14} /> : <Icon size={14} />}
              </span>
              <span className="hidden sm:inline">{s.label}</span>
            </div>
            {i < steps.length - 1 && (
              <div
                className={[
                  "mx-1 h-px w-6",
                  idx < curIdx ? "bg-accent/50" : "bg-edge",
                ].join(" ")}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
