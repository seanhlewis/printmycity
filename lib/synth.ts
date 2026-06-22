// Client-side synthesis — in-browser port of backend/pipeline.py.
// GeoJSON buildings + selection -> an intermediate "ShapeSet" (extruded prisms
// in local metres) that BOTH the 3D viewer and the tiler consume, so tiles
// always match the displayed quality. Z up. No server.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import * as turf from "@turf/turf";
import { utmProjector, centroidLngLat } from "./geo";

export type SynthParams = {
  z_exaggeration: number;
  cluster_distance: number;
  simplify_tolerance: number;
  fill_holes: boolean;
  carve_water: boolean;
  roof_mode: "peak" | "flat";
  fill_courtyards: boolean;
  include_parts: boolean;
};

export type SynthStats = {
  building_count: number;
  tall_count: number;
  part_count: number;
  block_count: number;
  extents_m: [number, number, number];
  footprint_m: [number, number];
  triangles: number;
  source: string;
};

export type Ring = [number, number][];
export type Poly = { ext: Ring; holes: Ring[] };
export type Prism = { ext: Ring; holes: Ring[]; totalH: number; color: THREE.Color };

/** Intermediate result shared by the viewer (merge->display) and tiler (clip). */
export type ShapeSet = {
  prisms: Prism[];
  land: Poly[];
  water: Poly[]; // crop ∩ water (for a separate water base thickness)
  extent: [number, number, number]; // model size in metres
  baseThickness: number;
  counts: { building_count: number; tall_count: number; part_count: number; block_count: number };
  source: string;
};

// Plain (serializable) polygon for the crop base — survives a worker postMessage.
export type FlatPoly = { ext: number[][]; holes: number[][][] };
export type SynthResult = {
  geometry: THREE.BufferGeometry;
  land: FlatPoly[]; // crop − water, centred metres — for the land base
  waterBase: FlatPoly[]; // crop ∩ water, centred metres — for the water base
  stats: SynthStats;
};

const MAX_SANE_HEIGHT_M = 700;

export const COLOR_BASE = new THREE.Color(196 / 255, 181 / 255, 151 / 255);
const STOPS: [number, [number, number, number]][] = [
  [0, [71, 85, 105]],
  [40, [100, 130, 170]],
  [120, [56, 189, 248]],
  [300, [125, 211, 252]],
];

function heightColor(h: number): THREE.Color {
  if (h <= STOPS[0][0]) {
    const c = STOPS[0][1];
    return new THREE.Color(c[0] / 255, c[1] / 255, c[2] / 255);
  }
  for (let i = 0; i < STOPS.length - 1; i++) {
    const [h0, c0] = STOPS[i];
    const [h1, c1] = STOPS[i + 1];
    if (h <= h1) {
      const t = (h - h0) / (h1 - h0);
      return new THREE.Color(
        (c0[0] + (c1[0] - c0[0]) * t) / 255,
        (c0[1] + (c1[1] - c0[1]) * t) / 255,
        (c0[2] + (c1[2] - c0[2]) * t) / 255
      );
    }
  }
  const c = STOPS[STOPS.length - 1][1];
  return new THREE.Color(c[0] / 255, c[1] / 255, c[2] / 255);
}

function num(v: unknown): number | null {
  if (v == null) return null;
  const n = parseFloat(String(v).split(" ")[0]);
  return isFinite(n) ? n : null;
}

function heightFromProps(p: Record<string, unknown>): number {
  for (const col of ["roof:height", "building:height", "height", "height:m"]) {
    const h = num(p[col]);
    if (h != null) {
      const lv = num(p["building:levels"]);
      if (lv && lv > 0 && h / lv > 6) return lv * 3.8; // antenna filter
      return h > 0 && h <= MAX_SANE_HEIGHT_M ? h : 12;
    }
  }
  const lv = num(p["building:levels"]);
  if (lv && lv > 0 && lv <= 200) return lv * 3.5;
  return 12;
}

function eachPolygon(geom: GeoJSON.Geometry): number[][][][] {
  if (geom.type === "Polygon") return [geom.coordinates];
  if (geom.type === "MultiPolygon") return geom.coordinates;
  return [];
}

