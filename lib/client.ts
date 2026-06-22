// Orchestrator (main thread, no backend): decide the cheapest data source,
// then synthesize in a Web Worker.
//
//   selection ⊆ NYC coverage ? -> FlatGeobuf bbox range-fetch (cached)
//                              : -> Overpass (browser)
//   -> Web Worker synth -> THREE.BufferGeometry (height-colored)
import * as THREE from "three";
import {
  nycCovers,
  nearNyc,
  loadNycBuildings,
  loadNycWater,
  loadNycMassing,
  boroughIdOf,
  estimateBuildingCount,
} from "./nyc";
import { fetchOsmBuildings } from "./osm";
import type { SynthParams, SynthStats, FlatPoly } from "./synth";

// Above this many buildings, per-building synthesis is too heavy for the browser
// (fetch/parse + millions of triangles). Whole boroughs use a pre-baked massing
// grid instead; other selections above the budget are rejected with guidance.
export const BUILDING_BUDGET = 60000;

// Borough massing is pre-aggregated: each cell is already one box, so disable
// clustering/parts/simplification (z-exaggeration still applies).
function tooLargeError(est: number): Error {
  return new Error(
    `This area covers roughly ${est.toLocaleString()} buildings — too many to ` +
      `build in the browser. Zoom in and select a smaller area, or use a borough ` +
      `quick-select button (whole boroughs load an instant pre-built model).`
  );
}

function massingParams(p: SynthParams): SynthParams {
  return {
    ...p,
    cluster_distance: 0,
    simplify_tolerance: 0,
    include_parts: false,
    fill_courtyards: false,
    fill_holes: true,
  };
}

export type GenerateResult = {
  geometry: THREE.BufferGeometry;
  land: FlatPoly[]; // crop − water (centred metres) — land base
  waterBase: FlatPoly[]; // crop ∩ water (centred metres) — water base
  stats: SynthStats;
  // kept so quality changes / the tiler reuse the exact same data (no refetch)
  buildings: GeoJSON.FeatureCollection;
  water: GeoJSON.FeatureCollection | null;
  selection: GeoJSON.Feature;
  params: SynthParams;
};

// soft guard: above this, warn that it'll be heavy (suggest a precomputed borough)
export const HEAVY_BUILDING_COUNT = 20000;

let _worker: Worker | null = null;
let _seq = 0;
const _pending = new Map<
  number,
  { resolve: (v: any) => void; reject: (e: Error) => void }
>();

function getWorker(): Worker {
  if (!_worker) {
    _worker = new Worker(new URL("./worker.ts", import.meta.url));
    _worker.onmessage = (e: MessageEvent) => {
      const { id, ok, error } = e.data;
      const p = _pending.get(id);
      if (!p) return;
      _pending.delete(id);
      ok ? p.resolve(e.data) : p.reject(new Error(error));
    };
    _worker.onerror = (e) => {
      for (const p of _pending.values()) p.reject(new Error(e.message || "Worker error"));
      _pending.clear();
    };
  }
  return _worker;
}

type WorkerOut = {
  pos: Float32Array;
  nor: Float32Array;
  col: Float32Array;
  land: FlatPoly[];
  waterBase: FlatPoly[];
  stats: SynthStats;
};

function runWorker(payload: Record<string, unknown>): Promise<WorkerOut> {
  const id = ++_seq;
  const w = getWorker();
  return new Promise((resolve, reject) => {
    _pending.set(id, { resolve, reject });
    w.postMessage({ id, ...payload });
  });
}

function buildGeometry(o: WorkerOut): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(o.pos, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(o.nor, 3));
  g.setAttribute("color", new THREE.BufferAttribute(o.col, 3));
  g.computeBoundingBox();
  return g;
}

export type Stage = (msg: string) => void;

export async function generate(
  selection: GeoJSON.Feature,
  params: SynthParams,
  onStage?: Stage
): Promise<GenerateResult> {
  onStage?.("Locating selection");
  let buildings: GeoJSON.FeatureCollection;
  let water: GeoJSON.FeatureCollection | null = null;
  let source: string;
  let effParams = params;

  const borough = boroughIdOf(selection);
  if (borough) {
    // whole borough -> instant pre-baked massing (avoids fetching 40-210 MB)
    onStage?.("Loading pre-built borough massing…");
    const massing = await loadNycMassing(borough);
    if (massing && massing.features.length) {
      buildings = massing;
      effParams = massingParams(params);
      source = "nyc-massing";
    } else {
      // massing missing -> fall back, but still guard against the huge fetch
      const est = await estimateBuildingCount(selection);
      if (est > BUILDING_BUDGET) throw tooLargeError(est);
      buildings = await loadNycBuildings(selection);
      source = "nyc-cache";
    }
  } else {
    const est = await estimateBuildingCount(selection);
    if (est > BUILDING_BUDGET) throw tooLargeError(est);
    if (await nycCovers(selection)) {
      onStage?.("Loading cached NYC buildings");
      buildings = await loadNycBuildings(selection);
      source = "nyc-cache";
    } else {
      onStage?.("Fetching OpenStreetMap buildings");
      buildings = await fetchOsmBuildings(selection);
      source = "osm";
    }
  }
  // load NYC water for the land/water base split whenever we're near NYC,
  // even on the OSM path (e.g. a selection that spills past the building cache).
  // (skip for borough massing: boundaries are already shoreline-clipped, so the
  //  union/difference/intersect would be costly and produce ~no water.)
  if (source !== "nyc-massing" && (await nearNyc(selection)))
    water = await loadNycWater();

  if (!buildings.features.length) {
    throw new Error("No buildings found in this selection — try a denser area.");
  }

  onStage?.(`Synthesizing ${buildings.features.length.toLocaleString()} buildings…`);
  const _t0 = performance.now();
  const o = await runWorker({ buildings, selection, params: effParams, water, source, preclipped: source === "nyc-massing" });
  console.log(`[perf] worker=${((performance.now() - _t0) / 1000).toFixed(1)}s tris=${o.stats.triangles}`);
  return { geometry: buildGeometry(o), land: o.land, waterBase: o.waterBase, stats: o.stats, buildings, water, selection, params: effParams };
}

/** Re-run synthesis at new params WITHOUT refetching data (fast quality changes). */
export async function resynthesize(
  prev: GenerateResult,
  params: SynthParams
): Promise<GenerateResult> {
  // borough massing is pre-aggregated; keep its fixed params (only z-exaggeration
  // meaningfully varies) so quality toggles don't re-cluster the grid.
  const source = prev.stats.source || "osm";
  const effParams = source === "nyc-massing" ? massingParams(params) : params;
  const o = await runWorker({
    buildings: prev.buildings,
    selection: prev.selection,
    params: effParams,
    water: prev.water,
    source,
    preclipped: source === "nyc-massing",
  });
  return {
    geometry: buildGeometry(o),
    land: o.land,
    waterBase: o.waterBase,
    stats: o.stats,
    buildings: prev.buildings,
    water: prev.water,
    selection: prev.selection,
    params: effParams,
  };
}
