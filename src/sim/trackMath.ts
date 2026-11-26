import type {
  CarTransform,
  CorridorNetwork,
  ShiftDef,
  StructureType,
  TerminalTurnaroundDef,
  TrackEdge,
  TrackPoint,
  TrackPose,
  Vec3,
} from './types.ts';

export interface CompiledEdge {
  edge: TrackEdge;
  sArr: Float64Array;
  xArr: Float64Array;
  yArr: Float64Array;
  zArr: Float64Array;
  length: number;
}

export interface PathSegment {
  compiled: CompiledEdge;
  startS: number;
  endS: number;
  localSOffset?: number;
}

export interface TrackPath {
  segments: PathSegment[];
  totalLength: number;
  edgeMap: Map<string, PathSegment>;
}

export function normalizeVec3(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len < 1e-8) return { x: 0, y: 0, z: -1 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

export function crossVec3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function dotVec3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function compileEdge(edge: TrackEdge): CompiledEdge {
  const n = edge.points.length;
  const sArr = new Float64Array(n);
  const xArr = new Float64Array(n);
  const yArr = new Float64Array(n);
  const zArr = new Float64Array(n);

  let accum = 0;
  for (let i = 0; i < n; i++) {
    const p: TrackPoint = edge.points[i]!;
    if (i > 0) {
      const prev = edge.points[i - 1]!;
      accum += Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z);
    }
    sArr[i] = accum;
    xArr[i] = p.x;
    yArr[i] = p.y;
    zArr[i] = p.z;
  }

  return {
    edge,
    sArr,
    xArr,
    yArr,
    zArr,
    length: accum,
  };
}

export function buildEdgeLookup(network: CorridorNetwork): Map<string, CompiledEdge> {
  const map = new Map<string, CompiledEdge>();
  for (const edge of network.edges) {
    map.set(edge.id, compileEdge(edge));
  }
  return map;
}

export function buildTrackPath(
  edgeIds: string[],
  edgeLookup: Map<string, CompiledEdge>
): TrackPath {
  const segments: PathSegment[] = [];
  const edgeMap = new Map<string, PathSegment>();
  let cursor = 0;

  for (const id of edgeIds) {
    const compiled = edgeLookup.get(id);
    if (!compiled) {
      throw new Error(`TrackEdge not found in lookup: ${id}`);
    }
    const seg: PathSegment = {
      compiled,
      startS: cursor,
      endS: cursor + compiled.length,
    };
    segments.push(seg);
    edgeMap.set(id, seg);
    cursor += compiled.length;
  }

  return {
    segments,
    totalLength: cursor,
    edgeMap,
  };
}

function binarySearchInterval(arr: Float64Array, target: number): number {
  let lo = 0;
  let hi = arr.length - 2;
  if (hi <= 0) return 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid]! <= target) {
      if (target <= arr[mid + 1]!) return mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(0, Math.min(arr.length - 2, lo));
}

function structureExposure(structure: StructureType): number {
  switch (structure) {
    case 'bridge_manhattan':
    case 'bridge_approach':
    case 'elevated':
    case 'open_cut':
    case 'at_grade':
      return 1.0;
    case 'portal':
      return 0.55;
    case 'cut_and_cover':
    case 'bored_tube':
    default:
      return 0.0;
  }
}

function sampleExposureAtPathS(path: TrackPath, pathS: number): number {
  const clamped = Math.max(0, Math.min(path.totalLength, pathS));
  const seg = findSegmentAt(path, clamped);
  const st = seg.compiled.edge.structure;
  if (st === 'portal') {
    const pos = sampleRawPos(seg.compiled, clamped - seg.startS);
    return Math.max(0, Math.min(1, (pos.y - 0.6) / 3.0));
  }
  return structureExposure(st);
}