// robust ray-casting point-in-polygon (lon/lat), with hole support
function pointInRing(x: number, y: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inSelection(lon: number, lat: number, geom: GeoJSON.Geometry): boolean {
  for (const poly of eachPolygon(geom)) {
    if (pointInRing(lon, lat, poly[0])) {
      let inHole = false;
      for (let h = 1; h < poly.length; h++) if (pointInRing(lon, lat, poly[h])) inHole = true;
      if (!inHole) return true;
    }
  }
  return false;
}

// true iff every vertex of `geom` lies inside `selGeom` (so no clipping needed)
function fullyInside(geom: GeoJSON.Geometry, selGeom: GeoJSON.Geometry): boolean {
  for (const poly of eachPolygon(geom))
    for (const ring of poly)
      for (const [lon, lat] of ring)
        if (!inSelection(lon, lat, selGeom)) return false;
  return true;
}

// ---- geometry helpers (exported for the tiler) ------------------------
export function shapeFrom(ext: Ring, holes: Ring[]): THREE.Shape {
  const s = new THREE.Shape();
  ext.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y)));
  for (const h of holes) {
    if (h.length < 3) continue;
    const path = new THREE.Path();
    h.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
    s.holes.push(path);
  }
  return s;
}

function signedArea(r: Ring): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
  }
  return a / 2;
}

export function extrude(
  ext: Ring,
  holes: Ring[],
  height: number,
  color?: THREE.Color
): THREE.BufferGeometry {
  // ExtrudeGeometry's cap normal follows the ring winding; force CCW so the top
  // always faces up (selection rectangles can be drawn either direction).
  if (signedArea(ext) < 0) ext = ext.slice().reverse();
  const g = new THREE.ExtrudeGeometry(shapeFrom(ext, holes), {
    depth: height,
    bevelEnabled: false,
  });
  g.deleteAttribute("uv");
  if (color) {
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      col[i * 3] = color.r;
      col[i * 3 + 1] = color.g;
      col[i * 3 + 2] = color.b;
    }
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  }
  return g;
}

