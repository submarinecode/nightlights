"use client";

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { feature as topoFeature } from "topojson-client";
import { geoContains } from "d3-geo";
import type { Feature, FeatureCollection, GeoJsonProperties, Geometry } from "geojson";
import type { GeometryCollection, Topology } from "topojson-specification";
import type { CountrySeries } from "@/lib/types";

type Hit = { iso3: string; x: number; y: number };

function lonLatToVec(lon: number, lat: number, radius: number) {
  const lambda = (lon * Math.PI) / 180;
  const phi = (lat * Math.PI) / 180;
  return new THREE.Vector3(
    radius * Math.cos(phi) * Math.sin(lambda),
    radius * Math.sin(phi),
    radius * Math.cos(phi) * Math.cos(lambda),
  );
}

function vecToLonLat(v: THREE.Vector3): [number, number] {
  const r = v.length() || 1;
  const lat = (Math.asin(THREE.MathUtils.clamp(v.y / r, -1, 1)) * 180) / Math.PI;
  const lon = (Math.atan2(v.x, v.z) * 180) / Math.PI;
  return [lon, lat];
}

function linePositions(features: Feature<Geometry, GeoJsonProperties>[], radius: number) {
  const positions: number[] = [];
  for (const feat of features) {
    const geom = feat.geometry;
    if (!geom) continue;
    const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
    for (const poly of polys) {
      for (const ring of poly) {
        for (let i = 0; i < ring.length - 1; i++) {
          const a = ring[i];
          const b = ring[i + 1];
          const dlon = Math.abs(a[0] - b[0]);
          if (dlon > 8) continue;
          const va = lonLatToVec(a[0], a[1], radius);
          const vb = lonLatToVec(b[0], b[1], radius);
          positions.push(va.x, va.y, va.z, vb.x, vb.y, vb.z);
        }
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  return geo;
}

function sphereWithUvs(radius: number) {
  const geo = new THREE.SphereGeometry(radius, 160, 96);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const [lon, lat] = vecToLonLat(v);
    uv.setXY(i, (lon + 180) / 360, (lat + 90) / 180);
  }
  uv.needsUpdate = true;
  return geo;
}

function Controls({ paused }: { paused: boolean }) {
  const { camera, gl } = useThree();
  const ref = useRef<OrbitControls | null>(null);
  useEffect(() => {
    const controls = new OrbitControls(camera, gl.domElement);
    controls.enablePan = false;
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 1.12;
    controls.maxDistance = 4.4;
    controls.rotateSpeed = 0.5;
    controls.zoomSpeed = 0.55;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.22;
    ref.current = controls;
    return () => controls.dispose();
  }, [camera, gl]);
  useFrame(() => {
    const controls = ref.current;
    if (!controls) return;
    controls.autoRotate = !paused;
    controls.update();
  });
  return null;
}

function Atmosphere() {
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: `
          varying vec3 vNormal;
          void main() {
            vNormal = normalize(normalMatrix * normal);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          varying vec3 vNormal;
          void main() {
            float f = pow(0.58 - dot(vNormal, vec3(0.0, 0.0, 1.0)), 3.2);
            gl_FragColor = vec4(0.95, 0.58, 0.28, 1.0) * f;
          }
        `,
        side: THREE.BackSide,
        blending: THREE.AdditiveBlending,
        transparent: true,
        depthWrite: false,
      }),
    [],
  );
  return (
    <mesh scale={1.065} material={material} raycast={() => null}>
      <sphereGeometry args={[1, 64, 48]} />
    </mesh>
  );
}

