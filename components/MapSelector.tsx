"use client";

import { useEffect, useRef, useState } from "react";
import mapboxgl from "mapbox-gl";
import MapboxDraw from "@mapbox/mapbox-gl-draw";
import * as turf from "@turf/turf";
import {
  Square,
  Spline,
  Trash2,
  Sparkles,
  Waves,
  Building2,
  Info,
  Circle,
  Hexagon,
  Triangle,
  Pentagon,
  RotateCw,
  Maximize2,
  Move,
  Search,
  Loader2,
  X,
  MapPin,
} from "lucide-react";
import DrawRectangle from "./DrawRectangleMode";
import Freehand from "./FreehandMode";
import type { SynthParams } from "@/lib/synth";

type Tool = "rectangle" | "freeform" | null;
type ShapeKind = "circle" | "hexagon" | "triangle" | "pentagon";

const SHAPES: { kind: ShapeKind; label: string; icon: typeof Circle }[] = [
  { kind: "circle", label: "Circle", icon: Circle },
  { kind: "hexagon", label: "Hexagon", icon: Hexagon },
  { kind: "triangle", label: "Triangle", icon: Triangle },
  { kind: "pentagon", label: "Pentagon", icon: Pentagon },
];

// Build a parametric shape (lon/lat) centered at `center`, radius in km, rotated.
function makeShape(
  kind: ShapeKind,
  center: [number, number],
  radiusKm: number,
  rotationDeg: number
): GeoJSON.Feature {
  if (kind === "circle") {
    return turf.circle(center, radiusKm, { steps: 72, units: "kilometers" }) as GeoJSON.Feature;
  }
  const n = kind === "triangle" ? 3 : kind === "pentagon" ? 5 : 6;
  const pts: number[][] = [];
  for (let i = 0; i < n; i++) {
    const bearing = rotationDeg + (i * 360) / n;
    pts.push(turf.destination(center, radiusKm, bearing, { units: "kilometers" }).geometry.coordinates);
  }
  pts.push(pts[0]);
  return turf.polygon([pts]) as GeoJSON.Feature;
}

// Static borough boundaries (shipped in public/nyc/boundaries/).
async function fetchBoundary(id: string): Promise<GeoJSON.Feature> {
  const res = await fetch(`/nyc/boundaries/${id}.geojson`);
  if (!res.ok) throw new Error(`Boundary for ${id} not found`);
  return res.json();
}

const TOKEN = process.env.NEXT_PUBLIC_MAPBOX_TOKEN || "";

const BOROUGHS = [
  { name: "Manhattan", id: "manhattan" },
  { name: "Brooklyn", id: "brooklyn" },
  { name: "Queens", id: "queens" },
  { name: "The Bronx", id: "bronx" },
  { name: "Staten Island", id: "staten_island" },
];

type Props = {
  selection: GeoJSON.Feature | null;
  onSelect: (g: GeoJSON.Feature | null) => void;
  params: SynthParams;
  onParamsChange: (p: SynthParams) => void;
  onGenerate: () => void;
  busy: boolean;
};

