"""
Synthesis pipeline: arbitrary lat/lon polygon -> 3D printable mesh.

This is a generalized version of the original FinalCalibratedSynthesizer
(printing/synthesize_simple_blocks.py). Instead of being hard-wired to
geocode "Manhattan", it accepts ANY GeoJSON polygon drawn by the user and:

  1. Pulls OpenStreetMap building footprints + building:parts for the area
     (via osmnx -> Overpass API).
  2. Optionally pulls OSM water features and carves them out of the base slab.
  3. Optionally samples ground elevation from AWS Terrarium DEM tiles.
  4. Reads heights from OSM tags (height / building:levels), clusters small
     buildings into blocks, keeps tall/landmark buildings detailed.
  5. Extrudes everything with trimesh, lays a 2 mm base slab under the land.
  6. Exports a GLB (for the web viewer) and an STL (for tiling / printing),
     in real-world meters (1 unit = 1 metre) so the tiling step can scale it.

Data sources (all live, no manual download step):
  - OpenStreetMap  (buildings, parts, water)  via osmnx / Overpass
  - AWS Terrarium  (elevation)                 s3 elevation-tiles-prod
"""

from __future__ import annotations

import os
from io import BytesIO
from math import log, tan, pi, cos

import numpy as np
import pandas as pd
import requests
import trimesh
from PIL import Image
from shapely.geometry import Polygon, MultiPolygon, shape, mapping
from shapely.ops import unary_union

import osmnx as ox
import geopandas as gpd

# osmnx 2.x: enable on-disk cache so repeat selections are fast.
ox.settings.use_cache = True
ox.settings.log_console = False
ox.settings.cache_folder = os.path.join(os.path.dirname(__file__), "osm_cache")

# ----- colors (RGBA 0-255) -----
COLOR_BASE = [196, 181, 151, 255]      # tan land slab

# Buildings are colored by HEIGHT (not type) so quality/height differences are
# visible at a glance: low = warm slate, mid = blue-grey, tall = cyan.
_HEIGHT_STOPS = [
    (0.0, (71, 85, 105)),     # #475569 short
    (40.0, (100, 130, 170)),  # mid-rise
    (120.0, (56, 189, 248)),  # #38bdf8 high-rise
    (300.0, (125, 211, 252)), # #7dd3fc skyscraper
]


def height_color(h_m: float) -> list[int]:
    """RGBA color interpolated along the height ramp."""
    stops = _HEIGHT_STOPS
    if h_m <= stops[0][0]:
        r, g, b = stops[0][1]
        return [r, g, b, 255]
    for (h0, c0), (h1, c1) in zip(stops, stops[1:]):
        if h_m <= h1:
            t = (h_m - h0) / (h1 - h0)
            return [int(c0[i] + (c1[i] - c0[i]) * t) for i in range(3)] + [255]
    r, g, b = stops[-1][1]
    return [r, g, b, 255]

# ---------------------------------------------------------------- elevation
_DEM_CACHE: dict[str, np.ndarray] = {}


def get_elevation(lat: float, lon: float, zoom: int = 13) -> float:
    """Sample ground elevation (metres) from AWS Terrarium terrain tiles."""
    lat_rad = lat * pi / 180.0
    n = 2.0 ** zoom
    x = int((lon + 180.0) / 360.0 * n)
    y = int((1.0 - log(tan(lat_rad) + (1 / cos(lat_rad))) / pi) / 2.0 * n)
    key = f"{zoom}_{x}_{y}"
    if key not in _DEM_CACHE:
        url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{zoom}/{x}/{y}.png"
        try:
            resp = requests.get(url, timeout=8)
            img = Image.open(BytesIO(resp.content)).convert("RGB")
            _DEM_CACHE[key] = np.array(img)
        except Exception:
            return 0.0
    x_exact = (lon + 180.0) / 360.0 * n
    y_exact = (1.0 - log(tan(lat_rad) + (1 / cos(lat_rad))) / pi) / 2.0 * n
    px = int(np.clip((x_exact - x) * 256, 0, 255))
    py = int(np.clip((y_exact - y) * 256, 0, 255))
    rgb = _DEM_CACHE[key][py, px].astype(float)
    return (rgb[0] * 256 + rgb[1] + rgb[2] / 256.0) - 32768


