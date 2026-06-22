// Client-side tiling — replaces backend/slicer.py. No server.
//
// Reuses the SAME ShapeSet the viewer shows, so tiles match the displayed
// quality. Each building footprint is clipped to its bed cell (Sutherland–
// Hodgman) and re-extruded, so every tile is made of closed prisms (printable)
// without needing watertight CSG. Scales metres -> mm for the chosen size.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import JSZip from "jszip";
import {
  buildShapes,
  extrude,
  COLOR_BASE,
  type Ring,
  type Poly,
  type SynthParams,
} from "./synth";
import { stlFromGeometry } from "./exporters";

export type GridPlan = {
  num_x: number;
  num_y: number;
  tile_count: number;
  tile_w_mm: number;
  tile_h_mm: number;
  model_w_mm: number;
  model_h_mm: number;
  model_z_mm: number;
  z_fits: boolean;
  usable_w_mm: number;
  usable_h_mm: number;
  scale_mm_per_m: number;
};

export type TileInfo = {
  name: string;
  col: number;
  row: number;
  size_mm: [number, number, number];
  triangles: number;
};

export type TileReport = GridPlan & {
  printer: string;
  tiles: TileInfo[];
};

export type TilingResult = { report: TileReport; zipBlob: Blob };

/** Pure-math grid plan (used for the live 3D bed preview). */
export function planGrid(
  extents_m: [number, number, number],
  targetLongMm: number,
  bedW: number,
  bedH: number,
  bedZ: number,
  margin: number,
  baseMm = 0
): GridPlan {
  const [ex, ey, ez] = extents_m;
  const scale = targetLongMm / Math.max(ex, ey || 1);
  const W = ex * scale, H = ey * scale, Z = ez * scale + baseMm; // total incl. base
  const uw = Math.max(1, bedW - margin), uh = Math.max(1, bedH - margin);
  const nx = Math.max(1, Math.ceil(W / uw)), ny = Math.max(1, Math.ceil(H / uh));
  return {
    num_x: nx, num_y: ny, tile_count: nx * ny,
    tile_w_mm: +(W / nx).toFixed(1), tile_h_mm: +(H / ny).toFixed(1),
    model_w_mm: +W.toFixed(1), model_h_mm: +H.toFixed(1), model_z_mm: +Z.toFixed(1),
    z_fits: bedZ ? Z <= bedZ : true,
    usable_w_mm: +uw.toFixed(1), usable_h_mm: +uh.toFixed(1),
    scale_mm_per_m: scale,
  };
}

// Sutherland–Hodgman: clip a polygon ring to an axis-aligned rectangle.
function clipRing(ring: Ring, x0: number, y0: number, x1: number, y1: number): Ring {
  type P = [number, number];
  const inside = (p: P, edge: number) =>
    edge === 0 ? p[0] >= x0 : edge === 1 ? p[0] <= x1 : edge === 2 ? p[1] >= y0 : p[1] <= y1;
  const intersect = (a: P, b: P, edge: number): P => {
    const t =
      edge === 0 ? (x0 - a[0]) / (b[0] - a[0])
      : edge === 1 ? (x1 - a[0]) / (b[0] - a[0])
      : edge === 2 ? (y0 - a[1]) / (b[1] - a[1])
      : (y1 - a[1]) / (b[1] - a[1]);
    return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
  };
  let out: P[] = ring.slice() as P[];
  for (let edge = 0; edge < 4 && out.length; edge++) {
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const cur = input[i];
      const prev = input[(i + input.length - 1) % input.length];
      const curIn = inside(cur, edge);
      const prevIn = inside(prev, edge);
      if (curIn) {
        if (!prevIn) out.push(intersect(prev, cur, edge));
        out.push(cur);
      } else if (prevIn) {
        out.push(intersect(prev, cur, edge));
      }
    }
  }
  return out as Ring;
}

