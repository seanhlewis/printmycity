"""
In-memory NYC building cache.

Loaded once at startup from files produced by precache_nyc.py:
  nyc_cache/buildings_all.(parquet|pkl)   merged OSM building footprints + parts
  nyc_cache/water_all.(parquet|pkl)        merged water polygons
  nyc_cache/coverage.geojson               union of borough boundaries

At runtime, if a drawn selection lies entirely inside the coverage polygon we
clip the cached GeoDataFrames to its bounding box and hand them to the
Synthesizer — so OSM/Overpass is never queried for anything inside NYC.
"""

from __future__ import annotations

import os
import json

import geopandas as gpd
from shapely.geometry import shape, box

CACHE_DIR = os.path.join(os.path.dirname(__file__), "nyc_cache")

# minimal columns the height logic needs (keeps the merged frame small)
KEEP_COLS = [
    "geometry",
    "building",
    "building:part",
    "building:height",
    "building:levels",
    "height",
    "height:m",
    "roof:height",
    "name",
]


def _read_gdf(stem: str):
    """Read a cached GeoDataFrame, trying parquet then pickle."""
    pq = os.path.join(CACHE_DIR, stem + ".parquet")
    pkl = os.path.join(CACHE_DIR, stem + ".pkl")
    if os.path.exists(pq):
        try:
            return gpd.read_parquet(pq)
        except Exception:
            pass
    if os.path.exists(pkl):
        import pandas as pd

        return pd.read_pickle(pkl)
    return None


def write_gdf(gdf, stem: str):
    """Write a GeoDataFrame, preferring parquet, falling back to pickle."""
    os.makedirs(CACHE_DIR, exist_ok=True)
    pq = os.path.join(CACHE_DIR, stem + ".parquet")
    try:
        gdf.to_parquet(pq)
        return pq
    except Exception:
        pkl = os.path.join(CACHE_DIR, stem + ".pkl")
        gdf.to_pickle(pkl)
        return pkl


class NycCache:
    def __init__(self):
        self.ready = False
        self.coverage = None       # shapely (EPSG:4326)
        self.buildings = None      # GeoDataFrame (EPSG:4326)
        self.water = None          # GeoDataFrame (EPSG:4326) or None
        self.boroughs: list[str] = []

    def load(self) -> bool:
        cov_path = os.path.join(CACHE_DIR, "coverage.geojson")
        if not os.path.exists(cov_path):
            return False
        try:
            with open(cov_path) as f:
                cov = json.load(f)
            self.coverage = shape(cov["geometry"])
            self.boroughs = cov.get("properties", {}).get("boroughs", [])
            self.buildings = _read_gdf("buildings_all")
            if self.buildings is None or self.buildings.empty:
                return False
            self.water = _read_gdf("water_all")
            # build spatial indexes
            _ = self.buildings.sindex
            if self.water is not None and not self.water.empty:
                _ = self.water.sindex
            self.ready = True
            return True
        except Exception as e:  # pragma: no cover
            print(f"NycCache load failed: {e}")
            self.ready = False
            return False

    def covers(self, sel_latlon) -> bool:
        """True if the selection is fully within the cached NYC coverage."""
        if not self.ready or self.coverage is None:
            return False
        try:
            return self.coverage.buffer(0).contains(sel_latlon)
        except Exception:
            return False

    def _clip(self, gdf, sel_latlon):
        if gdf is None or gdf.empty:
            return None
        minx, miny, maxx, maxy = sel_latlon.bounds
        try:
            idx = list(gdf.sindex.query(box(minx, miny, maxx, maxy), predicate="intersects"))
            sub = gdf.iloc[idx].copy()
        except Exception:
            sub = gdf.cx[minx:maxx, miny:maxy].copy()
        return sub if not sub.empty else None

    def clip_buildings(self, sel_latlon):
        return self._clip(self.buildings, sel_latlon)

    def clip_water(self, sel_latlon):
        return self._clip(self.water, sel_latlon)

    def status(self) -> dict:
        return {
            "ready": self.ready,
            "boroughs": self.boroughs,
            "building_count": int(len(self.buildings)) if self.buildings is not None else 0,
        }


# module-level singleton
CACHE = NycCache()
