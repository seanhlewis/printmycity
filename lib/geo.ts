// Geographic helpers for the client-side pipeline.
import proj4 from "proj4";
import * as turf from "@turf/turf";

export type LngLat = [number, number];

/** Build a UTM projector for the area around a lon/lat (metres, local). */
export function utmProjector(lon: number, lat: number) {
  const zone = Math.floor((lon + 180) / 6) + 1;
  const south = lat < 0 ? " +south" : "";
  const def = `+proj=utm +zone=${zone}${south} +datum=WGS84 +units=m +no_defs`;
  const fwd = (ll: LngLat): [number, number] => proj4(def, ll) as [number, number];
  return { def, zone, fwd };
}

/** Centroid lon/lat of a GeoJSON geometry. */
export function centroidLngLat(
  geom: GeoJSON.Geometry | GeoJSON.Feature
): LngLat {
  const c = turf.centroid(geom as turf.AllGeoJSON).geometry.coordinates;
  return [c[0], c[1]];
}
