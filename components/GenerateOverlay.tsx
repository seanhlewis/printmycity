"use client";

import { useEffect, useRef, useState } from "react";

// Map a stage message to a progress target + a human tagline.
const STAGES: { match: string; target: number; tag: string }[] = [
  { match: "Locating", target: 10, tag: "Pinpointing your patch of the city" },
  { match: "cached", target: 35, tag: "Pulling buildings from the cache" },
  { match: "OpenStreetMap", target: 35, tag: "Asking OpenStreetMap for buildings" },
  { match: "Synthesiz", target: 92, tag: "Extruding rooftops, stacking floors" },
];

function resolve(stage: string) {
  for (let i = STAGES.length - 1; i >= 0; i--) {
    if (stage.includes(STAGES[i].match)) return STAGES[i];
  }
  return STAGES[0];
}

export default function GenerateOverlay({ stage = "" }: { stage?: string }) {
  const [pct, setPct] = useState(4);
  const targetRef = useRef(10);

  useEffect(() => {
    targetRef.current = resolve(stage).target;
  }, [stage]);

  useEffect(() => {
    // ease toward the current stage's target — slows as it approaches (tqdm-ish)
    const id = setInterval(() => {
      setPct((p) => p + (targetRef.current - p) * 0.12);
    }, 90);
    return () => clearInterval(id);
  }, []);

  const cur = resolve(stage);
  const shown = Math.min(99, Math.round(pct));

  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-ink/80 backdrop-blur-sm">
      <div className="w-[380px] rounded-2xl border border-edge bg-panel p-6 shadow-2xl">
        <div className="mb-3 flex items-baseline justify-between">
          <h3 className="text-sm font-bold uppercase tracking-wider text-accent">
            {stage || "Working"}
          </h3>
          <span className="font-mono text-sm text-slate-300">{shown}%</span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-edge">
          <div
            className="h-full rounded-full bg-gradient-to-r from-accent to-accent2 transition-[width] duration-150 ease-out"
            style={{ width: `${shown}%` }}
          />
        </div>
        <p className="mt-3 text-[12px] text-slate-400">{cur.tag}…</p>
      </div>
    </div>
  );
}
