"use client";

import { useMemo } from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls, Bounds, Grid } from "@react-three/drei";
import * as THREE from "three";

function Model({ geometry }: { geometry: THREE.BufferGeometry }) {
  const mat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.85,
        metalness: 0,
      }),
    []
  );
  // synth geometry is Z-up; rotate -90° about X so it stands up (Y-up).
  return <mesh geometry={geometry} material={mat} rotation={[-Math.PI / 2, 0, 0]} />;
}

export default function ModelViewer({ geometry }: { geometry: THREE.BufferGeometry }) {
  return (
    <Canvas
      camera={{ position: [60, 60, 60], fov: 45, near: 0.1, far: 100000 }}
      gl={{ antialias: true }}
      dpr={[1, 2]}
    >
      <color attach="background" args={["#020617"]} />
      <ambientLight intensity={0.6} />
      <directionalLight position={[100, 200, 100]} intensity={1.4} />
      <directionalLight position={[-80, 50, -60]} intensity={0.4} />

      <Bounds fit clip observe margin={1.2}>
        <Model geometry={geometry} />
      </Bounds>

      <Grid
        args={[2000, 2000]}
        cellSize={10}
        cellThickness={0.5}
        cellColor="#1e293b"
        sectionSize={50}
        sectionThickness={1}
        sectionColor="#334155"
        fadeDistance={1500}
        infiniteGrid
        position={[0, -0.01, 0]}
      />

      <OrbitControls
        makeDefault
        enableDamping
        dampingFactor={0.08}
        minDistance={1}
        maxDistance={5000}
        maxPolarAngle={Math.PI / 2.05}
      />
    </Canvas>
  );
}
