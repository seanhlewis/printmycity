import * as THREE from "three";
import { STLExporter } from "three/examples/jsm/exporters/STLExporter.js";

/** Binary STL ArrayBuffer from a BufferGeometry. */
export function stlFromGeometry(geom: THREE.BufferGeometry): ArrayBuffer {
  const mesh = new THREE.Mesh(geom);
  const exporter = new STLExporter();
  const out = exporter.parse(mesh, { binary: true }) as unknown as DataView;
  return out.buffer as ArrayBuffer;
}