export default function MapSelector({
  selection,
  onSelect,
  params,
  onParamsChange,
  onGenerate,
  busy,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const drawRef = useRef<MapboxDraw | null>(null);
  const [areaKm2, setAreaKm2] = useState(0);
  const [loadingBoundary, setLoadingBoundary] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>(null);
  const [activeBorough, setActiveBorough] = useState<string | null>(null);
  // parametric shape (circle/hexagon/…): live params in a ref (for map drag
  // handlers) mirrored to state (for the controls UI).
  const shapeRef = useRef<{
    kind: ShapeKind;
    center: [number, number];
    radiusKm: number;
    rotation: number;
  } | null>(null);
  const draggingShape = useRef(false);
  const applyShapeRef = useRef<() => void>(() => {});
  const [shapeKind, setShapeKind] = useState<ShapeKind | null>(null);
  const [shapeRadiusKm, setShapeRadiusKm] = useState(0.7);
  const [shapeRotation, setShapeRotation] = useState(0);

  // -------------------------------------------------------------- init map
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    if (!TOKEN) {
      setMapError("Missing NEXT_PUBLIC_MAPBOX_TOKEN — restart the dev server.");
      return;
    }
    mapboxgl.accessToken = TOKEN;

    const map = new mapboxgl.Map({
      container: containerRef.current,
      style: "mapbox://styles/mapbox/dark-v11",
      center: [-73.9712, 40.7831],
      zoom: 11.5,
      pitch: 0,
    });
    mapRef.current = map;

    // Only treat errors BEFORE the map loads as fatal (token/WebGL/style).
    // After load, log recoverable errors (e.g. transient draw/render) but keep
    // the map usable instead of blanking it.
    let mapLoaded = false;
    map.on("error", (e) => {
      // eslint-disable-next-line no-console
      console.error("Mapbox error:", e?.error || e);
      if (!mapLoaded) setMapError(e?.error?.message || "Mapbox failed to load.");
    });

    // the container is sized by flexbox; force a resize once laid out so the
    // map never initializes at 0×0 (the usual "blank map" cause).
    // the container is sized by flexbox; force a resize once laid out so the
    // map never initializes at 0×0.
    const resize = () => map.resize();
    requestAnimationFrame(resize);
    setTimeout(resize, 200);
    const ro = new ResizeObserver(resize);
    ro.observe(containerRef.current);

    const draw = new MapboxDraw({
      displayControlsDefault: false,
      modes: {
        ...MapboxDraw.modes,
        draw_rectangle: DrawRectangle,
        freehand: Freehand,
      },
      styles: drawStyles,
    });
    drawRef.current = draw;
    map.addControl(draw as unknown as mapboxgl.IControl, "top-right");
    // zoom/compass to bottom-right so they don't collide with the search box
    map.addControl(new mapboxgl.NavigationControl(), "bottom-right");

    const sync = () => {
      const fc = draw.getAll();
      if (fc.features.length === 0) {
        onSelect(null);
        setAreaKm2(0);
        return;
      }
      // keep only the most recent feature => single selection
      const last = fc.features[fc.features.length - 1];
      if (fc.features.length > 1) {
        draw.deleteAll();
        draw.add(last);
      }
      clearBoundaryLayer(map);
      setActiveBorough(null);
      onSelect(last as GeoJSON.Feature);
      setAreaKm2(turf.area(last as GeoJSON.Feature) / 1e6);
    };

    map.on("draw.create", sync);
    map.on("draw.update", sync);
    map.on("draw.delete", () => {
      onSelect(null);
      setAreaKm2(0);
    });
    // keep the toolbar highlight in sync with the active draw mode
    map.on("draw.modechange", (e: { mode: string }) => {
      setTool(
        e.mode === "draw_rectangle"
          ? "rectangle"
          : e.mode === "freehand"
          ? "freeform"
          : null
      );
    });
    // drag-to-move for parametric shapes
    map.on("mousedown", "shape-fill", () => {
      if (!shapeRef.current) return;
      draggingShape.current = true;
      map.dragPan.disable();
    });
    map.on("mousemove", (e) => {
      if (!draggingShape.current || !shapeRef.current) return;
      shapeRef.current.center = [e.lngLat.lng, e.lngLat.lat];
      applyShapeRef.current();
    });
    map.on("mouseup", () => {
      if (draggingShape.current) {
        draggingShape.current = false;
        map.dragPan.enable();
      }
    });
    map.on("mouseenter", "shape-fill", () => (map.getCanvas().style.cursor = "move"));
    map.on("mouseleave", "shape-fill", () => (map.getCanvas().style.cursor = ""));

    map.on("load", () => {
      mapLoaded = true;
      setReady(true);
      map.resize();
    });

    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // -------------------------------------------------------------- actions
  // Clicking an already-active tool toggles it back off (re-enables panning).
  function toggleRectangle() {
    if (tool === "rectangle") {
      drawRef.current?.changeMode("simple_select");
      setTool(null);
      return;
    }
    drawRef.current?.deleteAll();
    setActiveBorough(null);
    clearShape();
    drawRef.current?.changeMode("draw_rectangle" as never);
    setTool("rectangle");
  }
  function toggleFreeform() {
    if (tool === "freeform") {
      drawRef.current?.changeMode("simple_select");
      setTool(null);
      return;
    }
    drawRef.current?.deleteAll();
    setActiveBorough(null);
    clearShape();
    drawRef.current?.changeMode("freehand" as never);
    setTool("freeform");
  }
  function clearAll() {
    drawRef.current?.changeMode("simple_select");
    drawRef.current?.deleteAll();
    if (mapRef.current) clearBoundaryLayer(mapRef.current);
    clearShape();
    setTool(null);
    setActiveBorough(null);
    onSelect(null);
    setAreaKm2(0);
  }

  async function selectBorough(id: string, name: string) {
    if (!mapRef.current) return;
    // leave any active draw tool and re-enable panning
    drawRef.current?.changeMode("simple_select");
    setTool(null);
    clearShape();
    setLoadingBoundary(name);
    try {
      const feat = await fetchBoundary(id);
      drawRef.current?.deleteAll();
      const map = mapRef.current;
      clearBoundaryLayer(map);
      map.addSource("sel-boundary", { type: "geojson", data: feat });
      map.addLayer({
        id: "sel-boundary-fill",
        type: "fill",
        source: "sel-boundary",
        paint: { "fill-color": "#38bdf8", "fill-opacity": 0.18 },
      });
      map.addLayer({
        id: "sel-boundary-line",
        type: "line",
        source: "sel-boundary",
        paint: { "line-color": "#38bdf8", "line-width": 2 },
      });
      const bbox = turf.bbox(feat as turf.AllGeoJSON) as [
        number,
        number,
        number,
        number
      ];
      map.fitBounds(bbox, { padding: 60, duration: 800 });
      setActiveBorough(name);
      onSelect(feat);
      setAreaKm2(turf.area(feat as GeoJSON.Feature) / 1e6);
    } catch (e) {
      alert(e instanceof Error ? e.message : "Failed to load boundary");
    } finally {
      setLoadingBoundary(null);
    }
  }

  // ---- parametric shapes (circle/hexagon/triangle/pentagon) ----
  function renderShape(feat: GeoJSON.Feature) {
    const map = mapRef.current;
    if (!map) return;
    const src = map.getSource("shape-src") as mapboxgl.GeoJSONSource | undefined;
    if (src) {
      src.setData(feat as GeoJSON.Feature);
    } else {
      map.addSource("shape-src", { type: "geojson", data: feat });
      map.addLayer({ id: "shape-fill", type: "fill", source: "shape-src", paint: { "fill-color": "#38bdf8", "fill-opacity": 0.18 } });
      map.addLayer({ id: "shape-line", type: "line", source: "shape-src", paint: { "line-color": "#38bdf8", "line-width": 2 } });
    }
  }
  function clearShape() {
    const map = mapRef.current;
    if (map) {
      for (const id of ["shape-fill", "shape-line"]) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource("shape-src")) map.removeSource("shape-src");
    }
    shapeRef.current = null;
    setShapeKind(null);
  }
  function applyShape() {
    const s = shapeRef.current;
    if (!s) return;
    const feat = makeShape(s.kind, s.center, s.radiusKm, s.rotation);
    renderShape(feat);
    onSelect(feat);
    setAreaKm2(turf.area(feat as GeoJSON.Feature) / 1e6);
  }
  applyShapeRef.current = applyShape;

  function startShape(kind: ShapeKind) {
    const map = mapRef.current;
    if (!map) return;
    if (shapeKind === kind) {
      clearShape();
      onSelect(null);
      setAreaKm2(0);
      return;
    }
    // leave other tools/selections
    drawRef.current?.changeMode("simple_select");
    drawRef.current?.deleteAll();
    clearBoundaryLayer(map);
    setTool(null);
    setActiveBorough(null);
    const c = map.getCenter();
    shapeRef.current = { kind, center: [c.lng, c.lat], radiusKm: shapeRadiusKm, rotation: shapeRotation };
    setShapeKind(kind);
    applyShape();
  }
  function setShapeSize(km: number) {
    setShapeRadiusKm(km);
    if (shapeRef.current) {
      shapeRef.current.radiusKm = km;
      applyShape();
    }
  }
  function setShapeRot(deg: number) {
    setShapeRotation(deg);
    if (shapeRef.current) {
      shapeRef.current.rotation = deg;
      applyShape();
    }
  }

  // boroughs are large but load instantly from a pre-baked massing model, so
  // the "large area" warning only applies to free-drawn selections.
  const tooBig = areaKm2 > 12 && !activeBorough;
  const hasSelection = !!selection;

  return (
    <div className="absolute inset-0">
      <div ref={containerRef} className="h-full w-full" />

      {mapError && (
        <div className="absolute left-0 top-0 z-20 flex h-full w-full items-center justify-center p-8">
          <div className="max-w-md rounded-xl border border-red-500/40 bg-panel p-5 text-sm text-red-300">
            <p className="font-semibold">Map failed to load</p>
            <p className="mt-1 text-red-300/80">{mapError}</p>
          </div>
        </div>
      )}

      {/* address search — top right */}
      {ready && <AddressSearch mapRef={mapRef} />}

      {/* control panel */}
      <div className="absolute left-4 top-4 z-10 flex max-h-[calc(100%-2rem)] w-[340px] flex-col gap-4 overflow-y-auto rounded-2xl border border-edge bg-panel/95 p-5 shadow-2xl backdrop-blur">
        <div>
          <h2 className="text-sm font-bold uppercase tracking-wider text-accent">
            1 · Choose an area
          </h2>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-400">
            Pick a tool, then <span className="text-slate-200">click-drag</span>{" "}
            on the map to draw. Or click a whole borough. Buildings inside your
            selection are pulled live from OpenStreetMap.
          </p>
        </div>

        {/* draw tools */}
        <div className="grid grid-cols-3 gap-2">
          <ToolButton
            icon={Square}
            label="Rectangle"
            onClick={toggleRectangle}
            active={tool === "rectangle"}
          />
          <ToolButton
            icon={Spline}
            label="Freeform"
            onClick={toggleFreeform}
            active={tool === "freeform"}
          />
          <ToolButton icon={Trash2} label="Clear" onClick={clearAll} danger />
        </div>

        {tool && (
          <div className="-mt-2 flex items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/10 px-2.5 py-1.5 text-[11px] text-accent">
            <Info size={12} />
            {tool === "rectangle"
              ? "Click-drag on the map to draw a box. Panning is off."
              : "Click-drag on the map to trace a shape. Panning is off."}
          </div>
        )}

        {/* parametric shapes */}
        <div>
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Shapes
          </p>
          <div className="grid grid-cols-4 gap-2">
            {SHAPES.map((s) => (
              <ToolButton
                key={s.kind}
                icon={s.icon}
                label={s.label}
                onClick={() => startShape(s.kind)}
                active={shapeKind === s.kind}
              />
            ))}
          </div>
        </div>

        {/* shape transform controls */}
        {shapeKind && (
          <div className="space-y-3 rounded-xl border border-accent/40 bg-accent/5 p-3">
            <p className="flex items-center gap-1.5 text-[11px] text-accent">
              <Move size={12} /> Drag the shape on the map to move it.
            </p>
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px]">
                <span className="flex items-center gap-1.5 text-slate-300">
                  <Maximize2 size={12} /> Size
                </span>
                <span className="font-mono text-accent">
                  {shapeRadiusKm < 1 ? `${Math.round(shapeRadiusKm * 1000)} m` : `${shapeRadiusKm.toFixed(1)} km`}
                </span>
              </div>
              <input
                type="range"
                min={0.1}
                max={5}
                step={0.05}
                value={shapeRadiusKm}
                onChange={(e) => setShapeSize(parseFloat(e.target.value))}
                className="w-full accent-accent"
              />
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px]">
                <span className="flex items-center gap-1.5 text-slate-300">
                  <RotateCw size={12} /> Rotation
                </span>
                <span className="font-mono text-accent">{shapeRotation}°</span>
              </div>
              <input
                type="range"
                min={0}
                max={360}
                step={1}
                value={shapeRotation}
                onChange={(e) => setShapeRot(parseFloat(e.target.value))}
                className="w-full accent-accent"
              />
            </div>
          </div>
        )}

        {/* boroughs */}
        <div>
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Quick select borough
          </p>
          <div className="flex flex-wrap gap-2">
            {BOROUGHS.map((b) => (
              <button
                key={b.name}
                onClick={() => selectBorough(b.id, b.name)}
                disabled={!ready || loadingBoundary !== null}
                className={[
                  "rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50",
                  activeBorough === b.name
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-edge bg-edge/40 text-slate-200 hover:border-accent hover:text-accent",
                ].join(" ")}
              >
                {loadingBoundary === b.name ? "Loading…" : b.name}
              </button>
            ))}
          </div>
        </div>

        {/* area readout */}
        <div className="rounded-xl border border-edge bg-ink/50 p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-400">Selected area</span>
            <span className="font-mono font-semibold text-slate-100">
              {hasSelection ? `${areaKm2.toFixed(2)} km²` : "—"}
            </span>
          </div>
          {tooBig && (
            <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-snug text-amber-400">
              <Info size={13} className="mt-0.5 shrink-0" />
              Large area — extraction may take a while or hit Overpass limits.
              Consider a smaller selection.
            </p>
          )}
        </div>

        <p className="-mt-1 text-[11px] leading-relaxed text-slate-500">
          Tune building detail, height &amp; more in the next step.
        </p>

        <button
          onClick={onGenerate}
          disabled={!hasSelection || busy}
          className="flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3 text-sm font-bold text-ink transition hover:bg-accent2 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Sparkles size={16} />
          {busy ? "Synthesizing…" : "Generate 3D model"}
        </button>

        <p className="flex items-center gap-1.5 text-[10px] text-slate-500">
          <Building2 size={11} /> Data © OpenStreetMap contributors
        </p>
      </div>
    </div>
  );
}