MAX_SANE_HEIGHT_M = 700.0  # taller than any real building; rejects bad OSM tags


def _height_from_row(row) -> float:
    """Derive a building height in metres from OSM tags.

    Ported from printing_next/synthesize_simple_blocks.py:
      - prefer roof:height / building:height (the actual body),
      - ANTENNA FILTER: if height-per-level is absurd (>6 m/floor) the value
        likely includes a spire/antenna, so fall back to levels * 3.8,
      - clamp obviously bad values.
    """
    try:
        for col in ("roof:height", "building:height", "height", "height:m"):
            if col in row and pd.notnull(row[col]):
                h = float(str(row[col]).split(" ")[0])
                if "building:levels" in row and pd.notnull(row["building:levels"]):
                    lv = float(str(row["building:levels"]).split(" ")[0])
                    if lv > 0 and (h / lv) > 6.0:
                        return lv * 3.8  # generous but realistic floor height
                if 0 < h <= MAX_SANE_HEIGHT_M:
                    return h
                return 12.0  # garbage value -> default
        if "building:levels" in row and pd.notnull(row["building:levels"]):
            lv = float(str(row["building:levels"]).split(" ")[0])
            if 0 < lv <= 200:
                return lv * 3.5
    except Exception:
        pass
    return 12.0  # realistic default for Manhattan generic blocks


def _as_polygon_list(geom):
    if geom is None or geom.is_empty:
        return []
    if isinstance(geom, Polygon):
        return [geom]
    if isinstance(geom, MultiPolygon):
        return [g for g in geom.geoms if not g.is_empty]
    return []