export function sampleEdgeAt(
  compiled: CompiledEdge,
  localS: number
): {
  x: number;
  y: number;
  z: number;
  tangent: Vec3;
  right: Vec3;
  up: Vec3;
  grade: number;
  maxSpeedMph: number;
} {
  const clamped = Math.max(0, Math.min(compiled.length, localS));
  const idx = binarySearchInterval(compiled.sArr, clamped);
  const s0 = compiled.sArr[idx]!;
  const s1 = compiled.sArr[idx + 1]!;
  const span = Math.max(1e-6, s1 - s0);
  const t = (clamped - s0) / span;

  const x0 = compiled.xArr[idx]!;
  const y0 = compiled.yArr[idx]!;
  const z0 = compiled.zArr[idx]!;
  const x1 = compiled.xArr[idx + 1]!;
  const y1 = compiled.yArr[idx + 1]!;
  const z1 = compiled.zArr[idx + 1]!;

  const x = x0 + (x1 - x0) * t;
  const y = y0 + (y1 - y0) * t;
  const z = z0 + (z1 - z0) * t;

  // Smooth tangent across nearby samples (~4m window) to avoid discrete kink jitter
  const delta = 2.0;
  const sBack = Math.max(0, clamped - delta);
  const sFwd = Math.min(compiled.length, clamped + delta);
  const pBack = sampleRawPos(compiled, sBack);
  const pFwd = sampleRawPos(compiled, sFwd);
  const tangent = normalizeVec3({
    x: pFwd.x - pBack.x,
    y: pFwd.y - pBack.y,
    z: pFwd.z - pBack.z,
  });

  // Right vector in horizontal plane: normalize(cross(tangent, worldUp))
  const horizRight = normalizeVec3(crossVec3(tangent, { x: 0, y: 1, z: 0 }));
  const up = normalizeVec3(crossVec3(horizRight, tangent));
  const horizDist = Math.max(1e-5, Math.hypot(tangent.x, tangent.z));
  const grade = tangent.y / horizDist;

  const pt = compiled.edge.points[idx];
  const maxSpeedMph = pt?.maxSpeedMph ?? compiled.edge.maxSpeedMph;

  return { x, y, z, tangent, right: horizRight, up, grade, maxSpeedMph };
}

function sampleRawPos(compiled: CompiledEdge, localS: number): Vec3 {
  const clamped = Math.max(0, Math.min(compiled.length, localS));
  const idx = binarySearchInterval(compiled.sArr, clamped);
  const s0 = compiled.sArr[idx]!;
  const s1 = compiled.sArr[idx + 1]!;
  const span = Math.max(1e-6, s1 - s0);
  const t = (clamped - s0) / span;
  return {
    x: compiled.xArr[idx]! + (compiled.xArr[idx + 1]! - compiled.xArr[idx]!) * t,
    y: compiled.yArr[idx]! + (compiled.yArr[idx + 1]! - compiled.yArr[idx]!) * t,
    z: compiled.zArr[idx]! + (compiled.zArr[idx + 1]! - compiled.zArr[idx]!) * t,
  };
}

function findSegmentAt(path: TrackPath, s: number): PathSegment {
  const clamped = Math.max(0, Math.min(path.totalLength, s));
  let lo = 0;
  let hi = path.segments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const seg = path.segments[mid]!;
    if (clamped < seg.startS) {
      hi = mid - 1;
    } else if (clamped > seg.endS && mid < path.segments.length - 1) {
      lo = mid + 1;
    } else {
      return seg;
    }
  }
  return path.segments[path.segments.length - 1]!;
}

export function samplePath(path: TrackPath, pathS: number): TrackPose {
  const clampedS = Math.max(0, Math.min(path.totalLength, pathS));
  const seg = findSegmentAt(path, clampedS);
  const segLocalS = Math.max(0, Math.min(seg.compiled.length, clampedS - seg.startS));
  const localS = segLocalS + (seg.localSOffset ?? 0);
  const base = sampleEdgeAt(seg.compiled, segLocalS);

  // Curvature estimation over +/- 6m along path
  const d = 6.0;
  const sA = Math.max(0, clampedS - d);
  const sB = Math.min(path.totalLength, clampedS + d);
  let curvature = 0;
  if (sB - sA > 2.0) {
    const segA = findSegmentAt(path, sA);
    const segB = findSegmentAt(path, sB);
    const tA = sampleEdgeAt(segA.compiled, sA - segA.startS).tangent;
    const tB = sampleEdgeAt(segB.compiled, sB - segB.startS).tangent;
    const dHeading = Math.hypot(tB.x - tA.x, tB.z - tA.z);
    curvature = dHeading / (sB - sA);
  }

  // Smooth portal exposure blend across transitions (over 35m window)
  const expCenter = sampleExposureAtPathS(path, clampedS);
  const expAhead = sampleExposureAtPathS(path, Math.min(path.totalLength, clampedS + 30));
  const expBehind = sampleExposureAtPathS(path, Math.max(0, clampedS - 30));
  const portalExposure = Math.max(
    0,
    Math.min(1, expBehind * 0.25 + expCenter * 0.5 + expAhead * 0.25)
  );

  return {
    x: base.x,
    y: base.y,
    z: base.z,
    tangent: base.tangent,
    right: base.right,
    up: base.up,
    grade: base.grade,
    curvature,
    structure: seg.compiled.edge.structure,
    portalExposure,
    edgeId: seg.compiled.edge.id,
    localS,
    pathS: clampedS,
    maxSpeedMph: base.maxSpeedMph,
  };
}

