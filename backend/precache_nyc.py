"""
Pre-cache all of NYC so OSM is never needed for selections inside the city.

What it does (run once; resumable):
  1. For each borough: fetch OSM buildings+parts and water via osmnx, save raw
     per-borough GeoDataFrames.
  2. Merge all boroughs -> nyc_cache/buildings_all + water_all, and write
     coverage.geojson (union of borough boundaries).
  3. With --meshes: also pre-synthesize each borough at all 6 quality levels
     (GLB+STL+stats) into nyc_cache/meshes/ so borough buttons load instantly.

Usage:
    python precache_nyc.py            # raw data cache only
    python precache_nyc.py --meshes   # also precompute the 6 mesh versions
    python precache_nyc.py --meshes --force   # rebuild meshes even if present

NOTE: this is CPU/network-bound (osmnx + trimesh). A GPU does not help. Whole
boroughs are large Overpass queries — expect minutes per borough, and the
heaviest mesh levels (Max HD on Brooklyn/Queens) can take a long time.
"""

from __future__ import annotations

import os
import sys
import json
import time
import argparse

import geopandas as gpd
from shapely.geometry import mapping
from shapely.ops import unary_union

import osmnx as ox

from nyc_cache import CACHE_DIR, KEEP_COLS, write_gdf
from pipeline import Synthesizer

ox.settings.use_cache = True
ox.settings.log_console = False
ox.settings.requests_timeout = 600

BOROUGHS = {
    "manhattan": "Manhattan, New York, USA",
    "brooklyn": "Brooklyn, New York, USA",
    "queens": "Queens, New York, USA",
    "bronx": "The Bronx, New York, USA",
    "staten_island": "Staten Island, New York, USA",
}

# mirror of the frontend QUALITY presets (ReviewStep.tsx)
QUALITIES = {
    "massing":  dict(cluster_distance=15, simplify_tolerance=3.0, roof_mode="flat", fill_courtyards=True,  fill_holes=True,  include_parts=False),
    "draft":    dict(cluster_distance=8,  simplify_tolerance=1.5, roof_mode="peak", fill_courtyards=True,  fill_holes=True,  include_parts=False),
    "standard": dict(cluster_distance=4,  simplify_tolerance=0.5, roof_mode="peak", fill_courtyards=True,  fill_holes=True,  include_parts=False),
    "high":     dict(cluster_distance=0,  simplify_tolerance=0.3, roof_mode="peak", fill_courtyards=False, fill_holes=True,  include_parts=False),
    "ultra":    dict(cluster_distance=0,  simplify_tolerance=0.0, roof_mode="peak", fill_courtyards=False, fill_holes=False, include_parts=False),
    "maxhd":    dict(cluster_distance=0,  simplify_tolerance=0.0, roof_mode="peak", fill_courtyards=False, fill_holes=False, include_parts=True),
}

WATER_TAGS = {
    "natural": ["water", "bay", "strait"],
    "waterway": ["riverbank", "dock", "canal", "river"],
    "water": True,
}

RAW_DIR = os.path.join(CACHE_DIR, "raw")
MESH_DIR = os.path.join(CACHE_DIR, "meshes")
BOUND_DIR = os.path.join(CACHE_DIR, "boundaries")


def _subset(gdf):
    """Keep only the columns the synth needs (small, concat-safe)."""
    gdf = gdf[gdf.geometry.type.isin(["Polygon", "MultiPolygon"])].copy()
    return gdf.reindex(columns=KEEP_COLS)


