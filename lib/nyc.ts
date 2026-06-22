// Static NYC data access — no backend, no range requests, no external storage.
// Buildings are a spatial grid of small GeoJSON chunks (public/nyc/buildings/).
// We read a manifest, work out which cells the selection overlaps, and fetch
// only those chunks (cached + parallel), then concat. Everything fits well
// under static-host per-file limits.
import * as turf from "@turf/turf";

const BASE = process.env.NEXT_PUBLIC_DATA_BASE || "/nyc";

type Manifest = {
  origin: [number, number];
  cell: number;
  cols: number;
  rows: number;
  count: number;
  tiles: string[];
  counts?: Record<string, number>; // per-cell building counts (size guard)
};

export const BOROUGH_IDS = new Set([
  "manhattan",
  "brooklyn",
  "queens",
  "bronx",
  "staten_island",
]);

/** If the selection is a whole-borough quick-select, return its id. */
export function boroughIdOf(selection: GeoJSON.Feature): string | null {
  const n = (selection.properties as Record<string, unknown> | null)?.name;
  return typeof n === "string" && BOROUGH_IDS.has(n) ? n : null;
}

type Massing = {
  origin: [number, number];
  cellLon: number;
  cellLat: number;
  cells: [number, number, number][]; // [col, row, height_m]
};
const _massing = new Map<string, Promise<GeoJSON.FeatureCollection | null>>();

let _coverage: Promise<GeoJSON.Feature | null> | null = null;
let _manifest: Promise<Manifest | null> | null = null;
let _water: Promise<GeoJSON.FeatureCollection> | null = null;
const _cellCache = new Map<string, Promise<GeoJSON.Feature[]>>();
let _tileSet: Set<string> | null = null;

export function loadCoverage(): Promise<GeoJSON.Feature | null> {
  if (!_coverage) {
    _coverage = fetch(`${BASE}/coverage.geojson`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return _coverage;
}

function loadManifest(): Promise<Manifest | null> {
  if (!_manifest) {
    _manifest = fetch(`${BASE}/buildings/manifest.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((m: Manifest | null) => {
        if (m) _tileSet = new Set(m.tiles);
        return m;
      })
      .catch(() => null);
  }
  return _manifest;
}

export async function nycCovers(selection: GeoJSON.Feature): Promise<boolean> {
  const cov = await loadCoverage();
  if (!cov) return false;
  try {
    return turf.booleanContains(cov as turf.AllGeoJSON as any, selection as any);
  } catch {
    return false;
  }
}

/** Cheap bbox test: is the selection anywhere near NYC? (decides whether to
 *  load the NYC water layer for the land/water base split). */
export async function nearNyc(selection: GeoJSON.Feature): Promise<boolean> {
  const cov = await loadCoverage();
  if (!cov) return false;
  try {
    const [aMinX, aMinY, aMaxX, aMaxY] = turf.bbox(cov as turf.AllGeoJSON);
    const [bMinX, bMinY, bMaxX, bMaxY] = turf.bbox(selection as turf.AllGeoJSON);
    return !(bMaxX < aMinX || bMinX > aMaxX || bMaxY < aMinY || bMinY > aMaxY);
  } catch {
    return false;
  }
}

function loadCell(key: string): Promise<GeoJSON.Feature[]> {
  let p = _cellCache.get(key);
  if (!p) {
    p = fetch(`${BASE}/buildings/${key}.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((fc: GeoJSON.FeatureCollection | null) => (fc ? fc.features : []))
      .catch(() => []);
    _cellCache.set(key, p);
  }
  return p;
}

export async function loadNycBuildings(
  selection: GeoJSON.Feature
): Promise<GeoJSON.FeatureCollection> {
  const m = await loadManifest();
  if (!m || !_tileSet) return turf.featureCollection([]) as GeoJSON.FeatureCollection;

  // bbox + small buffer so buildings near a cell edge aren't missed
  const [minX, minY, maxX, maxY] = turf.bbox(selection as turf.AllGeoJSON);
  const pad = m.cell * 0.1;
  const [ox, oy] = m.origin;
  const c0 = Math.floor((minX - pad - ox) / m.cell);
  const c1 = Math.floor((maxX + pad - ox) / m.cell);
  const r0 = Math.floor((minY - pad - oy) / m.cell);
  const r1 = Math.floor((maxY + pad - oy) / m.cell);

  const keys: string[] = [];
  for (let c = c0; c <= c1; c++)
    for (let r = r0; r <= r1; r++) {
      const k = `${c}_${r}`;
      if (_tileSet.has(k)) keys.push(k);
    }

  const groups = await Promise.all(keys.map(loadCell));
  const features: GeoJSON.Feature[] = [];
  for (const g of groups) for (const f of g) features.push(f);
  return turf.featureCollection(features as any) as GeoJSON.FeatureCollection;
}

/** Estimate buildings in a selection from per-cell manifest counts (cheap,
 *  before any fetch). Used to reject selections too large to build live. */
export async function estimateBuildingCount(
  selection: GeoJSON.Feature
): Promise<number> {
  const m = await loadManifest();
  if (!m || !m.counts) return 0;
  const [minX, minY, maxX, maxY] = turf.bbox(selection as turf.AllGeoJSON);
  const [ox, oy] = m.origin;
  const c0 = Math.floor((minX - ox) / m.cell);
  const c1 = Math.floor((maxX - ox) / m.cell);
  const r0 = Math.floor((minY - oy) / m.cell);
  const r1 = Math.floor((maxY - oy) / m.cell);
  let n = 0;
  for (let c = c0; c <= c1; c++)
    for (let r = r0; r <= r1; r++) n += m.counts[`${c}_${r}`] || 0;
  return n;
}

/** Load the small pre-baked borough massing grid and expand it into a
 *  FeatureCollection of cell squares (one box per cell) the synth can extrude.
 *  Lets whole boroughs load instantly instead of fetching 40-210 MB of raw
 *  footprints (which crashes the tab). */
export function loadNycMassing(
  id: string
): Promise<GeoJSON.FeatureCollection | null> {
  let p = _massing.get(id);
  if (!p) {
    p = fetch(`${BASE}/massing/${id}.json`)
      .then((r) => (r.ok ? (r.json() as Promise<Massing>) : null))
      .then((m) => {
        if (!m) return null;
        const [ox, oy] = m.origin;
        const cw = m.cellLon;
        const ch = m.cellLat;
        const feats: GeoJSON.Feature[] = m.cells.map(([ci, ri, h]) => {
          const x0 = ox + ci * cw;
          const y0 = oy + ri * ch;
          const x1 = x0 + cw;
          const y1 = y0 + ch;
          return {
            type: "Feature",
            properties: { height: h },
            geometry: {
              type: "Polygon",
              coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]],
            },
          } as GeoJSON.Feature;
        });
        return turf.featureCollection(feats as any) as GeoJSON.FeatureCollection;
      })
      .catch(() => null);
    _massing.set(id, p);
  }
  return p;
}

export function loadNycWater(): Promise<GeoJSON.FeatureCollection> {
  if (!_water) {
    _water = fetch(`${BASE}/water.json`)
      .then((r) => (r.ok ? r.json() : turf.featureCollection([])))
      .catch(() => turf.featureCollection([]) as GeoJSON.FeatureCollection);
  }
  return _water;
}

export async function boroughMeshUrl(
  borough: string,
  quality: string
): Promise<string | null> {
  const url = `${BASE}/meshes/${borough}_${quality}.glb`;
  try {
    const r = await fetch(url, { method: "HEAD" });
    return r.ok ? url : null;
  } catch {
    return null;
  }
}
