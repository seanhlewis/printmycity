// Browser-side OpenStreetMap fetch (replaces osmnx for areas outside NYC).
// Queries the Overpass API directly — overpass-api.de sends CORS headers.
import osmtogeojson from "osmtogeojson";
import * as turf from "@turf/turf";

const ENDPOINT = "https://overpass-api.de/api/interpreter";

/** Overpass `poly:` filter string ("lat lon lat lon …") from a selection. */
function polyFilter(selection: GeoJSON.Feature): string {
  let ring: number[][];
  const g = selection.geometry;
  if (g.type === "Polygon") {
    ring = g.coordinates[0];
  } else if (g.type === "MultiPolygon") {
    // largest polygon's outer ring
    let best = g.coordinates[0];
    let bestArea = 0;
    for (const poly of g.coordinates) {
      const a = turf.area(turf.polygon(poly));
      if (a > bestArea) {
        bestArea = a;
        best = poly;
      }
    }
    ring = best[0];
  } else {
    const [minx, miny, maxx, maxy] = turf.bbox(selection as turf.AllGeoJSON);
    ring = [[minx, miny], [maxx, miny], [maxx, maxy], [minx, maxy], [minx, miny]];
  }
  // Overpass caps poly length — simplify long freeform rings.
  if (ring.length > 60) {
    const simp = turf.simplify(turf.polygon([ring]), { tolerance: 0.0002, highQuality: false });
    if (simp.geometry.type === "Polygon") ring = simp.geometry.coordinates[0];
  }
  return ring.map(([lon, lat]) => `${lat} ${lon}`).join(" ");
}

export async function fetchOsmBuildings(
  selection: GeoJSON.Feature
): Promise<GeoJSON.FeatureCollection> {
  const poly = polyFilter(selection);
  const q =
    `[out:json][timeout:90];(` +
    `way["building"](poly:"${poly}");relation["building"](poly:"${poly}");` +
    `way["building:part"](poly:"${poly}");relation["building:part"](poly:"${poly}");` +
    `);out geom;`;

  const res = await fetch(ENDPOINT, {
    method: "POST",
    body: "data=" + encodeURIComponent(q),
  });
  if (!res.ok) {
    throw new Error(
      `Overpass error ${res.status} — the area may be too large or OSM is busy.`
    );
  }
  const json = await res.json();
  const gj = osmtogeojson(json) as GeoJSON.FeatureCollection;
  gj.features = gj.features.filter(
    (f) =>
      f.geometry &&
      (f.geometry.type === "Polygon" || f.geometry.type === "MultiPolygon")
  );
  if (gj.features.length === 0) {
    throw new Error("No OpenStreetMap buildings found here — try a denser area.");
  }
  return gj;
}
