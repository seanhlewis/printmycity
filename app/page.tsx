"use client";

import { useRef, useState } from "react";
import dynamic from "next/dynamic";
import { MapPinned, Boxes, Printer } from "lucide-react";
import Stepper, { type StepId } from "@/components/Stepper";
import GenerateOverlay from "@/components/GenerateOverlay";
import { generate, resynthesize, type GenerateResult } from "@/lib/client";
import type { SynthParams } from "@/lib/synth";

// Map & 3D viewer touch `window` / WebGL -> load client-side only.
const MapSelector = dynamic(() => import("@/components/MapSelector"), {
  ssr: false,
  loading: () => <PanelSkeleton label="Loading map…" />,
});
const TilingStep = dynamic(() => import("@/components/TilingStep"), { ssr: false });
const ReviewStep = dynamic(() => import("@/components/ReviewStep"), { ssr: false });

const STEPS = [
  { id: "select" as StepId, label: "Select area", icon: MapPinned },
  { id: "review" as StepId, label: "Review model", icon: Boxes },
  { id: "tile" as StepId, label: "Size & tile", icon: Printer },
];

// matches the "Standard" quality preset so it's pre-selected on the review step
const DEFAULT_PARAMS: SynthParams = {
  z_exaggeration: 1.0, // true-to-life height by default (no exaggeration)
  cluster_distance: 4,
  simplify_tolerance: 0.5,
  fill_holes: true,
  carve_water: false, // base = the full crop you drew (solid foundation under all buildings)
  roof_mode: "peak",
  fill_courtyards: true,
  include_parts: false,
};

export default function Home() {
  const [step, setStep] = useState<StepId>("select");
  const [selection, setSelection] = useState<GeoJSON.Feature | null>(null);
  const [params, setParams] = useState<SynthParams>(DEFAULT_PARAMS);
  const [model, setModel] = useState<GenerateResult | null>(null);
  const [generating, setGenerating] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [stage, setStage] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  // per-params cache so flipping between already-computed qualities is instant
  const cacheRef = useRef(new Map<string, GenerateResult>());

  async function runSynthesis() {
    if (!selection) return;
    setError(null);
    setGenerating(true);
    try {
      const res = await generate(selection, params, setStage);
      cacheRef.current = new Map([[JSON.stringify(params), res]]); // fresh cache per selection
      setModel(res);
      setStep("review");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Synthesis failed");
    } finally {
      setGenerating(false);
    }
  }

  // quality / advanced changes on the review step — reuse the already-fetched
  // buildings (no refetch) and cache each result so toggling is instant.
  async function changeQuality(overrides: Partial<SynthParams>) {
    if (!model) return;
    const next = { ...params, ...overrides };
    setParams(next);
    const key = JSON.stringify(next);
    const cached = cacheRef.current.get(key);
    if (cached) {
      setModel(cached);
      return;
    }
    setError(null);
    setRegenerating(true);
    try {
      const res = await resynthesize(model, next);
      cacheRef.current.set(key, res);
      setModel(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Synthesis failed");
    } finally {
      setRegenerating(false);
    }
  }

  return (
    <main className="grid grid-rows-[auto_1fr] h-screen overflow-hidden">
      <div>
        <header className="flex items-center justify-between border-b border-edge bg-panel/70 px-6 py-3 backdrop-blur">
          <div className="flex items-center gap-2.5">
            <Logo />
            <h1 className="text-lg font-extrabold tracking-tight">
              <span className="text-slate-100">print</span>
              <span className="text-accent">my</span>
              <span className="text-slate-100">city</span>
            </h1>
          </div>
          <Stepper steps={STEPS} current={step} />
        </header>
        {error && (
          <div className="border-b border-red-500/40 bg-red-500/10 px-6 py-2 text-sm text-red-300">
            {error}
          </div>
        )}
      </div>

      <div className="relative min-h-0 overflow-hidden">
        {step === "select" && (
          <MapSelector
            selection={selection}
            onSelect={setSelection}
            params={params}
            onParamsChange={setParams}
            onGenerate={runSynthesis}
            busy={generating}
          />
        )}

        {step === "review" && model && (
          <ReviewStep
            model={model}
            params={params}
            regenerating={regenerating}
            onQualityChange={changeQuality}
            onApprove={() => setStep("tile")}
            onReject={() => {
              setModel(null);
              setStep("select");
            }}
          />
        )}

        {step === "tile" && model && (
          <TilingStep model={model} onBack={() => setStep("review")} />
        )}

        {generating && <GenerateOverlay stage={stage} />}
      </div>
    </main>
  );
}

function Logo() {
  return (
    <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden>
      <rect width="32" height="32" rx="9" fill="#0b1220" />
      <rect width="32" height="32" rx="9" stroke="#1e293b" />
      {/* isometric printed block: top + two faces */}
      <path d="M16 6 L26 11.5 L16 17 L6 11.5 Z" fill="#7dd3fc" />
      <path d="M6 11.5 L16 17 L16 27 L6 21.5 Z" fill="#0ea5e9" />
      <path d="M26 11.5 L16 17 L16 27 L26 21.5 Z" fill="#38bdf8" />
      {/* print base line */}
      <path d="M5 24.5 L16 30 L27 24.5" stroke="#22d3ee" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" opacity="0.7" />
    </svg>
  );
}

function PanelSkeleton({ label }: { label: string }) {
  return (
    <div className="flex h-full w-full items-center justify-center text-slate-400">
      {label}
    </div>
  );
}
