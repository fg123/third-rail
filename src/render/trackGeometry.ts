import * as THREE from 'three';
import type {
  CorridorNetwork,
  SignalRuntimeState,
  TrackPoint,
} from '../sim/types.ts';
import {
  getAsphaltStreetTexture,
  getBoredTubeTexture,
  getRivetedSteelTexture,
  getTrackbedTexture,
  getTunnelCeilingTexture,
  getTunnelConcreteTexture,
  getWoodTieTexture,
} from './textures.ts';

interface SingleRibbonAcc {
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
}

type RibbonAccumulator = Map<string, SingleRibbonAcc>;

function createAcc(): RibbonAccumulator {
  return new Map<string, SingleRibbonAcc>();
}

function appendSingleStrip(
  acc: SingleRibbonAcc,
  pts: Array<{ p0: THREE.Vector3; p1: THREE.Vector3; n: THREE.Vector3; v: number }>,
  uScale: number
): void {
  if (pts.length < 2) return;
  const base = acc.positions.length / 3;
  for (let i = 0; i < pts.length; i++) {
    const s = pts[i]!;
    acc.positions.push(s.p0.x, s.p0.y, s.p0.z, s.p1.x, s.p1.y, s.p1.z);
    acc.normals.push(s.n.x, s.n.y, s.n.z, s.n.x, s.n.y, s.n.z);
    acc.uvs.push(0, s.v * uScale, 1, s.v * uScale);
    if (i < pts.length - 1) {
      const a = base + i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      acc.indices.push(a, b, c, b, d, c);
    }
  }
}

function appendQuadStrip(
  accMap: RibbonAccumulator,
  pts: Array<{ p0: THREE.Vector3; p1: THREE.Vector3; n: THREE.Vector3; v: number }>,
  uScale = 1
): void {
  if (pts.length < 2) return;
  const maxSegPts = 160;
  for (let start = 0; start < pts.length - 1; start += maxSegPts - 1) {
    const slice = pts.slice(start, Math.min(pts.length, start + maxSegPts));
    if (slice.length < 2) continue;
    const mid = slice[slice.length >> 1]!.p0;
    const key = `${Math.floor(mid.x / 6000)},${Math.floor(mid.z / 6000)}`;
    let bucket = accMap.get(key);
    if (!bucket) {
      bucket = { positions: [], normals: [], uvs: [], indices: [] };
      accMap.set(key, bucket);
    }
    appendSingleStrip(bucket, slice, uScale);
  }
}

function addChunkedRibbonMeshes(
  group: THREE.Group,
  accMap: RibbonAccumulator,
  mat: THREE.Material
): void {
  for (const acc of accMap.values()) {
    if (acc.positions.length === 0) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(acc.positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(acc.normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uvs, 2));
    geo.setIndex(acc.indices);
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = true;
    group.add(mesh);
  }
}

function pointVectors(
  pts: TrackPoint[],
  i: number
): { pos: THREE.Vector3; tan: THREE.Vector3; right: THREE.Vector3 } {
  const p = pts[i]!;
  const prev = pts[Math.max(0, i - 1)]!;
  const next = pts[Math.min(pts.length - 1, i + 1)]!;
  const tan = new THREE.Vector3(next.x - prev.x, next.y - prev.y, next.z - prev.z).normalize();
  const right = new THREE.Vector3().crossVectors(tan, new THREE.Vector3(0, 1, 0)).normalize();
  return { pos: new THREE.Vector3(p.x, p.y, p.z), tan, right };
}

function buildStationExcludeIntervals(network: CorridorNetwork): Map<string, Array<[number, number]>> {
  const map = new Map<string, Array<[number, number]>>();
  for (const st of network.stations) {
    const platLen = st.platforms[0]?.length ?? 183.5;
    for (const bind of st.stops) {
      const arr = map.get(bind.edgeId) ?? [];
      arr.push([
        Math.max(0, bind.stopS - platLen * 0.96 + 1.5),
        Math.max(0, bind.stopS + platLen * 0.04 - 1.5),
      ]);
      map.set(bind.edgeId, arr);
    }
  }
  return map;
}

function isInsideRanges(s: number, ranges: Array<[number, number]> | undefined): boolean {
  if (!ranges) return false;
  for (const [a, b] of ranges) {
    if (s >= a && s <= b) return true;
  }
  return false;
}

