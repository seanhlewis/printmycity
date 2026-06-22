"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import {
  Check,
  RotateCcw,
  Building2,
  Building,
  Triangle,
  Ruler,
  Download,
  MousePointer2,
  Loader2,
  Gem,
  SlidersHorizontal,
  Waves,
  MountainSnow,
  Layers,
  Home,
  Boxes,
} from "lucide-react";
import type { SynthParams } from "@/lib/synth";
import type { GenerateResult } from "@/lib/client";
import { stlFromGeometry } from "@/lib/exporters";

// Quality presets map to real pipeline behaviors (clustering, courtyard
// closing, flat vs peak roofs, per-building vs block heights, simplification).
type Quality = {
  id: string;
  label: string;
  desc: string;
  cluster_distance: number;
  simplify_tolerance: number;
  roof_mode: "peak" | "flat";
  fill_courtyards: boolean;
  fill_holes: boolean;
  include_parts: boolean;
};

// Each tier steps up granularity: big flat blocks -> smaller blocks ->
// per-building -> per-building + OSM building:part 3D massing (HD).
export const QUALITY: Quality[] = [
  { id: "massing", label: "Massing", desc: "Big flat blocks · fastest", cluster_distance: 15, simplify_tolerance: 3.0, roof_mode: "flat", fill_courtyards: true, fill_holes: true, include_parts: false },
  { id: "draft", label: "Draft", desc: "Chunky blocks, peak roofs", cluster_distance: 8, simplify_tolerance: 1.5, roof_mode: "peak", fill_courtyards: true, fill_holes: true, include_parts: false },
  { id: "standard", label: "Standard", desc: "Grouped solid blocks", cluster_distance: 4, simplify_tolerance: 0.5, roof_mode: "peak", fill_courtyards: true, fill_holes: true, include_parts: false },
  { id: "high", label: "High", desc: "Every building separate", cluster_distance: 0, simplify_tolerance: 0.3, roof_mode: "peak", fill_courtyards: false, fill_holes: true, include_parts: false },
  { id: "ultra", label: "Ultra", desc: "Per-building + courtyards", cluster_distance: 0, simplify_tolerance: 0, roof_mode: "peak", fill_courtyards: false, fill_holes: false, include_parts: false },
  { id: "maxhd", label: "Max (HD)", desc: "+ building:part 3D massing", cluster_distance: 0, simplify_tolerance: 0, roof_mode: "peak", fill_courtyards: false, fill_holes: false, include_parts: true },
];

function activeQualityId(p: SynthParams) {
  const m = QUALITY.find(
    (q) =>
      q.cluster_distance === p.cluster_distance &&
      q.simplify_tolerance === p.simplify_tolerance &&
      q.roof_mode === p.roof_mode &&
      q.fill_courtyards === p.fill_courtyards &&
      q.fill_holes === p.fill_holes &&
      q.include_parts === p.include_parts
  );
  return m?.id ?? null;
}

const ModelViewer = dynamic(() => import("./ModelViewer"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center text-slate-400">
      Loading 3D viewer…
    </div>
  ),
});

