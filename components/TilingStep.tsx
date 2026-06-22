"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import {
  Printer,
  ChevronLeft,
  AlertTriangle,
  CheckCircle2,
  Download,
  Layers,
  Ruler,
  Loader2,
  Scissors,
  Move3d,
  Waves,
} from "lucide-react";
import {
  PRINTERS,
  DEFAULT_PRINTER_ID,
  SIZE_PRESETS,
  type Printer as PrinterT,
} from "@/lib/printers";
import { planGrid, tileModelAsync, type GridPlan, type TileReport } from "@/lib/tiling";
import type { GenerateResult } from "@/lib/client";

const BedViewer = dynamic(() => import("./BedViewer"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center text-slate-500">
      Loading 3D bed…
    </div>
  ),
});

type Unit = "mm" | "cm" | "in";
const TO_MM: Record<Unit, number> = { mm: 1, cm: 10, in: 25.4 };

export default function TilingStep({
  model,
  onBack,
}: {
  model: GenerateResult;
  onBack: () => void;
}) {
  const extents = model.stats.extents_m;
  const [printerId, setPrinterId] = useState(DEFAULT_PRINTER_ID);
  const [longestMm, setLongestMm] = useState(230);
  const [unit, setUnit] = useState<Unit>("mm");
  const [margin, setMargin] = useState(5);
  const [baseMm, setBaseMm] = useState(2); // land base thickness (default 2 mm)
  const [waterMm, setWaterMm] = useState(1); // water base thickness (recessed by default)
  const hasWater = model.waterBase.length > 0;
  const [report, setReport] = useState<TileReport | null>(null);
  const [zipUrl, setZipUrl] = useState<string | null>(null);
  const [slicing, setSlicing] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const printer = useMemo(
    () => PRINTERS.find((p) => p.id === printerId) ?? PRINTERS[0],
    [printerId]
  );

  // live tiling plan (pure math) — recomputed instantly on any change
  const plan = useMemo(
    () =>
      planGrid(
        extents,
        longestMm,
        printer.bed[0],
        printer.bed[1],
        printer.bed[2],
        margin,
        baseMm
      ),
    [extents, longestMm, printer, margin, baseMm]
  );

  // a previous slice becomes stale when settings change
  useEffect(() => {
    setReport(null);
    setZipUrl((u) => {
      if (u) URL.revokeObjectURL(u);
      return null;
    });
  }, [longestMm, printer, margin, baseMm, waterMm]);

  async function generate() {
    setErr(null);
    setSlicing(true);
    try {
      const { report: rep, zipBlob } = await tileModelAsync(
        model.buildings,
        model.selection,
        model.params,
        model.water,
        {
          targetLongMm: longestMm,
          bedW: printer.bed[0],
          bedH: printer.bed[1],
          bedZ: printer.bed[2],
          margin,
          baseThicknessMm: baseMm,
          waterThicknessMm: waterMm,
          printerName: `${printer.brand} ${printer.name}`,
        }
      );
      setReport(rep);
      setZipUrl(URL.createObjectURL(zipBlob));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Tiling failed");
    } finally {
      setSlicing(false);
    }
  }

  function setLongestFromInput(v: number) {
    setLongestMm(Math.max(20, v * TO_MM[unit]));
  }
  const displayLongest = +(longestMm / TO_MM[unit]).toFixed(unit === "in" ? 2 : 1);

  return (
    <div className="absolute inset-0 flex">
      {/* ---- left: controls ---- */}
      <div className="flex w-[420px] shrink-0 flex-col overflow-y-auto border-r border-edge bg-panel/95 p-6">
        <button
          onClick={onBack}
          className="mb-4 flex w-fit items-center gap-1 text-xs font-medium text-slate-400 transition hover:text-accent"
        >
          <ChevronLeft size={14} /> Back to model
        </button>

        <h2 className="text-sm font-bold uppercase tracking-wider text-accent">
          3 · Size &amp; tile for printing
        </h2>
        <p className="mt-1 text-[12px] leading-relaxed text-slate-400">
          Pick your printer and how big the finished city should be. We split it
          into bed-sized tiles you print and assemble.
        </p>

        {/* printer */}
        <SectionLabel icon={Printer}>3D printer</SectionLabel>
        <select
          value={printerId}
          onChange={(e) => setPrinterId(e.target.value)}
          className="w-full rounded-lg border border-edge bg-ink/60 px-3 py-2.5 text-sm text-slate-100 focus:border-accent focus:outline-none"
        >
          {groupByBrand(PRINTERS).map(([brand, list]) => (
            <optgroup key={brand} label={brand}>
              {list.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} — {p.bed[0]}×{p.bed[1]}×{p.bed[2]} mm
                  {p.popular ? "  ★" : ""}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <p className="mt-1.5 text-[11px] text-slate-500">
          Build volume{" "}
          <span className="font-mono text-slate-300">
            {printer.bed[0]} × {printer.bed[1]} × {printer.bed[2]} mm
          </span>
          . A {margin} mm safety margin is reserved per tile, so each piece is at
          most {printer.bed[0] - margin}×{printer.bed[1] - margin} mm.
        </p>

        {/* size */}
        <SectionLabel icon={Ruler}>Finished size (longest side)</SectionLabel>
        <div className="flex gap-2">
          <input
            type="number"
            value={displayLongest}
            onChange={(e) => setLongestFromInput(parseFloat(e.target.value) || 0)}
            className="w-full rounded-lg border border-edge bg-ink/60 px-3 py-2.5 text-sm text-slate-100 focus:border-accent focus:outline-none"
          />
          <div className="flex overflow-hidden rounded-lg border border-edge">
            {(["mm", "cm", "in"] as Unit[]).map((u) => (
              <button
                key={u}
                onClick={() => setUnit(u)}
                className={[
                  "px-3 text-xs font-semibold transition",
                  unit === u
                    ? "bg-accent text-ink"
                    : "bg-ink/60 text-slate-400 hover:text-slate-200",
                ].join(" ")}
              >
                {u}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {SIZE_PRESETS.map((sp) => (
            <button
              key={sp.label}
              onClick={() => setLongestMm(sp.longest)}
              className={[
                "rounded-md border px-2 py-1 text-[11px] transition",
                longestMm === sp.longest
                  ? "border-accent bg-accent/15 text-accent"
                  : "border-edge bg-edge/40 text-slate-300 hover:border-accent",
              ].join(" ")}
            >
              {sp.label} · {sp.longest >= 1000 ? `${sp.longest / 1000} m` : `${sp.longest} mm`}
            </button>
          ))}
        </div>

        {/* margin */}
        <SectionLabel icon={Layers}>Per-tile safety margin</SectionLabel>
        <div className="flex items-center gap-3">
          <input
            type="range"
            min={0}
            max={20}
            step={1}
            value={margin}
            onChange={(e) => setMargin(parseInt(e.target.value))}
            className="w-full accent-accent"
          />
          <span className="w-12 text-right font-mono text-sm text-accent">
            {margin} mm
          </span>
        </div>

        {/* base */}
        <SectionLabel icon={Layers}>Base thickness</SectionLabel>
        <div className="flex items-center gap-3">
          <input
            type="range"
            min={0}
            max={15}
            step={0.5}
            value={baseMm}
            onChange={(e) => setBaseMm(parseFloat(e.target.value))}
            className="w-full accent-accent"
          />
          <span className="w-14 text-right font-mono text-sm text-accent">
            {baseMm} mm
          </span>
        </div>
        <p className="mt-1 text-[11px] text-slate-500">
          A solid foundation in the shape of your original selection, under the
          whole print (split across tiles). Set to 0 for no base.
        </p>

        {hasWater && (
          <>
            <SectionLabel icon={Waves}>Water thickness</SectionLabel>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={0}
                max={15}
                step={0.5}
                value={waterMm}
                onChange={(e) => setWaterMm(parseFloat(e.target.value))}
                className="w-full accent-accent"
              />
              <span className="w-14 text-right font-mono text-sm text-accent">
                {waterMm} mm
              </span>
            </div>
            <p className="mt-1 text-[11px] text-slate-500">
              Rivers, bays &amp; other water (shown in blue) get their own
              thickness — lower it to recess water below the land, or 0 to cut it
              out entirely.
            </p>
          </>
        )}

        {err && (
          <p className="mt-4 flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            <AlertTriangle size={14} /> {err}
          </p>
        )}

        <button
          onClick={generate}
          disabled={slicing || !plan}
          className="mt-5 flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3 text-sm font-bold text-ink transition hover:bg-accent2 disabled:opacity-40"
        >
          {slicing ? (
            <>
              <Loader2 size={16} className="animate-spin" /> Slicing into tiles…
            </>
          ) : (
            <>
              <Scissors size={16} /> Generate {plan.tile_count} printable tiles
            </>
          )}
        </button>

        {report && <ReportPanel report={report} zipUrl={zipUrl} />}
      </div>

      {/* ---- right: realtime 3D bed preview ---- */}
      <div className="relative flex-1 bg-ink">
        <BedViewer
          geometry={model.geometry}
          land={model.land}
          waterBase={model.waterBase}
          plan={plan}
          bedW={printer.bed[0]}
          bedH={printer.bed[1]}
          margin={margin}
          baseMm={baseMm}
          waterMm={waterMm}
        />
        <div className="pointer-events-none absolute bottom-4 left-4 flex items-center gap-1.5 rounded-full border border-edge bg-panel/90 px-3 py-1.5 text-[11px] text-slate-400 backdrop-blur">
          <Move3d size={12} /> Drag-rotate · scroll-zoom · right-drag-pan
        </div>

        {/* stats — bottom-right overlay on the viewer */}
        <div className="absolute bottom-4 right-4 z-10 w-[280px] rounded-xl border border-edge bg-panel/90 p-3 backdrop-blur">
          <PlanSummary plan={plan} printer={printer} />
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ bits */

function SectionLabel({
  icon: Icon,
  children,
}: {
  icon: typeof Printer;
  children: React.ReactNode;
}) {
  return (
    <p className="mb-2 mt-5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
      <Icon size={13} /> {children}
    </p>
  );
}

function PlanSummary({ plan, printer }: { plan: GridPlan; printer: PrinterT }) {
  return (
    <div className="grid grid-cols-3 gap-2">
      <MiniStat label="Tiles" value={`${plan.num_x}×${plan.num_y}`} sub={`${plan.tile_count} total`} />
      <MiniStat
        label="Each tile"
        value={`${plan.tile_w_mm}×${plan.tile_h_mm}`}
        sub="mm"
      />
      <MiniStat
        label="Model height"
        value={`${plan.model_z_mm}`}
        sub="mm"
        warn={!plan.z_fits}
      />
      <div className="col-span-3">
        {plan.z_fits ? (
          <p className="flex items-center gap-1.5 text-[11px] text-emerald-400">
            <CheckCircle2 size={13} /> Height fits the {printer.name}&apos;s{" "}
            {printer.bed[2]} mm Z. Each tile prints in one piece.
          </p>
        ) : (
          <p className="flex items-start gap-1.5 text-[11px] text-amber-400">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            Model is {plan.model_z_mm} mm tall but the {printer.name} only has{" "}
            {printer.bed[2]} mm of Z height. Reduce the finished size, lower the
            vertical exaggeration, or pick a taller printer.
          </p>
        )}
      </div>
    </div>
  );
}

function MiniStat({
  label,
  value,
  sub,
  warn,
}: {
  label: string;
  value: string;
  sub?: string;
  warn?: boolean;
}) {
  return (
    <div
      className={[
        "rounded-xl border bg-ink/50 p-2.5",
        warn ? "border-amber-500/50" : "border-edge",
      ].join(" ")}
    >
      <div className="text-[9px] uppercase tracking-wide text-slate-500">
        {label}
      </div>
      <div className="font-mono text-sm font-semibold text-slate-100">
        {value}
      </div>
      {sub && <div className="text-[9px] text-slate-500">{sub}</div>}
    </div>
  );
}

function ReportPanel({ report, zipUrl }: { report: TileReport; zipUrl: string | null }) {
  const ok = report.tiles;
  return (
    <div className="mt-5 rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-4">
      <div className="flex items-center gap-2 text-sm font-semibold text-emerald-400">
        <CheckCircle2 size={16} /> {ok.length} tiles ready
      </div>
      {zipUrl && (
        <a
          href={zipUrl}
          download="city_tiles.zip"
          className="mt-3 flex items-center justify-center gap-2 rounded-lg bg-emerald-500 px-3 py-2.5 text-sm font-bold text-ink transition hover:bg-emerald-400"
        >
          <Download size={15} /> Download all tiles (.zip)
        </a>
      )}
      <div className="mt-3 max-h-44 overflow-y-auto rounded-lg border border-edge">
        <table className="w-full text-[11px]">
          <thead className="sticky top-0 bg-panel text-slate-500">
            <tr>
              <th className="px-2 py-1.5 text-left">Tile</th>
              <th className="px-2 py-1.5 text-right">Size (mm)</th>
              <th className="px-2 py-1.5 text-right">Tris</th>
            </tr>
          </thead>
          <tbody className="font-mono text-slate-300">
            {ok.map((t) => (
              <tr key={t.name} className="border-t border-edge">
                <td className="px-2 py-1 text-accent">
                  {t.col}_{t.row}
                </td>
                <td className="px-2 py-1 text-right">
                  {`${t.size_mm[0]}×${t.size_mm[1]}×${t.size_mm[2]}`}
                </td>
                <td className="px-2 py-1 text-right">
                  {t.triangles.toLocaleString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function groupByBrand(printers: PrinterT[]): [string, PrinterT[]][] {
  const map = new Map<string, PrinterT[]>();
  for (const p of printers) {
    if (!map.has(p.brand)) map.set(p.brand, []);
    map.get(p.brand)!.push(p);
  }
  return Array.from(map.entries());
}