// ---- build the shared ShapeSet ---------------------------------------
export function buildShapes(
  buildings: GeoJSON.FeatureCollection,
  selection: GeoJSON.Feature,
  params: SynthParams,
  water?: GeoJSON.FeatureCollection | null,
  source = "osm",
  preclipped = false // inputs already ⊆ selection (e.g. pre-baked borough massing)
): ShapeSet {
  const [clon, clat] = centroidLngLat(selection);
  const { fwd } = utmProjector(clon, clat);

  // origin = projected bbox min of the selection (local coords start at 0)
  let ox = Infinity,
    oy = Infinity;
  for (const poly of eachPolygon(selection.geometry))
    for (const [lon, lat] of poly[0]) {
      const [x, y] = fwd([lon, lat]);
      ox = Math.min(ox, x);
      oy = Math.min(oy, y);
    }
  const projRing = (r: number[][]): Ring =>
    r.map((c) => {
      const [x, y] = fwd([c[0], c[1]]);
      return [x - ox, y - oy] as [number, number];
    });
  const projPoly = (coords: number[][][]): Poly => ({
    ext: projRing(coords[0]),
    holes: coords.slice(1).map(projRing),
  });

  // --- split the crop into land (crop − water) and water (crop ∩ water) so
  //     each can get its own base thickness in the tiling step ---
  let landFeat: GeoJSON.Feature = selection;
  let waterFeat: GeoJSON.Feature | null = null;
  if (water && water.features.length) {
    try {
      // only union water that overlaps the selection bbox (NYC ships ~1,290 polys)
      const [sMinX, sMinY, sMaxX, sMaxY] = turf.bbox(selection as turf.AllGeoJSON);
      const wf = water.features.filter((f) => {
        const [minX, minY, maxX, maxY] = turf.bbox(f);
        return !(maxX < sMinX || minX > sMaxX || maxY < sMinY || minY > sMaxY);
      });
      const wUnion = wf.length ? turf.union(turf.featureCollection(wf) as any) : null;
      if (wUnion) {
        const diff = turf.difference(turf.featureCollection([selection, wUnion]) as any);
        if (diff) landFeat = diff;
        const inter = turf.intersect(turf.featureCollection([selection, wUnion]) as any);
        if (inter) waterFeat = inter;
      }
    } catch {
      /* keep full land, no water split */
    }
  }
  const land: Poly[] = [];
  for (const poly of eachPolygon(landFeat.geometry)) {
    const p = projPoly(poly);
    if (p.ext.length >= 3) land.push(p);
  }
  const waterPolys: Poly[] = [];
  if (waterFeat) {
    for (const poly of eachPolygon(waterFeat.geometry)) {
      const p = projPoly(poly);
      if (p.ext.length >= 3) waterPolys.push(p);
    }
  }

  // --- split footprints vs parts ---
  // Clip to the drawn selection. The NYC cache returns whole grid cells (larger
  // than the selection), so without this the model would show far more than the
  // user drew and the base (= selection) wouldn't cover them.
  // 1) cheap centroid pre-filter (fast), then 2) geometrically CLIP each kept
  //    building to the selection so buildings are exactly ⊆ the crop and the
  //    base (= crop) sits under every building.
  let feats: GeoJSON.Feature[];
  if (preclipped) {
    // pre-baked massing: cells are already ⊆ the borough, so skip the (expensive)
    // centroid filter + per-feature clip entirely.
    feats = buildings.features;
  } else {
    const candidates = buildings.features.filter((f) => {
      try {
        const c = turf.centroid(f).geometry.coordinates;
        return inSelection(c[0], c[1], selection.geometry);
      } catch {
        return false;
      }
    });
    feats = [];
    for (const f of candidates) {
      // fast path: a building whose every vertex is inside the selection needs no
      // clipping. This is the common case (esp. whole-borough selections) and lets
      // us use a high-fidelity boundary polygon without an expensive per-building
      // polygon intersect — only boundary-straddling buildings get clipped.
      if (fullyInside(f.geometry, selection.geometry)) {
        feats.push(f);
        continue;
      }
      try {
        const inter = turf.intersect(turf.featureCollection([f as any, selection as any]));
        if (inter && (inter.geometry.type === "Polygon" || inter.geometry.type === "MultiPolygon")) {
          inter.properties = f.properties;
          feats.push(inter);
        } else {
          feats.push(f);
        }
      } catch {
        feats.push(f);
      }
    }
  }
  const parts = feats.filter((f) => f.properties && f.properties["building:part"] != null);
  let footprints = feats.filter((f) => !(f.properties && f.properties["building:part"] != null));

  if (params.include_parts && parts.length) {
    const partBoxes = parts.map((p) => turf.bbox(p));
    footprints = footprints.filter((f) => {
      const c = turf.centroid(f).geometry.coordinates;
      for (let i = 0; i < parts.length; i++) {
        const b = partBoxes[i];
        if (c[0] >= b[0] && c[0] <= b[2] && c[1] >= b[1] && c[1] <= b[3]) {
          try {
            if (turf.booleanPointInPolygon(c as [number, number], parts[i] as any)) return false;
          } catch {
            /* ignore */
          }
        }
      }
      return true;
    });
  }

  const heights = footprints.map((f) => heightFromProps(f.properties || {}));
  const avg = heights.reduce((a, b) => a + b, 0) / Math.max(1, heights.length);
  const tallLimit = Math.max(avg * 3, 60);
  const tall: GeoJSON.Feature[] = [];
  const generic: GeoJSON.Feature[] = [];
  footprints.forEach((f, i) => (heights[i] >= tallLimit ? tall : generic).push(f));

  type Job = { feature: GeoJSON.Feature; h: number; simplify: boolean; fill: boolean };
  const jobs: Job[] = [];

  if (params.cluster_distance > 0 && generic.length) {
    try {
      const buffered = generic
        .map((f) => turf.buffer(f, params.cluster_distance, { units: "meters" }))
        .filter(Boolean) as GeoJSON.Feature[];
      const blocks = turf.union(turf.featureCollection(buffered) as any);
      for (const bp of blocks ? eachPolygon(blocks.geometry) : []) {
        let blk: GeoJSON.Feature = turf.polygon(bp);
        if (params.fill_courtyards) {
          try {
            const closed = turf.buffer(turf.buffer(blk, 4, { units: "meters" })!, -4, { units: "meters" });
            if (closed) blk = closed;
          } catch {
            /* keep */
          }
        }
        const members: number[] = [];
        const bb = turf.bbox(blk);
        generic.forEach((f, i) => {
          const c = turf.centroid(f).geometry.coordinates;
          if (c[0] >= bb[0] && c[0] <= bb[2] && c[1] >= bb[1] && c[1] <= bb[3]) members.push(heights[i]);
        });
        const h = members.length
          ? params.roof_mode === "peak"
            ? Math.max(...members)
            : members.reduce((a, b) => a + b, 0) / members.length
          : 12;
        jobs.push({ feature: blk, h, simplify: true, fill: true });
      }
    } catch {
      generic.forEach((f, i) => jobs.push({ feature: f, h: heights[i], simplify: true, fill: params.fill_holes }));
    }
  } else {
    generic.forEach((f, i) => jobs.push({ feature: f, h: heights[i], simplify: true, fill: params.fill_holes }));
  }

  tall.forEach((f) => {
    const idx = footprints.indexOf(f);
    jobs.push({
      feature: f,
      h: heights[idx] ?? heightFromProps(f.properties || {}),
      simplify: true,
      fill: params.fill_holes,
    });
  });

  let partCount = 0;
  if (params.include_parts) {
    for (const p of parts) {
      jobs.push({ feature: p, h: heightFromProps(p.properties || {}), simplify: false, fill: params.fill_holes });
      partCount++;
    }
  }

  // project jobs -> prisms (local metres)
  const prisms: Prism[] = [];
  for (const job of jobs) {
    let feat = job.feature;
    if (job.simplify && params.simplify_tolerance > 0) {
      try {
        feat = turf.simplify(feat, { tolerance: params.simplify_tolerance / 111000, highQuality: false });
      } catch {
        /* keep */
      }
    }
    const totalH = Math.max(1, job.h * params.z_exaggeration); // buildings only; base added at print scale
    const color = heightColor(job.h);
    for (const poly of eachPolygon(feat.geometry)) {
      const coords = job.fill ? [poly[0]] : poly;
      const p = projPoly(coords);
      if (p.ext.length >= 3) prisms.push({ ext: p.ext, holes: p.holes, totalH, color });
    }
  }

  // model extent (metres) from land + prisms
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = 1;
  const scan = (r: Ring) => r.forEach(([x, y]) => {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  });
  land.forEach((p) => scan(p.ext));
  waterPolys.forEach((p) => scan(p.ext));
  prisms.forEach((p) => { scan(p.ext); maxZ = Math.max(maxZ, p.totalH); });
  if (!isFinite(minX)) { minX = minY = 0; maxX = maxY = 1; }

  return {
    prisms,
    land,
    water: waterPolys,
    extent: [maxX - minX, maxY - minY, maxZ],
    baseThickness: 0,
    counts: {
      building_count: feats.length,
      tall_count: tall.length,
      part_count: partCount,
      block_count: jobs.length,
    },
    source,
  };
}

