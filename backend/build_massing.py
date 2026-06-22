"""Pre-bake compact per-borough "massing" models for the static site.

A whole borough is 60k-460k buildings (Queens alone is ~210 MB of footprint
JSON) — far too much to fetch, synthesize and render live in a browser. Instead
we aggregate each borough offline into a coarse height grid: bin every building
by its centroid into ~100 m cells and keep the tallest height per cell. The
client loads the small grid (a few hundred KB) and extrudes one box per cell,
giving an instant, printable massing of the skyline.

Outputs (committed under public/, shipped by the static build):
  public/nyc/massing/<borough>.json   compact grid: origin + [col,row,height]
  public/nyc/buildings/manifest.json  augmented with per-cell building counts
                                       (so the client can reject oversized,
                                       non-borough selections before fetching)

Re-run after regenerating the building cache:  python backend/build_massing.py
"""
import json
import math
import os

HERE = os.path.dirname(os.path.abspath(__file__))
PUBLIC_NYC = os.path.normpath(os.path.join(HERE, "..", "public", "nyc"))
BUILDINGS = os.path.join(PUBLIC_NYC, "buildings")
BOUNDARIES = os.path.join(PUBLIC_NYC, "boundaries")
MASSING = os.path.join(PUBLIC_NYC, "massing")

CELL_M = 100.0  # massing cell size in metres (square in metres)
BOROUGHS = ["manhattan", "brooklyn", "queens", "bronx", "staten_island"]


def height(p):
    """Mirror of heightFromProps() in lib/synth.ts so live + baked agree."""
    for col in ("roof:height", "building:height", "height", "height:m"):
        v = p.get(col)
        if v is not None:
            try:
                h = float(str(v).split()[0])
            except ValueError:
                continue
            lv = p.get("building:levels")
            try:
                lvf = float(str(lv).split()[0]) if lv else None
            except ValueError:
                lvf = None
            if lvf and lvf > 0 and h / lvf > 6:
                return lvf * 3.8  # antenna filter
            return h if 0 < h <= 700 else 12.0
    lv = p.get("building:levels")
    try:
        lvf = float(str(lv).split()[0]) if lv else None
    except ValueError:
        lvf = None
    if lvf and 0 < lvf <= 200:
        return lvf * 3.5
    return 12.0


def main():
    from shapely.geometry import shape
    from shapely.prepared import prep

    manifest = json.load(open(os.path.join(BUILDINGS, "manifest.json")))
    ox, oy = manifest["origin"]
    cell = manifest["cell"]
    tiles = set(manifest["tiles"])

    # --- per-cell building counts (for the client's pre-fetch size guard) ---
    counts = {}
    for k in tiles:
        p = os.path.join(BUILDINGS, f"{k}.json")
        if os.path.exists(p):
            counts[k] = len(json.load(open(p))["features"])
    manifest["counts"] = counts
    json.dump(manifest, open(os.path.join(BUILDINGS, "manifest.json"), "w"),
              separators=(",", ":"))
    print(f"manifest: wrote counts for {len(counts)} cells")

    os.makedirs(MASSING, exist_ok=True)
    for bid in BOROUGHS:
        g = shape(json.load(open(os.path.join(BOUNDARIES, f"{bid}.geojson")))["geometry"])
        pg = prep(g)
        minx, miny, maxx, maxy = g.bounds
        latc = (miny + maxy) / 2.0
        cell_lat = CELL_M / 111320.0
        cell_lon = CELL_M / (111320.0 * math.cos(math.radians(latc)))

        c0 = int((minx - ox) // cell)
        c1 = int((maxx - ox) // cell)
        r0 = int((miny - oy) // cell)
        r1 = int((maxy - oy) // cell)

        bins = {}
        nb = 0
        for c in range(c0, c1 + 1):
            for r in range(r0, r1 + 1):
                key = f"{c}_{r}"
                p = os.path.join(BUILDINGS, f"{key}.json")
                if key not in tiles or not os.path.exists(p):
                    continue
                for f in json.load(open(p))["features"]:
                    cen = shape(f["geometry"]).centroid
                    if not pg.contains(cen):
                        continue
                    nb += 1
                    h = height(f.get("properties") or {})
                    ci = int((cen.x - minx) // cell_lon)
                    ri = int((cen.y - miny) // cell_lat)
                    k = (ci, ri)
                    if k not in bins or bins[k] < h:
                        bins[k] = h

        cells = [[ci, ri, round(h, 1)] for (ci, ri), h in bins.items()]
        out = {
            "borough": bid,
            "size_m": CELL_M,
            "origin": [round(minx, 6), round(miny, 6)],
            "cellLon": round(cell_lon, 8),
            "cellLat": round(cell_lat, 8),
            "buildings": nb,
            "cells": cells,
        }
        path = os.path.join(MASSING, f"{bid}.json")
        json.dump(out, open(path, "w"), separators=(",", ":"))
        kb = os.path.getsize(path) / 1024
        print(f"{bid:14s} {nb:7d} buildings -> {len(cells):6d} cells  ({kb:.0f} KB)")


if __name__ == "__main__":
    main()
