"use client";

import { Suspense, useMemo } from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls, Line } from "@react-three/drei";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import * as THREE from "three";
import type { GridPlan } from "@/lib/tiling";
import { extrude, type FlatPoly, type Ring } from "@/lib/synth";

// Buildings (synth metres, crop-centred, grounded) — scaled to mm, stood up,
// and lifted to sit on top of the base.
function Model({
  geometry,
  scale,
  liftMm,
}: {
  geometry: THREE.BufferGeometry;
  scale: number;
  liftMm: number;
}) {
  const mat = useMemo(
    () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 }),
    []
  );
  return (
    <mesh
      geometry={geometry}
      material={mat}
      scale={scale}
      rotation={[-Math.PI / 2, 0, 0]}
      position={[0, liftMm, 0]}
    />
  );
}

// A base layer (land or water) under the print, `thicknessMm` thick (lives in mm).
function Base({
  polys,
  scale,
  thicknessMm,
  color,
}: {
  polys: FlatPoly[];
  scale: number;
  thicknessMm: number;
  color: string;
}) {
  const geom = useMemo(() => {
    if (thicknessMm <= 0 || !polys.length) return null;
    const t = Math.max(0.001, thicknessMm / scale); // metres -> thicknessMm after scaling
    const gs: THREE.BufferGeometry[] = [];
    for (const p of polys) {
      try {
        gs.push(extrude(p.ext as unknown as Ring, p.holes as unknown as Ring[], t));
      } catch {
        /* skip */
      }
    }
    const m = gs.length ? mergeGeometries(gs, false) : null;
    gs.forEach((g) => g.dispose());
    return m;
  }, [polys, scale, thicknessMm]);

  const mat = useMemo(
    () => new THREE.MeshStandardMaterial({ color, roughness: 1, side: THREE.DoubleSide }),
    [color]
  );
  if (!geom) return null;
  return <mesh geometry={geom} material={mat} scale={scale} rotation={[-Math.PI / 2, 0, 0]} />;
}

function rect(
  cx: number,
  cz: number,
  w: number,
  h: number,
  y: number
): [number, number, number][] {
  return [
    [cx - w / 2, y, cz - h / 2],
    [cx + w / 2, y, cz - h / 2],
    [cx + w / 2, y, cz + h / 2],
    [cx - w / 2, y, cz + h / 2],
    [cx - w / 2, y, cz - h / 2],
  ];
}

// One filled plate per tile (actual printer bed size), with a border and a
// faint inset showing the usable area inside the safety margin.
function Plates({
  numX,
  numY,
  bedW,
  bedH,
  margin,
}: {
  numX: number;
  numY: number;
  bedW: number;
  bedH: number;
  margin: number;
}) {
  const TW = numX * bedW;
  const TH = numY * bedH;
  const uw = Math.max(1, bedW - margin);
  const uh = Math.max(1, bedH - margin);

  const cells = useMemo(() => {
    const out: { x: number; z: number; dark: boolean; key: string }[] = [];
    for (let i = 0; i < numX; i++) {
      for (let j = 0; j < numY; j++) {
        out.push({
          x: -TW / 2 + (i + 0.5) * bedW,
          z: -TH / 2 + (j + 0.5) * bedH,
          dark: (i + j) % 2 === 0,
          key: `${i}_${j}`,
        });
      }
    }
    return out;
  }, [numX, numY, bedW, bedH, TW, TH]);

  return (
    <group>
      {cells.map((c) => (
        <group key={c.key}>
          {/* the build plate */}
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[c.x, -0.5, c.z]} receiveShadow>
            <planeGeometry args={[bedW * 0.985, bedH * 0.985]} />
            <meshStandardMaterial color={c.dark ? "#0b1220" : "#0f1a2e"} roughness={1} />
          </mesh>
          {/* plate edge */}
          <Line points={rect(c.x, c.z, bedW * 0.985, bedH * 0.985, -0.4)} color="#475569" lineWidth={1.5} />
          {/* usable area (inside the safety margin) */}
          <Line points={rect(c.x, c.z, uw, uh, -0.3)} color="#38bdf8" lineWidth={1} transparent opacity={0.5} />
        </group>
      ))}
    </group>
  );
}

export default function BedViewer({
  geometry,
  land,
  waterBase,
  plan,
  bedW,
  bedH,
  margin,
  baseMm,
  waterMm,
}: {
  geometry: THREE.BufferGeometry;
  land: FlatPoly[];
  waterBase: FlatPoly[];
  plan: GridPlan;
  bedW: number;
  bedH: number;
  margin: number;
  baseMm: number;
  waterMm: number;
}) {
  const span = Math.max(plan.num_x * bedW, plan.num_y * bedH) || 256;
  return (
    <Canvas
      camera={{ position: [span * 0.9, span * 0.9, span * 0.9], fov: 45, near: 0.1, far: span * 60 }}
      gl={{ antialias: true }}
      dpr={[1, 2]}
    >
      <color attach="background" args={["#020617"]} />
      <ambientLight intensity={0.7} />
      <directionalLight position={[span, span * 2, span]} intensity={1.4} />
      <directionalLight position={[-span, span, -span]} intensity={0.4} />

      <Plates
        numX={plan.num_x}
        numY={plan.num_y}
        bedW={bedW}
        bedH={bedH}
        margin={margin}
      />

      <Base polys={land} scale={plan.scale_mm_per_m} thicknessMm={baseMm} color="#c4b597" />
      <Base polys={waterBase} scale={plan.scale_mm_per_m} thicknessMm={waterMm} color="#3f6f9f" />
      <Suspense fallback={null}>
        <Model geometry={geometry} scale={plan.scale_mm_per_m} liftMm={baseMm} />
      </Suspense>

      <OrbitControls
        makeDefault
        enableDamping
        dampingFactor={0.08}
        target={[0, 0, 0]}
        maxPolarAngle={Math.PI / 2.02}
      />
    </Canvas>
  );
}
