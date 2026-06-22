"""
Build static, chunked NYC data for the no-backend app — sized to fit static
host per-file limits (Cloudflare Pages 25 MB, GitHub Pages 100 MB) with NO
external object storage and NO HTTP range requests.

Buildings are split into a ~0.02-degree spatial grid; each non-empty cell is a
small GeoJSON file. The browser reads a tiny manifest, works out which cells its
selection overlaps, and fetches only those chunks.

    public/nyc/buildings/manifest.json   grid params + list of present cells
    public/nyc/buildings/<col>_<row>.json  per-cell FeatureCollection (small)
    public/nyc/water.json                water polygons (single small file)
    public/nyc/coverage.geojson          union of borough boundaries (in/out test)
    public/nyc/boundaries/<id>.geojson   borough boundaries (quick-select)

Run after precache_nyc.py:  python build_static_data.py
"""

import os
import re
import json
import math
import shutil

import numpy as np
import geopandas as gpd

from nyc_cache import CACHE_DIR, KEEP_COLS, _read_gdf

PUBLIC_NYC = os.path.join(os.path.dirname(__file__), "..", "public", "nyc")
CELL = 0.02  # grid cell size in degrees (~1.5 km); keeps chunks well under limits
# columns the synth actually needs (drop "building" — it's always "yes")
CHUNK_COLS = [c for c in KEEP_COLS if c != "building"]

# Shrink the GeoJSON string: 6-decimal coords (~0.1 m), drop feature ids, and
# drop null properties (the client treats missing keys as null anyway).
_DEC = re.compile(r"(\.\d{6})\d+")
_ID = re.compile(r'"id": "[^"]*", ')
_NULL_MID = re.compile(r'"[\w:]+": null, ')
_NULL_END = re.compile(r', "[\w:]+": null')


def shrink(s: str) -> str:
    s = _DEC.sub(r"\1", s)
    s = _ID.sub("", s)
    s = _NULL_MID.sub("", s)
    s = _NULL_END.sub("", s)
    return s


def build_chunks():
    b = _read_gdf("buildings_all")
    if b is None:
        raise SystemExit("buildings_all not found — run precache_nyc.py first")
    if b.crs is None:
        b.set_crs("EPSG:4326", inplace=True)
    b = b[[c for c in CHUNK_COLS if c in b.columns]].copy()

    minx, miny, maxx, maxy = b.total_bounds
    ox = math.floor(minx / CELL) * CELL
    oy = math.floor(miny / CELL) * CELL
    cols = int(math.ceil((maxx - ox) / CELL))
    rows = int(math.ceil((maxy - oy) / CELL))

    # assign each building to the cell of its representative (interior) point
    rep = b.geometry.representative_point()
    cidx = np.floor((rep.x.values - ox) / CELL).astype(int)
    ridx = np.floor((rep.y.values - oy) / CELL).astype(int)
    b = b.assign(_c=cidx, _r=ridx)

    out_dir = os.path.join(PUBLIC_NYC, "buildings")
    if os.path.isdir(out_dir):
        shutil.rmtree(out_dir)
    os.makedirs(out_dir, exist_ok=True)

    present = []
    max_bytes = 0
    n_cells = 0
    for (c, r), sub in b.groupby(["_c", "_r"]):
        if c < 0 or r < 0:
            continue
        sub = sub.drop(columns=["_c", "_r"])
        path = os.path.join(out_dir, f"{c}_{r}.json")
        with open(path, "w") as f:
            f.write(shrink(sub.to_json()))
        sz = os.path.getsize(path)
        max_bytes = max(max_bytes, sz)
        present.append(f"{c}_{r}")
        n_cells += 1

    manifest = {
        "origin": [ox, oy],
        "cell": CELL,
        "cols": cols,
        "rows": rows,
        "count": int(len(b)),
        "tiles": sorted(present),
    }
    with open(os.path.join(out_dir, "manifest.json"), "w") as f:
        json.dump(manifest, f)

    print(f"buildings: {len(b):,} -> {n_cells} cells; largest chunk {max_bytes/1e6:.2f} MB")
    if max_bytes > 24 * 1e6:
        print("  WARNING: a chunk exceeds 24 MB — lower CELL and rebuild.")


def build_water():
    w = _read_gdf("water_all")
    if w is None or w.empty:
        return
    w = w[["geometry"]].copy()
    if w.crs is None:
        w.set_crs("EPSG:4326", inplace=True)
    with open(os.path.join(PUBLIC_NYC, "water.json"), "w") as f:
        f.write(shrink(w.to_json()))
    print(f"water: {len(w)} polys -> water.json")


def copy_small():
    cov = os.path.join(CACHE_DIR, "coverage.geojson")
    if os.path.exists(cov):
        shutil.copyfile(cov, os.path.join(PUBLIC_NYC, "coverage.geojson"))
        print("coverage.geojson copied")
    bdir = os.path.join(CACHE_DIR, "boundaries")
    if os.path.isdir(bdir):
        out_b = os.path.join(PUBLIC_NYC, "boundaries")
        os.makedirs(out_b, exist_ok=True)
        for fn in os.listdir(bdir):
            if fn.endswith(".geojson"):
                shutil.copyfile(os.path.join(bdir, fn), os.path.join(out_b, fn))
        print("borough boundaries copied")
    # NOTE: precomputed borough GLBs are intentionally NOT shipped — they exceed
    # GitHub's 100 MB file limit (e.g. Brooklyn HD ~125 MB) and aren't used by
    # the UI (boroughs synthesize client-side). Regenerate with
    # precache_nyc.py --meshes only if you wire instant-borough loading on a host
    # without that limit.


def main():
    os.makedirs(PUBLIC_NYC, exist_ok=True)
    # remove any old single-file export
    for stale in ("buildings.fgb", "water.fgb"):
        p = os.path.join(PUBLIC_NYC, stale)
        if os.path.exists(p):
            os.remove(p)
    build_chunks()
    build_water()
    copy_small()
    print("Static NYC data ready in public/nyc/ (chunked).")


if __name__ == "__main__":
    main()
