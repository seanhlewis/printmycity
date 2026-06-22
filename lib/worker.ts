// Web Worker: runs the heavy synthesis off the main thread so the UI never
// freezes. Returns transferable typed arrays (zero-copy) for the merged mesh.
import { synthesize, type SynthParams } from "./synth";

type Req = {
  id: number;
  buildings: GeoJSON.FeatureCollection;
  selection: GeoJSON.Feature;
  params: SynthParams;
  water: GeoJSON.FeatureCollection | null;
  source: string;
  preclipped?: boolean;
};

self.onmessage = (e: MessageEvent<Req>) => {
  const { id, buildings, selection, params, water, source, preclipped } = e.data;
  try {
    const { geometry, land, waterBase, stats } = synthesize(buildings, selection, params, water, source, preclipped);
    const pos = geometry.attributes.position.array as Float32Array;
    const nor = geometry.attributes.normal.array as Float32Array;
    const col = geometry.attributes.color.array as Float32Array;
    (self as unknown as Worker).postMessage(
      { id, ok: true, pos, nor, col, land, waterBase, stats },
      [pos.buffer, nor.buffer, col.buffer]
    );
  } catch (err) {
    (self as unknown as Worker).postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