function clipPoly(p: Poly, x0: number, y0: number, x1: number, y1: number): Poly | null {
  const ext = clipRing(p.ext, x0, y0, x1, y1);
  if (ext.length < 3) return null;
  // holes clipped too (dropped if they vanish)
  const holes = p.holes.map((h) => clipRing(h, x0, y0, x1, y1)).filter((h) => h.length >= 3);
  return { ext, holes };
}

// shift a clipped ring so the tile sits at the origin
function shift(r: Ring, dx: number, dy: number): Ring {
  return r.map(([x, y]) => [x - dx, y - dy] as [number, number]);
}

/** Full tiling that also produces the downloadable zip blob. */
export async function tileModelAsync(
  buildings: GeoJSON.FeatureCollection,
  selection: GeoJSON.Feature,
  params: SynthParams,
  water: GeoJSON.FeatureCollection | null,
  opts: {
    targetLongMm: number;
    bedW: number;
    bedH: number;
    bedZ: number;
    margin: number;
    printerName: string;
    baseThicknessMm?: number; // land base under the whole print
    waterThicknessMm?: number; // separate thickness for water areas
  }
): Promise<TilingResult> {
  const s = buildShapes(buildings, selection, params, water);
  const [ex, ey, ez] = s.extent;
  const baseMm = opts.baseThicknessMm ?? 2;
  const waterMm = opts.waterThicknessMm ?? baseMm;
  const plan = planGrid([ex, ey, ez], opts.targetLongMm, opts.bedW, opts.bedH, opts.bedZ, opts.margin, baseMm);
  const scale = plan.scale_mm_per_m;
  const usableM_x = plan.usable_w_mm / scale;
  const usableM_y = plan.usable_h_mm / scale;
  // thicknesses are PRINT mm; convert to model metres so they come out exactly
  // that thick after the metres->mm scale at the end.
  const baseM = baseMm / scale;
  const waterM = waterMm / scale;

  const zip = new JSZip();
  const tiles: TileInfo[] = [];

  for (let ix = 0; ix < plan.num_x; ix++) {
    for (let iy = 0; iy < plan.num_y; iy++) {
      const x0 = ix * usableM_x, x1 = x0 + usableM_x;
      const y0 = iy * usableM_y, y1 = y0 + usableM_y;
      const geoms: THREE.BufferGeometry[] = [];
      const add = (p: Poly, h: number, lift = 0) => {
        const c = clipPoly(p, x0, y0, x1, y1);
        if (!c) return;
        try {
          const g = extrude(shift(c.ext, x0, y0), c.holes.map((hh) => shift(hh, x0, y0)), h);
          if (lift) g.translate(0, 0, lift);
          geoms.push(g);
        } catch { /* skip */ }
      };
      if (baseM > 0) for (const p of s.land) add(p, baseM); // land base
      if (waterM > 0) for (const p of s.water) add(p, waterM); // water base (own thickness)
      for (const p of s.prisms) add(p, p.totalH, baseM); // buildings sit on the land base
      if (!geoms.length) continue;

      let g = mergeGeometries(geoms, false);
      geoms.forEach((x) => x.dispose());
      if (!g) continue;
      g.scale(scale, scale, scale);
      g.computeBoundingBox();
      const size = g.boundingBox!.getSize(new THREE.Vector3());
      const name = `tile_${ix}_${iy}.stl`;
      zip.file(name, stlFromGeometry(g));
      tiles.push({
        name, col: ix, row: iy,
        size_mm: [+size.x.toFixed(1), +size.y.toFixed(1), +size.z.toFixed(1)],
        triangles: g.attributes.position.count / 3,
      });
      g.dispose();
    }
  }

  const report: TileReport = { ...plan, printer: opts.printerName, tiles };
  zip.file("report.json", JSON.stringify(report, null, 2));
  const zipBlob = await zip.generateAsync({ type: "blob" });
  return { report, zipBlob };
}