function Earth({
  year,
  textureUrl,
  features,
  countries,
  onHit,
}: {
  year: number;
  textureUrl: string;
  features: Feature<Geometry, GeoJsonProperties>[];
  countries: CountrySeries[];
  onHit: (hit: Hit | null) => void;
}) {
  const material = useRef<THREE.MeshBasicMaterial>(null);
  const [borders, setBorders] = useState<THREE.BufferGeometry | null>(null);
  const [highlight, setHighlight] = useState<THREE.BufferGeometry | null>(null);
  const sphere = useMemo(() => sphereWithUvs(1), []);
  const byIso = useMemo(() => {
    const map = new Map<string, Feature<Geometry, GeoJsonProperties>>();
    for (const feat of features) {
      const iso = String(feat.properties?.iso3 ?? "");
      if (iso) map.set(iso, feat);
    }
    return map;
  }, [features]);
  const meta = useMemo(() => new Map(countries.map((c) => [c.iso3, c])), [countries]);
  const hitIso = useRef<string | null>(null);

  useEffect(() => {
    setBorders(linePositions(features, 1.004));
  }, [features]);

  useEffect(() => {
    let cancel = false;
    const loader = new THREE.TextureLoader();
    loader.load(textureUrl, (tex) => {
      if (cancel) {
        tex.dispose();
        return;
      }
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 16;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      const mat = material.current;
      if (!mat) return;
      const prev = mat.map;
      mat.map = tex;
      mat.color.set("#ffffff");
      mat.needsUpdate = true;
      prev?.dispose();
    });
    return () => {
      cancel = true;
    };
  }, [textureUrl, year]);

  function pick(point: THREE.Vector3, x: number, y: number) {
    const [lon, lat] = vecToLonLat(point);
    let found: string | null = null;
    for (const c of countries) {
      if (c.wrap || c.bounds[2] - c.bounds[0] > 180) continue;
      if (lon < c.bounds[0] || lon > c.bounds[2] || lat < c.bounds[1] || lat > c.bounds[3]) continue;
      const feat = byIso.get(c.iso3);
      if (feat && geoContains(feat, [lon, lat])) {
        found = c.iso3;
        break;
      }
    }
    if (!found) {
      for (const c of countries) {
        if (!(c.wrap || c.bounds[2] - c.bounds[0] > 180)) continue;
        const feat = byIso.get(c.iso3);
        if (feat && geoContains(feat, [lon, lat])) {
          found = c.iso3;
          break;
        }
      }
    }
    if (!found) {
      if (hitIso.current) {
        hitIso.current = null;
        setHighlight(null);
      }
      onHit(null);
      return;
    }
    if (hitIso.current !== found) {
      hitIso.current = found;
      const feat = byIso.get(found);
      if (feat) setHighlight(linePositions([feat], 1.008));
    }
    onHit({ iso3: found, x, y });
    void meta;
  }

  return (
    <group>
      <mesh
        geometry={sphere}
        onPointerMove={(e) => {
          e.stopPropagation();
          const rect = (e.nativeEvent.target as HTMLElement).getBoundingClientRect?.() ?? null;
          const x = rect ? e.nativeEvent.clientX - rect.left : 0;
          const y = rect ? e.nativeEvent.clientY - rect.top : 0;
          pick(e.point, x, y);
        }}
        onPointerOut={() => {
          setHighlight(null);
          onHit(null);
        }}
      >
        <meshBasicMaterial ref={material} color="#101218" />
      </mesh>
      {borders && (
        <lineSegments geometry={borders} raycast={() => null}>
          <lineBasicMaterial color="#f3efe6" transparent opacity={0.72} />
        </lineSegments>
      )}
      {highlight && (
        <lineSegments geometry={highlight} raycast={() => null}>
          <lineBasicMaterial color="#e7a15a" transparent opacity={1} />
        </lineSegments>
      )}
      <Atmosphere />
    </group>
  );
}

export default function Globe({
  year,
  textureUrl,
  countries,
  onHover,
  onSelect,
}: {
  year: number;
  textureUrl: string;
  countries: CountrySeries[];
  onHover: (hit: Hit | null) => void;
  onSelect: (iso3: string) => void;
}) {
  const [features, setFeatures] = useState<Feature<Geometry, GeoJsonProperties>[]>([]);
  const [paused, setPaused] = useState(false);
  const reduced = useRef(false);
  const down = useRef<{ x: number; y: number; iso: string | null } | null>(null);
  const hoverIso = useRef<string | null>(null);

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    reduced.current = motion;
    setPaused(motion);
    let cancel = false;
    fetch("/topo/countries.topojson")
      .then((r) => r.json())
      .then((topo: Topology) => {
        if (cancel) return;
        const fc = topoFeature(topo, topo.objects.countries as GeometryCollection) as unknown as FeatureCollection;
        setFeatures(fc.features);
      })
      .catch(() => setFeatures([]));
    return () => {
      cancel = true;
    };
  }, []);

  return (
    <div
      className="globe-wrap"
      onPointerDown={(e) => {
        down.current = { x: e.clientX, y: e.clientY, iso: hoverIso.current };
      }}
      onPointerUp={(e) => {
        const start = down.current;
        down.current = null;
        if (!start?.iso) return;
        const dx = e.clientX - start.x;
        const dy = e.clientY - start.y;
        if (dx * dx + dy * dy < 25) onSelect(start.iso);
      }}
    >
      <Canvas
        camera={{ position: [0.98, 0.52, 2.12], fov: 38 }}
        dpr={[1, 1.75]}
        gl={{ antialias: true, toneMapping: THREE.NoToneMapping }}
        onCreated={({ gl }) => {
          gl.setClearColor("#08090b");
          gl.outputColorSpace = THREE.SRGBColorSpace;
        }}
      >
        <Earth
          year={year}
          textureUrl={textureUrl}
          features={features}
          countries={countries}
          onHit={(hit) => {
            hoverIso.current = hit?.iso3 ?? null;
            if (!reduced.current) setPaused(hit != null);
            onHover(hit);
          }}
        />
        <Controls paused={paused} />
      </Canvas>
    </div>
  );
}