/**
 * Computes exact articulated poses for a 10-car R160 consist where `headS` is the front nose
 * of car 0. Each car is 18.35m long with bogies +/- 6.4m from car center.
 */
export function sampleConsistCars(
  path: TrackPath,
  headS: number,
  carCount = 10,
  carLength = 18.35
): CarTransform[] {
  const cars: CarTransform[] = [];
  const bogieOffset = 6.4;

  for (let i = 0; i < carCount; i++) {
    const centerS = headS - (i + 0.5) * carLength;
    const frontS = centerS + bogieOffset;
    const rearS = centerS - bogieOffset;

    const frontPose = samplePath(path, frontS);
    const rearPose = samplePath(path, rearS);

    const center: Vec3 = {
      x: (frontPose.x + rearPose.x) * 0.5,
      y: (frontPose.y + rearPose.y) * 0.5,
      z: (frontPose.z + rearPose.z) * 0.5,
    };
    const tangent = normalizeVec3({
      x: frontPose.x - rearPose.x,
      y: frontPose.y - rearPose.y,
      z: frontPose.z - rearPose.z,
    });
    const right = normalizeVec3(crossVec3(tangent, { x: 0, y: 1, z: 0 }));
    const up = normalizeVec3(crossVec3(right, tangent));

    cars.push({
      carIndex: i,
      center,
      tangent,
      right,
      up,
      frontBogie: { x: frontPose.x, y: frontPose.y, z: frontPose.z },
      rearBogie: { x: rearPose.x, y: rearPose.y, z: rearPose.z },
    });
  }

  return cars;
}

export function edgeToPathS(path: TrackPath, edgeId: string, localS: number): number | null {
  const seg = path.edgeMap.get(edgeId);
  if (!seg) return null;
  const offset = seg.localSOffset ?? 0;
  if (localS < offset - 0.5 || localS > offset + seg.compiled.length + 0.5) {
    return null;
  }
  return seg.startS + Math.max(0, Math.min(seg.compiled.length, localS - offset));
}

function interpolateTrackPointAtS(edge: TrackEdge, targetS: number): TrackPoint {
  const pts = edge.points;
  const clamped = Math.max(0, Math.min(edge.length, targetS));
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1]!;
    const p1 = pts[i]!;
    if (p1.s >= clamped || i === pts.length - 1) {
      const span = Math.max(1e-6, p1.s - p0.s);
      const t = Math.max(0, Math.min(1, (clamped - p0.s) / span));
      return {
        x: p0.x + (p1.x - p0.x) * t,
        y: p0.y + (p1.y - p0.y) * t,
        z: p0.z + (p1.z - p0.z) * t,
        s: clamped,
        ...(p0.maxSpeedMph !== undefined ? { maxSpeedMph: p0.maxSpeedMph } : {}),
      };
    }
  }
  return { ...pts[0]!, s: clamped };
}

/**
 * Slices a TrackEdge either forward (`fromS <= toS`) or reversed (`fromS > toS`)
 * with exact endpoint interpolation and recomputed cumulative s starting at 0.
 */