def fetch_raw():
    os.makedirs(RAW_DIR, exist_ok=True)
    os.makedirs(BOUND_DIR, exist_ok=True)
    cov_polys = []
    done = []

    for name, place in BOROUGHS.items():
        t0 = time.time()
        print(f"\n=== {name} ===", flush=True)
        try:
            boundary = ox.geocode_to_gdf(place)
            poly = boundary.geometry.iloc[0]
            with open(os.path.join(BOUND_DIR, f"{name}.geojson"), "w") as f:
                json.dump({"type": "Feature", "properties": {"name": name},
                           "geometry": mapping(poly)}, f)

            print("  fetching buildings…", flush=True)
            b = ox.features_from_polygon(poly, tags={"building": True, "building:part": True})
            b = _subset(b)
            write_gdf(b, os.path.join("raw", f"{name}_buildings"))
            print(f"  buildings: {len(b)}", flush=True)

            try:
                print("  fetching water…", flush=True)
                w = ox.features_from_polygon(poly, tags=WATER_TAGS)
                w = w[w.geometry.type.isin(["Polygon", "MultiPolygon"])][["geometry"]].copy()
                write_gdf(w, os.path.join("raw", f"{name}_water"))
                print(f"  water polys: {len(w)}", flush=True)
            except Exception as e:
                print(f"  water skipped: {e}", flush=True)

            cov_polys.append(poly)
            done.append(name)
            print(f"  done in {time.time()-t0:.0f}s", flush=True)
        except Exception as e:
            print(f"  FAILED {name}: {e}", flush=True)

    if not done:
        print("No boroughs fetched — aborting merge.")
        return

    # merge buildings + water
    print("\nMerging boroughs…", flush=True)
    import pandas as pd

    bld = []
    wat = []
    for name in done:
        b = _read_raw(f"{name}_buildings")
        if b is not None:
            bld.append(b)
        w = _read_raw(f"{name}_water")
        if w is not None:
            wat.append(w)

    if bld:
        merged = gpd.GeoDataFrame(pd.concat(bld, ignore_index=True), crs="EPSG:4326")
        write_gdf(merged, "buildings_all")
        print(f"  buildings_all: {len(merged)}")
    if wat:
        merged_w = gpd.GeoDataFrame(pd.concat(wat, ignore_index=True), crs="EPSG:4326")
        write_gdf(merged_w, "water_all")
        print(f"  water_all: {len(merged_w)}")

    coverage = unary_union(cov_polys)
    with open(os.path.join(CACHE_DIR, "coverage.geojson"), "w") as f:
        json.dump({"type": "Feature",
                   "properties": {"boroughs": done},
                   "geometry": mapping(coverage)}, f)
    print(f"  coverage.geojson written ({len(done)} boroughs)")


def _read_raw(stem):
    pq = os.path.join(RAW_DIR, stem + ".parquet")
    pkl = os.path.join(RAW_DIR, stem + ".pkl")
    if os.path.exists(pq):
        try:
            return gpd.read_parquet(pq)
        except Exception:
            pass
    if os.path.exists(pkl):
        import pandas as pd
        return pd.read_pickle(pkl)
    return None


def build_meshes(force=False, only=None):
    # `only` = set of quality ids to build (default: the printable-at-borough-scale
    # tiers; ultra/maxhd on a whole borough are gigabytes and unprintable, so we
    # compute those on demand for small selections instead).
    os.makedirs(MESH_DIR, exist_ok=True)
    qualities = {k: v for k, v in QUALITIES.items() if (only is None or k in only)}
    for name in BOROUGHS:
        b = _read_raw(f"{name}_buildings")
        if b is None:
            print(f"skip {name}: no raw buildings (run fetch first)")
            continue
        w = _read_raw(f"{name}_water")
        bpath = os.path.join(BOUND_DIR, f"{name}.geojson")
        if not os.path.exists(bpath):
            print(f"skip {name}: no boundary")
            continue
        with open(bpath) as f:
            boundary_geom = json.load(f)["geometry"]

        for qid, qp in qualities.items():
            glb = os.path.join(MESH_DIR, f"{name}_{qid}.glb")
            stl = os.path.join(MESH_DIR, f"{name}_{qid}.stl")
            meta = os.path.join(MESH_DIR, f"{name}_{qid}.json")
            if os.path.exists(glb) and os.path.exists(stl) and not force:
                print(f"  have {name}/{qid}")
                continue
            t0 = time.time()
            print(f"  synth {name}/{qid}…", flush=True)
            try:
                syn = Synthesizer()
                stats = syn.synthesize(
                    boundary_geom, glb, stl,
                    buildings_latlon=b, water_latlon=w, **qp,
                )
                with open(meta, "w") as f:
                    json.dump(stats, f)
                print(f"    ok {stats['triangles']} tris in {time.time()-t0:.0f}s", flush=True)
            except Exception as e:
                print(f"    FAILED {name}/{qid}: {e}", flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--meshes", action="store_true", help="also precompute mesh versions")
    ap.add_argument("--force", action="store_true", help="rebuild meshes even if present")
    ap.add_argument("--skip-fetch", action="store_true", help="skip raw fetch (meshes only)")
    ap.add_argument("--qualities", type=str, default=None,
                    help="comma list of quality ids to build (default: massing,draft,standard,high)")
    args = ap.parse_args()

    if not args.skip_fetch:
        fetch_raw()
    if args.meshes:
        only = set((args.qualities or "massing,draft,standard,high").split(","))
        build_meshes(force=args.force, only=only)
    print("\nPrecache complete.")