/** Merge a ShapeSet into BUILDINGS-only geometry (centred X/Y, grounded Z),
 *  and return the crop outline (`land`) separately so the print-scale base can
 *  be added live in the bed viewer / tiler. */
export function shapeSetToGeometry(s: ShapeSet): SynthResult {
  // Extrude + merge in batches so we never hold all sub-geometries AND the full
  // merged copy at once — that double-peak is what OOM-crashes large selections.
  const BATCH = 5000;
  const parts: THREE.BufferGeometry[] = [];
  let batch: THREE.BufferGeometry[] = [];
  const flush = () => {
    if (!batch.length) return;
    const m = mergeGeometries(batch, false);
    batch.forEach((g) => g.dispose());
    batch = [];
    if (m) parts.push(m);
  };
  for (const p of s.prisms) {
    try {
      batch.push(extrude(p.ext, p.holes, p.totalH, p.color));
    } catch {
      /* skip degenerate */
    }
    if (batch.length >= BATCH) flush();
  }
  flush();
  if (!parts.length) throw new Error("Nothing could be built from this selection.");
  const merged = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
  if (parts.length > 1) parts.forEach((p) => p.dispose());
  if (!merged) throw new Error("Failed to combine geometry.");
  merged.computeVertexNormals();

  // centre X/Y on the crop (prisms + land) bbox; ground Z to 0
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const scan = (r: Ring) => r.forEach(([x, y]) => {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  });
  s.prisms.forEach((p) => scan(p.ext));
  s.land.forEach((p) => scan(p.ext));
  s.water.forEach((p) => scan(p.ext));
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  merged.computeBoundingBox();
  merged.translate(-cx, -cy, -merged.boundingBox!.min.z);
  merged.computeBoundingBox();
  const e = merged.boundingBox!.getSize(new THREE.Vector3());

  const shift = (r: Ring): number[][] => r.map(([x, y]) => [x - cx, y - cy]);
  const flat = (polys: Poly[]): FlatPoly[] =>
    polys.map((p) => ({ ext: shift(p.ext), holes: p.holes.map(shift) }));
  const land = flat(s.land);
  const waterBase = flat(s.water);

  return {
    geometry: merged,
    land,
    waterBase,
    stats: {
      ...s.counts,
      extents_m: [maxX - minX, maxY - minY, e.z], // footprint = crop, height = buildings
      footprint_m: [Math.round((maxX - minX) * 10) / 10, Math.round((maxY - minY) * 10) / 10],
      triangles: merged.attributes.position.count / 3,
      source: s.source,
    },
  };
}

/** Convenience: build + merge in one call. */
export function synthesize(
  buildings: GeoJSON.FeatureCollection,
  selection: GeoJSON.Feature,
  params: SynthParams,
  water?: GeoJSON.FeatureCollection | null,
  source = "osm",
  preclipped = false
): SynthResult {
  return shapeSetToGeometry(buildShapes(buildings, selection, params, water, source, preclipped));
}