// --------------------------------------------------- address search (geocoder)
type GeoResult = { name: string; center: [number, number]; bbox?: number[] };

function AddressSearch({
  mapRef,
}: {
  mapRef: React.RefObject<mapboxgl.Map | null>;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<GeoResult[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  // debounced forward-geocode against the Mapbox Geocoding API
  useEffect(() => {
    if (q.trim().length < 3) {
      setResults([]);
      setOpen(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const url =
          `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(q)}.json` +
          `?access_token=${TOKEN}&autocomplete=true&limit=5&proximity=-73.9712,40.7831`;
        const r = await fetch(url);
        const j = await r.json();
        setResults(
          (j.features || []).map((f: any) => ({
            name: f.place_name as string,
            center: f.center as [number, number],
            bbox: f.bbox as number[] | undefined,
          }))
        );
        setOpen(true);
      } catch {
        setResults([]);
      } finally {
        setLoading(false);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  // close the dropdown when clicking outside
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  function go(r: GeoResult) {
    const map = mapRef.current;
    if (!map) return;
    if (r.bbox && r.bbox.length === 4) {
      map.fitBounds(r.bbox as [number, number, number, number], {
        padding: 80,
        duration: 1000,
        maxZoom: 16,
      });
    } else {
      map.flyTo({ center: r.center, zoom: 15, duration: 1000 });
    }
    setQ(r.name);
    setOpen(false);
  }

  return (
    <div ref={boxRef} className="absolute right-4 top-4 z-10 w-[320px]">
      <div className="flex items-center gap-2 rounded-xl border border-edge bg-panel/95 px-3 py-2.5 shadow-2xl backdrop-blur focus-within:border-accent">
        <Search size={15} className="shrink-0 text-slate-400" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onFocus={() => results.length > 0 && setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && results[0]) go(results[0]);
            if (e.key === "Escape") setOpen(false);
          }}
          placeholder="Search any address or place…"
          className="w-full bg-transparent text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none"
        />
        {loading ? (
          <Loader2 size={14} className="shrink-0 animate-spin text-slate-400" />
        ) : (
          q && (
            <button
              onClick={() => {
                setQ("");
                setResults([]);
                setOpen(false);
              }}
              aria-label="Clear search"
            >
              <X size={14} className="shrink-0 text-slate-400 transition hover:text-slate-200" />
            </button>
          )
        )}
      </div>
      {open && results.length > 0 && (
        <div className="mt-1.5 overflow-hidden rounded-xl border border-edge bg-panel/95 shadow-2xl backdrop-blur">
          {results.map((r, i) => (
            <button
              key={i}
              onClick={() => go(r)}
              className="flex w-full items-start gap-2 border-b border-edge/60 px-3 py-2.5 text-left text-[12px] leading-snug text-slate-200 transition last:border-0 hover:bg-accent/10 hover:text-accent"
            >
              <MapPin size={13} className="mt-0.5 shrink-0 text-slate-400" />
              <span>{r.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- helpers
function clearBoundaryLayer(map: mapboxgl.Map) {
  for (const id of ["sel-boundary-fill", "sel-boundary-line"]) {
    if (map.getLayer(id)) map.removeLayer(id);
  }
  if (map.getSource("sel-boundary")) map.removeSource("sel-boundary");
}

function ToolButton({
  icon: Icon,
  label,
  onClick,
  danger,
  active,
}: {
  icon: typeof Square;
  label: string;
  onClick: () => void;
  danger?: boolean;
  active?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={[
        "flex flex-col items-center gap-1 rounded-lg border px-2 py-2.5 text-[11px] font-medium transition",
        active
          ? "border-accent bg-accent text-ink"
          : danger
          ? "border-edge bg-edge/40 text-slate-300 hover:border-red-500 hover:text-red-400"
          : "border-edge bg-edge/40 text-slate-200 hover:border-accent hover:text-accent",
      ].join(" ")}
    >
      <Icon size={16} />
      {label}
    </button>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  suffix,
  hint,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  hint?: string;
  onChange: (v: number) => void;
}) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[11px]">
        <span className="text-slate-300">{label}</span>
        <span className="font-mono text-accent">
          {value}
          {suffix}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full accent-accent"
      />
      {hint && <p className="mt-1 text-[10px] text-slate-500">{hint}</p>}
    </div>
  );
}

function Toggle({
  icon: Icon,
  label,
  hint,
  checked,
  onChange,
}: {
  icon: typeof Waves;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2">
      <input
        type="checkbox"
        checked={checked}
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

// Draw style: cyan selection to match the UI.
const drawStyles: object[] = [
  {
    id: "gl-draw-polygon-fill",
    type: "fill",
    filter: ["all", ["==", "$type", "Polygon"]],
    paint: { "fill-color": "#38bdf8", "fill-opacity": 0.18 },
  },
  {
    id: "gl-draw-polygon-stroke",
    type: "line",
    filter: ["all", ["==", "$type", "Polygon"]],
    paint: { "line-color": "#38bdf8", "line-width": 2 },
  },
  {
    id: "gl-draw-vertex",
    type: "circle",
    filter: ["all", ["==", "meta", "vertex"], ["==", "$type", "Point"]],
    paint: {
      "circle-radius": 5,
      "circle-color": "#fff",
      "circle-stroke-color": "#38bdf8",
      "circle-stroke-width": 2,
    },
  },
  {
    id: "gl-draw-line",
    type: "line",
    filter: ["all", ["==", "$type", "LineString"]],
    paint: { "line-color": "#38bdf8", "line-width": 2, "line-dasharray": [2, 2] },
  },
];