function downloadStl(geometry: GenerateResult["geometry"]) {
  const buf = stlFromGeometry(geometry);
  const url = URL.createObjectURL(new Blob([buf], { type: "model/stl" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "city_model.stl";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export default function ReviewStep({
  model,
  params,
  regenerating,
  onQualityChange,
  onApprove,
  onReject,
}: {
  model: GenerateResult;
  params: SynthParams;
  regenerating: boolean;
  onQualityChange: (overrides: Partial<SynthParams>) => void;
  onApprove: () => void;
  onReject: () => void;
}) {
  const s = model.stats;
  const activeQ = activeQualityId(params);
  return (
    <div className="absolute inset-0">
      <ModelViewer geometry={model.geometry} />

      {regenerating && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-ink/60 backdrop-blur-sm">
          <div className="flex items-center gap-3 rounded-xl border border-edge bg-panel px-5 py-3 text-sm text-slate-100">
            <Loader2 size={18} className="animate-spin text-accent" />
            Re-synthesizing at new quality…
          </div>
        </div>
      )}

      <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border border-edge bg-panel/90 px-4 py-1.5 text-[11px] text-slate-400 backdrop-blur">
        <span className="inline-flex items-center gap-1.5">
          <MousePointer2 size={12} /> Drag to rotate · scroll to zoom · right-drag
          to pan
        </span>
      </div>

      {/* stats + height legend — bottom-left overlay on the viewer */}
      <div className="absolute bottom-4 left-4 z-10 w-[256px] rounded-xl border border-edge bg-panel/90 p-3 backdrop-blur">
        <div className="grid grid-cols-2 gap-2">
          <Stat icon={Building2} label="Buildings" value={s.building_count} />
          <Stat icon={Building} label="Landmarks" value={s.tall_count} />
          <Stat icon={Triangle} label="Triangles" value={s.triangles.toLocaleString()} />
          <Stat
            icon={Ruler}
            label="Footprint"
            value={`${s.footprint_m[0]}×${s.footprint_m[1]} m`}
          />
        </div>
        {s.source && s.source !== "osm" && (
          <p className="mt-2 flex items-center gap-1.5 text-[10px] text-emerald-400">
            <Gem size={11} /> Instant NYC cache (no OSM call)
          </p>
        )}
        <div className="mt-3">
          <div
            className="h-2 w-full rounded-full"
            style={{ background: "linear-gradient(90deg,#475569,#647eaa,#38bdf8,#7dd3fc)" }}
          />
          <div className="mt-1 flex justify-between text-[9px] text-slate-500">
            <span>low-rise</span>
            <span>mid</span>
            <span>high-rise</span>
            <span>tower</span>
          </div>
          <p className="mt-1 text-[10px] text-slate-500">Buildings colored by height</p>
        </div>
      </div>

      {/* stats + actions */}
      <div className="absolute right-4 top-4 z-10 w-[300px] rounded-2xl border border-edge bg-panel/95 p-5 shadow-2xl backdrop-blur">
        <h2 className="text-sm font-bold uppercase tracking-wider text-accent">
          2 · Review model
        </h2>
        <p className="mt-1 text-[12px] leading-relaxed text-slate-400">
          Inspect your synthesized city. Tune the building quality, then approve
          to size &amp; tile it for printing — or go back to adjust your area.
        </p>

        {/* quality selector */}
        <div className="mt-4">
          <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            <Gem size={13} /> Building quality
          </p>
          <div className="grid grid-cols-2 gap-2">
            {QUALITY.map((q) => {
              const active = activeQ === q.id;
              return (
                <button
                  key={q.id}
                  disabled={regenerating || active}
                  onClick={() =>
                    onQualityChange({
                      cluster_distance: q.cluster_distance,
                      simplify_tolerance: q.simplify_tolerance,
                      roof_mode: q.roof_mode,
                      fill_courtyards: q.fill_courtyards,
                      fill_holes: q.fill_holes,
                      include_parts: q.include_parts,
                    })
                  }
                  className={[
                    "rounded-lg border px-2.5 py-2 text-left transition disabled:cursor-default",
                    active
                      ? "border-accent bg-accent/15"
                      : "border-edge bg-edge/40 hover:border-accent",
                  ].join(" ")}
                >
                  <span
                    className={[
                      "block text-xs font-bold",
                      active ? "text-accent" : "text-slate-200",
                    ].join(" ")}
                  >
                    {q.label}
                  </span>
                  <span className="block text-[10px] text-slate-500">
                    {q.desc}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* advanced settings — every change re-synthesizes live */}
        <AdvancedPanel
          params={params}
          disabled={regenerating}
          onChange={onQualityChange}
        />

        <button
          onClick={() => downloadStl(model.geometry)}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-edge bg-edge/40 px-3 py-2 text-xs font-medium text-slate-300 transition hover:border-accent hover:text-accent"
        >
          <Download size={14} /> Download full STL
        </button>

        <div className="mt-4 flex gap-2">
          <button
            onClick={onReject}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-edge bg-edge/40 px-3 py-3 text-sm font-semibold text-slate-300 transition hover:border-red-500 hover:text-red-400"
          >
            <RotateCcw size={15} /> Back
          </button>
          <button
            onClick={onApprove}
            className="flex flex-[1.4] items-center justify-center gap-2 rounded-xl bg-accent px-3 py-3 text-sm font-bold text-ink transition hover:bg-accent2"
          >
            <Check size={16} /> Approve
          </button>
        </div>
      </div>
    </div>
  );
}

function Stat({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof Building2;
  label: string;
  value: string | number;
}) {
  return (
    <div className="rounded-xl border border-edge bg-ink/50 p-3">
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-slate-500">
        <Icon size={12} /> {label}
      </div>
      <div className="mt-1 font-mono text-sm font-semibold text-slate-100">
        {value}
      </div>
    </div>
  );
}

/* ---------------------------------------------------- advanced settings */

function AdvancedPanel({
  params,
  disabled,
  onChange,
}: {
  params: SynthParams;
  disabled: boolean;
  onChange: (o: Partial<SynthParams>) => void;
}) {
  return (
    <details className="group mt-4 rounded-xl border border-edge bg-ink/40">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2.5 text-xs font-semibold text-slate-300">
        <SlidersHorizontal size={14} /> Advanced settings
        <span className="ml-auto text-[10px] font-normal text-slate-500 group-open:hidden">
          tap to expand
        </span>
      </summary>

      <div className="space-y-4 px-3 pb-4 pt-1">
        <AdvSlider
          label="Vertical exaggeration"
          value={params.z_exaggeration}
          min={1}
          max={3}
          step={0.1}
          suffix="×"
          disabled={disabled}
          onCommit={(v) => onChange({ z_exaggeration: v })}
        />
        <AdvSlider
          label="Block clustering"
          value={params.cluster_distance}
          min={0}
          max={15}
          step={0.5}
          suffix="m"
          hint="0 = keep every building separate (per-building heights)."
          disabled={disabled}
          onCommit={(v) => onChange({ cluster_distance: v })}
        />
        <AdvSlider
          label="Simplify tolerance"
          value={params.simplify_tolerance}
          min={0}
          max={3}
          step={0.1}
          suffix="m"
          hint="0 = keep original footprint detail."
          disabled={disabled}
          onCommit={(v) => onChange({ simplify_tolerance: v })}
        />

        <div className="space-y-2.5 border-t border-edge pt-3">
          <AdvToggle
            icon={Home}
            label="Flatten roofs"
            hint="Use each block's average height instead of its tallest."
            checked={params.roof_mode === "flat"}
            disabled={disabled}
            onChange={(v) => onChange({ roof_mode: v ? "flat" : "peak" })}
          />
          <AdvToggle
            icon={Boxes}
            label="Fill courtyards (solid blocks)"
            hint="Morphological closing — merges gaps into solid masses."
            checked={params.fill_courtyards}
            disabled={disabled}
            onChange={(v) => onChange({ fill_courtyards: v })}
          />
          <AdvToggle
            icon={Layers}
            label="Fill building holes"
            hint="Off = keep interior courtyards/holes (HD footprints)."
            checked={params.fill_holes}
            disabled={disabled}
            onChange={(v) => onChange({ fill_holes: v })}
          />
          <AdvToggle
            icon={Building}
            label="OSM 3D parts (building:part)"
            hint="Renders stepped/setback skyscraper massing where OSM has it."
            checked={params.include_parts}
            disabled={disabled}
            onChange={(v) => onChange({ include_parts: v })}
          />
        </div>
        <p className="text-[10px] text-slate-500">
          Each change re-runs synthesis and updates the model.
        </p>
      </div>
    </details>
  );
}

function AdvSlider({
  label,
  value,
  min,
  max,
  step,
  suffix,
  hint,
  disabled,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  hint?: string;
  disabled?: boolean;
  onCommit: (v: number) => void;
}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[11px]">
        <span className="text-slate-300">{label}</span>
        <span className="font-mono text-accent">
          {v}
          {suffix}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={v}
        disabled={disabled}
        onChange={(e) => setV(parseFloat(e.target.value))}
        onPointerUp={() => v !== value && onCommit(v)}
        onKeyUp={() => v !== value && onCommit(v)}
        className="w-full accent-accent disabled:opacity-50"
      />
      {hint && <p className="mt-1 text-[10px] text-slate-500">{hint}</p>}
    </div>
  );
}

function AdvToggle({
  icon: Icon,
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  icon: typeof Waves;
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label
      className={[
        "flex items-start gap-2",
        disabled ? "cursor-default opacity-60" : "cursor-pointer",
      ].join(" ")}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 accent-accent"
      />
      <span>
        <span className="flex items-center gap-1.5 text-[12px] text-slate-200">
          <Icon size={13} /> {label}
        </span>
        {hint && <span className="block text-[10px] text-slate-500">{hint}</span>}
      </span>
    </label>
  );
}