class Synthesizer:
    """Turns a GeoJSON polygon into a printable mesh."""

    def __init__(self, progress=None):
        # progress: optional callback(stage:str, pct:int, message:str)
        self._progress = progress

    def _emit(self, stage, pct, message):
        if self._progress:
            try:
                self._progress(stage, pct, message)
            except Exception:
                pass

    def synthesize(
        self,
        geojson_geometry: dict,
        glb_path: str,
        stl_path: str,
        *,
        z_exaggeration: float = 1.5,
        cluster_distance: float = 6.0,
        simplify_tolerance: float = 0.5,
        fill_holes: bool = True,
        include_elevation: bool = False,
        carve_water: bool = True,
        base_thickness_m: float = 2.0,
        roof_mode: str = "peak",        # "peak" (max height) or "flat" (mean)
        fill_courtyards: bool = False,  # morphological closing of blocks
        include_parts: bool = False,    # render OSM building:part 3D massing (HD)
        buildings_latlon=None,          # pre-fetched buildings GeoDataFrame (EPSG:4326)
        water_latlon=None,              # pre-fetched water GeoDataFrame (EPSG:4326)
    ) -> dict:
        """Run the full pipeline and write GLB + STL. Returns a stats dict.

        If ``buildings_latlon`` (and optionally ``water_latlon``) are provided,
        OSM is NOT queried — the supplied GeoDataFrames are used instead. This is
        how the NYC cache serves selections without ever touching Overpass.
        """

        # 0. Parse the drawn polygon (EPSG:4326 lon/lat)
        self._emit("parse", 2, "Reading your selection")
        sel_latlon = shape(geojson_geometry)
        if sel_latlon.is_empty:
            raise ValueError("Selection geometry is empty.")
        # repair self-intersections / bowties from freehand drawing
        if not sel_latlon.is_valid:
            sel_latlon = sel_latlon.buffer(0)
        # keep only polygonal area (a freehand stroke can collapse to a line)
        if sel_latlon.geom_type not in ("Polygon", "MultiPolygon") or sel_latlon.is_empty:
            raise ValueError(
                "That selection has no area. Drag out a box or shape on the map."
            )
        if sel_latlon.area < 1e-9:
            raise ValueError("Selection is too small — drag out a larger area.")
        sel_gdf = gpd.GeoDataFrame(geometry=[sel_latlon], crs="EPSG:4326")

        # Pick a local metric CRS (UTM) for this area so everything is in metres.
        sel_proj = ox.projection.project_gdf(sel_gdf)
        metric_crs = sel_proj.crs
        sel_poly_m = sel_proj.geometry.iloc[0]

        # 1. Get buildings — from the NYC cache if supplied, else from OSM.
        if buildings_latlon is not None:
            self._emit("fetch_buildings", 10, "Using cached NYC buildings")
            gdf = buildings_latlon.copy()
        else:
            self._emit("fetch_buildings", 10, "Fetching OpenStreetMap buildings")
            try:
                gdf = ox.features_from_polygon(
                    sel_latlon, tags={"building": True, "building:part": True}
                )
            except ValueError:
                # osmnx raises ValueError for "no matching features" / invalid poly
                raise
            except Exception as e:
                # network / Overpass timeout / area too large
                raise ValueError(
                    "Couldn't fetch OpenStreetMap data for this area — it may be "
                    f"too large or OSM may be busy. Try a smaller selection. ({e})"
                )
        # keep only polygonal geometries
        gdf = gdf[gdf.geometry.type.isin(["Polygon", "MultiPolygon"])].copy()
        if gdf.empty:
            raise ValueError(
                "No OpenStreetMap buildings found in this selection. "
                "Try a denser / urban area."
            )

        gdf = gdf.to_crs(metric_crs)
        # clip to the exact selection
        gdf = gdf[gdf.intersects(sel_poly_m)].copy()
        gdf["geometry"] = gdf.geometry.intersection(sel_poly_m)
        gdf = gdf[~gdf.geometry.is_empty].copy()

        if "building:part" not in gdf.columns:
            gdf["building:part"] = np.nan

        # centroid lat/lon for elevation lookups
        cent_ll = gdf.to_crs("EPSG:4326").geometry.centroid
        gdf["lat"] = cent_ll.y.values
        gdf["lon"] = cent_ll.x.values
        gdf["h_calc"] = gdf.apply(_height_from_row, axis=1)

        n_buildings = len(gdf)
        self._emit("process", 35, f"Processing {n_buildings} buildings")

        # local origin = lower-left of selection bbox (so mesh sits in +x/+y)
        minx, miny, maxx, maxy = sel_poly_m.bounds
        origin = np.array([minx, miny])

        meshes: list[trimesh.Trimesh] = []

        # 2. Base slab (land under the selection), optionally carve water
        self._emit("base", 45, "Building land base")
        land = sel_poly_m
        if carve_water:
            try:
                if water_latlon is not None:
                    water = water_latlon
                else:
                    water = ox.features_from_polygon(
                        sel_latlon,
                        tags={
                            "natural": ["water", "bay", "strait"],
                            "waterway": ["riverbank", "dock", "canal", "river"],
                            "water": True,
                        },
                    )
                water = water[water.geometry.type.isin(["Polygon", "MultiPolygon"])]
                if not water.empty:
                    water_m = unary_union(water.to_crs(metric_crs).geometry.values)
                    land = land.difference(water_m)
            except Exception:
                pass

        for p in _as_polygon_list(land):
            coords = np.array(p.exterior.coords) - origin
            holes = [np.array(r.coords) - origin for r in p.interiors]
            slab = trimesh.creation.extrude_polygon(
                Polygon(coords, holes), height=base_thickness_m
            )
            slab.visual.face_colors = COLOR_BASE
            meshes.append(slab)

        # 3. Split building OUTLINES from building:parts (the detailed 3D massing)
        is_part = gdf["building:part"].notnull()
        footprints = gdf[~is_part].copy()
        parts = gdf[is_part].copy()

        # When rendering parts as the 3D massing, drop the outlines they describe
        # so we don't draw both a plain box AND its detailed parts.
        if include_parts and not parts.empty:
            try:
                parts_union = parts.geometry.unary_union
                footprints = footprints[~footprints.intersects(parts_union)].copy()
            except Exception:
                pass

        if footprints.empty and parts.empty:
            raise ValueError("Nothing could be built from this selection.")

        # tall buildings stay individual even when clustering
        avg_h = float(footprints["h_calc"].mean()) if not footprints.empty else 20.0
        tall_limit = max(avg_h * 3.0, 60.0)
        if footprints.empty:
            tall_fp = footprints
            generic_fp = footprints
        else:
            is_tall = footprints["h_calc"] >= tall_limit
            if "name" in footprints.columns:
                is_tall = is_tall | (
                    footprints["name"].notnull()
                    & (footprints["h_calc"] >= avg_h * 2.0)
                )
            tall_fp = footprints[is_tall].copy()
            generic_fp = footprints[~is_tall].copy()

        # 4. Build the extrude list: (geom, height_m, lat, lon, simplify_ok, fill_ok)
        shapes_to_process = []

        if cluster_distance > 0 and not generic_fp.empty:
            self._emit("cluster", 55, "Merging buildings into blocks")
            work = generic_fp.copy()
            work["geometry"] = work.geometry.buffer(
                cluster_distance, cap_style=3, join_style=2
            )
            clusters = work.dissolve().explode(index_parts=True)
            for _, row in clusters.iterrows():
                geom = row.geometry
                # morphological closing fills courtyards so the block reads as
                # one solid mass (printing_next technique).
                if fill_courtyards:
                    try:
                        closed = geom.buffer(4.0, cap_style=1, join_style=1).buffer(
                            -4.0, cap_style=1, join_style=1
                        )
                        if not closed.is_empty:
                            geom = closed
                    except Exception:
                        pass
                hits = generic_fp[generic_fp.intersects(geom)]
                if hits.empty:
                    continue
                h = (
                    float(hits["h_calc"].max())
                    if roof_mode == "peak"
                    else float(hits["h_calc"].mean())
                )
                shapes_to_process.append(
                    (geom, h, float(hits["lat"].mean()), float(hits["lon"].mean()), True, True)
                )
        else:
            # per-building: each footprint at its own height
            for _, row in generic_fp.iterrows():
                shapes_to_process.append(
                    (row.geometry, row["h_calc"], row["lat"], row["lon"], True, fill_holes)
                )

        # tall buildings: always kept individual
        for _, row in tall_fp.iterrows():
            shapes_to_process.append(
                (row.geometry, row["h_calc"], row["lat"], row["lon"], True, fill_holes)
            )

        # building:parts — the HD stepped/setback 3D massing (only when enabled)
        if include_parts and not parts.empty:
            for _, row in parts.iterrows():
                shapes_to_process.append(
                    (row.geometry, row["h_calc"], row["lat"], row["lon"], False, fill_holes)
                )

        tall_count = int(len(tall_fp))
        part_count = int(len(parts)) if include_parts else 0

        # 5. Extrude buildings (colored by height)
        self._emit("extrude", 70, f"Extruding {len(shapes_to_process)} shapes")
        for geom, height_m, lat, lon, simplify_ok, fill_ok in shapes_to_process:
            if geom is None or geom.is_empty:
                continue
            g = geom
            if fill_ok:
                if isinstance(g, Polygon):
                    g = Polygon(g.exterior.coords)
                elif isinstance(g, MultiPolygon):
                    g = MultiPolygon([Polygon(p.exterior.coords) for p in g.geoms])
            if simplify_ok and simplify_tolerance > 0:
                g = g.simplify(simplify_tolerance, preserve_topology=True)

            elev = get_elevation(lat, lon) if include_elevation else 0.0
            total_h = max(1.0, (elev + height_m) * z_exaggeration + base_thickness_m)
            color = height_color(height_m)

            for p in _as_polygon_list(g):
                try:
                    coords = np.array(p.exterior.coords) - origin
                    holes = [np.array(r.coords) - origin for r in p.interiors]
                    m = trimesh.creation.extrude_polygon(
                        Polygon(coords, holes), height=total_h
                    )
                    m.visual.face_colors = color
                    meshes.append(m)
                except Exception:
                    continue

        if not meshes:
            raise ValueError("Nothing could be built from this selection.")

        # 6. Combine, center on X/Y, ground to Z=0
        self._emit("combine", 88, "Combining mesh")
        final = trimesh.util.concatenate(meshes)
        b = final.bounds
        center = (b[0] + b[1]) / 2.0
        final.apply_translation([-center[0], -center[1], -b[0][2]])

        extents = final.extents.tolist()  # metres (x, y, z)

        # 7. Export
        self._emit("export", 95, "Exporting model")
        os.makedirs(os.path.dirname(glb_path), exist_ok=True)
        final.export(glb_path)
        final.export(stl_path)

        self._emit("done", 100, "Done")
        return {
            "building_count": int(n_buildings),
            "tall_count": tall_count,
            "part_count": part_count,
            "block_count": int(len(shapes_to_process)),
            "extents_m": extents,
            "footprint_m": [round(extents[0], 1), round(extents[1], 1)],
            "triangles": int(len(final.faces)),
            "metric_crs": str(metric_crs),
        }