function createIBeamColumnGeometry(height = 5.0): THREE.BufferGeometry {
  const parts = [
    new THREE.BoxGeometry(0.08, height, 0.24),
    new THREE.BoxGeometry(0.3, height, 0.055).translate(0, 0, 0.12),
    new THREE.BoxGeometry(0.3, height, 0.055).translate(0, 0, -0.12),
  ];
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  let vOffset = 0;
  for (const g of parts) {
    const pAttr = g.getAttribute('position');
    const nAttr = g.getAttribute('normal');
    const uAttr = g.getAttribute('uv');
    const gIdx = g.getIndex();
    for (let i = 0; i < pAttr.count; i++) {
      pos.push(pAttr.getX(i), pAttr.getY(i), pAttr.getZ(i));
      norm.push(nAttr.getX(i), nAttr.getY(i), nAttr.getZ(i));
      uv.push(uAttr.getX(i), uAttr.getY(i));
    }
    if (gIdx) {
      for (let i = 0; i < gIdx.count; i++) {
        idx.push(gIdx.getX(i) + vOffset);
      }
    }
    vOffset += pAttr.count;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}

export interface BuiltTrackWorld {
  group: THREE.Group;
  updateSignals: (states: Map<string, SignalRuntimeState>) => void;
}

export function buildTrackWorld(network: CorridorNetwork): BuiltTrackWorld {
  const group = new THREE.Group();
  group.name = 'track-world';

  const railAcc = createAcc();
  const thirdRailAcc = createAcc();
  const thirdCoverAcc = createAcc();
  const roadbedAcc = createAcc();
  const tunnelWallAcc = createAcc();
  const tunnelFloorAcc = createAcc();
  const tunnelRoofAcc = createAcc();
  const boredTubeAcc = createAcc();
  const elevatedRoadAcc = createAcc();

  const tieTransforms: THREE.Matrix4[] = [];
  const columnTransforms: THREE.Matrix4[] = [];
  const tunnelBeamTransforms: THREE.Matrix4[] = [];
  const ceilingLightTransforms: THREE.Matrix4[] = [];
  const blueLightTransforms: THREE.Matrix4[] = [];
  const elGirderTransforms: THREE.Matrix4[] = [];
  const elCrossBeamTransforms: THREE.Matrix4[] = [];
  const elColumnTransforms: THREE.Matrix4[] = [];
  const tubeRingTransforms: THREE.Matrix4[] = [];

  const stationIntervals = buildStationExcludeIntervals(network);
  const up = new THREE.Vector3(0, 1, 0);

  // Build fast 2D spatial hash (10m cells) of all track centerlines (sampled every ~4m)
  // so tunnel walls & columns automatically carve clean interlocking openings near other tracks!
  interface SpatialTrackPt {
    x: number;
    y: number;
    z: number;
    edgeId: string;
  }
  const CELL_SIZE = 10;
  const spatialHash = new Map<string, SpatialTrackPt[]>();
  const switchHash = new Map<string, SpatialTrackPt[]>();
  const addSpatialPt = (
    map: Map<string, SpatialTrackPt[]>,
    x: number,
    y: number,
    z: number,
    edgeId: string
  ) => {
    const cx = Math.floor(x / CELL_SIZE);
    const cz = Math.floor(z / CELL_SIZE);
    const key = `${cx},${cz}`;
    let bucket = map.get(key);
    if (!bucket) {
      bucket = [];
      map.set(key, bucket);
    }
    bucket.push({ x, y, z, edgeId });
  };
  for (const edge of network.edges) {
    const pts = edge.points;
    const isSwitch = edge.id.startsWith('ILK_');
    if (isSwitch) {
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i]!;
        addSpatialPt(switchHash, p.x, p.y, p.z, edge.id);
        if (i < pts.length - 1) {
          const q = pts[i + 1]!;
          const seg = Math.hypot(q.x - p.x, q.z - p.z);
          const sub = Math.max(1, Math.ceil(seg / 1.5));
          for (let k = 1; k < sub; k++) {
            const f = k / sub;
            addSpatialPt(
              switchHash,
              p.x + (q.x - p.x) * f,
              p.y + (q.y - p.y) * f,
              p.z + (q.z - p.z) * f,
              edge.id
            );
          }
        }
      }
    }
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]!;
      addSpatialPt(spatialHash, p.x, p.y, p.z, edge.id);
      if (i < pts.length - 1) {
        const q = pts[i + 1]!;
        const seg = Math.hypot(q.x - p.x, q.z - p.z);
        const sub = Math.floor(seg / 4);
        for (let k = 1; k < sub; k++) {
          const f = k / sub;
          addSpatialPt(
            spatialHash,
            p.x + (q.x - p.x) * f,
            p.y + (q.y - p.y) * f,
            p.z + (q.z - p.z) * f,
            edge.id
          );
        }
      }
    }
  }

  const isNearSwitchTrack = (
    x: number,
    y: number,
    z: number,
    minHorizM = 3.15,
    excludeEdgeId: string | null = null,
    maxVertM = 4.5
  ): boolean => {
    const cx = Math.floor(x / CELL_SIZE);
    const cz = Math.floor(z / CELL_SIZE);
    const minSq = minHorizM * minHorizM;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = switchHash.get(`${cx + dx},${cz + dz}`);
        if (!bucket) continue;
        for (const tp of bucket) {
          if (excludeEdgeId && tp.edgeId === excludeEdgeId) continue;
          if (Math.abs(y - tp.y) > maxVertM) continue;
          const dSq = (tp.x - x) * (tp.x - x) + (tp.z - z) * (tp.z - z);
          if (dSq < minSq) return true;
        }
      }
    }
    return false;
  };

  const isNearTrack = (
    x: number,
    y: number,
    z: number,
    excludeEdgeId: string | null,
    minHorizM: number,
    yBelowM: number,
    yAboveM: number
  ): boolean => {
    const cx = Math.floor(x / CELL_SIZE);
    const cz = Math.floor(z / CELL_SIZE);
    const minSq = minHorizM * minHorizM;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = spatialHash.get(`${cx + dx},${cz + dz}`);
        if (!bucket) continue;
        for (const tp of bucket) {
          if (excludeEdgeId && tp.edgeId === excludeEdgeId) continue;
          const dSq = (tp.x - x) * (tp.x - x) + (tp.z - z) * (tp.z - z);
          if (dSq < minSq && y >= tp.y - yBelowM && y <= tp.y + yAboveM) {
            return true;
          }
        }
      }
    }
    return false;
  };

  // Spatial hash of underground station platforms so track-divider columns never intersect island/side platforms
  interface SpatialPlatPt {
    x: number;
    y: number;
    z: number;
    radius: number;
  }
  const platHash = new Map<string, SpatialPlatPt[]>();
  const addPlatPt = (x: number, y: number, z: number, radius: number) => {
    const cx = Math.floor(x / CELL_SIZE);
    const cz = Math.floor(z / CELL_SIZE);
    const key = `${cx},${cz}`;
    let bucket = platHash.get(key);
    if (!bucket) {
      bucket = [];
      platHash.set(key, bucket);
    }
    bucket.push({ x, y, z, radius });
  };
  for (const st of network.stations) {
    if (st.isElevated) continue;
    for (const plat of st.platforms) {
      const pts = plat.centerPoints;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i]!;
        addPlatPt(p.x, p.y, p.z, plat.width * 0.5 + 0.55);
        if (i < pts.length - 1) {
          const q = pts[i + 1]!;
          const seg = Math.hypot(q.x - p.x, q.z - p.z);
          const sub = Math.max(1, Math.floor(seg / 5));
          for (let k = 1; k < sub; k++) {
            const f = k / sub;
            addPlatPt(
              p.x + (q.x - p.x) * f,
              p.y + (q.y - p.y) * f,
              p.z + (q.z - p.z) * f,
              plat.width * 0.5 + 0.55
            );
          }
        }
      }
    }
  }
  const isNearPlatform = (x: number, y: number, z: number, extraMargin = 0): boolean => {
    const cx = Math.floor(x / CELL_SIZE);
    const cz = Math.floor(z / CELL_SIZE);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = platHash.get(`${cx + dx},${cz + dz}`);
        if (!bucket) continue;
        for (const pp of bucket) {
          const r = pp.radius + extraMargin;
          const dSq = (pp.x - x) * (pp.x - x) + (pp.z - z) * (pp.z - z);
          if (dSq < r * r && Math.abs(y - pp.y) < 4.5) {
            return true;
          }
        }
      }
    }
    return false;
  };

  for (const edge of network.edges) {
    const pts = edge.points;
    if (pts.length < 2) continue;
    const isBridge =
      edge.structure === 'bridge_manhattan' || edge.structure === 'bridge_approach';
    const isElevated = edge.structure === 'elevated';
    const isOpenCut = edge.structure === 'open_cut';
    const isAtGrade = edge.structure === 'at_grade';
    const isBoredTube = edge.structure === 'bored_tube';
    const isPortal = edge.structure === 'portal';
    const isOpenAir = isBridge || isElevated || isOpenCut || isAtGrade;

    const isSwitchEdge = edge.id.startsWith('ILK_');
    const isTurnSwitchEdge = edge.id.startsWith('ILK_TURN_');

    // Trackbed, Running Rails (1.435m gauge), Third Rail (+0.96m), Cover Board
    // Third rail & protection board cleanly break (gap) at every switch frog / track crossing so
    // live third rail NEVER crosses over an adjacent running rail!
    const leftRailStrip: Array<{ p0: THREE.Vector3; p1: THREE.Vector3; n: THREE.Vector3; v: number }> = [];
    const rightRailStrip: Array<{ p0: THREE.Vector3; p1: THREE.Vector3; n: THREE.Vector3; v: number }> = [];
    let thirdStrip: Array<{ p0: THREE.Vector3; p1: THREE.Vector3; n: THREE.Vector3; v: number }> = [];
    let coverStrip: Array<{ p0: THREE.Vector3; p1: THREE.Vector3; n: THREE.Vector3; v: number }> = [];
    const bedStrip: Array<{ p0: THREE.Vector3; p1: THREE.Vector3; n: THREE.Vector3; v: number }> = [];

    const flushThirdRail = () => {
      if (thirdStrip.length >= 2) {
        // Taper the ends down slightly like real MTA third-rail approach ramps
        const rampDrop = 0.065;
        thirdStrip[0]!.p0.y -= rampDrop;
        thirdStrip[0]!.p1.y -= rampDrop;
        thirdStrip[thirdStrip.length - 1]!.p0.y -= rampDrop;
        thirdStrip[thirdStrip.length - 1]!.p1.y -= rampDrop;
        appendQuadStrip(thirdRailAcc, thirdStrip, 0.2);
      }
      if (coverStrip.length >= 2) {
        appendQuadStrip(thirdCoverAcc, coverStrip, 0.2);
      }
      thirdStrip = [];
      coverStrip = [];
    };

    const railLiftY = isSwitchEdge ? 0.003 : 0;
    const bedDropY = isSwitchEdge ? -0.185 : -0.16;

    for (let i = 0; i < pts.length; i++) {
      const { pos, right } = pointVectors(pts, i);
      const s = pts[i]!.s;
      const halfGauge = 0.7175;
      const railW = 0.085;

      // Left & right running rail top surfaces (at Y = 0 relative to TOR)
      const lCenter = pos.clone().addScaledVector(right, -halfGauge).add(new THREE.Vector3(0, railLiftY, 0));
      const rCenter = pos.clone().addScaledVector(right, halfGauge).add(new THREE.Vector3(0, railLiftY, 0));
      leftRailStrip.push({
        p0: lCenter.clone().addScaledVector(right, -railW * 0.5),
        p1: lCenter.clone().addScaledVector(right, railW * 0.5),
        n: up,
        v: s,
      });
      rightRailStrip.push({
        p0: rCenter.clone().addScaledVector(right, -railW * 0.5),
        p1: rCenter.clone().addScaledVector(right, railW * 0.5),
        n: up,
        v: s,
      });

      // Third rail (+0.96m outboard on left side): break cleanly across all switch throats & track crossings!
      const trSide = -1;
      const trCenter = pos.clone().addScaledVector(right, trSide * 0.96).add(new THREE.Vector3(0, 0.09, 0));
      const nearSwitchFrog = isSwitchEdge
        ? isTurnSwitchEdge ||
          s < 16 ||
          s > edge.length - 16 ||
          isNearTrack(trCenter.x, pos.y, trCenter.z, edge.id, 1.95, 1.2, 1.2)
        : isNearSwitchTrack(trCenter.x, pos.y, trCenter.z, 1.85, edge.id, 1.2) ||
          isNearTrack(trCenter.x, pos.y, trCenter.z, edge.id, 1.35, 1.0, 1.0);

      if (nearSwitchFrog) {
        flushThirdRail();
      } else {
        thirdStrip.push({
          p0: trCenter.clone().addScaledVector(right, -0.045),
          p1: trCenter.clone().addScaledVector(right, 0.045),
          n: up,
          v: s,
        });
        const covCenter = trCenter.clone().add(new THREE.Vector3(0, 0.09, 0));
        coverStrip.push({
          p0: covCenter.clone().addScaledVector(right, -0.11),
          p1: covCenter.clone().addScaledVector(right, 0.11),
          n: up,
          v: s,
        });
      }

      // Trackbed roadbed ribbon (-0.16m below TOR, slightly lower on switch frogs to avoid z-fighting)
      const bedPos = pos.clone().add(new THREE.Vector3(0, bedDropY, 0));
      bedStrip.push({
        p0: bedPos.clone().addScaledVector(right, -1.65),
        p1: bedPos.clone().addScaledVector(right, 1.65),
        n: up,
        v: s,
      });
    }

    appendQuadStrip(railAcc, leftRailStrip, 0.2);
    appendQuadStrip(railAcc, rightRailStrip, 0.2);
    flushThirdRail();
    appendQuadStrip(roadbedAcc, bedStrip, 0.2);

    // Instanced wooden cross ties (1.8m on core/elevated corridors, 3.2m on deep underground strata)
    const isIsolatedStratum =
      Math.max(pts[0]!.y, pts[pts.length - 1]!.y) <= -24 &&
      !isBoredTube &&
      !edge.id.startsWith('ILK_');
    const tieStep = isIsolatedStratum ? 3.2 : 1.8;
    let pIdx = 0;
    for (let s = 0.5; s < edge.length - 0.5; s += tieStep) {
      while (pIdx < pts.length - 2 && pts[pIdx + 1]!.s < s) pIdx++;
      const a = pts[pIdx]!;
      const b = pts[pIdx + 1] ?? a;
      const t = (s - a.s) / Math.max(1e-5, b.s - a.s);
      const pos = new THREE.Vector3(
        a.x + (b.x - a.x) * t,
        a.y + (b.y - a.y) * t - (isSwitchEdge ? 0.11 : 0.09),
        a.z + (b.z - a.z) * t
      );
      // Skip duplicate overlapping cross-ties on switch frogs where the mainline track already provides ties
      if (isSwitchEdge && isNearTrack(pos.x, pos.y + 0.11, pos.z, edge.id, 1.95, 0.8, 0.8)) {
        continue;
      }
      const tan = new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z).normalize();
      const right = new THREE.Vector3().crossVectors(tan, up).normalize();
      const realUp = new THREE.Vector3().crossVectors(right, tan).normalize();
      const mat = new THREE.Matrix4().makeBasis(right, realUp, tan.clone().negate());
      mat.setPosition(pos);
      tieTransforms.push(mat);
    }

    // Elevated Queens Viaduct Steel Girders, Cross-Bents, Columns & Underlying Avenue
    const emitElevatedGirdersAndBents = (minY: number) => {
      let gIdx = 0;
      for (let s = 6; s < edge.length - 6; s += 12) {
        while (gIdx < pts.length - 2 && pts[gIdx + 1]!.s < s) gIdx++;
        const a = pts[gIdx]!;
        const b = pts[gIdx + 1] ?? a;
        const t = (s - a.s) / Math.max(1e-5, b.s - a.s);
        const pos = new THREE.Vector3(
          a.x + (b.x - a.x) * t,
          a.y + (b.y - a.y) * t,
          a.z + (b.z - a.z) * t
        );
        if (pos.y < minY) continue;
        const tan = new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z).normalize();
        const right = new THREE.Vector3().crossVectors(tan, up).normalize();
        const realUp = new THREE.Vector3().crossVectors(right, tan).normalize();
        const gMat = new THREE.Matrix4().makeBasis(right, realUp, tan.clone().negate());
        gMat.setPosition(pos.clone().add(new THREE.Vector3(0, -0.62, 0)));
        elGirderTransforms.push(gMat);
      }

      const isCrossBeamClear = (
        pos: THREE.Vector3,
        right: THREE.Vector3,
        centerLat: number,
        width: number
      ): boolean => {
        for (const frac of [-0.45, -0.22, 0, 0.22, 0.45]) {
          const sp = pos.clone().addScaledVector(right, centerLat + width * frac);
          if (isNearTrack(sp.x, pos.y - 1.15, sp.z, edge.id, 2.2, 4.4, 0.8)) {
            return false;
          }
        }
        return true;
      };

      const isQbpUp = edge.bundleId === 'IRT_7_QBP_UP';
      const isQbpLo = edge.bundleId === 'IRT_7_QBP_LO';
      const isQbpRampBundle = edge.bundleId === 'IRT_7_CSQ' || edge.bundleId === 'IRT_7_QBP_OUT';

      if (edge.laneIndex === 0) {
        const cbCenterLat = isQbpUp ? -3.8 : isQbpLo ? 3.8 : edge.laneCount === 2 ? -3.2 : -6.4;
        const cbWidth = isQbpUp || isQbpLo ? 12.6 : edge.laneCount === 2 ? 9.8 : 16.6;
        const colOffsets = isQbpUp
          ? [2.0, -9.6]
          : isQbpLo
            ? []
            : edge.laneCount === 2
              ? [0.5, -6.9]
              : [0.5, -13.3];

        let bIdx = 0;
        for (let s = 9; s < edge.length - 9; s += 18) {
          while (bIdx < pts.length - 2 && pts[bIdx + 1]!.s < s) bIdx++;
          const a = pts[bIdx]!;
          const b = pts[bIdx + 1] ?? a;
          const t = (s - a.s) / Math.max(1e-5, b.s - a.s);
          const pos = new THREE.Vector3(
            a.x + (b.x - a.x) * t,
            a.y + (b.y - a.y) * t,
            a.z + (b.z - a.z) * t
          );
          if (pos.y < minY) continue;
          const tan = new THREE.Vector3(b.x - a.x, 0, b.z - a.z).normalize();
          const right = new THREE.Vector3().crossVectors(tan, up).normalize();

          const rampSplit = isQbpRampBundle && pos.y > 11.8;
          const spanClear = !rampSplit && isCrossBeamClear(pos, right, cbCenterLat, cbWidth);
          const colH = Math.max(1.5, pos.y - 0.85);
          const checkMidY = Math.max(0.5, (pos.y - 1.25) * 0.5);
          const checkHalfH = checkMidY + 0.4;
          const checkColClear = (lat: number) => {
            const tp = new THREE.Vector3(pos.x, colH * 0.5, pos.z).addScaledVector(right, lat);
            return !isNearTrack(tp.x, checkMidY, tp.z, null, 2.15, checkHalfH, checkHalfH);
          };

          let effCenter = 0;
          let effWidth = 3.8;
          let effCols: number[] = [];
          if (spanClear) {
            effCenter = cbCenterLat;
            effWidth = cbWidth;
            effCols = colOffsets.filter((lat) => checkColClear(lat));
          } else {
            if (checkColClear(0)) {
              effCenter = 0;
              effWidth = 3.8;
              effCols = [0];
            } else if (checkColClear(-2.1) && checkColClear(2.1)) {
              effCenter = 0;
              effWidth = 4.8;
              effCols = [-2.1, 2.1];
            } else if (checkColClear(1.75)) {
              effCenter = 0.25;
              effWidth = 4.2;
              effCols = [1.75];
            } else if (checkColClear(-1.75)) {
              effCenter = -0.25;
              effWidth = 4.2;
              effCols = [-1.75];
            }
          }

          const cbMat = new THREE.Matrix4().makeBasis(right, up, tan.clone().negate());
          cbMat.scale(new THREE.Vector3(effWidth, 1.05, 0.72));
          cbMat.setPosition(
            pos.clone().addScaledVector(right, effCenter).add(new THREE.Vector3(0, -1.15, 0))
          );
          elCrossBeamTransforms.push(cbMat);

          for (const cLat of effCols) {
            const cPos = new THREE.Vector3(pos.x, colH * 0.5, pos.z).addScaledVector(right, cLat);
            const cMat = new THREE.Matrix4().makeBasis(right, up, tan.clone().negate());
            cMat.scale(new THREE.Vector3(0.54, colH, 0.54));
            cMat.setPosition(cPos);
            elColumnTransforms.push(cMat);
          }
        }
      } else if (isQbpRampBundle && edge.laneIndex === 1) {
        // Lower ramp WB track gets clean independent single-track bents & piers where diverging under Upper EB
        let bIdx = 0;
        for (let s = 9; s < edge.length - 9; s += 18) {
          while (bIdx < pts.length - 2 && pts[bIdx + 1]!.s < s) bIdx++;
          const a = pts[bIdx]!;
          const b = pts[bIdx + 1] ?? a;
          const t = (s - a.s) / Math.max(1e-5, b.s - a.s);
          const pos = new THREE.Vector3(
            a.x + (b.x - a.x) * t,
            a.y + (b.y - a.y) * t,
            a.z + (b.z - a.z) * t
          );
          if (pos.y < minY || pos.y >= 12.2) continue;
          const tan = new THREE.Vector3(b.x - a.x, 0, b.z - a.z).normalize();
          const right = new THREE.Vector3().crossVectors(tan, up).normalize();
          const cbMat = new THREE.Matrix4().makeBasis(right, up, tan.clone().negate());
          cbMat.scale(new THREE.Vector3(3.8, 0.95, 0.68));
          cbMat.setPosition(pos.clone().add(new THREE.Vector3(0, -1.1, 0)));
          elCrossBeamTransforms.push(cbMat);

          const colH = Math.max(1.5, pos.y - 0.85);
          const cPos = new THREE.Vector3(pos.x, colH * 0.5, pos.z);
          const checkMidY = Math.max(0.5, (pos.y - 1.25) * 0.5);
          const checkHalfH = checkMidY + 0.4;
          if (!isNearTrack(cPos.x, checkMidY, cPos.z, null, 2.15, checkHalfH, checkHalfH)) {
            const cMat = new THREE.Matrix4().makeBasis(right, up, tan.clone().negate());
            cMat.scale(new THREE.Vector3(0.54, colH, 0.54));
            cMat.setPosition(cPos);
            elColumnTransforms.push(cMat);
          }
        }
      }
    };

    if (isElevated) {
      const isQbpUp = edge.bundleId === 'IRT_7_QBP_UP';
      const isQbpLo = edge.bundleId === 'IRT_7_QBP_LO';
      if (edge.laneIndex === 0 && !isQbpLo) {
        const roadStrip: Array<{ p0: THREE.Vector3; p1: THREE.Vector3; n: THREE.Vector3; v: number }> = [];
        const centerOffset = isQbpUp ? -3.8 : edge.laneCount === 2 ? -3.2 : -6.4;
        const halfRoadW = edge.laneCount === 2 && !isQbpUp ? 8.2 : 10.2;
        for (let i = 0; i < pts.length; i++) {
          const { pos, right } = pointVectors(pts, i);
          const centerSt = new THREE.Vector3(pos.x, 0.05, pos.z).addScaledVector(right, centerOffset);
          roadStrip.push({
            p0: centerSt.clone().addScaledVector(right, -halfRoadW),
            p1: centerSt.clone().addScaledVector(right, halfRoadW),
            n: up,
            v: pts[i]!.s,
          });
        }
        appendQuadStrip(elevatedRoadAcc, roadStrip, 0.08);
      }
      emitElevatedGirdersAndBents(-100);
    } else if (isPortal) {
      emitElevatedGirdersAndBents(4.2);
    } else if (isOpenCut || isAtGrade) {
      // Open-Cut (sunken concrete trench with 4.8m retaining walls & street overpasses)
      // or At-Grade (ground-level ballast right-of-way with 1.35m concrete parapet fence)
      const ranges = stationIntervals.get(edge.id);
      const isOuterWest = edge.laneIndex === 0;
      const isOuterEast = edge.laneIndex === edge.laneCount - 1;
      const wallH = isOpenCut ? 4.85 : 1.35;

      // Continuous sealed trench floor / ballast embankment
      const floorStrip: Array<{ p0: THREE.Vector3; p1: THREE.Vector3; n: THREE.Vector3; v: number }> = [];
      for (let i = 0; i < pts.length; i++) {
        const { pos, right } = pointVectors(pts, i);
        const fL = isAtGrade ? -3.4 : -2.6;
        const fR = isAtGrade ? 3.4 : 2.6;
        floorStrip.push({
          p0: pos.clone().addScaledVector(right, fL).add(new THREE.Vector3(0, -0.26, 0)),
          p1: pos.clone().addScaledVector(right, fR).add(new THREE.Vector3(0, -0.26, 0)),
          n: up,
          v: pts[i]!.s,
        });
      }
      appendQuadStrip(tunnelFloorAcc, floorStrip, 0.14);

      // Outer retaining walls (open_cut) or right-of-way fences (at_grade) outside stations
      if (edge.laneCount === 1 || isOuterWest || isOuterEast) {
        const sideOffsets = edge.laneCount === 1 ? [-2.35, 2.35] : [2.45];
        for (const latOff of sideOffsets) {
          const inward = latOff > 0 ? -1 : 1;
          let wStrip: Array<{ p0: THREE.Vector3; p1: THREE.Vector3; n: THREE.Vector3; v: number }> = [];
          for (let i = 0; i < pts.length; i++) {
            const inSt = isInsideRanges(pts[i]!.s, ranges);
            if (inSt) {
              if (wStrip.length >= 2) appendQuadStrip(tunnelWallAcc, wStrip, 0.14);
              wStrip = [];
              continue;
            }
            const { pos, right } = pointVectors(pts, i);
            const wBase = pos.clone().addScaledVector(right, latOff).add(new THREE.Vector3(0, -0.2, 0));
            const wTop = wBase.clone().add(new THREE.Vector3(0, wallH, 0));
            const n = right.clone().multiplyScalar(inward);
            wStrip.push({
              p0: inward < 0 ? wBase : wTop,
              p1: inward < 0 ? wTop : wBase,
              n,
              v: pts[i]!.s,
            });
          }
          if (wStrip.length >= 2) appendQuadStrip(tunnelWallAcc, wStrip, 0.14);
        }
      }

      // Open-cut street overpass bridges spanning across the sunken trench every ~180m
      if (isOpenCut && edge.laneIndex === 0) {
        let oIdx = 0;
        for (let s = 90; s < edge.length - 90; s += 180) {
          if (isInsideRanges(s, ranges)) continue;
          while (oIdx < pts.length - 2 && pts[oIdx + 1]!.s < s) oIdx++;
          const { pos, tan, right } = pointVectors(pts, oIdx);
          const realUp = new THREE.Vector3().crossVectors(right, tan).normalize();
          const spanW = edge.laneCount === 2 ? 10.6 : 18.0;
          const latCenter = edge.laneCount === 2 ? -2.4 : -6.0;
          const bMat = new THREE.Matrix4().makeBasis(right, realUp, tan.clone().negate());
          bMat.scale(new THREE.Vector3(spanW, 0.95, 11.5));
          bMat.setPosition(
            pos.clone().addScaledVector(right, latCenter).add(new THREE.Vector3(0, 5.15, 0))
          );
          tunnelBeamTransforms.push(bMat);
        }
      }
    }

    // Tunnel Enclosure (walls, ceiling, steel columns, tunnel lights) ONLY underground outside stations
    if (!isOpenAir) {
      const ranges = stationIntervals.get(edge.id);
      const isOuterWest = edge.laneIndex === 0;
      const isOuterEast = edge.laneIndex === edge.laneCount - 1;
      const isPortalApproach =
        (edge.id === 'BW_CANAL_LOW_SB' ||
          edge.id === 'BW_CANAL_LOW_NB' ||
          edge.id === 'IND_CHRYSTIE_SB' ||
          edge.id === 'IND_CHRYSTIE_NB') &&
        edge.length > 300;

      const pointYAtS = (targetS: number): number => {
        let lo = 0;
        let hi = pts.length - 1;
        while (lo < hi - 1) {
          const mid = (lo + hi) >> 1;
          if (pts[mid]!.s <= targetS) lo = mid;
          else hi = mid;
        }
        const a = pts[lo]!;
        const b = pts[Math.min(pts.length - 1, lo + 1)]!;
        const span = Math.max(1e-5, b.s - a.s);
        const f = Math.max(0, Math.min(1, (targetS - a.s) / span));
        return a.y + (b.y - a.y) * f;
      };

      // Determine tunnel open cutoff: portals emerge cleanly at Y >= 0.8m; Manhattan Bridge portals emerge last 210m!
      const tunnelCutoffCheck = (s: number) => {
        if (isPortal) return pointYAtS(s) >= 0.8;
        if (isPortalApproach) {
          const isNB = edge.id.endsWith('_NB');
          const distToBridge = isNB ? s : edge.length - s;
          if (distToBridge < 210) return true;
        }
        return false;
      };

      const buildBoredTubeRun = (startIdx: number, endIdx: number) => {
        const angles = [-2.35, -1.75, -1.15, -0.58, 0, 0.58, 1.15, 1.75, 2.35];
        const radius = 2.55;
        for (let k = 0; k < angles.length - 1; k++) {
          const a0 = angles[k]!;
          const a1 = angles[k + 1]!;
          const midA = (a0 + a1) * 0.5;
          const strip: Array<{ p0: THREE.Vector3; p1: THREE.Vector3; n: THREE.Vector3; v: number }> = [];
          for (let i = startIdx; i <= endIdx; i++) {
            const { pos, right } = pointVectors(pts, i);
            const p0 = pos
              .clone()
              .addScaledVector(right, radius * Math.sin(a0))
              .add(new THREE.Vector3(0, 2.05 + radius * Math.cos(a0), 0));
            const p1 = pos
              .clone()
              .addScaledVector(right, radius * Math.sin(a1))
              .add(new THREE.Vector3(0, 2.05 + radius * Math.cos(a1), 0));
            const n = right
              .clone()
              .multiplyScalar(-Math.sin(midA))
              .add(new THREE.Vector3(0, -Math.cos(midA), 0))
              .normalize();
            strip.push({ p0, p1, n, v: pts[i]!.s });
          }
          appendQuadStrip(boredTubeAcc, strip, 0.16);
        }
      };

      // Build continuous outer walls ONLY where wall stays >= 2.45m clear of ALL other tracks!
      const wallHeight = 5.1;
      const buildWallSegment = (
        startIdx: number,
        endIdx: number,
        latOffset: number,
        inwardSign: number,
        h = wallHeight
      ) => {
        let wallStrip: Array<{ p0: THREE.Vector3; p1: THREE.Vector3; n: THREE.Vector3; v: number }> = [];
        for (let i = startIdx; i <= endIdx; i++) {
          const { pos, right } = pointVectors(pts, i);
          const wallBase = pos.clone().addScaledVector(right, latOffset).add(new THREE.Vector3(0, -0.2, 0));
          // Sample middle height of wall for track & station-platform clearance check
          const blocked =
            !isIsolatedStratum &&
            (isNearTrack(
              wallBase.x,
              pos.y + Math.min(1.8, h * 0.45),
              wallBase.z,
              edge.id,
              2.45,
              0.8,
              4.9
            ) ||
              isNearPlatform(wallBase.x, pos.y, wallBase.z, 0.25));
          if (blocked) {
            if (wallStrip.length >= 2) {
              appendQuadStrip(tunnelWallAcc, wallStrip, 0.14);
            }
            wallStrip = [];
            continue;
          }
          const wallTop = wallBase.clone().add(new THREE.Vector3(0, h, 0));
          const n = right.clone().multiplyScalar(inwardSign);
          wallStrip.push({
            p0: inwardSign < 0 ? wallBase : wallTop,
            p1: inwardSign < 0 ? wallTop : wallBase,
            n,
            v: pts[i]!.s,
          });
        }
        if (wallStrip.length >= 2) {
          appendQuadStrip(tunnelWallAcc, wallStrip, 0.14);
        }
      };

      const buildCeilingSegment = (
        startIdx: number,
        endIdx: number,
        leftLat: number,
        rightLat: number,
        yBump = 0
      ) => {
        let roofStrip: Array<{ p0: THREE.Vector3; p1: THREE.Vector3; n: THREE.Vector3; v: number }> = [];
        const down = new THREE.Vector3(0, -1, 0);
        for (let i = startIdx; i <= endIdx; i++) {
          const { pos, right } = pointVectors(pts, i);
          const ceilY = pos.y + wallHeight - 0.2 + yBump;
          const midLat = (leftLat + rightLat) * 0.5;
          const cMid = pos.clone().addScaledVector(right, midLat);
          if (!isIsolatedStratum && isNearTrack(cMid.x, ceilY, cMid.z, edge.id, 3.2, 1.8, 2.2)) {
            if (roofStrip.length >= 2) appendQuadStrip(tunnelRoofAcc, roofStrip, 0.14);
            roofStrip = [];
            continue;
          }
          const c0 = pos.clone().addScaledVector(right, leftLat).add(new THREE.Vector3(0, wallHeight - 0.2 + yBump, 0));
          const c1 = pos.clone().addScaledVector(right, rightLat).add(new THREE.Vector3(0, wallHeight - 0.2 + yBump, 0));
          roofStrip.push({ p0: c1, p1: c0, n: down, v: pts[i]!.s });
        }
        if (roofStrip.length >= 2) {
          appendQuadStrip(tunnelRoofAcc, roofStrip, 0.14);
        }
      };

      const buildFloorSegment = (
        startIdx: number,
        endIdx: number,
        leftLat: number,
        rightLat: number,
        yOffset: number
      ) => {
        const floorStrip: Array<{ p0: THREE.Vector3; p1: THREE.Vector3; n: THREE.Vector3; v: number }> = [];
        const floorUp = new THREE.Vector3(0, 1, 0);
        for (let i = startIdx; i <= endIdx; i++) {
          const { pos, right } = pointVectors(pts, i);
          const f0 = pos
            .clone()
            .addScaledVector(right, leftLat)
            .add(new THREE.Vector3(0, yOffset, 0));
          const f1 = pos
            .clone()
            .addScaledVector(right, rightLat)
            .add(new THREE.Vector3(0, yOffset, 0));
          floorStrip.push({ p0: f0, p1: f1, n: floorUp, v: pts[i]!.s });
        }
        if (floorStrip.length >= 2) {
          appendQuadStrip(tunnelFloorAcc, floorStrip, 0.14);
        }
      };

      // Continuous sealed tunnel invert floor across ALL non-bored underground runs & portal ramps (including inside stations)
      if (!isBoredTube) {
        let floorStart = -1;
        for (let i = 0; i < pts.length; i++) {
          const sealed = isPortal ? pts[i]!.y < 4.8 : !tunnelCutoffCheck(pts[i]!.s);
          if (sealed && floorStart === -1) floorStart = i;
          if ((!sealed || i === pts.length - 1) && floorStart !== -1) {
            const floorEnd = sealed ? i : i - 1;
            if (floorEnd > floorStart) {
              if (edge.laneCount === 1) {
                buildFloorSegment(floorStart, floorEnd, -2.2, 2.2, -0.28);
              } else if (edge.laneCount === 2) {
                if (isOuterWest) buildFloorSegment(floorStart, floorEnd, -2.6, 2.4, -0.28);
                if (isOuterEast) buildFloorSegment(floorStart, floorEnd, -2.6, 2.4, -0.31);
              } else {
                if (isOuterWest || isOuterEast) {
                  buildFloorSegment(floorStart, floorEnd, -4.6, 2.4, -0.30);
                } else {
                  buildFloorSegment(floorStart, floorEnd, -2.6, 2.6, -0.26);
                }
              }
            }
            floorStart = -1;
          }
        }
      }

      // Seal vertical grade-separation step under Canal St Upper Local & Lex 51 St–Grand Central deck-split above diving express tunnels
      const isCanalSplit = edge.id === 'BW_CANAL_UP_SB_LOC' || edge.id === 'BW_CANAL_UP_NB_LOC';
      const isLexDeckSplit = edge.id === 'LEX_SB_LOC' || edge.id === 'LEX_NB_LOC';
      if (isCanalSplit || isLexDeckSplit) {
        const skirtStrip: Array<{ p0: THREE.Vector3; p1: THREE.Vector3; n: THREE.Vector3; v: number }> = [];
        for (let i = 0; i < pts.length; i++) {
          const sCur = pts[i]!.s;
          const inSplitZone = isCanalSplit
            ? true
            : edge.id === 'LEX_SB_LOC'
              ? sCur <= 540
              : sCur >= edge.length - 540;
          if (!inSplitZone || isInsideRanges(sCur, ranges)) {
            if (skirtStrip.length >= 2) appendQuadStrip(tunnelWallAcc, skirtStrip, 0.14);
            skirtStrip.length = 0;
            continue;
          }
          const { pos, right } = pointVectors(pts, i);
          const sBase = pos.clone().addScaledVector(right, -2.15);
          if (isNearTrack(sBase.x, pos.y - 1.2, sBase.z, edge.id, 1.9, 1.5, 2.2)) {
            if (skirtStrip.length >= 2) appendQuadStrip(tunnelWallAcc, skirtStrip, 0.14);
            skirtStrip.length = 0;
            continue;
          }
          const pBot = sBase.clone().add(new THREE.Vector3(0, isLexDeckSplit ? -4.2 : -3.2, 0));
          const pTop = sBase.clone().add(new THREE.Vector3(0, -0.16, 0));
          skirtStrip.push({ p0: pTop, p1: pBot, n: right.clone(), v: sCur });
        }
        if (skirtStrip.length >= 2) appendQuadStrip(tunnelWallAcc, skirtStrip, 0.14);
      }

      // Walk points to find contiguous underground non-station runs
      // Skip walls, ceilings, and bay columns on terminal crossover switches (`ILK_TURN_*`)
      // so the interlocking throat between arrival and opposite tracks remains visually open.
      const isTurnSwitch = edge.id.startsWith('ILK_TURN_');
      if (isTurnSwitch) continue;

      let runStart = -1;
      for (let i = 0; i < pts.length; i++) {
        const inStation = isInsideRanges(pts[i]!.s, ranges);
        const openAir = tunnelCutoffCheck(pts[i]!.s);
        const underground = !inStation && !openAir;

        if (underground && runStart === -1) {
          runStart = i;
        }
        if ((!underground || i === pts.length - 1) && runStart !== -1) {
          const runEnd = underground ? i : i - 1;
          // Extend 1 boundary vertex into adjacent exclusion zone so tunnel ceilings/walls meet station bulkheads seamlessly
          const extStart = Math.max(0, runStart - 1);
          const extEnd = Math.min(pts.length - 1, runEnd + 1);
          if (extEnd > extStart) {
            if (isBoredTube) {
              buildBoredTubeRun(extStart, extEnd);
            } else if (edge.laneCount === 1 || edge.laneCount === 2) {
              // 1-2 track edges (connectors / DeKalb interlockings / Brighton / Flushing / Lex 2-track)
              if (edge.laneCount === 1) {
                buildWallSegment(extStart, extEnd, -2.15, 1);
                buildWallSegment(extStart, extEnd, 2.15, -1);
                buildCeilingSegment(extStart, extEnd, -2.15, 2.15);
              } else {
                // 2-track bundle: asymmetric overlapping ceiling widths seal narrow 4.8m AND wide 7.8–10.4m corridors
                if (isOuterWest) {
                  buildWallSegment(extStart, extEnd, 2.35, -1);
                  buildCeilingSegment(extStart, extEnd, -5.6, 2.45, 0.03);
                }
                if (isOuterEast) {
                  buildWallSegment(extStart, extEnd, 2.35, -1);
                  buildCeilingSegment(extStart, extEnd, -2.65, 2.45, 0.0);
                }
              }
            } else {
              // 4- or 6-track bundle: widened inward ceiling span seals Lex 51 St–Grand Central flare zone too
              if (isOuterWest || isOuterEast) {
                buildWallSegment(extStart, extEnd, 2.4, -1);
                buildCeilingSegment(extStart, extEnd, -9.8, 2.45, isOuterWest ? 0.03 : 0.0);
              } else {
                // Inner express tracks carry central tunnel ceiling strip
                buildCeilingSegment(extStart, extEnd, -2.5, 2.5, 0.015);
              }
            }
          }
          runStart = -1;
        }
      }

      // Portal open-cut concrete retaining parapet walls & tunnel portal headwall at ground emergence (Y = 0.8..4.8m)
      if (isPortal) {
        let rampStart = -1;
        for (let i = 0; i < pts.length; i++) {
          const inStation = isInsideRanges(pts[i]!.s, ranges);
          const inOpenRamp = !inStation && pts[i]!.y >= 0.8 && pts[i]!.y < 4.8;
          if (inOpenRamp && rampStart === -1) rampStart = i;
          if ((!inOpenRamp || i === pts.length - 1) && rampStart !== -1) {
            const rampEnd = inOpenRamp ? i : i - 1;
            if (rampEnd > rampStart) {
              if (edge.laneCount === 1) {
                buildWallSegment(rampStart, rampEnd, -2.15, 1, 2.35);
                buildWallSegment(rampStart, rampEnd, 2.15, -1, 2.35);
              } else if (isOuterWest || isOuterEast) {
                buildWallSegment(rampStart, rampEnd, 2.35, -1, 2.35);
              }
            }
            rampStart = -1;
          }
          if (i > 0) {
            const prevY = pts[i - 1]!.y;
            const curY = pts[i]!.y;
            if ((prevY < 0.8 && curY >= 0.8) || (prevY >= 0.8 && curY < 0.8)) {
              const { pos, tan, right } = pointVectors(pts, i);
              const realUp = new THREE.Vector3().crossVectors(right, tan).normalize();
              const hMat = new THREE.Matrix4().makeBasis(right, realUp, tan.clone().negate());
              hMat.scale(new THREE.Vector3(5.2, 1.15, 0.9));
              hMat.setPosition(pos.clone().add(new THREE.Vector3(0, 4.75, 0)));
              tunnelBeamTransforms.push(hMat);
            }
          }
        }
      }

      // Instanced Flanged Steel I-Beam Columns & Overhead Roof Girders EVERYWHERE
      let cIdx = 0;
      let stepCount = 0;
      const colStep = isIsolatedStratum ? 7.2 : 4.8;
      for (let s = 3; s < edge.length - 3; s += colStep) {
        stepCount++;
        const inStation = isInsideRanges(s, ranges);
        if (tunnelCutoffCheck(s)) continue;
        while (cIdx < pts.length - 2 && pts[cIdx + 1]!.s < s) cIdx++;
        const { pos, tan, right } = pointVectors(pts, cIdx);
        const realUp = new THREE.Vector3().crossVectors(right, tan).normalize();

        if (isBoredTube) {
          if (!inStation) {
            const rMat = new THREE.Matrix4().makeBasis(right, realUp, tan.clone().negate());
            rMat.setPosition(pos.clone().add(new THREE.Vector3(0, 2.05, 0)));
            tubeRingTransforms.push(rMat);
            if (stepCount % 17 === 0) {
              const lightPos = pos.clone().add(new THREE.Vector3(0, 3.95, 0));
              const lMat = new THREE.Matrix4().makeBasis(right, realUp, tan.clone().negate());
              lMat.setPosition(lightPos);
              ceilingLightTransforms.push(lMat);
            }
          }
          continue;
        }

        // Steel center-divider & bay columns across 2/4/6-track cut-and-cover tunnels AND station trackways!
        const testSideClear = (lat: number) => {
          if (isIsolatedStratum) return false;
          const tp = pos.clone().addScaledVector(right, lat);
          return !isNearTrack(tp.x, pos.y + 1.0, tp.z, null, 1.4, 0.8, 4.9);
        };
        const dividerLats: number[] = [];
        if (edge.laneCount === 2) {
          if (edge.laneIndex === 0) dividerLats.push(-2.15);
          else if (testSideClear(-3.8)) dividerLats.push(-2.15);
        } else if (edge.laneCount === 4) {
          if (edge.laneIndex === 0 || edge.laneIndex === 3) {
            dividerLats.push(-1.98);
          } else if (edge.laneIndex === 1) {
            dividerLats.push(-1.98);
            if (testSideClear(3.8)) dividerLats.push(2.15);
          } else if (edge.laneIndex === 2 && testSideClear(3.8)) {
            dividerLats.push(2.15);
          }
        } else if (edge.laneCount === 6) {
          if (edge.laneIndex === 0 || edge.laneIndex === 5) dividerLats.push(-1.98);
          else if (edge.laneIndex === 1 || edge.laneIndex === 2) dividerLats.push(-1.8);
          else if (edge.laneIndex === 4) dividerLats.push(1.8);
        }

        if (!inStation || stepCount % 2 === 0) {
          for (const colLat of dividerLats) {
            const colPos = pos.clone().addScaledVector(right, colLat).add(new THREE.Vector3(0, 2.35, 0));
            if (isNearSwitchTrack(colPos.x, pos.y, colPos.z, 3.15)) continue;
            if (
              isIsolatedStratum ||
              (!isNearTrack(colPos.x, pos.y + 1.0, colPos.z, null, 1.85, 0.8, 4.9) &&
                (!inStation || !isNearPlatform(colPos.x, pos.y, colPos.z, 0.55)))
            ) {
              const mat = new THREE.Matrix4().makeBasis(right, realUp, tan.clone().negate());
              mat.setPosition(colPos);
              columnTransforms.push(mat);
            }
          }
        }

        if (inStation) continue;

        // Outer-wall vertical steel I-beam pilasters along cut-and-cover tunnel walls
        const wallColLats: number[] = [];
        if (edge.laneCount === 1) {
          wallColLats.push(-2.05, 2.05);
        } else if (isOuterWest || isOuterEast) {
          wallColLats.push(2.28);
        }
        for (const wLat of wallColLats) {
          const wPos = pos.clone().addScaledVector(right, wLat).add(new THREE.Vector3(0, 2.35, 0));
          if (isNearSwitchTrack(wPos.x, pos.y, wPos.z, 3.15)) continue;
          if (isIsolatedStratum || !isNearTrack(wPos.x, pos.y + 1.0, wPos.z, null, 1.85, 0.8, 4.9)) {
            const wMat = new THREE.Matrix4().makeBasis(right, realUp, tan.clone().negate());
            wMat.setPosition(wPos);
            columnTransforms.push(wMat);
          }
        }

        // Overhead transverse steel roof girders spanning bent columns
        const beamWidth = edge.laneCount <= 2 ? 4.6 : 5.0;
        const beamPos = pos.clone().add(new THREE.Vector3(0, 4.82, 0));
        if (isIsolatedStratum || !isNearTrack(beamPos.x, beamPos.y, beamPos.z, edge.id, 3.0, 1.8, 1.8)) {
          const bMat = new THREE.Matrix4().makeBasis(right, realUp, tan.clone().negate());
          bMat.scale(new THREE.Vector3(beamWidth, 0.28, 0.24));
          bMat.setPosition(beamPos);
          tunnelBeamTransforms.push(bMat);
        }

        // Sparse dim amber wall emergency bulbs every ~73m on outer tunnel walls (tunnels remain headlight-dark!)
        if ((isOuterWest || isOuterEast) && stepCount % 21 === 0) {
          const lightPos = pos.clone().addScaledVector(right, 2.24).add(new THREE.Vector3(0, 3.45, 0));
          const lMat = new THREE.Matrix4().makeBasis(right, realUp, tan.clone().negate());
          lMat.setPosition(lightPos);
          ceilingLightTransforms.push(lMat);
        }

        // Emergency blue-light callbox on wall every ~150m on outer tracks
        if ((isOuterWest || isOuterEast) && stepCount % 43 === 0) {
          const blPos = pos.clone().addScaledVector(right, 2.22).add(new THREE.Vector3(0, 2.1, 0));
          const bMat = new THREE.Matrix4().makeBasis(right, realUp, tan.clone().negate());
          bMat.setPosition(blPos);
          blueLightTransforms.push(bMat);
        }
      }
    }
  }

  // Finalize chunked frustum-culled static meshes
  const railMat = new THREE.MeshStandardMaterial({
    color: 0xa4acb5,
    metalness: 0.85,
    roughness: 0.25,
  });
  addChunkedRibbonMeshes(group, railAcc, railMat);

  const thirdMat = new THREE.MeshStandardMaterial({
    color: 0x848b94,
    metalness: 0.8,
    roughness: 0.35,
  });
  addChunkedRibbonMeshes(group, thirdRailAcc, thirdMat);

  const coverMat = new THREE.MeshStandardMaterial({
    color: 0x5c422c,
    roughness: 0.85,
  });
  addChunkedRibbonMeshes(group, thirdCoverAcc, coverMat);

  const bedMat = new THREE.MeshLambertMaterial({
    map: getTrackbedTexture(1, 220),
  });
  addChunkedRibbonMeshes(group, roadbedAcc, bedMat);

  const tunnelMat = new THREE.MeshLambertMaterial({
    map: getTunnelConcreteTexture(1, 1),
    color: 0xa6aeb8,
    side: THREE.DoubleSide,
  });
  addChunkedRibbonMeshes(group, tunnelWallAcc, tunnelMat);

  const tunnelFloorMat = new THREE.MeshLambertMaterial({
    map: getTunnelConcreteTexture(1, 1),
    color: 0x363b42,
    side: THREE.DoubleSide,
  });
  addChunkedRibbonMeshes(group, tunnelFloorAcc, tunnelFloorMat);

  const roofMat = new THREE.MeshLambertMaterial({
    map: getTunnelCeilingTexture(1, 1),
    color: 0x3b4048,
    side: THREE.DoubleSide,
  });
  addChunkedRibbonMeshes(group, tunnelRoofAcc, roofMat);

  const boredMat = new THREE.MeshStandardMaterial({
    map: getBoredTubeTexture(1, 1),
    metalness: 0.45,
    roughness: 0.78,
    side: THREE.DoubleSide,
  });
  addChunkedRibbonMeshes(group, boredTubeAcc, boredMat);

  const elRoadMat = new THREE.MeshLambertMaterial({
    map: getAsphaltStreetTexture(1, 1),
  });
  addChunkedRibbonMeshes(group, elevatedRoadAcc, elRoadMat);

  const addSimpleInst = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    list: THREE.Matrix4[]
  ) => {
    if (list.length === 0) return;
    const inst = new THREE.InstancedMesh(geo, mat, list.length);
    for (let i = 0; i < list.length; i++) inst.setMatrixAt(i, list[i]!);
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.frustumCulled = false;
    group.add(inst);
  };

  const elSteelMat = new THREE.MeshStandardMaterial({
    map: getRivetedSteelTexture(2, 2),
    color: 0x7a8a9c,
    metalness: 0.55,
    roughness: 0.52,
  });
  addSimpleInst(new THREE.BoxGeometry(0.85, 0.85, 12.2), elSteelMat, elGirderTransforms);
  addSimpleInst(new THREE.BoxGeometry(1, 1, 1), elSteelMat, elCrossBeamTransforms);
  addSimpleInst(new THREE.BoxGeometry(1, 1, 1), elSteelMat, elColumnTransforms);
  addSimpleInst(
    new THREE.TorusGeometry(2.5, 0.085, 4, 10),
    new THREE.MeshStandardMaterial({ color: 0x181c22, metalness: 0.65, roughness: 0.48 }),
    tubeRingTransforms
  );

  const addChunkedInst = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    list: THREE.Matrix4[],
    chunkSizeM = 6000
  ) => {
    if (list.length === 0) return;
    const buckets = new Map<string, THREE.Matrix4[]>();
    for (let i = 0; i < list.length; i++) {
      const m = list[i]!;
      const x = m.elements[12]!;
      const z = m.elements[14]!;
      const key = `${Math.floor(x / chunkSizeM)},${Math.floor(z / chunkSizeM)}`;
      const arr = buckets.get(key);
      if (arr) arr.push(m);
      else buckets.set(key, [m]);
    }
    for (const sub of buckets.values()) {
      const inst = new THREE.InstancedMesh(geo, mat, sub.length);
      for (let i = 0; i < sub.length; i++) inst.setMatrixAt(i, sub[i]!);
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      inst.frustumCulled = true;
      group.add(inst);
    }
  };

  // Instanced Wooden Cross Ties (Lambert shader + 6km spatial chunks for automatic frustum culling!)
  if (tieTransforms.length > 0) {
    const tieGeo = new THREE.BoxGeometry(2.55, 0.14, 0.22);
    const tieMat = new THREE.MeshLambertMaterial({ map: getWoodTieTexture() });
    addChunkedInst(tieGeo, tieMat, tieTransforms, 6000);
  }

  // Instanced Tunnel Steel I-Beam Columns & Overhead Roof Girders
  const colMat = new THREE.MeshStandardMaterial({
    map: getRivetedSteelTexture(1, 4),
    color: 0x8b95a3,
    metalness: 0.6,
    roughness: 0.48,
  });
  if (columnTransforms.length > 0) {
    const colGeo = createIBeamColumnGeometry(5.0);
    addChunkedInst(colGeo, colMat, columnTransforms, 6000);
  }
  addChunkedInst(new THREE.BoxGeometry(1, 1, 1), colMat, tunnelBeamTransforms, 6000);

  // Instanced Sparse Dim Emergency Tunnel Wall Bulbs
  if (ceilingLightTransforms.length > 0) {
    const lightGeo = new THREE.BoxGeometry(0.1, 0.14, 0.14);
    const lightMat = new THREE.MeshBasicMaterial({ color: 0x8a6d3b });
    const lightInst = new THREE.InstancedMesh(lightGeo, lightMat, ceilingLightTransforms.length);
    for (let i = 0; i < ceilingLightTransforms.length; i++) {
      lightInst.setMatrixAt(i, ceilingLightTransforms[i]!);
    }
    lightInst.instanceMatrix.needsUpdate = true;
    lightInst.computeBoundingSphere();
    lightInst.frustumCulled = false;
    group.add(lightInst);
  }

  // Instanced Emergency Blue Lights
  if (blueLightTransforms.length > 0) {
    const blueGeo = new THREE.BoxGeometry(0.16, 0.35, 0.16);
    const blueMat = new THREE.MeshBasicMaterial({ color: 0x3b82f6 });
    const blueInst = new THREE.InstancedMesh(blueGeo, blueMat, blueLightTransforms.length);
    for (let i = 0; i < blueLightTransforms.length; i++) {
      blueInst.setMatrixAt(i, blueLightTransforms[i]!);
    }
    blueInst.instanceMatrix.needsUpdate = true;
    blueInst.computeBoundingSphere();
    blueInst.frustumCulled = false;
    group.add(blueInst);
  }

  // Perpendicular Multi-Level Crossing Tunnels (L, 6, J/Z, A/C/E)
  const crossMat = new THREE.MeshStandardMaterial({
    color: 0x262930,
    roughness: 0.88,
    side: THREE.DoubleSide,
  });
  for (const ct of network.crossingTunnels) {
    if (ct.points.length < 2) continue;
    const p0 = new THREE.Vector3(ct.points[0]!.x, ct.points[0]!.y, ct.points[0]!.z);
    const p1 = new THREE.Vector3(ct.points[1]!.x, ct.points[1]!.y, ct.points[1]!.z);
    const len = p0.distanceTo(p1);
    const box = new THREE.Mesh(new THREE.BoxGeometry(ct.width, ct.height, len), crossMat);
    box.position.copy(p0).add(p1).multiplyScalar(0.5);
    box.lookAt(p1);
    group.add(box);
  }

  // Wayside Signals + Mechanical Trip Arms (6 shared InstancedMeshes for all 227 signals!)
  const sigCount = network.signals.length;
  const postGeo = new THREE.CylinderGeometry(0.06, 0.06, 2.5, 6);
  const headGeo = new THREE.BoxGeometry(0.32, 0.88, 0.24);
  const lensGeo = new THREE.CircleGeometry(0.085, 10);
  const armGeo = new THREE.BoxGeometry(0.06, 0.26, 0.08);
  const postMat = new THREE.MeshStandardMaterial({ color: 0x1b1e23, metalness: 0.6, roughness: 0.5 });
  const armMat = new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.4 });
  const lensMat = new THREE.MeshBasicMaterial({ color: 0xffffff });

  const postInst = new THREE.InstancedMesh(postGeo, postMat, sigCount);
  const headInst = new THREE.InstancedMesh(headGeo, postMat, sigCount);
  const gLensInst = new THREE.InstancedMesh(lensGeo, lensMat, sigCount);
  const yLensInst = new THREE.InstancedMesh(lensGeo, lensMat, sigCount);
  const rLensInst = new THREE.InstancedMesh(lensGeo, lensMat, sigCount);
  const armInst = new THREE.InstancedMesh(armGeo, armMat, sigCount);

  const armUpMatrices: THREE.Matrix4[] = [];
  const armDownMatrices: THREE.Matrix4[] = [];
  const sigIds: string[] = [];
  const lastAspects: string[] = new Array(sigCount).fill('');

  const holder = new THREE.Object3D();
  const child = new THREE.Object3D();
  holder.add(child);

  const colGreenOn = new THREE.Color(0x22ff88);
  const colGreenOff = new THREE.Color(0x0b2a19);
  const colYellowOn = new THREE.Color(0xfacc15);
  const colYellowOff = new THREE.Color(0x302506);
  const colRedOn = new THREE.Color(0xff2b2b);
  const colRedOff = new THREE.Color(0x330808);

  for (let i = 0; i < sigCount; i++) {
    const sig = network.signals[i]!;
    sigIds.push(sig.id);
    const pos = new THREE.Vector3(sig.position.x, sig.position.y - 2.25, sig.position.z);
    const tan = new THREE.Vector3(sig.tangent.x, 0, sig.tangent.z).normalize();
    holder.position.copy(pos);
    holder.lookAt(pos.clone().add(tan));
    holder.updateMatrixWorld(true);

    const bake = (x: number, y: number, z: number, rotY = 0, rotZ = 0) => {
      child.position.set(x, y, z);
      child.rotation.set(0, rotY, rotZ);
      child.updateMatrixWorld(true);
      return child.matrixWorld.clone();
    };

    postInst.setMatrixAt(i, bake(0, 1.25, 0));
    headInst.setMatrixAt(i, bake(0, 2.45, 0));
    gLensInst.setMatrixAt(i, bake(0, 2.72, -0.125, Math.PI));
    yLensInst.setMatrixAt(i, bake(0, 2.45, -0.125, Math.PI));
    rLensInst.setMatrixAt(i, bake(0, 2.18, -0.125, Math.PI));

    const upM = bake(-1.15, 0.05, 0, 0, 0);
    const downM = bake(-1.15, 0.05, 0, 0, Math.PI * 0.45);
    armUpMatrices.push(upM);
    armDownMatrices.push(downM);
    armInst.setMatrixAt(i, downM);

    gLensInst.setColorAt(i, colGreenOn);
    yLensInst.setColorAt(i, colYellowOff);
    rLensInst.setColorAt(i, colRedOff);
  }

  for (const inst of [postInst, headInst, gLensInst, yLensInst, rLensInst, armInst]) {
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.frustumCulled = false;
    group.add(inst);
  }

  const updateSignals = (states: Map<string, SignalRuntimeState>) => {
    let anyChanged = false;
    for (let i = 0; i < sigCount; i++) {
      const rt = states.get(sigIds[i]!);
      if (!rt || lastAspects[i] === rt.aspect) continue;
      lastAspects[i] = rt.aspect;
      anyChanged = true;

      gLensInst.setColorAt(i, rt.aspect === 'GREEN' ? colGreenOn : colGreenOff);
      yLensInst.setColorAt(
        i,
        rt.aspect === 'YELLOW' || rt.aspect === 'DIVERGING' ? colYellowOn : colYellowOff
      );
      rLensInst.setColorAt(i, rt.aspect === 'RED' ? colRedOn : colRedOff);
      armInst.setMatrixAt(i, rt.aspect === 'RED' ? armUpMatrices[i]! : armDownMatrices[i]!);
    }
    if (anyChanged) {
      gLensInst.instanceColor!.needsUpdate = true;
      yLensInst.instanceColor!.needsUpdate = true;
      rLensInst.instanceColor!.needsUpdate = true;
      armInst.instanceMatrix.needsUpdate = true;
    }
  };

  return { group, updateSignals };
}