export function sliceEdge(
  edge: TrackEdge,
  fromS: number,
  toS: number,
  newId: string = edge.id
): TrackEdge {
  const f = Math.max(0, Math.min(edge.length, fromS));
  const t = Math.max(0, Math.min(edge.length, toS));
  const raw: TrackPoint[] = [interpolateTrackPointAtS(edge, f)];

  if (t >= f) {
    for (const p of edge.points) {
      if (p.s > f + 0.05 && p.s < t - 0.05) {
        raw.push({ ...p });
      }
    }
  } else {
    for (let i = edge.points.length - 1; i >= 0; i--) {
      const p = edge.points[i]!;
      if (p.s < f - 0.05 && p.s > t + 0.05) {
        raw.push({ ...p });
      }
    }
  }
  raw.push(interpolateTrackPointAtS(edge, t));

  const recomputed: TrackPoint[] = [];
  let accum = 0;
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i]!;
    if (i > 0) {
      const prev = raw[i - 1]!;
      accum += Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z);
    }
    recomputed.push({
      x: p.x,
      y: p.y,
      z: p.z,
      s: accum,
      ...(p.maxSpeedMph !== undefined ? { maxSpeedMph: p.maxSpeedMph } : {}),
    });
  }

  return {
    ...edge,
    id: newId,
    points: recomputed,
    length: accum,
  };
}

export interface BuiltTurnaroundPath {
  path: TrackPath;
  switchStartS: number;
  switchEndS: number;
  stubLength: number;
}

/**
 * Builds a drivable change-ends TrackPath from the terminal platform stub (in reverse)
 * across the physical terminal crossover switch (`ILK_TURN_*`) onto the opposing return shift track.
 */
export function buildTurnaroundTrackPath(
  turnaround: TerminalTurnaroundDef,
  toShift: ShiftDef,
  edgeLookup: Map<string, CompiledEdge>
): BuiltTurnaroundPath {
  const arrCompiled = edgeLookup.get(turnaround.arrivalEdgeId);
  const swCompiled = edgeLookup.get(turnaround.switchEdgeId);
  const mergeCompiled = edgeLookup.get(turnaround.mergeEdgeId);
  if (!arrCompiled || !swCompiled || !mergeCompiled) {
    throw new Error(
      `Missing turnaround edges for ${turnaround.fromShiftId} -> ${turnaround.toShiftId}`
    );
  }

  const mergeIdx = toShift.edgeIds.indexOf(turnaround.mergeEdgeId);
  if (mergeIdx < 0) {
    throw new Error(
      `Merge edge ${turnaround.mergeEdgeId} not found in return shift ${toShift.id}`
    );
  }

  const stubEdge = sliceEdge(
    arrCompiled.edge,
    turnaround.stubFromS,
    turnaround.stubToS,
    `TURN_STUB_${turnaround.fromShiftId}`
  );
  stubEdge.prevEdgeIds = [];
  stubEdge.nextEdgeIds = [turnaround.switchEdgeId];
  const stubCompiled = compileEdge(stubEdge);

  const slicedMergeEdge = sliceEdge(
    mergeCompiled.edge,
    turnaround.mergeLocalS,
    mergeCompiled.edge.length,
    mergeCompiled.edge.id
  );
  const slicedMergeCompiled = compileEdge(slicedMergeEdge);

  const segments: PathSegment[] = [];
  const edgeMap = new Map<string, PathSegment>();
  let cursor = 0;

  const pushSeg = (compiled: CompiledEdge, localSOffset = 0) => {
    const seg: PathSegment = {
      compiled,
      startS: cursor,
      endS: cursor + compiled.length,
      localSOffset,
    };
    segments.push(seg);
    edgeMap.set(compiled.edge.id, seg);
    cursor += compiled.length;
    return seg;
  };

  pushSeg(stubCompiled, 0);
  const swSeg = pushSeg(swCompiled, 0);
  pushSeg(slicedMergeCompiled, turnaround.mergeLocalS);

  for (let i = mergeIdx + 1; i < toShift.edgeIds.length; i++) {
    const nextId = toShift.edgeIds[i]!;
    const comp = edgeLookup.get(nextId);
    if (!comp) {
      throw new Error(`TrackEdge not found in lookup: ${nextId}`);
    }
    pushSeg(comp, 0);
  }

  return {
    path: {
      segments,
      totalLength: cursor,
      edgeMap,
    },
    switchStartS: swSeg.startS,
    switchEndS: swSeg.endS,
    stubLength: stubCompiled.length,
  };
}
