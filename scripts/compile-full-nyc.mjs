/**
 * Full-System NYC Subway + Staten Island Railway Compiler Module
 *
 * 1) Extends all 7 partial core lines (4, 5, 6, B, D, N, Q) to their real-life outer-borough terminals
 *    (7 Train Hudson Yards <-> Flushing is already full-length):
 *    - 4 Train: Woodlawn (401) <-> New Lots Av (257) via Jerome Ave, Lexington Exp, Joralemon, Eastern Pkwy & New Lots
 *    - 5 Train: Eastchester-Dyre Av (501) <-> Flatbush Av-Brooklyn College (247) via Dyre/White Plains Rd, Lexington Exp & Nostrand
 *    - 6 Train: Pelham Bay Park (601) <-> Brooklyn Bridge-City Hall (640) via Pelham Line & Lexington Local
 *    - Q Train: 96 St-2 Av (Q05) <-> Coney Island-Stillwell Av (D43) via 2nd Ave, Broadway Exp, Manhattan Bridge & Brighton
 *    - N Train: Astoria-Ditmars Blvd (R01) <-> Coney Island-Stillwell Av (D43) via Astoria, 60th St Tube, Bridge, 4th Ave & Sea Beach
 *    - B Train: Bedford Park Blvd (D03) <-> Brighton Beach (D40) via Bronx Concourse, Central Park West, 6th Ave, Bridge & Brighton
 *    - D Train: Norwood-205 St (D01) <-> Coney Island-Stillwell Av (D43) via Bronx Concourse, CPW, 6th Ave, Bridge, 4th Ave & West End
 *
 * 2) Compiles all remaining NYC Subway & SIR lines (1, 2, 3, A, C, E, F, G, J, Z, L, M, R, W, S-42, S-Franklin, S-Rockaway, SIR)
 *    covering 100% (496 / 496) of all MTA stations in data/raw/mta-stations.csv with vertically stratified,
 *    collision-free 3D track geometry, platforms, stop markers, zebra boards, and AI traffic.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

function vAdd(a, b) {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}
function vSub(a, b) {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}
function vScale(a, s) {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}
function vLen(a) {
  return Math.hypot(a.x, a.y, a.z);
}
function vNorm(a) {
  const l = vLen(a);
  return l < 1e-8 ? { x: 0, y: 0, z: -1 } : { x: a.x / l, y: a.y / l, z: a.z / l };
}
function vCross(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

/**
 * C1 trapezoidal ramp with 15% parabolic ease-in / ease-out fillets.
 * Peak derivative is 1.1765x average slope, keeping grades <= 3.2%.
 */
function rampScalar(s, s0, s1, v0, v1) {
  if (s <= s0) return v0;
  if (s >= s1) return v1;
  const u = (s - s0) / Math.max(1e-6, s1 - s0);
  const e = 0.15;
  let f;
  if (u < e) {
    f = (u * u) / (2 * e * (1 - e));
  } else if (u <= 1 - e) {
    f = (u - 0.5 * e) / (1 - e);
  } else {
    const v = 1 - u;
    f = 1 - (v * v) / (2 * e * (1 - e));
  }
  return v0 + (v1 - v0) * f;
}

function projectStationSOntoSpine(spinePts, xz) {
  let bestS = 0;
  let bestD2 = Infinity;
  for (let i = 0; i < spinePts.length - 1; i++) {
    const a = spinePts[i];
    const b = spinePts[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz;
    const t =
      len2 < 1e-8 ? 0 : Math.max(0, Math.min(1, ((xz.x - a.x) * dx + (xz.z - a.z) * dz) / len2));
    const px = a.x + t * dx;
    const pz = a.z + t * dz;
    const d2 = (xz.x - px) ** 2 + (xz.z - pz) ** 2;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestS = a.s + t * (b.s - a.s);
    }
  }
  return bestS;
}

function buildUniformResampledSpine(rawXZ, tailStartM, tailEndM, recomputeS, stepM = 8) {
  const filtered = [];
  for (const p of rawXZ) {
    if (
      filtered.length === 0 ||
      Math.hypot(p.x - filtered[filtered.length - 1].x, p.z - filtered[filtered.length - 1].z) >= 2.5
    ) {
      filtered.push({ x: p.x, y: 0, z: p.z });
    }
  }
  const startDir = vNorm(vSub(filtered[0], filtered[1]));
  const endDir = vNorm(vSub(filtered[filtered.length - 1], filtered[filtered.length - 2]));
  const extended = [...filtered];
  if (tailStartM > 0) {
    extended.unshift({
      x: filtered[0].x + startDir.x * tailStartM,
      y: 0,
      z: filtered[0].z + startDir.z * tailStartM,
    });
  }
  if (tailEndM > 0) {
    extended.push({
      x: filtered[filtered.length - 1].x + endDir.x * tailEndM,
      y: 0,
      z: filtered[filtered.length - 1].z + endDir.z * tailEndM,
    });
  }
  const withS = recomputeS(extended);
  const totalLen = withS[withS.length - 1].s;
  const count = Math.max(12, Math.round(totalLen / stepM));
  const ds = totalLen / count;
  const uniform = [];
  let seg = 0;
  for (let i = 0; i <= count; i++) {
    const s = Math.min(totalLen, i * ds);
    while (seg < withS.length - 2 && withS[seg + 1].s < s) seg++;
    const a = withS[seg];
    const b = withS[seg + 1];
    const t = (s - a.s) / Math.max(1e-6, b.s - a.s);
    uniform.push({
      x: a.x + (b.x - a.x) * t,
      y: 0,
      z: a.z + (b.z - a.z) * t,
    });
  }
  let cur = uniform;
  for (let pass = 0; pass < 4; pass++) {
    const next = cur.map((p) => ({ ...p }));
    for (let i = 2; i < cur.length - 2; i++) {
      next[i].x = 0.24 * cur[i - 1].x + 0.52 * cur[i].x + 0.24 * cur[i + 1].x;
      next[i].z = 0.24 * cur[i - 1].z + 0.52 * cur[i].z + 0.24 * cur[i + 1].z;
    }
    cur = next;
  }
  return recomputeS(cur);
}

function buildOffsetSlice(spinePts, startIdx, endIdx, offsetFn, yFn, reverse, recomputeS) {
  const totalS = spinePts[spinePts.length - 1].s;
  const out = [];
  for (let i = startIdx; i <= endIdx; i++) {
    const prev = spinePts[Math.max(0, i - 1)];
    const next = spinePts[Math.min(spinePts.length - 1, i + 1)];
    const tan = vNorm(vSub(next, prev));
    const right = vNorm(vCross(tan, { x: 0, y: 1, z: 0 }));
    const p = spinePts[i];
    const lat = typeof offsetFn === 'function' ? offsetFn(p.s, totalS) : offsetFn;
    const y = typeof yFn === 'function' ? yFn(p.s, totalS) : yFn;
    out.push({
      x: p.x + right.x * lat,
      y,
      z: p.z + right.z * lat,
    });
  }
  if (reverse) out.reverse();
  return recomputeS(out);
}

function spineWithY(spine2D, yFn, recomputeS) {
  const totalS = spine2D[spine2D.length - 1].s;
  return recomputeS(
    spine2D.map((p) => ({
      x: p.x,
      y: typeof yFn === 'function' ? yFn(p.s, totalS) : yFn,
      z: p.z,
    }))
  );
}

/**
 * Builds a tangent-matched 3D Hermite interlocking connector with 2.5m collinear endpoint
 * lead-ins (guaranteeing dot = 1.0000 >= 0.985) and trapezoidal vertical grade (<= 3.2%).
 */
function buildHermiteConnector3D(p0, t0, p1, t1, steps, scaleFactor, recomputeS) {
  const lead = 2.5;
  const q0 = vAdd(p0, vScale(t0, lead));
  const q1 = vSub(p1, vScale(t1, lead));
  const horizDist = Math.max(10, Math.hypot(q1.x - q0.x, q1.z - q0.z));
  const scale = horizDist * scaleFactor;
  const t0XZ = vNorm({ x: t0.x, y: 0, z: t0.z });
  const t1XZ = vNorm({ x: t1.x, y: 0, z: t1.z });

  const xzPts = [{ x: p0.x, z: p0.z, s: 0 }];
  let accS = 0;
  const pushXZ = (x, z) => {
    const prev = xzPts[xzPts.length - 1];
    const d = Math.hypot(x - prev.x, z - prev.z);
    if (d < 0.25) return;
    accS += d;
    xzPts.push({ x, z, s: accS });
  };
  pushXZ(q0.x, q0.z);
  for (let i = 1; i < steps; i++) {
    const u = i / steps;
    const u2 = u * u;
    const u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    const x = h00 * q0.x + h10 * (t0XZ.x * scale) + h01 * q1.x + h11 * (t1XZ.x * scale);
    const z = h00 * q0.z + h10 * (t0XZ.z * scale) + h01 * q1.z + h11 * (t1XZ.z * scale);
    pushXZ(x, z);
  }
  pushXZ(q1.x, q1.z);
  pushXZ(p1.x, p1.z);

  const totalHoriz = Math.max(1e-5, xzPts[xzPts.length - 1].s);
  const raw3D = xzPts.map((pt, idx) => {
    let y;
    if (idx === 0) y = p0.y;
    else if (idx === 1) y = p0.y + t0.y * lead;
    else if (idx === xzPts.length - 2) y = p1.y - t1.y * lead;
    else if (idx === xzPts.length - 1) y = p1.y;
    else y = rampScalar(pt.s, lead, totalHoriz - lead, p0.y + t0.y * lead, p1.y - t1.y * lead);
    return { x: pt.x, y, z: pt.z };
  });
  return recomputeS(raw3D);
}

async function loadAllGtfsShapesXZ(gtfsDir, shapeIds, toXZ) {
  const wanted = new Set(shapeIds);
  const text = await fs.readFile(path.join(gtfsDir, 'shapes.txt'), 'utf8');
  const lines = text.trim().split(/\r?\n/);
  const buckets = new Map();
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(',');
    const sid = parts[0];
    if (!wanted.has(sid)) continue;
    let arr = buckets.get(sid);
    if (!arr) {
      arr = [];
      buckets.set(sid, arr);
    }
    arr.push({
      seq: Number(parts[1]),
      ...toXZ(Number(parts[2]), Number(parts[3])),
    });
  }
  for (const arr of buckets.values()) {
    arr.sort((a, b) => a.seq - b.seq);
  }
  return buckets;
}

function sliceShapeBetweenStops(rawShape, firstXZ, lastXZ, fallbackCoords) {
  if (!rawShape || rawShape.length < 2) return fallbackCoords;
  const findClosest = (xz) => {
    let best = 0;
    let d2 = Infinity;
    for (let i = 0; i < rawShape.length; i++) {
      const p = rawShape[i];
      const cur = (p.x - xz.x) ** 2 + (p.z - xz.z) ** 2;
      if (cur < d2) {
        d2 = cur;
        best = i;
      }
    }
    return best;
  };
  const i0 = findClosest(firstXZ);
  const i1 = findClosest(lastXZ);
  if (i0 === i1) {
    const prev = rawShape[Math.max(0, i0 - 1)];
    const next = rawShape[Math.min(rawShape.length - 1, i0 + 1)];
    const dir = vNorm({ x: next.x - prev.x, y: 0, z: next.z - prev.z });
    return [
      { x: firstXZ.x - dir.x * 20, z: firstXZ.z - dir.z * 20 },
      { x: firstXZ.x, z: firstXZ.z },
      { x: firstXZ.x + dir.x * 20, z: firstXZ.z + dir.z * 20 },
    ];
  }
  return i0 < i1 ? rawShape.slice(i0, i1 + 1) : rawShape.slice(i1, i0 + 1).reverse();
}

export async function appendFullNycSubwayLines(ctx) {
  const {
    byGtfsId,
    gtfsDir,
    toXZ,
    recomputeS,
    buildPlatformCenterline,
    makeStopBinding,
    gtfsDurations,
    edges,
    edgeById,
    stations,
  } = ctx;

  const stXZ = (gtfsId) => {
    const r = byGtfsId.get(gtfsId);
    if (!r) throw new Error(`Missing MTA station ${gtfsId}`);
    return toXZ(Number(r['GTFS Latitude']), Number(r['GTFS Longitude']));
  };
  const stName = (gtfsId) => {
    const r = byGtfsId.get(gtfsId);
    return (r?.['Stop Name'] || gtfsId).replace(/\s+-\s+/g, '–');
  };
  const stRow = (gtfsId) => byGtfsId.get(gtfsId);

  // Load real-world USGS 3DEP 1m Bare-Earth LiDAR + OSM layer dataset (`data/raw/station-elevations.json`)
  const eleMap = new Map();
  try {
    const elePath = path.join(gtfsDir, '..', 'station-elevations.json');
    const eleJson = JSON.parse(await fs.readFile(elePath, 'utf8'));
    for (const row of eleJson.stations || []) {
      eleMap.set(row.gtfsId, row);
    }
  } catch {
    // Optional: falls back gracefully if file hasn't been fetched yet
  }

  /**
   * Builds a smooth, grade-clamped (<= maxGrade) 3D elevation profile directly from
   * real-world USGS 3DEP 1m Bare-Earth LiDAR ground elevation + MTA Structure + OSM layers,
   * while honoring exact `pins` at trunk junctions so all switches join seamlessly.
   */
  const makeUsgsYProfile = (
    stopIds,
    {
      pins = {},
      maxGrade = 0.026,
      elOffsetM = 8.0,
      openCutOffsetM = -3.5,
      atGradeOffsetM = 1.5,
      subwayDepthM = 10.0,
      yShiftM = 0,
      minY = -40,
      maxY = 70,
    } = {}
  ) => {
    // 1. Compute raw real-world target Y per station
    const rawTargets = stopIds.map((id) => {
      if (pins[id] !== undefined) return pins[id];
      const rec = eleMap.get(id);
      const ground = rec?.groundEleUsgs3DepM;
      if (!Number.isFinite(ground)) return null;
      const st = rec?.mtaStructure ?? stRow(id)?.['Structure'] ?? 'Subway';
      let y;
      if (st === 'Elevated' || st === 'Viaduct') {
        y = ground + elOffsetM;
      } else if (st === 'Open Cut') {
        y = ground + openCutOffsetM;
      } else if (st === 'At Grade' || st === 'Embankment') {
        y = ground + atGradeOffsetM;
      } else {
        const layers = rec?.osmLayers ?? [];
        const minLayer = layers.length > 0 ? Math.min(...layers) : -2;
        const depth =
          minLayer <= -4 ? 16.0 : minLayer === -3 ? 13.0 : minLayer === -2 ? subwayDepthM : 8.0;
        y = ground - depth;
      }
      return Math.max(minY, Math.min(maxY, Number((y + yShiftM).toFixed(2))));
    });

    // Fill any missing USGS points by linear interpolation between neighbors
    for (let i = 0; i < rawTargets.length; i++) {
      if (rawTargets[i] !== null) continue;
      let prev = null;
      for (let j = i - 1; j >= 0; j--) if (rawTargets[j] !== null) { prev = rawTargets[j]; break; }
      let next = null;
      for (let j = i + 1; j < rawTargets.length; j++) if (rawTargets[j] !== null) { next = rawTargets[j]; break; }
      rawTargets[i] = prev !== null && next !== null ? (prev + next) * 0.5 : (prev ?? next ?? 10.0);
    }

    let cachedProfile = null;
    const ensureProfile = (sm) => {
      if (cachedProfile) return cachedProfile;
      const ss = stopIds.map((id) => sm.get(id));
      const ys = [...rawTargets];
      const pinnedFlags = stopIds.map((id) => pins[id] !== undefined);

      // Bidirectional grade-limit relaxation so no inter-station ramp ever exceeds `maxGrade`
      for (let iter = 0; iter < 6; iter++) {
        for (let i = 0; i < ys.length - 1; i++) {
          const span = Math.max(60, Math.abs(ss[i + 1] - ss[i]) - 210);
          const maxDy = span * maxGrade;
          const dy = ys[i + 1] - ys[i];
          if (Math.abs(dy) > maxDy) {
            const sign = Math.sign(dy);
            if (pinnedFlags[i] && !pinnedFlags[i + 1]) {
              ys[i + 1] = ys[i] + sign * maxDy;
            } else if (!pinnedFlags[i] && pinnedFlags[i + 1]) {
              ys[i] = ys[i + 1] - sign * maxDy;
            } else if (!pinnedFlags[i] && !pinnedFlags[i + 1]) {
              const mid = (ys[i] + ys[i + 1]) * 0.5;
              ys[i] = mid - sign * maxDy * 0.5;
              ys[i + 1] = mid + sign * maxDy * 0.5;
            }
          }
        }
        for (let i = ys.length - 2; i >= 0; i--) {
          const span = Math.max(60, Math.abs(ss[i + 1] - ss[i]) - 210);
          const maxDy = span * maxGrade;
          const dy = ys[i + 1] - ys[i];
          if (Math.abs(dy) > maxDy) {
            const sign = Math.sign(dy);
            if (pinnedFlags[i + 1] && !pinnedFlags[i]) {
              ys[i] = ys[i + 1] - sign * maxDy;
            } else if (!pinnedFlags[i + 1] && pinnedFlags[i]) {
              ys[i + 1] = ys[i] + sign * maxDy;
            }
          }
        }
      }
      cachedProfile = { ss, ys };
      return cachedProfile;
    };

    return (s, _totalS, sm) => {
      const { ss, ys } = ensureProfile(sm);
      if (s <= ss[0] + 105) return ys[0];
      if (s >= ss[ss.length - 1] - 105) return ys[ys.length - 1];
      for (let i = 0; i < ss.length - 1; i++) {
        if (s <= ss[i + 1] + 105) {
          if (s <= ss[i] + 105) return ys[i];
          if (s >= ss[i + 1] - 105) return ys[i + 1];
          return rampScalar(s, ss[i] + 105, ss[i + 1] - 105, ys[i], ys[i + 1]);
        }
      }
      return ys[ys.length - 1];
    };
  };

  const registerEdge = (edge) => {
    const full = {
      ...edge,
      length: Number(edge.points[edge.points.length - 1].s.toFixed(3)),
      nextEdgeIds: edge.nextEdgeIds ?? [],
      prevEdgeIds: edge.prevEdgeIds ?? [],
    };
    edges.push(full);
    edgeById.set(full.id, full);
    return full;
  };

  const linkEdges = (aId, bId) => {
    const a = edgeById.get(aId);
    const b = edgeById.get(bId);
    if (a && b) {
      if (!a.nextEdgeIds.includes(bId)) a.nextEdgeIds.push(bId);
      if (!b.prevEdgeIds.includes(aId)) b.prevEdgeIds.push(aId);
    }
  };

  const stationById = new Map(stations.map((s) => [s.id, s]));

  const addOrAppendStation = ({
    id,
    division,
    line,
    routes,
    tileTrimColor,
    columnColor,
    style = 'bmt_local',
    busyness = 0.78,
    xz,
    yc,
    isElevated,
    structureKind,
    platforms,
    stops,
  }) => {
    const existing = stationById.get(id);
    if (existing) {
      for (const r of routes) {
        if (!existing.routes.includes(r)) existing.routes.push(r);
      }
      for (const pl of platforms) {
        if (!existing.platforms.some((p) => p.id === pl.id)) {
          existing.platforms.push(pl);
        }
      }
      for (const sb of stops) {
        if (!existing.stops.some((s) => s.edgeId === sb.edgeId)) {
          existing.stops.push(sb);
        }
      }
      if (structureKind && !existing.structureKind) existing.structureKind = structureKind;
      return existing;
    }
    const st = {
      id,
      gtfsStopId: id,
      name: stName(id),
      division,
      line,
      routes: [...routes],
      tileTrimColor,
      columnColor,
      style,
      busyness,
      isElevated,
      ...(structureKind ? { structureKind } : {}),
      center: { x: xz.x, y: Number(yc.toFixed(2)), z: xz.z },
      platforms,
      stops,
    };
    stations.push(st);
    stationById.set(id, st);
    return st;
  };

  const shapeIds = [
    '4..S05R', '4..S01R', '5..S28R', '6..S01R',
    'Q..S36R', 'N..S34R', 'N..S42R', 'B..S65R', 'D..S05R',
    '1..S15R', '2..S15R', '3..S06R',
    'A..S58R', 'A..S05R', 'E..S04R',
    'F..S20R', 'M..S24R', 'G..S14R',
    'J..S12R', 'L..S21R', 'R..S71R', 'N..S72R',
    'GS.S01R', 'FS.S01R', 'H..S21R', 'SI..S03R',
  ];
  const gtfsShapes = await loadAllGtfsShapesXZ(gtfsDir, shapeIds, toXZ);

  const stationEdgeStructure = (gtfsId) => {
    const s = stRow(gtfsId)?.['Structure'] ?? 'Subway';
    if (s === 'Subway') return 'cut_and_cover';
    if (s === 'Open Cut') return 'open_cut';
    if (s === 'At Grade' || s === 'Embankment') return 'at_grade';
    return 'elevated';
  };
  const stationKindFromStruct = (stType) =>
    stType === 'cut_and_cover' ? 'subway' : stType;

  /**
   * Builds a 2-track corridor (SB/NB) + all station platforms & stop bindings along `stopIds`.
   * Automatically splits corridors across `cut_and_cover`, `open_cut`, `at_grade`, and `elevated`
   * zones directly from `mta-stations.csv`, inserting `portal` edges at underground <-> open-air transitions.
   */
  const buildTwoTrackCorridor = ({
    sbEdgeId,
    nbEdgeId,
    bundleId,
    name,
    shapeId,
    stopIds,
    tailStartM = 280,
    tailEndM = 280,
    yProfileFn,
    structure = 'cut_and_cover',
    maxSpeedMph = 45,
    division = 'B',
    lineLabel,
    routes,
    tileTrimColor,
    columnColor,
    platLen = 183.5,
    autoSplit = true,
    portalFracs = {},
    shiftXZ = null,
  }) => {
    const coords = stopIds.map((id) => {
      const structType = stationEdgeStructure(id);
      const rawXz = stXZ(id);
      const xz = shiftXZ ? { x: rawXz.x + shiftXZ.x, z: rawXz.z + shiftXZ.z } : rawXz;
      return {
        id,
        xz,
        name: stName(id),
        structType,
        isOpen: structType !== 'cut_and_cover',
      };
    });
    const rawShape = gtfsShapes.get(shapeId);
    const shiftedShape = shiftXZ
      ? rawShape.map((p) => ({ x: p.x + shiftXZ.x, z: p.z + shiftXZ.z }))
      : rawShape;
    const sliced = sliceShapeBetweenStops(
      shiftedShape,
      coords[0].xz,
      coords[coords.length - 1].xz,
      coords.map((c) => c.xz)
    );
    const spine2D = buildUniformResampledSpine(
      sliced,
      tailStartM,
      tailEndM,
      recomputeS,
      8
    );
    const stopSMap = new Map();
    for (const c of coords) {
      stopSMap.set(c.id, projectStationSOntoSpine(spine2D, c.xz));
    }
    const yFn = (s, totalS) => yProfileFn(s, totalS, stopSMap);
    const spine3D = spineWithY(spine2D, yFn, recomputeS);

    const findIdxForS = (targetS) => {
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < spine2D.length; i++) {
        const d = Math.abs(spine2D[i].s - targetS);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      return best;
    };

    // Group consecutive stops by exact structure type (`cut_and_cover`, `open_cut`, `at_grade`, `elevated`)
    const runs = [];
    for (const c of coords) {
      if (runs.length === 0 || runs[runs.length - 1].structType !== c.structType) {
        runs.push({ structType: c.structType, isOpen: c.isOpen, coords: [c] });
      } else {
        runs[runs.length - 1].coords.push(c);
      }
    }

    const sbEdgeIds = [];
    const nbEdgeIdsRev = []; // Built in SB order, then reversed for NB travel order
    const stopEdgeMap = new Map(); // stopId -> { sbId, nbId }

    if (!autoSplit || runs.length === 1) {
      const effStruct =
        runs.length === 1
          ? structure === 'bored_tube' && !runs[0].isOpen
            ? 'bored_tube'
            : runs[0].structType
          : structure;
      const sbPts = buildOffsetSlice(spine2D, 0, spine2D.length - 1, 2.4, yFn, false, recomputeS);
      const nbPts = buildOffsetSlice(spine2D, 0, spine2D.length - 1, -2.4, yFn, true, recomputeS);
      registerEdge({
        id: sbEdgeId,
        bundleId,
        name: `${name} SB`,
        laneIndex: 0,
        laneCount: 2,
        structure: effStruct,
        maxSpeedMph,
        points: sbPts,
      });
      registerEdge({
        id: nbEdgeId,
        bundleId,
        name: `${name} NB`,
        laneIndex: 1,
        laneCount: 2,
        structure: effStruct,
        maxSpeedMph,
        points: nbPts,
      });
      sbEdgeIds.push(sbEdgeId);
      nbEdgeIdsRev.push(nbEdgeId);
      for (const c of coords) stopEdgeMap.set(c.id, { sbId: sbEdgeId, nbId: nbEdgeId });
    } else {
      // Build exact zone edges (`cut_and_cover`, `open_cut`, `at_grade`, `elevated`),
      // inserting short `portal` edges only where underground <-> open-air transitions occur.
      const segments = []; // { startIdx, endIdx, struct, suffix, coords }
      const splits = [];
      for (let r = 0; r < runs.length - 1; r++) {
        const lastA = runs[r].coords[runs[r].coords.length - 1];
        const firstB = runs[r + 1].coords[0];
        const sA = stopSMap.get(lastA.id);
        const sB = stopSMap.get(firstB.id);
        const frac = portalFracs[`${lastA.id}->${firstB.id}`] ?? 0.5;
        const midS = sA + (sB - sA) * frac;
        const needsPortal = runs[r].isOpen !== runs[r + 1].isOpen;
        if (needsPortal) {
          const minMargin = Math.min(midS - (sA + 115), (sB - 115) - midS);
          const halfPortal = Math.min(48, Math.max(16, minMargin * 0.45));
          const k0 = Math.max(1, findIdxForS(midS - halfPortal));
          const k1 = Math.min(spine2D.length - 2, Math.max(k0 + 2, findIdxForS(midS + halfPortal)));
          splits.push({ needsPortal: true, k0, k1 });
        } else {
          const kMid = Math.max(1, Math.min(spine2D.length - 2, findIdxForS(midS)));
          splits.push({ needsPortal: false, k0: kMid, k1: kMid });
        }
      }

      let curStart = 0;
      for (let r = 0; r < runs.length; r++) {
        const runEnd = r < splits.length ? splits[r].k0 : spine2D.length - 1;
        segments.push({
          startIdx: curStart,
          endIdx: runEnd,
          struct: runs[r].structType,
          suffix: `_Z${r}`,
          coords: runs[r].coords,
        });
        if (r < splits.length) {
          if (splits[r].needsPortal) {
            segments.push({
              startIdx: splits[r].k0,
              endIdx: splits[r].k1,
              struct: 'portal',
              suffix: `_P${r}`,
              coords: [],
            });
          }
          curStart = splits[r].k1;
        }
      }

      for (const seg of segments) {
        const eidSb = `${sbEdgeId}${seg.suffix}`;
        const eidNb = `${nbEdgeId}${seg.suffix}`;
        const sbPts = buildOffsetSlice(spine2D, seg.startIdx, seg.endIdx, 2.4, yFn, false, recomputeS);
        const nbPts = buildOffsetSlice(spine2D, seg.startIdx, seg.endIdx, -2.4, yFn, true, recomputeS);
        registerEdge({
          id: eidSb,
          bundleId,
          name: `${name} ${seg.suffix} SB`,
          laneIndex: 0,
          laneCount: 2,
          structure: seg.struct,
          maxSpeedMph,
          points: sbPts,
        });
        registerEdge({
          id: eidNb,
          bundleId,
          name: `${name} ${seg.suffix} NB`,
          laneIndex: 1,
          laneCount: 2,
          structure: seg.struct,
          maxSpeedMph,
          points: nbPts,
        });
        sbEdgeIds.push(eidSb);
        nbEdgeIdsRev.push(eidNb);
        for (const c of seg.coords) stopEdgeMap.set(c.id, { sbId: eidSb, nbId: eidNb });
      }
      for (let i = 0; i < sbEdgeIds.length - 1; i++) {
        linkEdges(sbEdgeIds[i], sbEdgeIds[i + 1]);
      }
      const nbOrdered = [...nbEdgeIdsRev].reverse();
      for (let i = 0; i < nbOrdered.length - 1; i++) {
        linkEdges(nbOrdered[i], nbOrdered[i + 1]);
      }
    }

    const nbEdgeIds = [...nbEdgeIdsRev].reverse();
    const platLat = 6.18;
    const platWidth = 3.9;
    for (const c of coords) {
      const sc = stopSMap.get(c.id);
      const yc = yFn(sc, spine2D[spine2D.length - 1].s);
      const isEl = c.isOpen;
      const pSB = buildPlatformCenterline(spine3D, sc, platLat, platLen);
      const pNB = buildPlatformCenterline(spine3D, sc, -platLat, platLen);
      const row = stRow(c.id);
      const csvRoutes = row?.['Daytime Routes'] ? row['Daytime Routes'].trim().split(/\s+/) : routes;
      const mergedRoutes = [...new Set([...routes, ...csvRoutes])];
      const { sbId, nbId } = stopEdgeMap.get(c.id);

      addOrAppendStation({
        id: c.id,
        division,
        line: lineLabel,
        routes: mergedRoutes,
        tileTrimColor,
        columnColor,
        style: isEl ? 'queens_elevated' : 'bmt_local',
        busyness: 0.78,
        xz: c.xz,
        yc,
        isElevated: isEl,
        structureKind: stationKindFromStruct(c.structType),
        platforms: [
          {
            id: `${c.id}_${bundleId}_P_SB`,
            name: 'Southbound / Inbound',
            type: 'side',
            width: platWidth,
            height: 1.12,
            length: platLen,
            centerPoints: pSB,
            wallSide: 'right',
          },
          {
            id: `${c.id}_${bundleId}_P_NB`,
            name: 'Northbound / Outbound',
            type: 'side',
            width: platWidth,
            height: 1.12,
            length: platLen,
            centerPoints: pNB,
            wallSide: 'left',
          },
        ],
        stops: [
          makeStopBinding(sbId, pSB, c.xz, platLen),
          makeStopBinding(nbId, pNB, c.xz, platLen),
        ],
      });
    }

    return {
      sbEdgeIds,
      nbEdgeIds,
      firstSbId: sbEdgeIds[0],
      lastSbId: sbEdgeIds[sbEdgeIds.length - 1],
      firstNbId: nbEdgeIds[0],
      lastNbId: nbEdgeIds[nbEdgeIds.length - 1],
    };
  };

  /**
   * Builds a classic 4-track NYC Subway Express + Local trunk (e.g. IRT Broadway–7th Ave 1/2/3).
   * Outer tracks = Local (1), Inner tracks = Express (2/3) with wide island platforms at express hubs.
   */
  const buildFourTrackTrunk = ({
    prefix,
    bundleId,
    name,
    shapeId,
    stopIds,
    expressStopIds,
    yVal = -18.0,
    yProfileFn,
    tailStartM = 180,
    tailEndM = 180,
    maxSpeedMph = 48,
    division = 'A',
    lineLabel,
    localRoutes,
    expressRoutes,
    tileTrimColor,
    columnColor,
    platLen = 183.5,
  }) => {
    const expSet = new Set(expressStopIds);
    const coords = stopIds.map((id) => ({ id, xz: stXZ(id), name: stName(id), isExp: expSet.has(id) }));
    const rawShape = gtfsShapes.get(shapeId);
    const sliced = sliceShapeBetweenStops(
      rawShape,
      coords[0].xz,
      coords[coords.length - 1].xz,
      coords.map((c) => c.xz)
    );
    const spine2D = buildUniformResampledSpine(sliced, tailStartM, tailEndM, recomputeS, 8);
    const stopSMap = new Map();
    for (const c of coords) {
      stopSMap.set(c.id, projectStationSOntoSpine(spine2D, c.xz));
    }
    const yFn = (s, totalS) => (yProfileFn ? yProfileFn(s, totalS, stopSMap) : yVal);
    const expCenters = coords.filter((c) => c.isExp).map((c) => stopSMap.get(c.id));
    const smooth01 = (t) => {
      const u = Math.max(0, Math.min(1, t));
      return u * u * (3 - 2 * u);
    };
    const flareOffset = (s, baseLat, expLat) => {
      let f = 0;
      for (const sc of expCenters) {
        const d = Math.abs(s - sc);
        if (d <= 95) f = 1;
        else if (d < 195) f = Math.max(f, 1 - smooth01((d - 95) / 100));
      }
      return baseLat + (expLat - baseLat) * f;
    };

    const laneBase = [5.94, 1.98, -1.98, -5.94];
    const laneExp = [12.9, 3.1, -3.1, -12.9];
    const ids = [`${prefix}_SB_LOC`, `${prefix}_SB_EXP`, `${prefix}_NB_EXP`, `${prefix}_NB_LOC`];
    const spine3D = spineWithY(spine2D, yFn, recomputeS);

    for (let lane = 0; lane < 4; lane++) {
      const isNB = lane >= 2;
      const pts = buildOffsetSlice(
        spine2D,
        0,
        spine2D.length - 1,
        (s) => flareOffset(s, laneBase[lane], laneExp[lane]),
        yFn,
        isNB,
        recomputeS
      );
      registerEdge({
        id: ids[lane],
        bundleId,
        name: `${name} ${ids[lane]}`,
        laneIndex: lane,
        laneCount: 4,
        structure: 'cut_and_cover',
        maxSpeedMph,
        points: pts,
      });
    }

    const totalS = spine2D[spine2D.length - 1].s;
    for (const c of coords) {
      const sc = stopSMap.get(c.id);
      const yc = yFn(sc, totalS);
      const row = stRow(c.id);
      const csvRoutes = row?.['Daytime Routes'] ? row['Daytime Routes'].trim().split(/\s+/) : localRoutes;
      const mergedRoutes = [
        ...new Set([...(c.isExp ? [...localRoutes, ...expressRoutes] : localRoutes), ...csvRoutes]),
      ];

      if (c.isExp) {
        const pSB = buildPlatformCenterline(spine3D, sc, 8.0, platLen);
        const pNB = buildPlatformCenterline(spine3D, sc, -8.0, platLen);
        addOrAppendStation({
          id: c.id,
          division,
          line: lineLabel,
          routes: mergedRoutes,
          tileTrimColor,
          columnColor,
          style: 'irt_express',
          busyness: 0.92,
          xz: c.xz,
          yc,
          isElevated: false,
          structureKind: 'subway',
          platforms: [
            {
              id: `${c.id}_${bundleId}_ISL_SB`,
              name: 'Downtown Express & Local',
              type: 'island',
              width: 6.6,
              height: 1.12,
              length: platLen,
              centerPoints: pSB,
            },
            {
              id: `${c.id}_${bundleId}_ISL_NB`,
              name: 'Uptown Express & Local',
              type: 'island',
              width: 6.6,
              height: 1.12,
              length: platLen,
              centerPoints: pNB,
            },
          ],
          stops: [
            makeStopBinding(ids[0], pSB, c.xz, platLen),
            makeStopBinding(ids[1], pSB, c.xz, platLen),
            makeStopBinding(ids[2], pNB, c.xz, platLen),
            makeStopBinding(ids[3], pNB, c.xz, platLen),
          ],
        });
      } else {
        const locLat = flareOffset(sc, laneBase[0], laneExp[0]);
        const platLat = locLat + 3.78;
        const pSB = buildPlatformCenterline(spine3D, sc, platLat, platLen);
        const pNB = buildPlatformCenterline(spine3D, sc, -platLat, platLen);
        addOrAppendStation({
          id: c.id,
          division,
          line: lineLabel,
          routes: mergedRoutes,
          tileTrimColor,
          columnColor,
          style: 'bmt_local',
          busyness: 0.78,
          xz: c.xz,
          yc,
          isElevated: false,
          structureKind: 'subway',
          platforms: [
            {
              id: `${c.id}_${bundleId}_P_SB`,
              name: 'Downtown Local',
              type: 'side',
              width: 3.9,
              height: 1.12,
              length: platLen,
              centerPoints: pSB,
              wallSide: 'right',
            },
            {
              id: `${c.id}_${bundleId}_P_NB`,
              name: 'Uptown Local',
              type: 'side',
              width: 3.9,
              height: 1.12,
              length: platLen,
              centerPoints: pNB,
              wallSide: 'left',
            },
          ],
          stops: [
            makeStopBinding(ids[0], pSB, c.xz, platLen),
            makeStopBinding(ids[3], pNB, c.xz, platLen),
          ],
        });
      }
    }

    return {
      sbLocId: ids[0],
      sbExpId: ids[1],
      nbExpId: ids[2],
      nbLocId: ids[3],
    };
  };

  /**
   * Connects `fromSbId -> toSbId` and `fromNbId -> toNbId` via tangent-matched Hermite interlocking edges.
   */
  const connectPairWithHermite = ({
    ilkSbId,
    ilkNbId,
    bundleId,
    fromSbId,
    toSbId,
    fromNbId,
    toNbId,
    maxSpeedMph = 32,
    structure = 'cut_and_cover',
    steps = 44,
    scaleFactor = 0.45,
    archBoostM = 0,
    yRampSb = null,
    yRampNb = null,
  }) => {
    const applyProfile = (pts, yRamp) => {
      let cur = pts;
      if (yRamp) {
        const [f0, f1] = yRamp;
        const y0 = cur[0].y;
        const y1 = cur[cur.length - 1].y;
        const total = Math.max(1e-3, cur[cur.length - 1].s);
        cur = recomputeS(
          cur.map((p) => {
            const f = p.s / total;
            let y;
            if (f <= f0) y = y0;
            else if (f >= f1) y = y1;
            else {
              const u = (f - f0) / Math.max(1e-4, f1 - f0);
              y = y0 + (y1 - y0) * (u * u * (3 - 2 * u));
            }
            return { ...p, y: Number(y.toFixed(3)) };
          })
        );
      }
      if (!archBoostM) return cur;
      const n = cur.length - 1;
      const arched = cur.map((p, i) => {
        const t = i / Math.max(1, n);
        const bump = archBoostM * Math.sin(Math.PI * t) ** 2;
        return { ...p, y: Number((p.y + bump).toFixed(3)) };
      });
      return recomputeS(arched);
    };
    const eFromSb = edgeById.get(fromSbId);
    const eToSb = edgeById.get(toSbId);
    const p0Sb = eFromSb.points[eFromSb.points.length - 1];
    const t0Sb = vNorm(vSub(p0Sb, eFromSb.points[eFromSb.points.length - 2]));
    const p1Sb = eToSb.points[0];
    const t1Sb = vNorm(vSub(eToSb.points[1], p1Sb));
    const sbPts = applyProfile(
      buildHermiteConnector3D(p0Sb, t0Sb, p1Sb, t1Sb, steps, scaleFactor, recomputeS),
      yRampSb
    );

    registerEdge({
      id: ilkSbId,
      bundleId,
      name: ilkSbId,
      laneIndex: 0,
      laneCount: 1,
      structure,
      maxSpeedMph,
      points: sbPts,
    });
    linkEdges(fromSbId, ilkSbId);
    linkEdges(ilkSbId, toSbId);

    const eFromNb = edgeById.get(fromNbId);
    const eToNb = edgeById.get(toNbId);
    const p0Nb = eFromNb.points[eFromNb.points.length - 1];
    const t0Nb = vNorm(vSub(p0Nb, eFromNb.points[eFromNb.points.length - 2]));
    const p1Nb = eToNb.points[0];
    const t1Nb = vNorm(vSub(eToNb.points[1], p1Nb));
    const nbPts = applyProfile(
      buildHermiteConnector3D(p0Nb, t0Nb, p1Nb, t1Nb, steps, scaleFactor, recomputeS),
      yRampNb
    );

    registerEdge({
      id: ilkNbId,
      bundleId,
      name: ilkNbId,
      laneIndex: 0,
      laneCount: 1,
      structure,
      maxSpeedMph,
      points: nbPts,
    });
    linkEdges(fromNbId, ilkNbId);
    linkEdges(ilkNbId, toNbId);
  };

  // =========================================================================
  // PART 1: EXTEND EXISTING 7 PARTIAL LINES (4, 5, 6, Q, N, B, D) TO FULL TERMINALS
  // =========================================================================

  // 1.1) 4 Train North: Bronx Jerome Ave Line (Woodlawn 401 -> 138 St-Grand Concourse 416 -> 125 St 621)
  const jeromeStops = ['401', '402', '405', '406', '407', '408', '409', '410', '411', '412', '413', '414', '415', '416'];
  const jeromeC = buildTwoTrackCorridor({
    sbEdgeId: 'JEROME_SB',
    nbEdgeId: 'JEROME_NB',
    bundleId: 'IRT_JEROME',
    name: 'IRT Jerome Ave Line (4)',
    shapeId: '4..S05R',
    stopIds: jeromeStops,
    tailStartM: 280,
    tailEndM: 180,
    // Real-world USGS 3DEP Bronx hill: Woodlawn (+59m) -> 161 St-Yankee Stadium (+17m) -> 149/138 St subway (-4.0m)
    yProfileFn: makeUsgsYProfile(jeromeStops, {
      pins: { '415': -4.0, '416': -4.0 },
      elOffsetM: 8.0,
    }),
    structure: 'portal',
    maxSpeedMph: 45,
    division: 'A',
    lineLabel: 'IRT Jerome Ave',
    routes: ['4'],
    tileTrimColor: '#00933C',
    columnColor: '#1E5B3E',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_JEROME_TO_LEX_SB',
    ilkNbId: 'ILK_LEX_TO_JEROME_NB',
    bundleId: 'IRT_HARLEM_JCT',
    fromSbId: jeromeC.lastSbId,
    toSbId: 'LEX_EXP_LOW_SB',
    fromNbId: 'LEX_EXP_LOW_NB',
    toNbId: jeromeC.firstNbId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });

  // 1.2) 4 Train South/East: Brooklyn New Lots Line (Crown Hts-Utica Av 250 -> New Lots Av 257)
  const newLotsStops = ['251', '252', '253', '254', '255', '256', '257'];
  const newLotsC = buildTwoTrackCorridor({
    sbEdgeId: 'NEWLOTS_SB',
    nbEdgeId: 'NEWLOTS_NB',
    bundleId: 'IRT_NEWLOTS',
    name: 'IRT New Lots Line (3/4)',
    shapeId: '4..S01R',
    stopIds: newLotsStops,
    tailStartM: 160,
    tailEndM: 280,
    yProfileFn: (s, _totalS, sm) => rampScalar(s, 0, sm.get('252') - 110, 5.2, 12.5),
    structure: 'elevated',
    maxSpeedMph: 40,
    division: 'A',
    lineLabel: 'IRT New Lots Line',
    routes: ['3', '4'],
    tileTrimColor: '#00933C',
    columnColor: '#1E5B3E',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_UTICA_TO_NEWLOTS_SB',
    ilkNbId: 'ILK_NEWLOTS_TO_UTICA_NB',
    bundleId: 'IRT_NEWLOTS_PORTAL',
    fromSbId: 'EPKY_UTICA_SB',
    toSbId: newLotsC.firstSbId,
    fromNbId: newLotsC.lastNbId,
    toNbId: 'EPKY_UTICA_NB',
    maxSpeedMph: 32,
    structure: 'portal',
  });

  // 1.3) 5 Train North: Bronx Dyre Ave & White Plains Rd Line (Eastchester-Dyre Av 501 -> 149 St-Grand Concourse 222 -> 125 St 621)
  const dyreWprStops = ['501', '502', '503', '504', '505', '213', '214', '215', '216', '217', '218', '219', '220', '221', '222'];
  const dyreWprC = buildTwoTrackCorridor({
    sbEdgeId: 'DYRE_WPR_SB',
    nbEdgeId: 'DYRE_WPR_NB',
    bundleId: 'IRT_DYRE_WPR',
    name: 'IRT Dyre Ave & White Plains Rd Line (5)',
    shapeId: '5..S28R',
    stopIds: dyreWprStops,
    tailStartM: 280,
    tailEndM: 180,
    yProfileFn: (s, _totalS, sm) => rampScalar(s, sm.get('219') + 110, sm.get('221') - 110, 18.0, -9.5),
    structure: 'portal',
    maxSpeedMph: 45,
    division: 'A',
    lineLabel: 'IRT White Plains Rd / Dyre Ave',
    routes: ['2', '5'],
    tileTrimColor: '#00933C',
    columnColor: '#1E5B3E',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_WPR_TO_LEX_SB',
    ilkNbId: 'ILK_LEX_TO_WPR_NB',
    bundleId: 'IRT_HARLEM_JCT',
    fromSbId: dyreWprC.lastSbId,
    toSbId: 'LEX_EXP_LOW_SB',
    fromNbId: 'LEX_EXP_LOW_NB',
    toNbId: dyreWprC.firstNbId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });

  // 1.4) 6 Train North: Bronx Pelham Line (Pelham Bay Park 601 -> 3 Av-138 St 619 -> 125 St 621)
  const pelhamStops = ['601', '602', '603', '604', '606', '607', '608', '609', '610', '611', '612', '613', '614', '615', '616', '617', '618', '619'];
  const pelhamC = buildTwoTrackCorridor({
    sbEdgeId: 'PELHAM_SB',
    nbEdgeId: 'PELHAM_NB',
    bundleId: 'IRT_PELHAM',
    name: 'IRT Pelham Line (6)',
    shapeId: '6..S01R',
    stopIds: pelhamStops,
    tailStartM: 280,
    tailEndM: 180,
    // Real-world USGS 3DEP East Bronx terrain from Pelham Bay Park through Parkchester into Hunts Point subway (+3.5m)
    yProfileFn: makeUsgsYProfile(pelhamStops, {
      pins: { '613': 3.5, '614': 3.5, '615': 3.5, '616': 3.5, '617': 3.5, '618': 3.5, '619': 3.5 },
      elOffsetM: 8.0,
    }),
    structure: 'portal',
    maxSpeedMph: 45,
    division: 'A',
    lineLabel: 'IRT Pelham Line',
    routes: ['6'],
    tileTrimColor: '#00933C',
    columnColor: '#1E5B3E',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_PELHAM_TO_LEX_SB',
    ilkNbId: 'ILK_LEX_TO_PELHAM_NB',
    bundleId: 'IRT_HARLEM_JCT',
    fromSbId: pelhamC.lastSbId,
    toSbId: 'LEX_LOC_UP_SB',
    fromNbId: 'LEX_LOC_UP_NB',
    toNbId: pelhamC.firstNbId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });

  // 1.5) Q Train North: 2nd Ave Subway & Midtown Broadway (96 St Q05 -> Times Sq-42 St R16 -> 34 St-Herald Sq R17)
  const sasQStops = ['Q05', 'Q04', 'Q03', 'B08', 'R14', 'R16'];
  const sasQC = buildTwoTrackCorridor({
    sbEdgeId: 'SAS_Q_SB',
    nbEdgeId: 'SAS_Q_NB',
    bundleId: 'IND_SAS_Q',
    name: '2nd Ave Subway / Broadway Express (Q)',
    shapeId: 'Q..S36R',
    stopIds: sasQStops,
    tailStartM: 280,
    tailEndM: 115,
    yProfileFn: (s, _totalS, sm) => rampScalar(s, sm.get('R14') + 110, sm.get('R16') - 110, -9.6, -2.5),
    structure: 'cut_and_cover',
    maxSpeedMph: 48,
    division: 'B',
    lineLabel: 'IND Second Ave / BMT Broadway',
    routes: ['Q'],
    tileTrimColor: '#FCCC0A',
    columnColor: '#2B4C7E',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_SAS_TO_BW_SB',
    ilkNbId: 'ILK_BW_TO_SAS_NB',
    bundleId: 'BMT_MIDTOWN_JCT',
    fromSbId: sasQC.lastSbId,
    toSbId: 'BW_SB_EXP',
    fromNbId: 'BW_NB_EXP',
    toNbId: sasQC.firstNbId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });

  // 1.6) N & W Trains North: BMT Astoria Elevated & 60th St Tunnel (Astoria-Ditmars Blvd R01 -> Queensboro Plaza R09 -> 60th St Underwater Tunnel -> Lexington Av/59 St R11 -> Times Sq-42 St R16)
  const astoriaNStops = ['R01', 'R03', 'R04', 'R05', 'R06', 'R08', 'R09', 'R11', 'R13', 'R14', 'R15', 'R16'];
  const astoriaNC = buildTwoTrackCorridor({
    sbEdgeId: 'ASTORIA_N_SB',
    nbEdgeId: 'ASTORIA_N_NB',
    bundleId: 'BMT_ASTORIA_N',
    name: 'BMT Astoria & 60th St Line (N/W)',
    shapeId: 'N..S34R',
    stopIds: astoriaNStops,
    tailStartM: 280,
    tailEndM: 115,
    // Portal sits on the Queens (LIC) side ~32% west of Queensboro Plaza (at 11th St / Vernon Blvd before the East River!)
    // so the entire East River crossing is inside the underwater 60th St Tunnel and R-train Queens Plaza junction stays <= 3.1% grade!
    portalFracs: { 'R09->R11': 0.32 },
    yProfileFn: (s, _totalS, sm) => {
      const sR09 = sm.get('R09');
      const sR11 = sm.get('R11');
      if (s <= sR11) {
        const sRiverLow0 = sR09 + (sR11 - sR09) * 0.48;
        const sRiverLow1 = sR09 + (sR11 - sR09) * 0.58;
        if (s <= sRiverLow0) {
          return rampScalar(s, sR09 + 110, sRiverLow0, 21.8, -12.0);
        }
        return rampScalar(s, sRiverLow1, sR11 - 110, -12.0, 9.2);
      }
      return rampScalar(s, sm.get('R14') + 100, sm.get('R16') - 100, 9.2, 3.0);
    },
    structure: 'portal',
    maxSpeedMph: 45,
    division: 'B',
    lineLabel: 'BMT Astoria / Broadway',
    routes: ['N', 'W'],
    tileTrimColor: '#FCCC0A',
    columnColor: '#3B546B',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_AST_TO_BW_SB',
    ilkNbId: 'ILK_BW_TO_AST_NB',
    bundleId: 'BMT_MIDTOWN_JCT',
    fromSbId: astoriaNC.lastSbId,
    toSbId: 'BW_SB_EXP',
    fromNbId: 'BW_NB_EXP',
    toNbId: astoriaNC.firstNbId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });
  // W Train connects from shared Astoria/Midtown onto Broadway Local (BW_SB_LOC / BW_NB_LOC)
  connectPairWithHermite({
    ilkSbId: 'ILK_AST_TO_BWLOC_SB',
    ilkNbId: 'ILK_BWLOC_TO_AST_NB',
    bundleId: 'BMT_MIDTOWN_JCT',
    fromSbId: astoriaNC.lastSbId,
    toSbId: 'BW_SB_LOC',
    fromNbId: 'BW_NB_LOC',
    toNbId: astoriaNC.firstNbId,
    maxSpeedMph: 32,
    structure: 'cut_and_cover',
  });

  // 1.7) B & D Trains North: Bronx Concourse, Central Park West & Midtown 6th Ave (Norwood-205 St D01 -> 42 St-Bryant Park D16 -> 34 St-Herald Sq D17)
  const concourseBdStops = [
    'D01', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10', 'D11', 'D12', 'D13',
    'A14', 'A15', 'A16', 'A17', 'A18', 'A19', 'A20', 'A21', 'A22', 'A24', 'D14', 'D15', 'D16',
  ];
  const concourseBdC = buildTwoTrackCorridor({
    sbEdgeId: 'CONCOURSE_BD_SB',
    nbEdgeId: 'CONCOURSE_BD_NB',
    bundleId: 'IND_CONCOURSE_CPW',
    name: 'IND Concourse & Central Park West (B/D)',
    shapeId: 'D..S05R',
    stopIds: concourseBdStops,
    tailStartM: 280,
    tailEndM: 115,
    yProfileFn: () => -4.0,
    structure: 'cut_and_cover',
    maxSpeedMph: 48,
    division: 'B',
    lineLabel: 'IND Concourse / Central Park West',
    routes: ['B', 'D'],
    tileTrimColor: '#FF6319',
    columnColor: '#7A3E18',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_CPW_TO_IND6_SB',
    ilkNbId: 'ILK_IND6_TO_CPW_NB',
    bundleId: 'IND_MIDTOWN_JCT',
    fromSbId: concourseBdC.lastSbId,
    toSbId: 'IND6_SB_EXP',
    fromNbId: 'IND6_NB_EXP',
    toNbId: concourseBdC.firstNbId,
    maxSpeedMph: 38,
    structure: 'cut_and_cover',
  });

  // 1.8) B & Q Trains South: BMT Brighton Line (Atlantic Av D24 -> 7 Av D25 -> Prospect Park D26 -> Coney Island-Stillwell Av D43)
  const brightonExtStops = [
    'D25', 'D26', 'D27', 'D28', 'D29', 'D30', 'D31', 'D32', 'D33',
    'D34', 'D35', 'D37', 'D38', 'D39', 'D40', 'D41', 'D42', 'D43',
  ];
  const brightonExtC = buildTwoTrackCorridor({
    sbEdgeId: 'BRIGHTON_EXT_SB',
    nbEdgeId: 'BRIGHTON_EXT_NB',
    bundleId: 'BMT_BRIGHTON_EXT',
    name: 'BMT Brighton Line (B/Q)',
    shapeId: 'Q..S36R',
    stopIds: brightonExtStops,
    tailStartM: 160,
    tailEndM: 280,
    // Real-world USGS 3DEP Brooklyn terrain from Prospect Park open cut down to Coney Island (+12.5m)
    yProfileFn: makeUsgsYProfile(brightonExtStops, {
      pins: { D25: 4.0, D43: 12.5 },
      elOffsetM: 8.5,
      openCutOffsetM: -3.5,
    }),
    structure: 'portal',
    maxSpeedMph: 46,
    division: 'B',
    lineLabel: 'BMT Brighton Line',
    routes: ['B', 'Q'],
    tileTrimColor: '#FCCC0A',
    columnColor: '#2B4C7E',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_BR_TO_BREXT_SB',
    ilkNbId: 'ILK_BREXT_TO_BR_NB',
    bundleId: 'BMT_BRIGHTON_JCT',
    fromSbId: 'BRIGHTON_SB',
    toSbId: brightonExtC.firstSbId,
    fromNbId: brightonExtC.lastNbId,
    toNbId: 'BRIGHTON_NB',
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });

  // 1.9) Shared 4-Track BMT 4th Ave Trunk (D/N Express + R Local: Union St R32 -> 36 St R36 -> 59 St R41)
  const bmt4AvNStops = ['R32', 'R33', 'R34', 'R35', 'R36'];
  const bmt4AvN = buildFourTrackTrunk({
    prefix: 'BMT4AV_N',
    bundleId: 'BMT_4AV_TRUNK',
    name: 'BMT 4th Ave 4-Track North (D/N/R)',
    shapeId: 'R..S71R',
    stopIds: bmt4AvNStops,
    expressStopIds: ['R36'],
    yVal: 4.0,
    tailStartM: 140,
    tailEndM: 140,
    maxSpeedMph: 45,
    division: 'B',
    lineLabel: 'BMT 4th Ave Line',
    localRoutes: ['R'],
    expressRoutes: ['D', 'N'],
    tileTrimColor: '#FCCC0A',
    columnColor: '#3B546B',
  });
  const bmt4AvSStops = ['R39', 'R40', 'R41'];
  const bmt4AvS = buildFourTrackTrunk({
    prefix: 'BMT4AV_S',
    bundleId: 'BMT_4AV_TRUNK',
    name: 'BMT 4th Ave 4-Track South (N/R)',
    shapeId: 'R..S71R',
    stopIds: bmt4AvSStops,
    expressStopIds: ['R41'],
    yVal: 4.0,
    tailStartM: 140,
    tailEndM: 140,
    maxSpeedMph: 45,
    division: 'B',
    lineLabel: 'BMT 4th Ave Line',
    localRoutes: ['R'],
    expressRoutes: ['N'],
    tileTrimColor: '#FCCC0A',
    columnColor: '#3B546B',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_FA_TO_4AV_EXP_SB',
    ilkNbId: 'ILK_4AV_TO_FA_EXP_NB',
    bundleId: 'BMT_4AV_JCT',
    fromSbId: 'FA_SB_EXP',
    toSbId: bmt4AvN.sbExpId,
    fromNbId: bmt4AvN.nbExpId,
    toNbId: 'FA_NB_EXP',
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_FA_TO_4AV_LOC_SB',
    ilkNbId: 'ILK_4AV_TO_FA_LOC_NB',
    bundleId: 'BMT_4AV_JCT',
    fromSbId: 'FA_SB_LOC',
    toSbId: bmt4AvN.sbLocId,
    fromNbId: bmt4AvN.nbLocId,
    toNbId: 'FA_NB_LOC',
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_4AVN_TO_4AVS_EXP_SB',
    ilkNbId: 'ILK_4AVS_TO_4AVN_EXP_NB',
    bundleId: 'BMT_36ST_JCT',
    fromSbId: bmt4AvN.sbExpId,
    toSbId: bmt4AvS.sbExpId,
    fromNbId: bmt4AvS.nbExpId,
    toNbId: bmt4AvN.nbExpId,
    maxSpeedMph: 40,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_4AVN_TO_4AVS_LOC_SB',
    ilkNbId: 'ILK_4AVS_TO_4AVN_LOC_NB',
    bundleId: 'BMT_36ST_JCT',
    fromSbId: bmt4AvN.sbLocId,
    toSbId: bmt4AvS.sbLocId,
    fromNbId: bmt4AvS.nbLocId,
    toNbId: bmt4AvN.nbLocId,
    maxSpeedMph: 40,
    structure: 'cut_and_cover',
  });

  // D Train Branch off 36 St: West End Open Cut (9 Av B12) -> Elevated (Fort Hamilton B13..Coney Island D43)
  const westEndOpenStops = ['B12', 'B13', 'B14', 'B15', 'B16', 'B17', 'B18', 'B19', 'B20', 'B21', 'B22', 'B23', 'D43'];
  const westEndDC = buildTwoTrackCorridor({
    sbEdgeId: 'WESTEND_OPEN_SB',
    nbEdgeId: 'WESTEND_OPEN_NB',
    bundleId: 'BMT_WESTEND_D',
    name: 'BMT West End Line (D)',
    shapeId: 'D..S05R',
    stopIds: westEndOpenStops,
    tailStartM: 140,
    tailEndM: 280,
    // Real-world USGS 3DEP Brooklyn West End profile: 9 Ave open cut (+4.0m) -> Bensonhurst elevated hills -> Coney Island (+18.0m)
    yProfileFn: makeUsgsYProfile(westEndOpenStops, {
      pins: { B12: 4.0, D43: 18.0 },
      elOffsetM: 8.5,
    }),
    maxSpeedMph: 45,
    division: 'B',
    lineLabel: 'BMT West End Line',
    routes: ['D'],
    tileTrimColor: '#FF6319',
    columnColor: '#2B4C7E',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_36ST_TO_WESTEND_SB',
    ilkNbId: 'ILK_WESTEND_TO_36ST_NB',
    bundleId: 'BMT_36ST_JCT',
    fromSbId: bmt4AvN.sbExpId,
    toSbId: westEndDC.firstSbId,
    fromNbId: westEndDC.lastNbId,
    toNbId: bmt4AvN.nbExpId,
    maxSpeedMph: 32,
    structure: 'portal',
  });

  // N Train Branch off 59 St: Sea Beach Open Cut (8 Av N02..86 St N10) -> Coney Island Viaduct (D43)
  const seaBeachOpenStops = ['N02', 'N03', 'N04', 'N05', 'N06', 'N07', 'N08', 'N09', 'N10', 'D43'];
  const seaBeachNC = buildTwoTrackCorridor({
    sbEdgeId: 'SEABEACH_OPEN_SB',
    nbEdgeId: 'SEABEACH_OPEN_NB',
    bundleId: 'BMT_SEABEACH_N',
    name: 'BMT Sea Beach Line (N)',
    shapeId: 'N..S42R',
    stopIds: seaBeachOpenStops,
    tailStartM: 140,
    tailEndM: 280,
    yProfileFn: () => 6.8,
    maxSpeedMph: 45,
    division: 'B',
    lineLabel: 'BMT Sea Beach Line',
    routes: ['N'],
    tileTrimColor: '#FCCC0A',
    columnColor: '#3B546B',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_59ST_TO_SEABEACH_SB',
    ilkNbId: 'ILK_SEABEACH_TO_59ST_NB',
    bundleId: 'BMT_59ST_JCT',
    fromSbId: bmt4AvS.sbExpId,
    toSbId: seaBeachNC.firstSbId,
    fromNbId: seaBeachNC.lastNbId,
    toNbId: bmt4AvS.nbExpId,
    maxSpeedMph: 35,
    structure: 'portal',
  });

  // R Train Branch off 59 St: Bay Ridge Subway (Bay Ridge Av R42..95 St R45)
  const bayRidgeRStops = ['R42', 'R43', 'R44', 'R45'];
  const bayRidgeRC = buildTwoTrackCorridor({
    sbEdgeId: 'BMTR_BR_SB',
    nbEdgeId: 'BMTR_BR_NB',
    bundleId: 'BMT_BAYRIDGE_R',
    name: 'BMT 4th Ave Bay Ridge (R)',
    shapeId: 'R..S71R',
    stopIds: bayRidgeRStops,
    tailStartM: 140,
    tailEndM: 280,
    yProfileFn: () => 4.0,
    maxSpeedMph: 42,
    division: 'B',
    lineLabel: 'BMT 4th Ave Local',
    routes: ['R'],
    tileTrimColor: '#FCCC0A',
    columnColor: '#3B546B',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_59ST_TO_BR_SB',
    ilkNbId: 'ILK_BR_TO_59ST_NB',
    bundleId: 'BMT_59ST_JCT',
    fromSbId: bmt4AvS.sbLocId,
    toSbId: bayRidgeRC.firstSbId,
    fromNbId: bayRidgeRC.lastNbId,
    toNbId: bmt4AvS.nbLocId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });

  // =========================================================================
  // PART 1B: 4-TRACK IRT BROADWAY–7TH AVE TRUNK (1 LOCAL / 2 & 3 EXPRESS) + SHARED W LOWER
  // =========================================================================
  const irt7AvTrunkStops = [
    '120', '121', '122', '123', '124', '125', '126', '127', '128',
    '129', '130', '131', '132', '133', '134', '135', '136', '137',
  ];
  const irt7AvExpStops = ['120', '123', '127', '128', '132', '137'];
  const irt7Av = buildFourTrackTrunk({
    prefix: 'IRT7AV',
    bundleId: 'IRT_7AV_TRUNK',
    name: 'IRT Broadway–7th Ave 4-Track Trunk (1/2/3)',
    shapeId: '1..S15R',
    stopIds: irt7AvTrunkStops,
    expressStopIds: irt7AvExpStops,
    yVal: -18.0,
    maxSpeedMph: 48,
    division: 'A',
    lineLabel: 'IRT Broadway–7th Ave',
    localRoutes: ['1'],
    expressRoutes: ['2', '3'],
    tileTrimColor: '#EE352E',
    columnColor: '#7F1D1D',
  });

  // 1 Train North: Van Cortlandt-242 St (101) .. Dyckman St (109) [Elevated] -> 191..137 St [Subway] -> 125 St (116) [Viaduct!] -> 116..103 St [Subway]
  const irt1NorthStops = ['101', '103', '104', '106', '107', '108', '109', '110', '111', '112', '113', '114', '115', '116', '117', '118', '119'];
  const irt1NorthC = buildTwoTrackCorridor({
    sbEdgeId: 'IRT1N_SB',
    nbEdgeId: 'IRT1N_NB',
    bundleId: 'IRT_1_NORTH',
    name: 'IRT Broadway North (1)',
    shapeId: '1..S15R',
    stopIds: irt1NorthStops,
    tailStartM: 280,
    tailEndM: 120,
    yProfileFn: (s, _totalS, sm) => {
      if (s <= sm.get('110')) {
        return rampScalar(s, sm.get('109') + 100, sm.get('110') - 100, 12.5, -2.0);
      }
      if (s <= sm.get('116')) {
        return rampScalar(s, sm.get('115') + 100, sm.get('116') - 100, -2.0, 11.0);
      }
      if (s <= sm.get('117')) {
        return rampScalar(s, sm.get('116') + 100, sm.get('117') - 100, 11.0, -4.0);
      }
      return rampScalar(s, sm.get('117') + 100, sm.get('119') + 60, -4.0, -18.0);
    },
    maxSpeedMph: 45,
    division: 'A',
    lineLabel: 'IRT Broadway–7th Ave',
    routes: ['1'],
    tileTrimColor: '#EE352E',
    columnColor: '#7F1D1D',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_1N_TO_7AV_SB',
    ilkNbId: 'ILK_7AV_TO_1N_NB',
    bundleId: 'IRT_96ST_JCT',
    fromSbId: irt1NorthC.lastSbId,
    toSbId: irt7Av.sbLocId,
    fromNbId: irt7Av.nbLocId,
    toNbId: irt1NorthC.firstNbId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });

  // 1 Train South: WTC Cortlandt (138) -> Rector St (139) -> South Ferry (142)
  const irt1SouthStops = ['138', '139', '142'];
  const irt1SouthC = buildTwoTrackCorridor({
    sbEdgeId: 'IRT1S_SB',
    nbEdgeId: 'IRT1S_NB',
    bundleId: 'IRT_1_SOUTH',
    name: 'IRT Broadway–South Ferry (1)',
    shapeId: '1..S15R',
    stopIds: irt1SouthStops,
    tailStartM: 120,
    tailEndM: 280,
    yProfileFn: () => -18.0,
    maxSpeedMph: 40,
    division: 'A',
    lineLabel: 'IRT Broadway–7th Ave',
    routes: ['1'],
    tileTrimColor: '#EE352E',
    columnColor: '#7F1D1D',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_7AV_TO_1S_SB',
    ilkNbId: 'ILK_1S_TO_7AV_NB',
    bundleId: 'IRT_CHAMBERS_JCT',
    fromSbId: irt7Av.sbLocId,
    toSbId: irt1SouthC.firstSbId,
    fromNbId: irt1SouthC.lastNbId,
    toNbId: irt7Av.nbLocId,
    maxSpeedMph: 32,
    structure: 'cut_and_cover',
  });

  // 2 Train North: White Plains Rd Elevated (201..220 at +23.5m -> +1.8m, staying >=5.5m above Dyre +18..-9.5m and Jerome -4.0m!)
  const irt2NorthStops = ['201', '204', '205', '206', '207', '208', '209', '210', '211', '212', '213', '214', '215', '216', '217', '218', '219', '220', '221', '222'];
  const irt2NorthC = buildTwoTrackCorridor({
    sbEdgeId: 'IRT2N_SB',
    nbEdgeId: 'IRT2N_NB',
    bundleId: 'IRT_2_WPR',
    name: 'IRT White Plains Rd Line (2)',
    shapeId: '2..S15R',
    stopIds: irt2NorthStops,
    tailStartM: 280,
    tailEndM: 140,
    yProfileFn: (s, _totalS, sm) => rampScalar(s, sm.get('219') + 110, sm.get('221') - 110, 23.5, 1.8),
    maxSpeedMph: 45,
    division: 'A',
    lineLabel: 'IRT White Plains Rd',
    routes: ['2'],
    tileTrimColor: '#EE352E',
    columnColor: '#7F1D1D',
  });

  // 3 Train North: Harlem-148 St (301) -> 145 St (302)
  const irt3NorthStops = ['301', '302'];
  const irt3NorthC = buildTwoTrackCorridor({
    sbEdgeId: 'IRT3N_SB',
    nbEdgeId: 'IRT3N_NB',
    bundleId: 'IRT_3_LENOX',
    name: 'IRT Harlem–Lenox Terminal (3)',
    shapeId: '3..S06R',
    stopIds: irt3NorthStops,
    tailStartM: 280,
    tailEndM: 140,
    yProfileFn: () => -18.0,
    maxSpeedMph: 40,
    division: 'A',
    lineLabel: 'IRT Lenox Ave',
    routes: ['3'],
    tileTrimColor: '#EE352E',
    columnColor: '#7F1D1D',
  });

  // Shared 2 & 3 Lenox Ave Subway: 135 St (224) -> 125 St (225) -> 116 St (226) -> Central Park North-110 St (227)
  const irt23LenoxStops = ['224', '225', '226', '227'];
  const irt23LenoxC = buildTwoTrackCorridor({
    sbEdgeId: 'IRT23_LENOX_SB',
    nbEdgeId: 'IRT23_LENOX_NB',
    bundleId: 'IRT_23_LENOX',
    name: 'IRT Lenox Ave Line (2/3)',
    shapeId: '3..S06R',
    stopIds: irt23LenoxStops,
    tailStartM: 140,
    tailEndM: 140,
    yProfileFn: () => -18.0,
    maxSpeedMph: 45,
    division: 'A',
    lineLabel: 'IRT Lenox Ave',
    routes: ['2', '3'],
    tileTrimColor: '#EE352E',
    columnColor: '#7F1D1D',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_2N_TO_LENOX_SB',
    ilkNbId: 'ILK_LENOX_TO_2N_NB',
    bundleId: 'IRT_HARLEM_23_JCT',
    fromSbId: irt2NorthC.lastSbId,
    toSbId: irt23LenoxC.firstSbId,
    fromNbId: irt23LenoxC.lastNbId,
    toNbId: irt2NorthC.firstNbId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_3N_TO_LENOX_SB',
    ilkNbId: 'ILK_LENOX_TO_3N_NB',
    bundleId: 'IRT_HARLEM_23_JCT',
    fromSbId: irt3NorthC.lastSbId,
    toSbId: irt23LenoxC.firstSbId,
    fromNbId: irt23LenoxC.lastNbId,
    toNbId: irt3NorthC.firstNbId,
    maxSpeedMph: 32,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_LENOX_TO_7AV_SB',
    ilkNbId: 'ILK_7AV_TO_LENOX_NB',
    bundleId: 'IRT_96ST_JCT',
    fromSbId: irt23LenoxC.lastSbId,
    toSbId: irt7Av.sbExpId,
    fromNbId: irt7Av.nbExpId,
    toNbId: irt23LenoxC.firstNbId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });

  // Shared 2 & 3 Brooklyn Trunk: Park Pl (228) .. Clark St (231) .. Borough Hall (232) .. Franklin Av (239) at -18.0m
  const irt23BkStops = ['228', '229', '230', '231', '232', '233', '234', '235', '236', '237', '238', '239'];
  const irt23BkC = buildTwoTrackCorridor({
    sbEdgeId: 'IRT23_BK_SB',
    nbEdgeId: 'IRT23_BK_NB',
    bundleId: 'IRT_23_BK',
    name: 'IRT Clark St & Eastern Pkwy (2/3)',
    shapeId: '2..S15R',
    stopIds: irt23BkStops,
    tailStartM: 140,
    tailEndM: 140,
    yProfileFn: () => -18.0,
    maxSpeedMph: 45,
    division: 'A',
    lineLabel: 'IRT 7th Ave / Eastern Pkwy',
    routes: ['2', '3'],
    tileTrimColor: '#EE352E',
    columnColor: '#7F1D1D',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_7AV_TO_23BK_SB',
    ilkNbId: 'ILK_23BK_TO_7AV_NB',
    bundleId: 'IRT_CHAMBERS_JCT',
    fromSbId: irt7Av.sbExpId,
    toSbId: irt23BkC.firstSbId,
    fromNbId: irt23BkC.lastNbId,
    toNbId: irt7Av.nbExpId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });

  // 2 Train South: Nostrand Ave Line (241..247 at -18.0m, 6.5m below 5's -11.5m)
  const irt2NostStops = ['241', '242', '243', '244', '245', '246', '247'];
  const irt2NostC = buildTwoTrackCorridor({
    sbEdgeId: 'IRT2_NOST_SB',
    nbEdgeId: 'IRT2_NOST_NB',
    bundleId: 'IRT_2_NOSTRAND',
    name: 'IRT Nostrand Ave Line (2)',
    shapeId: '2..S15R',
    stopIds: irt2NostStops,
    tailStartM: 140,
    tailEndM: 280,
    yProfileFn: () => -18.0,
    maxSpeedMph: 44,
    division: 'A',
    lineLabel: 'IRT Nostrand Ave',
    routes: ['2'],
    tileTrimColor: '#EE352E',
    columnColor: '#7F1D1D',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_23BK_TO_2NOST_SB',
    ilkNbId: 'ILK_2NOST_TO_23BK_NB',
    bundleId: 'IRT_ROGERS_JCT',
    fromSbId: irt23BkC.lastSbId,
    toSbId: irt2NostC.firstSbId,
    fromNbId: irt2NostC.lastNbId,
    toNbId: irt23BkC.firstNbId,
    maxSpeedMph: 32,
    structure: 'cut_and_cover',
  });

  // 3 Train South: Eastern Pkwy Local (248..250 ramping -18.0 -> -12.0, 6.5m below EPKY -5.5m) -> Hermite Portal up to shared New Lots Elevated (251..257)!
  const irt3EpkyStops = ['248', '249', '250'];
  const irt3EpkyC = buildTwoTrackCorridor({
    sbEdgeId: 'IRT3_EPKY_SB',
    nbEdgeId: 'IRT3_EPKY_NB',
    bundleId: 'IRT_3_EPKY',
    name: 'IRT Eastern Pkwy Local (3)',
    shapeId: '3..S06R',
    stopIds: irt3EpkyStops,
    tailStartM: 140,
    tailEndM: 140,
    yProfileFn: (s, _totalS, sm) => rampScalar(s, sm.get('248') + 100, sm.get('250') - 100, -18.0, -12.0),
    maxSpeedMph: 42,
    division: 'A',
    lineLabel: 'IRT Eastern Pkwy',
    routes: ['3'],
    tileTrimColor: '#EE352E',
    columnColor: '#7F1D1D',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_23BK_TO_3EPKY_SB',
    ilkNbId: 'ILK_3EPKY_TO_23BK_NB',
    bundleId: 'IRT_ROGERS_JCT',
    fromSbId: irt23BkC.lastSbId,
    toSbId: irt3EpkyC.firstSbId,
    fromNbId: irt3EpkyC.lastNbId,
    toNbId: irt23BkC.firstNbId,
    maxSpeedMph: 32,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_3EPKY_TO_NEWLOTS_SB',
    ilkNbId: 'ILK_NEWLOTS_TO_3EPKY_NB',
    bundleId: 'IRT_NEWLOTS_PORTAL',
    fromSbId: irt3EpkyC.lastSbId,
    toSbId: newLotsC.firstSbId,
    fromNbId: newLotsC.lastNbId,
    toNbId: irt3EpkyC.firstNbId,
    maxSpeedMph: 32,
    structure: 'portal',
  });

  // Snap BW_CANAL_UP_SB_LOC start & BW_CANAL_UP_NB_LOC end seamlessly to BW_SB_LOC / BW_NB_LOC for W Train
  {
    const bwSbLoc = edgeById.get('BW_SB_LOC');
    const canUpSb = edgeById.get('BW_CANAL_UP_SB_LOC');
    if (bwSbLoc && canUpSb) {
      const pEnd = bwSbLoc.points[bwSbLoc.points.length - 1];
      canUpSb.points[0] = { ...canUpSb.points[0], x: pEnd.x, y: pEnd.y, z: pEnd.z };
      canUpSb.points = recomputeS(canUpSb.points);
      canUpSb.length = Number(canUpSb.points[canUpSb.points.length - 1].s.toFixed(3));
    }
    const bwNbLoc = edgeById.get('BW_NB_LOC');
    const canUpNb = edgeById.get('BW_CANAL_UP_NB_LOC');
    if (bwNbLoc && canUpNb) {
      const pStart = bwNbLoc.points[0];
      const last = canUpNb.points.length - 1;
      canUpNb.points[last] = { ...canUpNb.points[last], x: pStart.x, y: pStart.y, z: pStart.z };
      canUpNb.points = recomputeS(canUpNb.points);
      canUpNb.length = Number(canUpNb.points[canUpNb.points.length - 1].s.toFixed(3));
    }
  }

  // W Train Lower Manhattan Extension: City Hall (R24) -> Whitehall St-South Ferry (R27) off BW_CANAL_UP_LOC
  const bmtwLowerStops = ['R24', 'R25', 'R26', 'R27'];
  const bmtwLowerC = buildTwoTrackCorridor({
    sbEdgeId: 'BMTW_LOW_SB',
    nbEdgeId: 'BMTW_LOW_NB',
    bundleId: 'BMT_BWAY_LOWER',
    name: 'BMT Lower Broadway (W)',
    shapeId: 'N..S72R',
    stopIds: bmtwLowerStops,
    tailStartM: 120,
    tailEndM: 280,
    yProfileFn: () => 5.5,
    maxSpeedMph: 38,
    division: 'B',
    lineLabel: 'BMT Broadway Local',
    routes: ['R', 'W'],
    tileTrimColor: '#FCCC0A',
    columnColor: '#3B546B',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_CANAL_TO_WLOW_SB',
    ilkNbId: 'ILK_WLOW_TO_CANAL_NB',
    bundleId: 'BMT_CANAL_SOUTH_JCT',
    fromSbId: 'BW_CANAL_UP_SB_LOC',
    toSbId: bmtwLowerC.firstSbId,
    fromNbId: bmtwLowerC.lastNbId,
    toNbId: 'BW_CANAL_UP_NB_LOC',
    maxSpeedMph: 30,
    structure: 'cut_and_cover',
  });

  // =========================================================================
  // PART 1C: SHARED 4-TRACK IND 8TH AVE (A/C/E), FULTON ST (A/C), QUEENS BLVD (E/F/M/R),
  //          SHARED 6TH AVE LOCAL (F/M), SHARED CULVER VIADUCT (F/G), SHARED BWAY-BK EL (J/Z/M),
  //          AND SHARED BROADWAY/4TH AVE LOCAL (R)
  // =========================================================================

  // 1) IND 8th Ave 4-Track Trunk: 168 St (A09)..59 St (A24) + 50 St (A25)..Canal St (A34) at y = -24.5m
  const ind8UpStops = ['A09', 'A10', 'A11', 'A12', 'A14', 'A15', 'A16', 'A17', 'A18', 'A19', 'A20', 'A21', 'A22', 'A24'];
  const ind8UpExpStops = ['A09', 'A12', 'A15', 'A24'];
  const ind8Up = buildFourTrackTrunk({
    prefix: 'IND8AV_UP',
    bundleId: 'IND_8AV_TRUNK',
    name: 'IND 8th Ave 4-Track Upper (A/C)',
    shapeId: 'A..S05R',
    stopIds: ind8UpStops,
    expressStopIds: ind8UpExpStops,
    yVal: -24.5,
    tailStartM: 140,
    tailEndM: 140,
    maxSpeedMph: 50,
    division: 'B',
    lineLabel: 'IND 8th Ave Line',
    localRoutes: ['C'],
    expressRoutes: ['A'],
    tileTrimColor: '#2850AD',
    columnColor: '#1E3A8A',
  });
  const ind8MidStops = ['A25', 'A27', 'A28', 'A30', 'A31', 'A32', 'A33', 'A34'];
  const ind8MidExpStops = ['A27', 'A28', 'A31', 'A32', 'A34'];
  const ind8Mid = buildFourTrackTrunk({
    prefix: 'IND8AV_MID',
    bundleId: 'IND_8AV_TRUNK',
    name: 'IND 8th Ave 4-Track Midtown (A/C/E)',
    shapeId: 'A..S05R',
    stopIds: ind8MidStops,
    expressStopIds: ind8MidExpStops,
    yVal: -24.5,
    tailStartM: 140,
    tailEndM: 140,
    maxSpeedMph: 48,
    division: 'B',
    lineLabel: 'IND 8th Ave Line',
    localRoutes: ['C', 'E'],
    expressRoutes: ['A'],
    tileTrimColor: '#2850AD',
    columnColor: '#1E3A8A',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_8UP_TO_8MID_EXP_SB',
    ilkNbId: 'ILK_8MID_TO_8UP_EXP_NB',
    bundleId: 'IND_59ST_JCT',
    fromSbId: ind8Up.sbExpId,
    toSbId: ind8Mid.sbExpId,
    fromNbId: ind8Mid.nbExpId,
    toNbId: ind8Up.nbExpId,
    maxSpeedMph: 42,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_8UP_TO_8MID_LOC_SB',
    ilkNbId: 'ILK_8MID_TO_8UP_LOC_NB',
    bundleId: 'IND_59ST_JCT',
    fromSbId: ind8Up.sbLocId,
    toSbId: ind8Mid.sbLocId,
    fromNbId: ind8Mid.nbLocId,
    toNbId: ind8Up.nbLocId,
    maxSpeedMph: 42,
    structure: 'cut_and_cover',
  });

  // A Train North: Inwood-207 St (A02)..175 St (A07) -> IND8AV_UP_EXP
  const indANorthStops = ['A02', 'A03', 'A05', 'A06', 'A07'];
  const indANorthC = buildTwoTrackCorridor({
    sbEdgeId: 'INDA_N_SB',
    nbEdgeId: 'INDA_N_NB',
    bundleId: 'IND_8AV_WASH_HTS',
    name: 'IND Washington Heights (A)',
    shapeId: 'A..S58R',
    stopIds: indANorthStops,
    tailStartM: 280,
    tailEndM: 140,
    yProfileFn: () => -24.5,
    maxSpeedMph: 48,
    division: 'B',
    lineLabel: 'IND 8th Ave Express',
    routes: ['A'],
    tileTrimColor: '#2850AD',
    columnColor: '#1E3A8A',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_AN_TO_8UP_SB',
    ilkNbId: 'ILK_8UP_TO_AN_NB',
    bundleId: 'IND_168ST_JCT',
    fromSbId: indANorthC.lastSbId,
    toSbId: ind8Up.sbExpId,
    fromNbId: ind8Up.nbExpId,
    toNbId: indANorthC.firstNbId,
    maxSpeedMph: 38,
    structure: 'cut_and_cover',
  });

  // E Train South Terminal: World Trade Center (E01) off IND8AV_MID_LOC
  // Stays level at y = -24.5m (same depth as Canal St & Chambers St — zero diving through tunnel floors!)
  // shifted 28m west alongside the west side of Church St so WTC & Chambers St sit cleanly side-by-side without overlapping walls!
  const indEWtcStops = ['E01'];
  const indEWtcC = buildTwoTrackCorridor({
    sbEdgeId: 'INDE_WTC_SB',
    nbEdgeId: 'INDE_WTC_NB',
    bundleId: 'IND_WTC_TERM',
    name: 'IND World Trade Center (E)',
    shapeId: 'E..S04R',
    stopIds: indEWtcStops,
    tailStartM: 120,
    tailEndM: 280,
    shiftXZ: { x: -28, z: 0 },
    yProfileFn: () => -24.5,
    maxSpeedMph: 35,
    division: 'B',
    lineLabel: 'IND 8th Ave Local',
    routes: ['E'],
    tileTrimColor: '#2850AD',
    columnColor: '#1E3A8A',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_8MID_TO_WTC_SB',
    ilkNbId: 'ILK_WTC_TO_8MID_NB',
    bundleId: 'IND_CANAL_JCT',
    fromSbId: ind8Mid.sbLocId,
    toSbId: indEWtcC.firstSbId,
    fromNbId: indEWtcC.lastNbId,
    toNbId: ind8Mid.nbLocId,
    maxSpeedMph: 30,
    structure: 'cut_and_cover',
  });

  // Shared A/C Lower Manhattan & Cranberry Tunnel: Chambers (A36) -> Fulton (A38) -> High (A40) -> Jay St (A41)
  const indACLowerStops = ['A36', 'A38', 'A40', 'A41'];
  const indACLowerC = buildTwoTrackCorridor({
    sbEdgeId: 'INDAC_LOW_SB',
    nbEdgeId: 'INDAC_LOW_NB',
    bundleId: 'IND_CRANBERRY',
    name: 'IND Lower 8th Ave / Cranberry (A/C)',
    shapeId: 'A..S58R',
    stopIds: indACLowerStops,
    tailStartM: 140,
    tailEndM: 140,
    yProfileFn: () => -24.5,
    maxSpeedMph: 45,
    division: 'B',
    lineLabel: 'IND 8th Ave / Fulton St',
    routes: ['A', 'C'],
    tileTrimColor: '#2850AD',
    columnColor: '#1E3A8A',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_8MID_EXP_TO_ACLOW_SB',
    ilkNbId: 'ILK_ACLOW_TO_8MID_EXP_NB',
    bundleId: 'IND_CANAL_JCT',
    fromSbId: ind8Mid.sbExpId,
    toSbId: indACLowerC.firstSbId,
    fromNbId: indACLowerC.lastNbId,
    toNbId: ind8Mid.nbExpId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_8MID_LOC_TO_ACLOW_SB',
    ilkNbId: 'ILK_ACLOW_TO_8MID_LOC_NB',
    bundleId: 'IND_CANAL_JCT',
    fromSbId: ind8Mid.sbLocId,
    toSbId: indACLowerC.firstSbId,
    fromNbId: indACLowerC.lastNbId,
    toNbId: ind8Mid.nbLocId,
    maxSpeedMph: 32,
    structure: 'cut_and_cover',
  });

  // 2) IND Fulton St 4-Track Trunk: Hoyt-Schermerhorn (A42)..Euclid Av (A55), ramping -24.5 -> -2.0m!
  const indFultonStops = ['A42', 'A43', 'A44', 'A45', 'A46', 'A47', 'A48', 'A49', 'A50', 'A51', 'A52', 'A53', 'A54', 'A55'];
  const indFultonExpStops = ['A42', 'A46', 'A48', 'A51', 'A55'];
  const indFulton = buildFourTrackTrunk({
    prefix: 'INDFUL',
    bundleId: 'IND_FULTON_TRUNK',
    name: 'IND Fulton St 4-Track Trunk (A/C)',
    shapeId: 'A..S05R',
    stopIds: indFultonStops,
    expressStopIds: indFultonExpStops,
    yProfileFn: (s, _totalS, sm) => rampScalar(s, sm.get('A48') + 110, sm.get('A55') - 110, -24.5, -2.0),
    tailStartM: 140,
    tailEndM: 140,
    maxSpeedMph: 48,
    division: 'B',
    lineLabel: 'IND Fulton St Line',
    localRoutes: ['C'],
    expressRoutes: ['A'],
    tileTrimColor: '#2850AD',
    columnColor: '#1E3A8A',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_ACLOW_TO_FUL_EXP_SB',
    ilkNbId: 'ILK_FUL_EXP_TO_ACLOW_NB',
    bundleId: 'IND_HOYT_JCT',
    fromSbId: indACLowerC.lastSbId,
    toSbId: indFulton.sbExpId,
    fromNbId: indFulton.nbExpId,
    toNbId: indACLowerC.firstNbId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_ACLOW_TO_FUL_LOC_SB',
    ilkNbId: 'ILK_FUL_LOC_TO_ACLOW_NB',
    bundleId: 'IND_HOYT_JCT',
    fromSbId: indACLowerC.lastSbId,
    toSbId: indFulton.sbLocId,
    fromNbId: indFulton.nbLocId,
    toNbId: indACLowerC.firstNbId,
    maxSpeedMph: 32,
    structure: 'cut_and_cover',
  });

  // Shared A/C Grant Av (Subway) -> Liberty Ave Elevated (80 St A59..Rockaway Blvd A61)
  const indLibertyStops = ['A57', 'A59', 'A60', 'A61'];
  const indLibertyC = buildTwoTrackCorridor({
    sbEdgeId: 'IND_LIB_SB',
    nbEdgeId: 'IND_LIB_NB',
    bundleId: 'IND_LIBERTY_EL',
    name: 'IND Liberty Ave Elevated (A/C)',
    shapeId: 'A..S58R',
    stopIds: indLibertyStops,
    tailStartM: 120,
    tailEndM: 140,
    yProfileFn: (s, _totalS, sm) => rampScalar(s, sm.get('A57') + 95, sm.get('A59') - 95, 2.5, 12.5),
    maxSpeedMph: 45,
    division: 'B',
    lineLabel: 'IND Liberty Ave Elevated',
    routes: ['A', 'C'],
    tileTrimColor: '#2850AD',
    columnColor: '#1E3A8A',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_FULEXP_TO_LIB_SB',
    ilkNbId: 'ILK_LIB_TO_FULEXP_NB',
    bundleId: 'IND_EUCLID_JCT',
    fromSbId: indFulton.sbExpId,
    toSbId: indLibertyC.firstSbId,
    fromNbId: indLibertyC.lastNbId,
    toNbId: indFulton.nbExpId,
    maxSpeedMph: 32,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_FULLOC_TO_LIB_SB',
    ilkNbId: 'ILK_LIB_TO_FULLOC_NB',
    bundleId: 'IND_EUCLID_JCT',
    fromSbId: indFulton.sbLocId,
    toSbId: indLibertyC.firstSbId,
    fromNbId: indLibertyC.lastNbId,
    toNbId: indFulton.nbLocId,
    maxSpeedMph: 32,
    structure: 'cut_and_cover',
  });

  // A Train Rockaway Branch: Aqueduct..Broad Channel (at_grade +2.5m) -> Beach 67..Far Rockaway (elevated viaduct +12.5m)
  const indARockStops = ['H01', 'H02', 'H03', 'H04', 'H06', 'H07', 'H08', 'H09', 'H10', 'H11'];
  const indARockC = buildTwoTrackCorridor({
    sbEdgeId: 'INDA_ROCK_SB',
    nbEdgeId: 'INDA_ROCK_NB',
    bundleId: 'IND_ROCKAWAY_A',
    name: 'IND Rockaway Line (A)',
    shapeId: 'A..S58R',
    stopIds: indARockStops,
    tailStartM: 140,
    tailEndM: 280,
    yProfileFn: (s, _totalS, sm) => rampScalar(s, sm.get('H04') + 120, sm.get('H06') - 120, 2.5, 12.5),
    maxSpeedMph: 50,
    division: 'B',
    lineLabel: 'IND Rockaway Line',
    routes: ['A'],
    tileTrimColor: '#2850AD',
    columnColor: '#1E3A8A',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_LIB_TO_ROCK_SB',
    ilkNbId: 'ILK_ROCK_TO_LIB_NB',
    bundleId: 'IND_ROCKAWAY_JCT',
    fromSbId: indLibertyC.lastSbId,
    toSbId: indARockC.firstSbId,
    fromNbId: indARockC.lastNbId,
    toNbId: indLibertyC.firstNbId,
    maxSpeedMph: 35,
    structure: 'elevated',
  });

  // C Train Lefferts Blvd Branch: 104 St (A63) -> 111 St (A64) -> Ozone Park-Lefferts Blvd (A65) (elevated)
  const indCLeffStops = ['A63', 'A64', 'A65'];
  const indCLeffC = buildTwoTrackCorridor({
    sbEdgeId: 'INDC_LEFF_SB',
    nbEdgeId: 'INDC_LEFF_NB',
    bundleId: 'IND_LEFFERTS_C',
    name: 'IND Liberty Ave–Lefferts Blvd (C)',
    shapeId: 'A..S05R',
    stopIds: indCLeffStops,
    tailStartM: 140,
    tailEndM: 280,
    yProfileFn: () => 12.5,
    maxSpeedMph: 42,
    division: 'B',
    lineLabel: 'IND Liberty Ave Elevated',
    routes: ['C'],
    tileTrimColor: '#2850AD',
    columnColor: '#1E3A8A',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_LIB_TO_LEFF_SB',
    ilkNbId: 'ILK_LEFF_TO_LIB_NB',
    bundleId: 'IND_ROCKAWAY_JCT',
    fromSbId: indLibertyC.lastSbId,
    toSbId: indCLeffC.firstSbId,
    fromNbId: indCLeffC.lastNbId,
    toNbId: indLibertyC.firstNbId,
    maxSpeedMph: 32,
    structure: 'elevated',
  });

  // 3) IND Queens Blvd 4-Track Trunk: Forest Hills-71 Av (G08)..36 St (G20) at y = -24.5m (E/F Express, M/R Local)
  const indQblStops = ['G08', 'G09', 'G10', 'G11', 'G12', 'G13', 'G14', 'G15', 'G16', 'G18', 'G19', 'G20'];
  const indQblExpStops = ['G08', 'G14'];
  const indQbl = buildFourTrackTrunk({
    prefix: 'INDQBL',
    bundleId: 'IND_QBL_TRUNK',
    name: 'IND Queens Blvd 4-Track Trunk (E/F/M/R)',
    shapeId: 'R..S71R',
    stopIds: indQblStops,
    expressStopIds: indQblExpStops,
    yVal: -24.5,
    tailStartM: 140,
    tailEndM: 140,
    maxSpeedMph: 50,
    division: 'B',
    lineLabel: 'IND Queens Blvd Line',
    localRoutes: ['M', 'R'],
    expressRoutes: ['E', 'F'],
    tileTrimColor: '#2850AD',
    columnColor: '#1E3A8A',
  });

  // Shared E/F East of Forest Hills: Briarwood (F05) -> Kew Gardens (F06) -> 75 Av (F07)
  const indQblEastStops = ['F05', 'F06', 'F07'];
  const indQblEastC = buildTwoTrackCorridor({
    sbEdgeId: 'INDQBL_E_SB',
    nbEdgeId: 'INDQBL_E_NB',
    bundleId: 'IND_QBL_EAST',
    name: 'IND Queens Blvd East (E/F)',
    shapeId: 'E..S04R',
    stopIds: indQblEastStops,
    tailStartM: 140,
    tailEndM: 140,
    yProfileFn: () => -24.5,
    maxSpeedMph: 48,
    division: 'B',
    lineLabel: 'IND Queens Blvd Line',
    routes: ['E', 'F'],
    tileTrimColor: '#2850AD',
    columnColor: '#1E3A8A',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_QBLE_TO_QBL_SB',
    ilkNbId: 'ILK_QBL_TO_QBLE_NB',
    bundleId: 'IND_71AV_JCT',
    fromSbId: indQblEastC.lastSbId,
    toSbId: indQbl.sbExpId,
    fromNbId: indQbl.nbExpId,
    toNbId: indQblEastC.firstNbId,
    maxSpeedMph: 38,
    structure: 'cut_and_cover',
  });

  // E Train Archer Ave Branch: Jamaica Center (G05) -> Sutphin-JFK (G06) -> Jamaica-Van Wyck (G07)
  const indEArcherStops = ['G05', 'G06', 'G07'];
  const indEArcherC = buildTwoTrackCorridor({
    sbEdgeId: 'INDE_ARCH_SB',
    nbEdgeId: 'INDE_ARCH_NB',
    bundleId: 'IND_ARCHER_E',
    name: 'IND Archer Ave Line (E)',
    shapeId: 'E..S04R',
    stopIds: indEArcherStops,
    tailStartM: 280,
    tailEndM: 140,
    yProfileFn: () => -24.5,
    maxSpeedMph: 45,
    division: 'B',
    lineLabel: 'IND Archer Ave Line',
    routes: ['E'],
    tileTrimColor: '#2850AD',
    columnColor: '#1E3A8A',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_ARCH_TO_QBLE_SB',
    ilkNbId: 'ILK_QBLE_TO_ARCH_NB',
    bundleId: 'IND_BRIARWOOD_JCT',
    fromSbId: indEArcherC.lastSbId,
    toSbId: indQblEastC.firstSbId,
    fromNbId: indQblEastC.lastNbId,
    toNbId: indEArcherC.firstNbId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });

  // F Train Hillside Ave Branch: Jamaica-179 St (F01)..Sutphin Blvd (F04)
  const indFHillStops = ['F01', 'F02', 'F03', 'F04'];
  const indFHillC = buildTwoTrackCorridor({
    sbEdgeId: 'INDF_HILL_SB',
    nbEdgeId: 'INDF_HILL_NB',
    bundleId: 'IND_HILLSIDE_F',
    name: 'IND Hillside Ave Line (F)',
    shapeId: 'F..S20R',
    stopIds: indFHillStops,
    tailStartM: 280,
    tailEndM: 140,
    yProfileFn: () => -24.5,
    maxSpeedMph: 45,
    division: 'B',
    lineLabel: 'IND Queens Blvd / Hillside',
    routes: ['F'],
    tileTrimColor: '#FF6319',
    columnColor: '#7A3E18',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_HILL_TO_QBLE_SB',
    ilkNbId: 'ILK_QBLE_TO_HILL_NB',
    bundleId: 'IND_BRIARWOOD_JCT',
    fromSbId: indFHillC.lastSbId,
    toSbId: indQblEastC.firstSbId,
    fromNbId: indQblEastC.lastNbId,
    toNbId: indFHillC.firstNbId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });

  // Shared E/R Queens Plaza (G21)
  const indQPlazaStops = ['G21'];
  const indQPlazaC = buildTwoTrackCorridor({
    sbEdgeId: 'IND_QPLAZA_SB',
    nbEdgeId: 'IND_QPLAZA_NB',
    bundleId: 'IND_QPLAZA',
    name: 'IND Queens Plaza (E/R)',
    shapeId: 'E..S04R',
    stopIds: indQPlazaStops,
    tailStartM: 120,
    tailEndM: 120,
    yProfileFn: () => -24.5,
    maxSpeedMph: 40,
    division: 'B',
    lineLabel: 'IND Queens Blvd Line',
    routes: ['E', 'R'],
    tileTrimColor: '#2850AD',
    columnColor: '#1E3A8A',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_QBLEXP_TO_QPLZ_SB',
    ilkNbId: 'ILK_QPLZ_TO_QBLEXP_NB',
    bundleId: 'IND_36ST_Q_JCT',
    fromSbId: indQbl.sbExpId,
    toSbId: indQPlazaC.firstSbId,
    fromNbId: indQPlazaC.lastNbId,
    toNbId: indQbl.nbExpId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_QBLLOC_TO_QPLZ_SB',
    ilkNbId: 'ILK_QPLZ_TO_QBLLOC_NB',
    bundleId: 'IND_36ST_Q_JCT',
    fromSbId: indQbl.sbLocId,
    toSbId: indQPlazaC.firstSbId,
    fromNbId: indQPlazaC.lastNbId,
    toNbId: indQbl.nbLocId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });

  // E Train 53rd St Tunnel: Court Sq-23 St (F09) -> Lex/53 (F11) -> 5 Av/53 (F12) -> 7 Av (D14) -> IND8AV_MID_LOC
  const indE53Stops = ['F09', 'F11', 'F12', 'D14'];
  const indE53C = buildTwoTrackCorridor({
    sbEdgeId: 'INDE_53ST_SB',
    nbEdgeId: 'INDE_53ST_NB',
    bundleId: 'IND_53ST_E',
    name: 'IND 53rd St Line (E)',
    shapeId: 'E..S04R',
    stopIds: indE53Stops,
    tailStartM: 120,
    tailEndM: 120,
    yProfileFn: () => -24.5,
    maxSpeedMph: 45,
    division: 'B',
    lineLabel: 'IND 53rd St Line',
    routes: ['E'],
    tileTrimColor: '#2850AD',
    columnColor: '#1E3A8A',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_QPLZ_TO_53ST_SB',
    ilkNbId: 'ILK_53ST_TO_QPLZ_NB',
    bundleId: 'IND_QPLZ_W_JCT',
    fromSbId: indQPlazaC.lastSbId,
    toSbId: indE53C.firstSbId,
    fromNbId: indE53C.lastNbId,
    toNbId: indQPlazaC.firstNbId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_53ST_TO_8MID_SB',
    ilkNbId: 'ILK_8MID_TO_53ST_NB',
    bundleId: 'IND_50ST_JCT',
    fromSbId: indE53C.lastSbId,
    toSbId: ind8Mid.sbLocId,
    fromNbId: ind8Mid.nbLocId,
    toNbId: indE53C.firstNbId,
    maxSpeedMph: 32,
    structure: 'cut_and_cover',
  });

  // R Train Connection: Queens Plaza (G21) -> shared ASTORIA_SUB (R11..R16) -> BW_LOC -> BW_CANAL_UP -> BMTW_LOW (R24..R27) -> Montague (R28, R29) -> DK_OUT -> FA_LOC -> BMT4AV_LOC!
  const astoriaSubSbId = astoriaNC.sbEdgeIds[astoriaNC.sbEdgeIds.length - 1];
  const astoriaSubNbId = astoriaNC.nbEdgeIds[0];
  connectPairWithHermite({
    ilkSbId: 'ILK_QPLZ_TO_60ST_SB',
    ilkNbId: 'ILK_60ST_TO_QPLZ_NB',
    bundleId: 'BMT_60ST_CONN',
    fromSbId: indQPlazaC.lastSbId,
    toSbId: astoriaSubSbId,
    fromNbId: astoriaSubNbId,
    toNbId: indQPlazaC.firstNbId,
    maxSpeedMph: 32,
    structure: 'cut_and_cover',
    scaleFactor: 0.28,
  });

  const bmtrMontStops = ['R28', 'R29'];
  const bmtrMontC = buildTwoTrackCorridor({
    sbEdgeId: 'BMTR_MONT_SB',
    nbEdgeId: 'BMTR_MONT_NB',
    bundleId: 'BMT_MONTAGUE_R',
    name: 'BMT Montague Tunnel (R)',
    shapeId: 'R..S71R',
    stopIds: bmtrMontStops,
    tailStartM: 120,
    tailEndM: 120,
    yProfileFn: (s, _totalS, sm) => rampScalar(s, sm.get('R28') + 95, sm.get('R29') - 95, -7.5, 2.0),
    maxSpeedMph: 40,
    division: 'B',
    lineLabel: 'BMT Broadway / Montague',
    routes: ['R'],
    tileTrimColor: '#FCCC0A',
    columnColor: '#3B546B',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_WLOW_TO_MONT_SB',
    ilkNbId: 'ILK_MONT_TO_WLOW_NB',
    bundleId: 'BMT_WHITEHALL_JCT',
    fromSbId: bmtwLowerC.lastSbId,
    toSbId: bmtrMontC.firstSbId,
    fromNbId: bmtrMontC.lastNbId,
    toNbId: bmtwLowerC.firstNbId,
    maxSpeedMph: 32,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_MONT_TO_DKOUT_SB',
    ilkNbId: 'ILK_DKOUT_TO_MONT_NB',
    bundleId: 'BMT_DEKALB_W_JCT',
    fromSbId: bmtrMontC.lastSbId,
    toSbId: 'DK_SB_OUT',
    fromNbId: 'DK_NB_OUT',
    toNbId: bmtrMontC.firstNbId,
    maxSpeedMph: 30,
    structure: 'cut_and_cover',
  });

  // 4) Shared F/M 63rd St & Midtown 6th Ave (B04..B10 -> D15..D16 -> IND6_SB_LOC / IND6_NB_LOC alongside B/D Express!)
  const ind63StStops = ['B04', 'B06', 'B08', 'B10', 'D15', 'D16'];
  const ind63StC = buildTwoTrackCorridor({
    sbEdgeId: 'IND_63ST_SB',
    nbEdgeId: 'IND_63ST_NB',
    bundleId: 'IND_63ST_FM',
    name: 'IND 63rd St & Midtown 6th Ave (F/M)',
    shapeId: 'F..S20R',
    stopIds: ind63StStops,
    tailStartM: 120,
    tailEndM: 120,
    yProfileFn: (s, _totalS, sm) => {
      if (s <= sm.get('B08')) {
        return rampScalar(s, sm.get('B04') + 110, sm.get('B08') - 110, -24.5, -16.0);
      }
      return rampScalar(s, sm.get('B08') + 110, sm.get('D15') - 110, -16.0, -4.0);
    },
    maxSpeedMph: 45,
    division: 'B',
    lineLabel: 'IND 63rd St / 6th Ave',
    routes: ['F', 'M'],
    tileTrimColor: '#FF6319',
    columnColor: '#7A3E18',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_QBLEXP_TO_63ST_SB',
    ilkNbId: 'ILK_63ST_TO_QBLEXP_NB',
    bundleId: 'IND_36ST_Q_JCT',
    fromSbId: indQbl.sbExpId,
    toSbId: ind63StC.firstSbId,
    fromNbId: ind63StC.lastNbId,
    toNbId: indQbl.nbExpId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_QBLLOC_TO_63ST_SB',
    ilkNbId: 'ILK_63ST_TO_QBLLOC_NB',
    bundleId: 'IND_36ST_Q_JCT',
    fromSbId: indQbl.sbLocId,
    toSbId: ind63StC.firstSbId,
    fromNbId: ind63StC.lastNbId,
    toNbId: indQbl.nbLocId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_63ST_TO_IND6LOC_SB',
    ilkNbId: 'ILK_IND6LOC_TO_63ST_NB',
    bundleId: 'IND_MIDTOWN_JCT',
    fromSbId: ind63StC.lastSbId,
    toSbId: 'IND6_SB_LOC',
    fromNbId: 'IND6_NB_LOC',
    toNbId: ind63StC.firstNbId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });

  // 5) Shared F/G IND Culver Line (Bergen F20 -> Carroll F21 -> Smith-9 Sts F22 & 4 Av-9 St F23 Viaduct -> 7 Av F24..Church Av F27)
  const indCulverFGStops = ['F20', 'F21', 'F22', 'F23', 'F24', 'F25', 'F26', 'F27'];
  const indCulverFGC = buildTwoTrackCorridor({
    sbEdgeId: 'IND_CULV_FG_SB',
    nbEdgeId: 'IND_CULV_FG_NB',
    bundleId: 'IND_CULVER_FG',
    name: 'IND Culver Line & Smith–9 Sts Viaduct (F/G)',
    shapeId: 'G..S14R',
    stopIds: indCulverFGStops,
    tailStartM: 120,
    tailEndM: 220,
    yProfileFn: (s, _totalS, sm) => {
      if (s <= sm.get('F23')) {
        return rampScalar(s, sm.get('F21') + 100, sm.get('F22') - 100, -5.0, 13.5);
      }
      return rampScalar(s, sm.get('F23') + 100, sm.get('F24') - 100, 13.5, -5.0);
    },
    maxSpeedMph: 44,
    division: 'B',
    lineLabel: 'IND Culver Line',
    routes: ['F', 'G'],
    tileTrimColor: '#FF6319',
    columnColor: '#7A3E18',
  });

  // F Train Houston / Rutgers Tube (2 Av F14..East Bway F16 at -16.5m [5.5m below Essex -11m] -> York/Jay A41 at -11.5m [6.5m above IRT23 -18m])
  const indFLowerStops = ['F14', 'F15', 'F16', 'F18', 'A41'];
  const indFLowerC = buildTwoTrackCorridor({
    sbEdgeId: 'INDF_LOW_SB',
    nbEdgeId: 'INDF_LOW_NB',
    bundleId: 'IND_RUTGERS_F',
    name: 'IND Houston St & Rutgers Tube (F)',
    shapeId: 'F..S20R',
    stopIds: indFLowerStops,
    tailStartM: 120,
    tailEndM: 120,
    yProfileFn: (s, _totalS, sm) => {
      if (s <= sm.get('F15')) {
        return rampScalar(s, sm.get('F14') + 95, sm.get('F15') - 95, -9.5, -16.5);
      }
      return rampScalar(s, sm.get('F16') + 110, sm.get('F18') - 110, -16.5, -11.5);
    },
    maxSpeedMph: 44,
    division: 'B',
    lineLabel: 'IND 6th Ave / Culver',
    routes: ['F'],
    tileTrimColor: '#FF6319',
    columnColor: '#7A3E18',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_IND6LOC_TO_FLOW_SB',
    ilkNbId: 'ILK_FLOW_TO_IND6LOC_NB',
    bundleId: 'IND_HOUSTON_JCT',
    fromSbId: 'IND6_SB_LOC',
    toSbId: indFLowerC.firstSbId,
    fromNbId: indFLowerC.lastNbId,
    toNbId: 'IND6_NB_LOC',
    maxSpeedMph: 32,
    structure: 'cut_and_cover',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_FLOW_TO_CULV_SB',
    ilkNbId: 'ILK_CULV_TO_FLOW_NB',
    bundleId: 'IND_BERGEN_JCT',
    fromSbId: indFLowerC.lastSbId,
    toSbId: indCulverFGC.firstSbId,
    fromNbId: indCulverFGC.lastNbId,
    toNbId: indFLowerC.firstNbId,
    maxSpeedMph: 35,
    structure: 'cut_and_cover',
  });

  // F Train South Culver Elevated: Ditmas Av (F29)..Coney Island (D43)
  const indFCulvElStops = ['F29', 'F30', 'F31', 'F32', 'F33', 'F34', 'F35', 'F36', 'F38', 'F39', 'D42', 'D43'];
  const indFCulvElC = buildTwoTrackCorridor({
    sbEdgeId: 'INDF_CEL_SB',
    nbEdgeId: 'INDF_CEL_NB',
    bundleId: 'IND_CULVER_EL_F',
    name: 'IND Culver Elevated (F)',
    shapeId: 'F..S20R',
    stopIds: indFCulvElStops,
    tailStartM: 120,
    tailEndM: 280,
    yProfileFn: (s, _totalS, sm) => {
      if (s <= sm.get('F31')) {
        return rampScalar(s, sm.get('F29') + 100, sm.get('F30') - 100, 10.0, 12.5);
      }
      return rampScalar(s, sm.get('F39') + 100, sm.get('D42') - 100, 12.5, 23.5);
    },
    maxSpeedMph: 45,
    division: 'B',
    lineLabel: 'IND Culver Elevated',
    routes: ['F'],
    tileTrimColor: '#FF6319',
    columnColor: '#7A3E18',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_CULV_TO_FCEL_SB',
    ilkNbId: 'ILK_FCEL_TO_CULV_NB',
    bundleId: 'IND_CHURCH_JCT',
    fromSbId: indCulverFGC.lastSbId,
    toSbId: indFCulvElC.firstSbId,
    fromNbId: indFCulvElC.lastNbId,
    toNbId: indCulverFGC.firstNbId,
    maxSpeedMph: 32,
    structure: 'portal',
  });

  // G Train Crosstown North: Court Sq (G22)..Hoyt-Schermerhorn (A42) -> shared IND_CULV_FG
  const indGNorthStops = ['G22', 'G24', 'G26', 'G28', 'G29', 'G30', 'G31', 'G32', 'G33', 'G34', 'G35', 'G36', 'A42'];
  const indGNorthC = buildTwoTrackCorridor({
    sbEdgeId: 'INDG_N_SB',
    nbEdgeId: 'INDG_N_NB',
    bundleId: 'IND_CROSSTOWN_G',
    name: 'IND Brooklyn–Queens Crosstown (G)',
    shapeId: 'G..S14R',
    stopIds: indGNorthStops,
    tailStartM: 280,
    tailEndM: 120,
    yProfileFn: (s, _totalS, sm) => rampScalar(s, sm.get('G34') + 110, sm.get('A42') - 110, -31.0, -11.5),
    maxSpeedMph: 42,
    division: 'B',
    lineLabel: 'IND Brooklyn–Queens Crosstown',
    routes: ['G'],
    tileTrimColor: '#6CBE45',
    columnColor: '#1E5B3E',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_GN_TO_CULV_SB',
    ilkNbId: 'ILK_CULV_TO_GN_NB',
    bundleId: 'IND_BERGEN_JCT',
    fromSbId: indGNorthC.lastSbId,
    toSbId: indCulverFGC.firstSbId,
    fromNbId: indCulverFGC.lastNbId,
    toNbId: indGNorthC.firstNbId,
    maxSpeedMph: 32,
    structure: 'cut_and_cover',
  });

  // 6) Shared J/Z/M BMT Broadway-Brooklyn Elevated (Myrtle Av M11..Marcy Av M16 at +12.5m)
  const bmtBwayBkStops = ['M11', 'M12', 'M13', 'M14', 'M16'];
  const bmtBwayBkC = buildTwoTrackCorridor({
    sbEdgeId: 'BMT_BWAYBK_SB',
    nbEdgeId: 'BMT_BWAYBK_NB',
    bundleId: 'BMT_BWAY_BK_EL',
    name: 'BMT Broadway–Brooklyn Elevated (J/Z/M)',
    shapeId: 'J..S12R',
    stopIds: bmtBwayBkStops,
    tailStartM: 120,
    tailEndM: 120,
    yProfileFn: () => 12.5,
    maxSpeedMph: 44,
    division: 'B',
    lineLabel: 'BMT Jamaica / Myrtle Ave',
    routes: ['J', 'Z', 'M'],
    tileTrimColor: '#996633',
    columnColor: '#5C3D1E',
  });

  // J/Z East: Jamaica Center (G05) -> Sutphin (G06) [Subway -12m] -> 121 St (J12)..Kosciuszko (J31) [Elevated +12.5m] -> BMT_BWAYBK
  const bmtJzEastStops = ['G05', 'G06', 'J12', 'J13', 'J14', 'J15', 'J16', 'J17', 'J19', 'J20', 'J21', 'J22', 'J23', 'J24', 'J27', 'J28', 'J29', 'J30', 'J31'];
  const bmtJzEastC = buildTwoTrackCorridor({
    sbEdgeId: 'BMTJZ_E_SB',
    nbEdgeId: 'BMTJZ_E_NB',
    bundleId: 'BMT_JAMAICA_E',
    name: 'BMT Jamaica Line (J/Z)',
    shapeId: 'J..S12R',
    stopIds: bmtJzEastStops,
    tailStartM: 280,
    tailEndM: 120,
    // Real-world USGS 3DEP Queens/Brooklyn Jamaica Line: Jamaica Center subway (-12m) -> 121 St..Kosciuszko elevated hills -> Myrtle Av (+12.5m)
    yProfileFn: makeUsgsYProfile(bmtJzEastStops, {
      pins: { G05: -12.0, G06: -12.0, J31: 12.5 },
      elOffsetM: 8.0,
    }),
    maxSpeedMph: 44,
    division: 'B',
    lineLabel: 'BMT Jamaica Line',
    routes: ['J', 'Z'],
    tileTrimColor: '#996633',
    columnColor: '#5C3D1E',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_JZE_TO_BWAYBK_SB',
    ilkNbId: 'ILK_BWAYBK_TO_JZE_NB',
    bundleId: 'BMT_MYRTLE_JCT',
    fromSbId: bmtJzEastC.lastSbId,
    toSbId: bmtBwayBkC.firstSbId,
    fromNbId: bmtBwayBkC.lastNbId,
    toNbId: bmtJzEastC.firstNbId,
    maxSpeedMph: 35,
    structure: 'elevated',
  });

  // Shared Essex St (M18) + J/Z Nassau St (M19..M23) at -11.0m (7.8m below IND6 -3.2m, 7m above IRT7AV -18m, 13.5m above IND8AV -24.5m)
  const bmtEssexStops = ['M18'];
  const bmtEssexC = buildTwoTrackCorridor({
    sbEdgeId: 'BMT_ESSEX_SB',
    nbEdgeId: 'BMT_ESSEX_NB',
    bundleId: 'BMT_ESSEX',
    name: 'BMT Delancey–Essex St (J/Z/M)',
    shapeId: 'J..S12R',
    stopIds: bmtEssexStops,
    tailStartM: 100,
    tailEndM: 95,
    yProfileFn: () => -11.0,
    maxSpeedMph: 35,
    division: 'B',
    lineLabel: 'BMT Nassau St / Williamsburg',
    routes: ['J', 'Z', 'M'],
    tileTrimColor: '#996633',
    columnColor: '#5C3D1E',
  });
  // Williamsburg Bridge Crossing: arches up over the East River (+17.2m) before descending into the Manhattan Essex St portal (-11.0m)
  connectPairWithHermite({
    ilkSbId: 'ILK_WBURG_TO_ESSEX_SB',
    ilkNbId: 'ILK_ESSEX_TO_WBURG_NB',
    bundleId: 'BMT_WBURG_BRIDGE',
    fromSbId: bmtBwayBkC.lastSbId,
    toSbId: bmtEssexC.firstSbId,
    fromNbId: bmtEssexC.lastNbId,
    toNbId: bmtBwayBkC.firstNbId,
    maxSpeedMph: 35,
    structure: 'portal',
    archBoostM: 16.5,
  });

  // J/Z Nassau St South: Bowery (M19)..Broad St (M23) at -11.0m
  const bmtNassauStops = ['M19', 'M20', 'M21', 'M22', 'M23'];
  const bmtNassauC = buildTwoTrackCorridor({
    sbEdgeId: 'BMT_NASSAU_SB',
    nbEdgeId: 'BMT_NASSAU_NB',
    bundleId: 'BMT_NASSAU_JZ',
    name: 'BMT Nassau St Line (J/Z)',
    shapeId: 'J..S12R',
    stopIds: bmtNassauStops,
    tailStartM: 95,
    tailEndM: 280,
    yProfileFn: () => -11.0,
    maxSpeedMph: 38,
    division: 'B',
    lineLabel: 'BMT Nassau St Line',
    routes: ['J', 'Z'],
    tileTrimColor: '#996633',
    columnColor: '#5C3D1E',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_ESSEX_TO_NASSAU_SB',
    ilkNbId: 'ILK_NASSAU_TO_ESSEX_NB',
    bundleId: 'BMT_ESSEX_JCT',
    fromSbId: bmtEssexC.lastSbId,
    toSbId: bmtNassauC.firstSbId,
    fromNbId: bmtNassauC.lastNbId,
    toNbId: bmtEssexC.firstNbId,
    maxSpeedMph: 30,
    structure: 'cut_and_cover',
  });

  // M Train Chrystie Connection: IND6_SB_LOC -> BMT_ESSEX_NB (stays flat across IND_CHRYSTIE_NB turnout, then descends to Essex St!)
  connectPairWithHermite({
    ilkSbId: 'ILK_IND6LOC_TO_ESSEX_M_SB',
    ilkNbId: 'ILK_ESSEX_TO_IND6LOC_M_NB',
    bundleId: 'IND_CHRYSTIE_M',
    fromSbId: 'IND6_SB_LOC',
    toSbId: bmtEssexC.firstNbId,
    fromNbId: bmtEssexC.lastSbId,
    toNbId: 'IND6_NB_LOC',
    maxSpeedMph: 28,
    structure: 'cut_and_cover',
    yRampSb: [0.16, 1.0],
  });

  // M Train Myrtle Ave Elevated: Central Av (M10)..Middle Village-Metropolitan Av (M01) at +12.5m
  const indMMyrtleStops = ['M10', 'M09', 'M08', 'M06', 'M05', 'M04', 'M01'];
  const indMMyrtleC = buildTwoTrackCorridor({
    sbEdgeId: 'INDM_MYRT_SB',
    nbEdgeId: 'INDM_MYRT_NB',
    bundleId: 'BMT_MYRTLE_M',
    name: 'BMT Myrtle Ave Elevated (M)',
    shapeId: 'M..S24R',
    stopIds: indMMyrtleStops,
    tailStartM: 120,
    tailEndM: 280,
    yProfileFn: () => 12.5,
    maxSpeedMph: 42,
    division: 'B',
    lineLabel: 'BMT Myrtle Ave Elevated',
    routes: ['M'],
    tileTrimColor: '#FF6319',
    columnColor: '#7A3E18',
  });
  connectPairWithHermite({
    ilkSbId: 'ILK_BWAYBK_TO_MYRT_M_SB',
    ilkNbId: 'ILK_MYRT_TO_BWAYBK_M_NB',
    bundleId: 'BMT_MYRTLE_JCT',
    fromSbId: bmtBwayBkC.lastNbId,
    toSbId: indMMyrtleC.firstSbId,
    fromNbId: indMMyrtleC.lastNbId,
    toNbId: bmtBwayBkC.firstSbId,
    maxSpeedMph: 30,
    structure: 'elevated',
  });

  // =========================================================================
  // PART 2: REMAINING STANDALONE LINES (L, S-42, S-Franklin, S-Rockaway, SIR)
  // =========================================================================
  const extraCorridors = [
    {
      key: 'LINE_L',
      sbEdgeId: 'BMTL_SB',
      nbEdgeId: 'BMTL_NB',
      bundleId: 'BMT_CANARSIE_L',
      name: 'BMT 14th St–Canarsie Line (L)',
      shapeId: 'L..S21R',
      stopIds: 'L01,L02,L03,L05,L06,L08,L10,L11,L12,L13,L14,L15,L16,L17,L19,L20,L21,L22,L24,L25,L26,L27,L28,L29'.split(','),
      yProfileFn: (s, _totalS, sm) => {
        if (s <= sm.get('L21')) {
          return rampScalar(s, sm.get('L14') + 110, sm.get('L21') - 95, -36.5, -1.0);
        }
        if (s <= sm.get('L27')) {
          return rampScalar(s, sm.get('L21') + 95, sm.get('L22') - 95, -1.0, 6.8);
        }
        return rampScalar(s, sm.get('L27') + 110, sm.get('L28') - 110, 6.8, 1.5);
      },
      structure: 'cut_and_cover',
      maxSpeedMph: 45,
      division: 'B',
      carCount: 8,
      lineLabel: 'BMT 14th St–Canarsie',
      routes: ['L'],
      routeColor: '#A7A9AC',
      routeTextColor: '#FFFFFF',
      tileTrimColor: '#A7A9AC',
      columnColor: '#4B5563',
      shifts: [
        {
          id: 'L_SB',
          routeId: 'L',
          direction: 'SB',
          directionLabel: 'Brooklynbound → Canarsie–Rockaway Pkwy',
          headsign: 'CANARSIE-ROCKAWAY PKWY',
          description: '14th St–Canarsie Local • 8 Av → 14 St–Union Sq → Bedford Av → Lorimer St → Myrtle–Wyckoff → Broadway Jct → Canarsie–Rockaway Pkwy (24 stops)',
        },
        {
          id: 'L_NB',
          routeId: 'L',
          direction: 'NB',
          directionLabel: 'Manhattanbound → 8 Av',
          headsign: '8 AV-14 ST',
          description: '14th St–Canarsie Local • Canarsie–Rockaway Pkwy → Broadway Jct → Myrtle–Wyckoff → Lorimer St → Bedford Av → 14 St–Union Sq → 8 Av (24 stops)',
        },
      ],
    },
    {
      key: 'LINE_S_42',
      sbEdgeId: 'S42_SB',
      nbEdgeId: 'S42_NB',
      bundleId: 'IRT_42ST_SHUTTLE',
      name: 'IRT 42nd St Shuttle (S)',
      shapeId: 'GS.S01R',
      stopIds: ['902', '901'],
      yVal: -31.0,
      structure: 'cut_and_cover',
      maxSpeedMph: 35,
      division: 'A',
      carCount: 6,
      lineLabel: 'IRT 42nd St Shuttle',
      routes: ['S'],
      routeColor: '#808183',
      routeTextColor: '#FFFFFF',
      tileTrimColor: '#808183',
      columnColor: '#4B5563',
      shifts: [
        {
          id: 'S_42_SB',
          routeId: 'S',
          direction: 'SB',
          directionLabel: '42 St Shuttle → Grand Central',
          headsign: 'GRAND CENTRAL-42 ST',
          description: '42nd St Crosstown Shuttle • Times Sq–42 St → Grand Central–42 St (2 stops)',
        },
        {
          id: 'S_42_NB',
          routeId: 'S',
          direction: 'NB',
          directionLabel: '42 St Shuttle → Times Sq',
          headsign: 'TIMES SQ-42 ST',
          description: '42nd St Crosstown Shuttle • Grand Central–42 St → Times Sq–42 St (2 stops)',
        },
      ],
    },
    {
      key: 'LINE_S_FK',
      sbEdgeId: 'SFK_SB',
      nbEdgeId: 'SFK_NB',
      bundleId: 'BMT_FRANKLIN_SHUTTLE',
      name: 'BMT Franklin Ave Shuttle (S)',
      shapeId: 'FS.S01R',
      stopIds: ['S01', 'S03', 'S04', 'D26'],
      yVal: 23.5,
      structure: 'elevated',
      maxSpeedMph: 35,
      division: 'B',
      carCount: 2,
      lineLabel: 'BMT Franklin Ave Shuttle',
      routes: ['S'],
      routeColor: '#808183',
      routeTextColor: '#FFFFFF',
      tileTrimColor: '#808183',
      columnColor: '#4B5563',
      shifts: [
        {
          id: 'S_FK_SB',
          routeId: 'S',
          direction: 'SB',
          directionLabel: 'Franklin Shuttle → Prospect Park',
          headsign: 'PROSPECT PARK',
          description: 'BMT Franklin Ave Shuttle • Franklin Av → Park Pl → Botanic Garden → Prospect Park (4 stops)',
        },
        {
          id: 'S_FK_NB',
          routeId: 'S',
          direction: 'NB',
          directionLabel: 'Franklin Shuttle → Franklin Av',
          headsign: 'FRANKLIN AV-FULTON ST',
          description: 'BMT Franklin Ave Shuttle • Prospect Park → Botanic Garden → Park Pl → Franklin Av (4 stops)',
        },
      ],
    },
    {
      key: 'LINE_S_RK',
      sbEdgeId: 'SRK_SB',
      nbEdgeId: 'SRK_NB',
      bundleId: 'IND_ROCKAWAY_SHUTTLE',
      name: 'IND Rockaway Park Shuttle (S)',
      shapeId: 'H..S21R',
      stopIds: ['H04', 'H12', 'H13', 'H14', 'H15'],
      // Broad Channel (H04, +8.5m — 6.0m clear above A-train INDA_ROCK +2.5m) climbing Hammels Wye to Beach 90–116 St elevated (+18.0m — 5.5m clear above A-train +12.5m)
      yProfileFn: (s, _totalS, sm) => rampScalar(s, sm.get('H04') + 110, sm.get('H12') - 110, 8.5, 18.0),
      structure: 'elevated',
      maxSpeedMph: 42,
      division: 'B',
      carCount: 4,
      lineLabel: 'IND Rockaway Park Shuttle',
      routes: ['S', 'A'],
      routeColor: '#808183',
      routeTextColor: '#FFFFFF',
      tileTrimColor: '#808183',
      columnColor: '#4B5563',
      shifts: [
        {
          id: 'S_RK_SB',
          routeId: 'S',
          direction: 'SB',
          directionLabel: 'Rockaway Shuttle → Beach 116 St',
          headsign: 'ROCKAWAY PARK-BEACH 116 ST',
          description: 'IND Rockaway Park Shuttle • Broad Channel → Beach 90 St → Beach 98 St → Beach 105 St → Rockaway Park–Beach 116 St (5 stops)',
        },
        {
          id: 'S_RK_NB',
          routeId: 'S',
          direction: 'NB',
          directionLabel: 'Rockaway Shuttle → Broad Channel',
          headsign: 'BROAD CHANNEL',
          description: 'IND Rockaway Park Shuttle • Rockaway Park–Beach 116 St → Beach 105 St → Beach 98 St → Beach 90 St → Broad Channel (5 stops)',
        },
      ],
    },
    {
      key: 'LINE_SIR',
      sbEdgeId: 'SIR_SB',
      nbEdgeId: 'SIR_NB',
      bundleId: 'SIR_MAINLINE',
      name: 'Staten Island Railway (SIR)',
      shapeId: 'SI..S03R',
      stopIds: 'S31,S30,S29,S28,S27,S26,S25,S24,S23,S22,S21,S20,S19,S18,S17,S16,S15,S14,S13,S11,S09'.split(','),
      // Real-world USGS 3DEP Staten Island rolling hills across all 21 stations (St. George +3m -> mid-island hills -> Tottenville +4m)
      yProfileFn: makeUsgsYProfile(
        'S31,S30,S29,S28,S27,S26,S25,S24,S23,S22,S21,S20,S19,S18,S17,S16,S15,S14,S13,S11,S09'.split(','),
        { elOffsetM: 7.0, openCutOffsetM: -3.0, atGradeOffsetM: 1.5 }
      ),
      structure: 'elevated',
      maxSpeedMph: 50,
      division: 'B',
      carCount: 4,
      lineLabel: 'Staten Island Railway',
      routes: ['SIR'],
      routeColor: '#0039A6',
      routeTextColor: '#FFFFFF',
      tileTrimColor: '#0039A6',
      columnColor: '#1E3A8A',
      shifts: [
        {
          id: 'SIR_SB',
          routeId: 'SIR',
          direction: 'SB',
          directionLabel: 'South Shore → Tottenville',
          headsign: 'TOTTENVILLE',
          description: 'Staten Island Railway • St George Ferry Terminal → Clifton → Grasmere → New Dorp → Great Kills → Eltingville → Tottenville (21 stops)',
        },
        {
          id: 'SIR_NB',
          routeId: 'SIR',
          direction: 'NB',
          directionLabel: 'North Shore → St George Ferry',
          headsign: 'ST GEORGE FERRY',
          description: 'Staten Island Railway • Tottenville → Eltingville → Great Kills → New Dorp → Grasmere → Clifton → St George Ferry Terminal (21 stops)',
        },
      ],
    },
  ];

  for (const corr of extraCorridors) {
    corr.built = buildTwoTrackCorridor({
      sbEdgeId: corr.sbEdgeId,
      nbEdgeId: corr.nbEdgeId,
      bundleId: corr.bundleId,
      name: corr.name,
      shapeId: corr.shapeId,
      stopIds: corr.stopIds,
      tailStartM: 280,
      tailEndM: 280,
      yProfileFn: corr.yProfileFn ?? (() => corr.yVal),
      structure: corr.structure,
      maxSpeedMph: corr.maxSpeedMph,
      division: corr.division,
      lineLabel: corr.lineLabel,
      routes: corr.routes,
      tileTrimColor: corr.tileTrimColor,
      columnColor: corr.columnColor,
    });
  }

  // Helper to build a ShiftDef from an edge chain + station list
  const buildShiftFromChain = ({
    id,
    routeId,
    routeColor,
    routeTextColor,
    direction,
    directionLabel,
    headsign,
    chain,
    stationIds,
    carCount = 10,
    division = 'B',
    description,
  }) => {
    const dirNum = direction === 'SB' || direction === 'EB' ? '1' : '0';
    const gtfsKey = routeId === 'SIR' ? `SI_${dirNum}` : `${routeId}_${dirNum}`;
    const gtfsMap = gtfsDurations.get(gtfsKey)?.map;

    let cursorS = 0;
    const edgeOffsets = new Map();
    for (const eid of chain) {
      const e = edgeById.get(eid);
      if (!e) throw new Error(`Shift ${id} references unknown edge ${eid}`);
      edgeOffsets.set(eid, cursorS);
      cursorS += e.length;
    }

    const scheduledStops = [];
    let firstGtfsOffset = null;
    let fallbackTime = 0;

    for (let i = 0; i < stationIds.length; i++) {
      const sid = stationIds[i];
      const st = stationById.get(sid);
      if (!st) throw new Error(`Shift ${id} references unknown station ${sid}`);
      const bind = st.stops.find((b) => edgeOffsets.has(b.edgeId));
      if (!bind) {
        throw new Error(`Shift ${id} missing stop binding for station ${sid} on [${chain.join(',')}]`);
      }
      const pathS = Number((edgeOffsets.get(bind.edgeId) + bind.stopS).toFixed(2));
      const gtfsEntry = gtfsMap?.get(st.gtfsStopId);
      let arrSec = fallbackTime;
      let depSec = fallbackTime + 20;
      if (gtfsEntry) {
        if (firstGtfsOffset === null) firstGtfsOffset = gtfsEntry.depOffset;
        arrSec = Math.max(0, gtfsEntry.arrOffset - firstGtfsOffset);
        depSec = Math.max(arrSec + 18, gtfsEntry.depOffset - firstGtfsOffset);
      }
      if (i === 0) {
        arrSec = 0;
        depSec = 18;
      }
      if (i > 0 && scheduledStops[i - 1].scheduledDepartureSec >= arrSec) {
        arrSec = scheduledStops[i - 1].scheduledDepartureSec + 75;
        depSec = arrSec + 18;
      }
      fallbackTime = depSec + 85;

      scheduledStops.push({
        stationId: sid,
        stationName: st.name,
        edgeId: bind.edgeId,
        stopS: bind.stopS,
        pathS,
        platformSide: bind.platformSide,
        scheduledArrivalSec: arrSec,
        scheduledDepartureSec: depSec,
        dwellMinSec: 12,
        isTerminal: i === stationIds.length - 1,
      });
    }

    const isDivA = division === 'A';
    return {
      id,
      routeId,
      routeColor,
      routeTextColor,
      direction,
      directionLabel,
      headsign,
      carCount,
      division,
      ...(isDivA ? { carLengthM: 15.65, carWidthM: 2.72 } : {}),
      edgeIds: chain,
      totalLength: Number(cursorS.toFixed(2)),
      scheduledStops,
      totalDurationSec: scheduledStops[scheduledStops.length - 1]?.scheduledArrivalSec ?? 1200,
      description,
    };
  };

  // Build the 36 new shifts for 1, 2, 3, A, C, E, F, M, G, J, Z, L, R, W, S (x3), SIR
  const extraShifts = [];
  const extraAiSpawns = [];

  // 1, 2, 3 (4-track Broadway–7th Ave Express/Local trunk) + W (shared elevated Astoria & Broadway Local)
  const full1StopsSB = [...irt1NorthStops, ...irt7AvTrunkStops, ...irt1SouthStops];
  const full2StopsSB = [...irt2NorthStops, ...irt23LenoxStops, ...irt7AvExpStops, ...irt23BkStops, ...irt2NostStops];
  const full3StopsSB = [...irt3NorthStops, ...irt23LenoxStops, ...irt7AvExpStops, ...irt23BkStops, ...irt3EpkyStops, ...newLotsStops];
  const fullWStopsSB = [...astoriaNStops, 'R17', 'R18', 'R19', 'R20', 'R21', 'R22', 'R23', ...bmtwLowerStops];

  const multiTrackSpecs = [
    {
      id: '1_SB',
      routeId: '1',
      routeColor: '#EE352E',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Downtown Local → South Ferry',
      headsign: 'SOUTH FERRY',
      chain: [...irt1NorthC.sbEdgeIds, 'ILK_1N_TO_7AV_SB', irt7Av.sbLocId, 'ILK_7AV_TO_1S_SB', ...irt1SouthC.sbEdgeIds],
      stationIds: full1StopsSB,
      carCount: 10,
      division: 'A',
      maxSpeedMph: 45,
      description: 'Broadway–7th Ave 4-Track Local • Van Cortlandt Park–242 St → 125 St Viaduct → Times Sq → Penn Station → WTC Cortlandt → South Ferry (38 stops)',
    },
    {
      id: '1_NB',
      routeId: '1',
      routeColor: '#EE352E',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Uptown Local → Van Cortlandt–242 St',
      headsign: 'VAN CORTLANDT PARK-242 ST',
      chain: [...irt1SouthC.nbEdgeIds, 'ILK_1S_TO_7AV_NB', irt7Av.nbLocId, 'ILK_7AV_TO_1N_NB', ...irt1NorthC.nbEdgeIds],
      stationIds: [...full1StopsSB].reverse(),
      carCount: 10,
      division: 'A',
      maxSpeedMph: 45,
      description: 'Broadway–7th Ave 4-Track Local • South Ferry → Chambers St → Penn Station → Times Sq → 125 St Viaduct → Van Cortlandt Park–242 St (38 stops)',
    },
    {
      id: '2_SB',
      routeId: '2',
      routeColor: '#EE352E',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Southbound Express → Flatbush Av',
      headsign: 'FLATBUSH AV-BROOKLYN COLLEGE',
      chain: [...irt2NorthC.sbEdgeIds, 'ILK_2N_TO_LENOX_SB', ...irt23LenoxC.sbEdgeIds, 'ILK_LENOX_TO_7AV_SB', irt7Av.sbExpId, 'ILK_7AV_TO_23BK_SB', ...irt23BkC.sbEdgeIds, 'ILK_23BK_TO_2NOST_SB', ...irt2NostC.sbEdgeIds],
      stationIds: full2StopsSB,
      carCount: 10,
      division: 'A',
      maxSpeedMph: 48,
      description: 'White Plains Rd Elevated & 7th Ave 4-Track Express • Wakefield–241 St → E 180 St → 96 St → Times Sq → Penn Station → Clark St → Atlantic Av → Flatbush Av (49 stops)',
    },
    {
      id: '2_NB',
      routeId: '2',
      routeColor: '#EE352E',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Northbound Express → Wakefield–241 St',
      headsign: 'WAKEFIELD-241 ST',
      chain: [...irt2NostC.nbEdgeIds, 'ILK_2NOST_TO_23BK_NB', ...irt23BkC.nbEdgeIds, 'ILK_23BK_TO_7AV_NB', irt7Av.nbExpId, 'ILK_7AV_TO_LENOX_NB', ...irt23LenoxC.nbEdgeIds, 'ILK_LENOX_TO_2N_NB', ...irt2NorthC.nbEdgeIds],
      stationIds: [...full2StopsSB].reverse(),
      carCount: 10,
      division: 'A',
      maxSpeedMph: 48,
      description: 'Nostrand Ave, 7th Ave 4-Track Express & White Plains Rd Elevated • Flatbush Av → Atlantic Av → Penn Station → Times Sq → E 180 St → Wakefield–241 St (49 stops)',
    },
    {
      id: '3_SB',
      routeId: '3',
      routeColor: '#EE352E',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Southbound Express → New Lots Av',
      headsign: 'NEW LOTS AV',
      chain: [...irt3NorthC.sbEdgeIds, 'ILK_3N_TO_LENOX_SB', ...irt23LenoxC.sbEdgeIds, 'ILK_LENOX_TO_7AV_SB', irt7Av.sbExpId, 'ILK_7AV_TO_23BK_SB', ...irt23BkC.sbEdgeIds, 'ILK_23BK_TO_3EPKY_SB', ...irt3EpkyC.sbEdgeIds, 'ILK_3EPKY_TO_NEWLOTS_SB', ...newLotsC.sbEdgeIds],
      stationIds: full3StopsSB,
      carCount: 10,
      division: 'A',
      maxSpeedMph: 48,
      description: 'Lenox, 7th Ave 4-Track Express & New Lots Elevated • Harlem–148 St → Times Sq → Penn Station → Atlantic Av → Utica Av → New Lots Av (34 stops)',
    },
    {
      id: '3_NB',
      routeId: '3',
      routeColor: '#EE352E',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Northbound Express → Harlem–148 St',
      headsign: 'HARLEM-148 ST',
      chain: [...newLotsC.nbEdgeIds, 'ILK_NEWLOTS_TO_3EPKY_NB', ...irt3EpkyC.nbEdgeIds, 'ILK_3EPKY_TO_23BK_NB', ...irt23BkC.nbEdgeIds, 'ILK_23BK_TO_7AV_NB', irt7Av.nbExpId, 'ILK_7AV_TO_LENOX_NB', ...irt23LenoxC.nbEdgeIds, 'ILK_LENOX_TO_3N_NB', ...irt3NorthC.nbEdgeIds],
      stationIds: [...full3StopsSB].reverse(),
      carCount: 10,
      division: 'A',
      maxSpeedMph: 48,
      description: 'New Lots Elevated, Eastern Pkwy & 7th Ave 4-Track Express • New Lots Av → Utica Av → Atlantic Av → Penn Station → Times Sq → Harlem–148 St (34 stops)',
    },
    {
      id: 'W_SB',
      routeId: 'W',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      direction: 'SB',
      directionLabel: 'Downtown Local → Whitehall St–South Ferry',
      headsign: 'WHITEHALL ST-SOUTH FERRY',
      chain: [...astoriaNC.sbEdgeIds, 'ILK_AST_TO_BWLOC_SB', 'BW_SB_LOC', 'BW_CANAL_UP_SB_LOC', 'ILK_CANAL_TO_WLOW_SB', ...bmtwLowerC.sbEdgeIds],
      stationIds: fullWStopsSB,
      carCount: 10,
      division: 'B',
      maxSpeedMph: 42,
      description: 'Astoria Elevated & Broadway 4-Track Local • Astoria–Ditmars Blvd → Queensboro Plaza → Times Sq → Herald Sq → Union Sq → City Hall → Whitehall St–South Ferry (23 stops)',
    },
    {
      id: 'W_NB',
      routeId: 'W',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      direction: 'NB',
      directionLabel: 'Queensbound Local → Astoria–Ditmars Blvd',
      headsign: 'ASTORIA-DITMARS BLVD',
      chain: [...bmtwLowerC.nbEdgeIds, 'ILK_WLOW_TO_CANAL_NB', 'BW_CANAL_UP_NB_LOC', 'BW_NB_LOC', 'ILK_BWLOC_TO_AST_NB', ...astoriaNC.nbEdgeIds],
      stationIds: [...fullWStopsSB].reverse(),
      carCount: 10,
      division: 'B',
      maxSpeedMph: 42,
      description: 'Broadway 4-Track Local & Astoria Elevated • Whitehall St–South Ferry → City Hall → Union Sq → Herald Sq → Times Sq → Queensboro Plaza → Astoria–Ditmars Blvd (23 stops)',
    },
    {
      id: 'A_SB',
      routeId: 'A',
      routeColor: '#2850AD',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Southbound Express → Far Rockaway',
      headsign: 'FAR ROCKAWAY-MOTT AV',
      chain: [...indANorthC.sbEdgeIds, 'ILK_AN_TO_8UP_SB', ind8Up.sbExpId, 'ILK_8UP_TO_8MID_EXP_SB', ind8Mid.sbExpId, 'ILK_8MID_EXP_TO_ACLOW_SB', ...indACLowerC.sbEdgeIds, 'ILK_ACLOW_TO_FUL_EXP_SB', indFulton.sbExpId, 'ILK_FULEXP_TO_LIB_SB', ...indLibertyC.sbEdgeIds, 'ILK_LIB_TO_ROCK_SB', ...indARockC.sbEdgeIds],
      stationIds: [...indANorthStops, ...ind8UpExpStops, ...ind8MidExpStops, ...indACLowerStops, ...indFultonExpStops, ...indLibertyStops, ...indARockStops],
      carCount: 10,
      division: 'B',
      maxSpeedMph: 50,
      description: '8th Ave & Fulton St 4-Track Express • Inwood–207 St → 125 St → Columbus Circle → Penn Station → Jay St → Broadway Jct → Howard Beach–JFK → Far Rockaway (37 stops)',
    },
    {
      id: 'A_NB',
      routeId: 'A',
      routeColor: '#2850AD',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Northbound Express → Inwood–207 St',
      headsign: 'INWOOD-207 ST',
      chain: [...indARockC.nbEdgeIds, 'ILK_ROCK_TO_LIB_NB', ...indLibertyC.nbEdgeIds, 'ILK_LIB_TO_FULEXP_NB', indFulton.nbExpId, 'ILK_FUL_EXP_TO_ACLOW_NB', ...indACLowerC.nbEdgeIds, 'ILK_ACLOW_TO_8MID_EXP_NB', ind8Mid.nbExpId, 'ILK_8MID_TO_8UP_EXP_NB', ind8Up.nbExpId, 'ILK_8UP_TO_AN_NB', ...indANorthC.nbEdgeIds],
      stationIds: [...indANorthStops, ...ind8UpExpStops, ...ind8MidExpStops, ...indACLowerStops, ...indFultonExpStops, ...indLibertyStops, ...indARockStops].reverse(),
      carCount: 10,
      division: 'B',
      maxSpeedMph: 50,
      description: 'Rockaway, Fulton St & 8th Ave 4-Track Express • Far Rockaway–Mott Av → Howard Beach–JFK → Jay St → Penn Station → 125 St → Inwood–207 St (37 stops)',
    },
    {
      id: 'C_SB',
      routeId: 'C',
      routeColor: '#2850AD',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Southbound Local → Euclid / Lefferts',
      headsign: 'OZONE PARK-LEFFERTS BLVD',
      chain: [ind8Up.sbLocId, 'ILK_8UP_TO_8MID_LOC_SB', ind8Mid.sbLocId, 'ILK_8MID_LOC_TO_ACLOW_SB', ...indACLowerC.sbEdgeIds, 'ILK_ACLOW_TO_FUL_LOC_SB', indFulton.sbLocId, 'ILK_FULLOC_TO_LIB_SB', ...indLibertyC.sbEdgeIds, 'ILK_LIB_TO_LEFF_SB', ...indCLeffC.sbEdgeIds],
      stationIds: [...ind8UpStops, ...ind8MidStops, ...indACLowerStops, ...indFultonStops, ...indLibertyStops, ...indCLeffStops],
      carCount: 8,
      division: 'B',
      maxSpeedMph: 44,
      description: '8th Ave & Fulton St 4-Track Local • 168 St → Central Park West → Penn Station → W 4 St → Jay St–MetroTech → Euclid Av → Ozone Park–Lefferts Blvd (47 stops)',
    },
    {
      id: 'C_NB',
      routeId: 'C',
      routeColor: '#2850AD',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Northbound Local → 168 St',
      headsign: '168 ST-WASHINGTON HTS',
      chain: [...indCLeffC.nbEdgeIds, 'ILK_LEFF_TO_LIB_NB', ...indLibertyC.nbEdgeIds, 'ILK_LIB_TO_FULLOC_NB', indFulton.nbLocId, 'ILK_FUL_LOC_TO_ACLOW_NB', ...indACLowerC.nbEdgeIds, 'ILK_ACLOW_TO_8MID_LOC_NB', ind8Mid.nbLocId, 'ILK_8MID_TO_8UP_LOC_NB', ind8Up.nbLocId],
      stationIds: [...ind8UpStops, ...ind8MidStops, ...indACLowerStops, ...indFultonStops, ...indLibertyStops, ...indCLeffStops].reverse(),
      carCount: 8,
      division: 'B',
      maxSpeedMph: 44,
      description: 'Liberty Ave, Fulton St & 8th Ave 4-Track Local • Ozone Park–Lefferts Blvd → Euclid Av → Jay St–MetroTech → W 4 St → Penn Station → 168 St (47 stops)',
    },
    {
      id: 'E_SB',
      routeId: 'E',
      routeColor: '#2850AD',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Manhattanbound → World Trade Ctr',
      headsign: 'WORLD TRADE CENTER',
      chain: [...indEArcherC.sbEdgeIds, 'ILK_ARCH_TO_QBLE_SB', ...indQblEastC.sbEdgeIds, 'ILK_QBLE_TO_QBL_SB', indQbl.sbExpId, 'ILK_QBLEXP_TO_QPLZ_SB', ...indQPlazaC.sbEdgeIds, 'ILK_QPLZ_TO_53ST_SB', ...indE53C.sbEdgeIds, 'ILK_53ST_TO_8MID_SB', ind8Mid.sbLocId, 'ILK_8MID_TO_WTC_SB', ...indEWtcC.sbEdgeIds],
      stationIds: [...indEArcherStops, ...indQblEastStops, ...indQblExpStops, ...indQPlazaStops, ...indE53Stops, ...ind8MidStops, ...indEWtcStops],
      carCount: 10,
      division: 'B',
      maxSpeedMph: 48,
      description: 'Queens Blvd 4-Track Express & 8th Ave 4-Track Local • Jamaica Center → Forest Hills → Roosevelt Av → Queens Plaza → 53rd St → Penn Station → World Trade Center (22 stops)',
    },
    {
      id: 'E_NB',
      routeId: 'E',
      routeColor: '#2850AD',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Queensbound → Jamaica Center',
      headsign: 'JAMAICA CENTER-PARSONS/ARCHER',
      chain: [...indEWtcC.nbEdgeIds, 'ILK_WTC_TO_8MID_NB', ind8Mid.nbLocId, 'ILK_8MID_TO_53ST_NB', ...indE53C.nbEdgeIds, 'ILK_53ST_TO_QPLZ_NB', ...indQPlazaC.nbEdgeIds, 'ILK_QPLZ_TO_QBLEXP_NB', indQbl.nbExpId, 'ILK_QBL_TO_QBLE_NB', ...indQblEastC.nbEdgeIds, 'ILK_QBLE_TO_ARCH_NB', ...indEArcherC.nbEdgeIds],
      stationIds: [...indEArcherStops, ...indQblEastStops, ...indQblExpStops, ...indQPlazaStops, ...indE53Stops, ...ind8MidStops, ...indEWtcStops].reverse(),
      carCount: 10,
      division: 'B',
      maxSpeedMph: 48,
      description: '8th Ave 4-Track Local & Queens Blvd 4-Track Express • World Trade Center → Penn Station → 53rd St → Queens Plaza → Roosevelt Av → Forest Hills → Jamaica Center (22 stops)',
    },
    {
      id: 'F_SB',
      routeId: 'F',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Brooklynbound → Coney Island',
      headsign: 'CONEY ISLAND-STILLWELL AV',
      chain: [...indFHillC.sbEdgeIds, 'ILK_HILL_TO_QBLE_SB', ...indQblEastC.sbEdgeIds, 'ILK_QBLE_TO_QBL_SB', indQbl.sbExpId, 'ILK_QBLEXP_TO_63ST_SB', ...ind63StC.sbEdgeIds, 'ILK_63ST_TO_IND6LOC_SB', 'IND6_SB_LOC', 'ILK_IND6LOC_TO_FLOW_SB', ...indFLowerC.sbEdgeIds, 'ILK_FLOW_TO_CULV_SB', ...indCulverFGC.sbEdgeIds, 'ILK_CULV_TO_FCEL_SB', ...indFCulvElC.sbEdgeIds],
      stationIds: [...indFHillStops, ...indQblEastStops, ...indQblExpStops, ...ind63StStops, 'D17', 'D18', 'D19', 'D20', 'D21', ...indFLowerStops, ...indCulverFGStops, ...indFCulvElStops],
      carCount: 10,
      division: 'B',
      maxSpeedMph: 46,
      description: 'Queens Blvd 4-Track Express, 6th Ave 4-Track Local & Culver Viaduct • Jamaica–179 St → Forest Hills → Roosevelt Island → Herald Sq → Jay St → Smith–9 Sts → Coney Island (45 stops)',
    },
    {
      id: 'F_NB',
      routeId: 'F',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Queensbound → Jamaica–179 St',
      headsign: 'JAMAICA-179 ST',
      chain: [...indFCulvElC.nbEdgeIds, 'ILK_FCEL_TO_CULV_NB', ...indCulverFGC.nbEdgeIds, 'ILK_CULV_TO_FLOW_NB', ...indFLowerC.nbEdgeIds, 'ILK_FLOW_TO_IND6LOC_NB', 'IND6_NB_LOC', 'ILK_IND6LOC_TO_63ST_NB', ...ind63StC.nbEdgeIds, 'ILK_63ST_TO_QBLEXP_NB', indQbl.nbExpId, 'ILK_QBL_TO_QBLE_NB', ...indQblEastC.nbEdgeIds, 'ILK_QBLE_TO_HILL_NB', ...indFHillC.nbEdgeIds],
      stationIds: [...indFHillStops, ...indQblEastStops, ...indQblExpStops, ...ind63StStops, 'D17', 'D18', 'D19', 'D20', 'D21', ...indFLowerStops, ...indCulverFGStops, ...indFCulvElStops].reverse(),
      carCount: 10,
      division: 'B',
      maxSpeedMph: 46,
      description: 'Culver Viaduct, 6th Ave 4-Track Local & Queens Blvd 4-Track Express • Coney Island → Smith–9 Sts → Jay St → Herald Sq → Roosevelt Island → Jamaica–179 St (45 stops)',
    },
    {
      id: 'M_SB',
      routeId: 'M',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'To Middle Village–Metropolitan Av',
      headsign: 'MIDDLE VILLAGE-METROPOLITAN AV',
      chain: [indQbl.sbLocId, 'ILK_QBLLOC_TO_63ST_SB', ...ind63StC.sbEdgeIds, 'ILK_63ST_TO_IND6LOC_SB', 'IND6_SB_LOC', 'ILK_IND6LOC_TO_ESSEX_M_SB', ...bmtEssexC.nbEdgeIds, 'ILK_ESSEX_TO_WBURG_NB', ...bmtBwayBkC.nbEdgeIds, 'ILK_BWAYBK_TO_MYRT_M_SB', ...indMMyrtleC.sbEdgeIds],
      stationIds: [...indQblStops, ...ind63StStops, 'D17', 'D18', 'D19', 'D20', 'D21', 'M18', 'M16', 'M14', 'M13', 'M12', 'M11', ...indMMyrtleStops],
      carCount: 8,
      division: 'B',
      maxSpeedMph: 42,
      description: 'Queens Blvd & 6th Ave 4-Track Local & Myrtle Ave Elevated • Forest Hills–71 Av → Roosevelt Av → Herald Sq → Essex St → Williamsburg → Myrtle–Wyckoff → Metropolitan Av (36 stops)',
    },
    {
      id: 'M_NB',
      routeId: 'M',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'To Forest Hills–71 Av',
      headsign: 'FOREST HILLS-71 AV',
      chain: [...indMMyrtleC.nbEdgeIds, 'ILK_MYRT_TO_BWAYBK_M_NB', ...bmtBwayBkC.sbEdgeIds, 'ILK_WBURG_TO_ESSEX_SB', ...bmtEssexC.sbEdgeIds, 'ILK_ESSEX_TO_IND6LOC_M_NB', 'IND6_NB_LOC', 'ILK_IND6LOC_TO_63ST_NB', ...ind63StC.nbEdgeIds, 'ILK_63ST_TO_QBLLOC_NB', indQbl.nbLocId],
      stationIds: [...indQblStops, ...ind63StStops, 'D17', 'D18', 'D19', 'D20', 'D21', 'M18', 'M16', 'M14', 'M13', 'M12', 'M11', ...indMMyrtleStops].reverse(),
      carCount: 8,
      division: 'B',
      maxSpeedMph: 42,
      description: 'Myrtle Ave Elevated, 6th Ave & Queens Blvd 4-Track Local • Middle Village–Metropolitan Av → Myrtle–Wyckoff → Essex St → Herald Sq → Roosevelt Av → Forest Hills–71 Av (36 stops)',
    },
    {
      id: 'G_SB',
      routeId: 'G',
      routeColor: '#6CBE45',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Southbound → Church Av',
      headsign: 'CHURCH AV',
      chain: [...indGNorthC.sbEdgeIds, 'ILK_GN_TO_CULV_SB', ...indCulverFGC.sbEdgeIds],
      stationIds: [...indGNorthStops, ...indCulverFGStops],
      carCount: 5,
      division: 'B',
      maxSpeedMph: 42,
      description: 'Brooklyn–Queens Crosstown & Shared Smith–9 Sts Viaduct • Court Sq → Greenpoint Av → Bedford–Nostrand → Hoyt–Schermerhorn → Smith–9 Sts Viaduct → Church Av (21 stops)',
    },
    {
      id: 'G_NB',
      routeId: 'G',
      routeColor: '#6CBE45',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Northbound → Court Sq',
      headsign: 'COURT SQ',
      chain: [...indCulverFGC.nbEdgeIds, 'ILK_CULV_TO_GN_NB', ...indGNorthC.nbEdgeIds],
      stationIds: [...indGNorthStops, ...indCulverFGStops].reverse(),
      carCount: 5,
      division: 'B',
      maxSpeedMph: 42,
      description: 'Shared Smith–9 Sts Viaduct & Brooklyn–Queens Crosstown • Church Av → Smith–9 Sts Viaduct → Hoyt–Schermerhorn → Bedford–Nostrand → Greenpoint Av → Court Sq (21 stops)',
    },
    {
      id: 'J_SB',
      routeId: 'J',
      routeColor: '#996633',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Manhattanbound → Broad St',
      headsign: 'BROAD ST',
      chain: [...bmtJzEastC.sbEdgeIds, 'ILK_JZE_TO_BWAYBK_SB', ...bmtBwayBkC.sbEdgeIds, 'ILK_WBURG_TO_ESSEX_SB', ...bmtEssexC.sbEdgeIds, 'ILK_ESSEX_TO_NASSAU_SB', ...bmtNassauC.sbEdgeIds],
      stationIds: [...bmtJzEastStops, ...bmtBwayBkStops, ...bmtEssexStops, ...bmtNassauStops],
      carCount: 8,
      division: 'B',
      maxSpeedMph: 44,
      description: 'Jamaica Elevated & Nassau St Local • Jamaica Center–Parsons/Archer → Woodhaven Blvd → Broadway Jct → Myrtle Av → Marcy Av → Delancey/Essex → Fulton St → Broad St (30 stops)',
    },
    {
      id: 'J_NB',
      routeId: 'J',
      routeColor: '#996633',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Queensbound → Jamaica Center',
      headsign: 'JAMAICA CENTER-PARSONS/ARCHER',
      chain: [...bmtNassauC.nbEdgeIds, 'ILK_NASSAU_TO_ESSEX_NB', ...bmtEssexC.nbEdgeIds, 'ILK_ESSEX_TO_WBURG_NB', ...bmtBwayBkC.nbEdgeIds, 'ILK_BWAYBK_TO_JZE_NB', ...bmtJzEastC.nbEdgeIds],
      stationIds: [...bmtJzEastStops, ...bmtBwayBkStops, ...bmtEssexStops, ...bmtNassauStops].reverse(),
      carCount: 8,
      division: 'B',
      maxSpeedMph: 44,
      description: 'Nassau St & Jamaica Elevated Local • Broad St → Fulton St → Canal St → Delancey/Essex → Marcy Av → Myrtle Av → Broadway Jct → Jamaica Center (30 stops)',
    },
    {
      id: 'Z_SB',
      routeId: 'Z',
      routeColor: '#996633',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Skip-Stop Express → Broad St',
      headsign: 'BROAD ST',
      chain: [...bmtJzEastC.sbEdgeIds, 'ILK_JZE_TO_BWAYBK_SB', ...bmtBwayBkC.sbEdgeIds, 'ILK_WBURG_TO_ESSEX_SB', ...bmtEssexC.sbEdgeIds, 'ILK_ESSEX_TO_NASSAU_SB', ...bmtNassauC.sbEdgeIds],
      stationIds: 'G05,G06,J12,J14,J15,J17,J20,J21,J23,J24,J27,J28,J30,M11,M16,M18,M19,M20,M21,M22,M23'.split(','),
      carCount: 8,
      division: 'B',
      maxSpeedMph: 44,
      skipAi: true,
      description: 'Jamaica Elevated & Nassau St Skip-Stop Express • Jamaica Center → Woodhaven Blvd → Broadway Jct → Myrtle Av → Marcy Av → Essex St → Fulton St → Broad St (21 stops)',
    },
    {
      id: 'Z_NB',
      routeId: 'Z',
      routeColor: '#996633',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Skip-Stop Express → Jamaica Center',
      headsign: 'JAMAICA CENTER-PARSONS/ARCHER',
      chain: [...bmtNassauC.nbEdgeIds, 'ILK_NASSAU_TO_ESSEX_NB', ...bmtEssexC.nbEdgeIds, 'ILK_ESSEX_TO_WBURG_NB', ...bmtBwayBkC.nbEdgeIds, 'ILK_BWAYBK_TO_JZE_NB', ...bmtJzEastC.nbEdgeIds],
      stationIds: 'G05,G06,J12,J14,J15,J17,J20,J21,J23,J24,J27,J28,J30,M11,M16,M18,M19,M20,M21,M22,M23'.split(',').reverse(),
      carCount: 8,
      division: 'B',
      maxSpeedMph: 44,
      skipAi: true,
      description: 'Nassau St & Jamaica Elevated Skip-Stop Express • Broad St → Fulton St → Essex St → Marcy Av → Myrtle Av → Broadway Jct → Woodhaven Blvd → Jamaica Center (21 stops)',
    },
    {
      id: 'R_SB',
      routeId: 'R',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      direction: 'SB',
      directionLabel: 'Southbound Local → Bay Ridge–95 St',
      headsign: 'BAY RIDGE-95 ST',
      chain: [indQbl.sbLocId, 'ILK_QBLLOC_TO_QPLZ_SB', ...indQPlazaC.sbEdgeIds, 'ILK_QPLZ_TO_60ST_SB', astoriaSubSbId, 'ILK_AST_TO_BWLOC_SB', 'BW_SB_LOC', 'BW_CANAL_UP_SB_LOC', 'ILK_CANAL_TO_WLOW_SB', ...bmtwLowerC.sbEdgeIds, 'ILK_WLOW_TO_MONT_SB', ...bmtrMontC.sbEdgeIds, 'ILK_MONT_TO_DKOUT_SB', 'DK_SB_OUT', 'DK_OUT_TO_FA_LOC_SB', 'FA_SB_LOC', 'ILK_FA_TO_4AV_LOC_SB', bmt4AvN.sbLocId, 'ILK_4AVN_TO_4AVS_LOC_SB', bmt4AvS.sbLocId, 'ILK_59ST_TO_BR_SB', ...bayRidgeRC.sbEdgeIds],
      stationIds: [...indQblStops, ...indQPlazaStops, 'R11', 'R13', 'R14', 'R15', 'R16', 'R17', 'R18', 'R19', 'R20', 'R21', 'R22', 'R23', ...bmtwLowerStops, ...bmtrMontStops, 'R30', 'R31', ...bmt4AvNStops, ...bmt4AvSStops, ...bayRidgeRStops],
      carCount: 10,
      division: 'B',
      maxSpeedMph: 44,
      description: 'Queens Blvd, Broadway & 4th Ave 4-Track Local • Forest Hills–71 Av → Queens Plaza → Times Sq → Union Sq → Whitehall St → Montague → Atlantic Av → Bay Ridge–95 St (45 stops)',
    },
    {
      id: 'R_NB',
      routeId: 'R',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      direction: 'NB',
      directionLabel: 'Northbound Local → Forest Hills–71 Av',
      headsign: 'FOREST HILLS-71 AV',
      chain: [...bayRidgeRC.nbEdgeIds, 'ILK_BR_TO_59ST_NB', bmt4AvS.nbLocId, 'ILK_4AVS_TO_4AVN_LOC_NB', bmt4AvN.nbLocId, 'ILK_4AV_TO_FA_LOC_NB', 'FA_NB_LOC', 'FA_LOC_TO_DK_OUT_NB', 'DK_NB_OUT', 'ILK_DKOUT_TO_MONT_NB', ...bmtrMontC.nbEdgeIds, 'ILK_MONT_TO_WLOW_NB', ...bmtwLowerC.nbEdgeIds, 'ILK_WLOW_TO_CANAL_NB', 'BW_CANAL_UP_NB_LOC', 'BW_NB_LOC', 'ILK_BWLOC_TO_AST_NB', astoriaSubNbId, 'ILK_60ST_TO_QPLZ_NB', ...indQPlazaC.nbEdgeIds, 'ILK_QPLZ_TO_QBLLOC_NB', indQbl.nbLocId],
      stationIds: [...indQblStops, ...indQPlazaStops, 'R11', 'R13', 'R14', 'R15', 'R16', 'R17', 'R18', 'R19', 'R20', 'R21', 'R22', 'R23', ...bmtwLowerStops, ...bmtrMontStops, 'R30', 'R31', ...bmt4AvNStops, ...bmt4AvSStops, ...bayRidgeRStops].reverse(),
      carCount: 10,
      division: 'B',
      maxSpeedMph: 44,
      description: '4th Ave, Broadway & Queens Blvd 4-Track Local • Bay Ridge–95 St → Atlantic Av → Montague → Whitehall St → Union Sq → Times Sq → Queens Plaza → Forest Hills–71 Av (45 stops)',
    },
  ];

  for (const ms of multiTrackSpecs) {
    const shift = buildShiftFromChain(ms);
    extraShifts.push(shift);
    if (ms.skipAi) continue;
    const len = shift.totalLength;
    const count = Math.max(1, Math.min(8, Math.floor((len - 600) / 3600)));
    const step = (len - 600) / Math.max(1, count);
    for (let idx = 0; idx < count; idx++) {
      const initS = Math.round(520 + idx * step);
      if (initS > 240 && initS < len - 240) {
        extraAiSpawns.push({
          id: `AI_${ms.id}_${idx + 1}`,
          routeId: ms.routeId,
          routeColor: ms.routeColor,
          routeTextColor: ms.routeTextColor,
          edgeIds: ms.chain,
          initialS: initS,
          carCount: ms.carCount,
          maxSpeedMph: Math.min(42, ms.maxSpeedMph),
          stopStationIds: ms.stationIds,
          loop: true,
        });
      }
    }
  }

  for (const corr of extraCorridors) {
    for (const shSpec of corr.shifts) {
      const isSB = shSpec.direction === 'SB' || shSpec.direction === 'EB';
      const chain = isSB ? corr.built.sbEdgeIds : corr.built.nbEdgeIds;
      const stationIds = shSpec.stationIdsOverride
        ? shSpec.stationIdsOverride
        : isSB
          ? corr.stopIds
          : [...corr.stopIds].reverse();
      const shift = buildShiftFromChain({
        id: shSpec.id,
        routeId: shSpec.routeId,
        routeColor: corr.routeColor,
        routeTextColor: corr.routeTextColor,
        direction: shSpec.direction,
        directionLabel: shSpec.directionLabel,
        headsign: shSpec.headsign,
        chain,
        stationIds,
        carCount: corr.carCount,
        division: corr.division,
        description: shSpec.description,
      });
      extraShifts.push(shift);

      // Spawn dense AI trains every ~3.4 km along each shift (skipping Z on shared JZ track)
      if (shSpec.routeId !== 'Z') {
        const len = shift.totalLength;
        const count = Math.max(1, Math.min(8, Math.floor((len - 600) / 3400)));
        const step = (len - 600) / Math.max(1, count);
        for (let idx = 0; idx < count; idx++) {
          const initS = Math.round(450 + idx * step);
          if (initS > 240 && initS < len - 240) {
            extraAiSpawns.push({
              id: `AI_${shSpec.id}_${idx + 1}`,
              routeId: shSpec.routeId,
              routeColor: corr.routeColor,
              routeTextColor: corr.routeTextColor,
              edgeIds: chain,
              initialS: initS,
              carCount: corr.carCount,
              maxSpeedMph: Math.min(42, corr.maxSpeedMph),
              stopStationIds: stationIds,
              loop: true,
            });
          }
        }
      }
    }
  }

  // Full end-to-end definitions for the 7 extended core lines (4, 5, 6, Q, N, B, D)
  const full4StopsSB = [
    ...jeromeStops,
    '621', '626', '629', '631', '635', '640', '418', '419', '420', '423', '234', '235', '239', '250',
    ...newLotsStops,
  ];
  const full5StopsSB = [
    ...dyreWprStops,
    '621', '626', '629', '631', '635', '640', '418', '419', '420', '423', '234', '235', '239',
    '241', '242', '243', '244', '245', '246', '247',
  ];
  const full6StopsSB = [
    ...pelhamStops,
    '621', '622', '623', '624', '625', '626', '627', '628', '629', '630',
    '631', '632', '633', '634', '635', '636', '637', '638', '639', '640',
  ];
  const fullQStopsSB = [
    ...sasQStops,
    'R17', 'R20', 'Q01', 'R30', 'D24',
    ...brightonExtStops,
  ];
  const fullNStopsSB = [
    ...astoriaNStops,
    'R17', 'R20', 'Q01', 'R31',
    'R36', 'R41', 'N02', 'N03', 'N04', 'N05', 'N06', 'N07', 'N08', 'N09', 'N10', 'D43',
  ];
  const fullBStopsSB = [
    'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10', 'D11', 'D12', 'D13',
    'A14', 'A15', 'A16', 'A17', 'A18', 'A19', 'A20', 'A21', 'A22', 'A24', 'D14', 'D15', 'D16',
    'D17', 'D20', 'D21', 'D22', 'R30', 'D24',
    'D25', 'D26', 'D28', 'D31', 'D35', 'D39', 'D40',
  ];
  const fullDStopsSB = [
    'D01', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10', 'D11', 'D12', 'D13',
    'A15', 'A24', 'D14', 'D15', 'D16',
    'D17', 'D20', 'D21', 'D22', 'R31',
    'R36', 'B12', 'B13', 'B14', 'B15', 'B16', 'B17', 'B18', 'B19', 'B20', 'B21', 'B22', 'B23', 'D43',
  ];

  const extendedCoreChains = {
    '4_SB': [...jeromeC.sbEdgeIds, 'ILK_JEROME_TO_LEX_SB', 'LEX_EXP_LOW_SB', 'LEX_EXP_MAIN_SB', 'LEX_LOW_SB', 'JOR_TUBE_SB', 'JOR_BK_SB', 'EPKY_EXP_SB', 'EPKY_UTICA_SB', 'ILK_UTICA_TO_NEWLOTS_SB', ...newLotsC.sbEdgeIds],
    '4_NB': [...newLotsC.nbEdgeIds, 'ILK_NEWLOTS_TO_UTICA_NB', 'EPKY_UTICA_NB', 'EPKY_EXP_NB', 'JOR_BK_NB', 'JOR_TUBE_NB', 'LEX_LOW_NB', 'LEX_EXP_MAIN_NB', 'LEX_EXP_LOW_NB', 'ILK_LEX_TO_JEROME_NB', ...jeromeC.nbEdgeIds],
    '5_SB': [...dyreWprC.sbEdgeIds, 'ILK_WPR_TO_LEX_SB', 'LEX_EXP_LOW_SB', 'LEX_EXP_MAIN_SB', 'LEX_LOW_SB', 'JOR_TUBE_SB', 'JOR_BK_SB', 'EPKY_EXP_SB', 'ILK_EPKY_TO_NOST_SB', 'NOST_SB'],
    '5_NB': ['NOST_NB', 'ILK_NOST_TO_EPKY_NB', 'EPKY_EXP_NB', 'JOR_BK_NB', 'JOR_TUBE_NB', 'LEX_LOW_NB', 'LEX_EXP_MAIN_NB', 'LEX_EXP_LOW_NB', 'ILK_LEX_TO_WPR_NB', ...dyreWprC.nbEdgeIds],
    '6_SB': [...pelhamC.sbEdgeIds, 'ILK_PELHAM_TO_LEX_SB', 'LEX_LOC_UP_SB', 'LEX_SB_LOC'],
    '6_NB': ['LEX_NB_LOC', 'LEX_LOC_UP_NB', 'ILK_LEX_TO_PELHAM_NB', ...pelhamC.nbEdgeIds],
    Q_SB: [...sasQC.sbEdgeIds, 'ILK_SAS_TO_BW_SB', 'BW_SB_EXP', 'BW_CANAL_LOW_SB', 'MB_SOUTH_SB', 'ILK_S_TO_DK_IN_SB', 'DK_SB_IN', 'DK_IN_TO_BRIGHTON_SB', 'BRIGHTON_SB', 'ILK_BR_TO_BREXT_SB', ...brightonExtC.sbEdgeIds],
    Q_NB: [...brightonExtC.nbEdgeIds, 'ILK_BREXT_TO_BR_NB', 'BRIGHTON_NB', 'BRIGHTON_TO_DK_IN_NB', 'DK_NB_IN', 'ILK_DK_IN_TO_S_NB', 'MB_SOUTH_NB', 'BW_CANAL_LOW_NB', 'BW_NB_EXP', 'ILK_BW_TO_SAS_NB', ...sasQC.nbEdgeIds],
    N_SB: [...astoriaNC.sbEdgeIds, 'ILK_AST_TO_BW_SB', 'BW_SB_EXP', 'BW_CANAL_LOW_SB', 'MB_SOUTH_SB', 'ILK_S_TO_DK_BYP_SB', 'DK_SB_BYP', 'DK_BYP_TO_FA_EXP_SB', 'FA_SB_EXP', 'ILK_FA_TO_4AV_EXP_SB', bmt4AvN.sbExpId, 'ILK_4AVN_TO_4AVS_EXP_SB', bmt4AvS.sbExpId, 'ILK_59ST_TO_SEABEACH_SB', ...seaBeachNC.sbEdgeIds],
    N_NB: [...seaBeachNC.nbEdgeIds, 'ILK_SEABEACH_TO_59ST_NB', bmt4AvS.nbExpId, 'ILK_4AVS_TO_4AVN_EXP_NB', bmt4AvN.nbExpId, 'ILK_4AV_TO_FA_EXP_NB', 'FA_NB_EXP', 'FA_EXP_TO_DK_BYP_NB', 'DK_NB_BYP', 'ILK_DK_BYP_TO_S_NB', 'MB_SOUTH_NB', 'BW_CANAL_LOW_NB', 'BW_NB_EXP', 'ILK_BW_TO_AST_NB', ...astoriaNC.nbEdgeIds],
    B_SB: [...concourseBdC.sbEdgeIds, 'ILK_CPW_TO_IND6_SB', 'IND6_SB_EXP', 'IND_CHRYSTIE_SB', 'MB_NORTH_SB', 'ILK_N_TO_DK_IN_SB', 'DK_SB_IN', 'DK_IN_TO_BRIGHTON_SB', 'BRIGHTON_SB', 'ILK_BR_TO_BREXT_SB', ...brightonExtC.sbEdgeIds],
    B_NB: [...brightonExtC.nbEdgeIds, 'ILK_BREXT_TO_BR_NB', 'BRIGHTON_NB', 'BRIGHTON_TO_DK_IN_NB', 'DK_NB_IN', 'ILK_DK_IN_TO_N_NB', 'MB_NORTH_NB', 'IND_CHRYSTIE_NB', 'IND6_NB_EXP', 'ILK_IND6_TO_CPW_NB', ...concourseBdC.nbEdgeIds],
    D_SB: [...concourseBdC.sbEdgeIds, 'ILK_CPW_TO_IND6_SB', 'IND6_SB_EXP', 'IND_CHRYSTIE_SB', 'MB_NORTH_SB', 'ILK_N_TO_DK_BYP_SB', 'DK_SB_BYP', 'DK_BYP_TO_FA_EXP_SB', 'FA_SB_EXP', 'ILK_FA_TO_4AV_EXP_SB', bmt4AvN.sbExpId, 'ILK_36ST_TO_WESTEND_SB', ...westEndDC.sbEdgeIds],
    D_NB: [...westEndDC.nbEdgeIds, 'ILK_WESTEND_TO_36ST_NB', bmt4AvN.nbExpId, 'ILK_4AV_TO_FA_EXP_NB', 'FA_NB_EXP', 'FA_EXP_TO_DK_BYP_NB', 'DK_NB_BYP', 'ILK_DK_BYP_TO_N_NB', 'MB_NORTH_NB', 'IND_CHRYSTIE_NB', 'IND6_NB_EXP', 'ILK_IND6_TO_CPW_NB', ...concourseBdC.nbEdgeIds],
  };

  const extendedCoreShifts = [
    buildShiftFromChain({
      id: 'Q_SB',
      routeId: 'Q',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      direction: 'SB',
      directionLabel: 'Southbound → Coney Island',
      headsign: 'CONEY ISLAND-STILLWELL AV',
      chain: extendedCoreChains.Q_SB,
      stationIds: fullQStopsSB,
      carCount: 10,
      division: 'B',
      description: '2nd Ave, Broadway Express & Brighton Line • 96 St–2 Av → Times Sq → Herald Sq → Union Sq → Manhattan Bridge → DeKalb Av → Atlantic Av → Brighton Beach → Coney Island (29 stops)',
    }),
    buildShiftFromChain({
      id: 'Q_NB',
      routeId: 'Q',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      direction: 'NB',
      directionLabel: 'Northbound → 96 St–2 Av',
      headsign: '96 ST-2 AV',
      chain: extendedCoreChains.Q_NB,
      stationIds: [...fullQStopsSB].reverse(),
      carCount: 10,
      division: 'B',
      description: 'Brighton Line, Manhattan Bridge, Broadway Express & 2nd Ave • Coney Island → Brighton Beach → Atlantic Av → DeKalb Av → Bridge → Times Sq → 96 St–2 Av (29 stops)',
    }),
    buildShiftFromChain({
      id: 'N_SB',
      routeId: 'N',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      direction: 'SB',
      directionLabel: 'Southbound → Coney Island',
      headsign: 'CONEY ISLAND-STILLWELL AV',
      chain: extendedCoreChains.N_SB,
      stationIds: fullNStopsSB,
      carCount: 10,
      division: 'B',
      description: 'Astoria, Broadway Express, 4th Ave Express & Sea Beach • Astoria–Ditmars Blvd → Queensboro Plaza → Times Sq → Manhattan Bridge → DeKalb Bypass → Atlantic Av → Sea Beach → Coney Island (28 stops)',
    }),
    buildShiftFromChain({
      id: 'N_NB',
      routeId: 'N',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      direction: 'NB',
      directionLabel: 'Northbound → Astoria–Ditmars Blvd',
      headsign: 'ASTORIA-DITMARS BLVD',
      chain: extendedCoreChains.N_NB,
      stationIds: [...fullNStopsSB].reverse(),
      carCount: 10,
      division: 'B',
      description: 'Sea Beach, 4th Ave Express, Manhattan Bridge, Broadway & Astoria • Coney Island → Atlantic Av → DeKalb Bypass → Bridge → Times Sq → Queensboro Plaza → Astoria–Ditmars Blvd (28 stops)',
    }),
    buildShiftFromChain({
      id: 'B_SB',
      routeId: 'B',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Southbound → Brighton Beach',
      headsign: 'BRIGHTON BEACH',
      chain: extendedCoreChains.B_SB,
      stationIds: fullBStopsSB,
      carCount: 10,
      division: 'B',
      description: 'Concourse, Central Park West, 6th Ave Express & Brighton Express • Bedford Park Blvd → Yankee Stadium → Columbus Circle → Herald Sq → Grand St → Bridge → DeKalb Av → Brighton Beach (37 stops)',
    }),
    buildShiftFromChain({
      id: 'B_NB',
      routeId: 'B',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Northbound → Bedford Park Blvd',
      headsign: 'BEDFORD PARK BLVD',
      chain: extendedCoreChains.B_NB,
      stationIds: [...fullBStopsSB].reverse(),
      carCount: 10,
      division: 'B',
      description: 'Brighton Express, Manhattan Bridge, 6th Ave, CPW & Concourse • Brighton Beach → DeKalb Av → Bridge → Grand St → Herald Sq → Columbus Circle → Bedford Park Blvd (37 stops)',
    }),
    buildShiftFromChain({
      id: 'D_SB',
      routeId: 'D',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Southbound → Coney Island',
      headsign: 'CONEY ISLAND-STILLWELL AV',
      chain: extendedCoreChains.D_SB,
      stationIds: fullDStopsSB,
      carCount: 10,
      division: 'B',
      description: 'Concourse Express, CPW Express, 6th Ave Express, 4th Ave & West End • Norwood–205 St → 125 St → Columbus Circle → Herald Sq → Bridge → DeKalb Bypass → Atlantic Av → West End → Coney Island (36 stops)',
    }),
    buildShiftFromChain({
      id: 'D_NB',
      routeId: 'D',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Northbound → Norwood–205 St',
      headsign: 'NORWOOD-205 ST',
      chain: extendedCoreChains.D_NB,
      stationIds: [...fullDStopsSB].reverse(),
      carCount: 10,
      division: 'B',
      description: 'West End, 4th Ave Express, Manhattan Bridge, 6th Ave, CPW & Concourse • Coney Island → Atlantic Av → DeKalb Bypass → Bridge → Herald Sq → Columbus Circle → Norwood–205 St (36 stops)',
    }),
    buildShiftFromChain({
      id: '4_SB',
      routeId: '4',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Southbound Express → New Lots Av',
      headsign: 'NEW LOTS AV',
      chain: extendedCoreChains['4_SB'],
      stationIds: full4StopsSB,
      carCount: 10,
      division: 'A',
      description: 'Jerome Ave, Lexington Ave Express, Eastern Pkwy & New Lots • Woodlawn → Yankee Stadium → 125 St → Grand Central → Bowling Green → Joralemon Tube → Atlantic Av → Utica Av → New Lots Av (35 stops)',
    }),
    buildShiftFromChain({
      id: '4_NB',
      routeId: '4',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Northbound Express → Woodlawn',
      headsign: 'WOODLAWN',
      chain: extendedCoreChains['4_NB'],
      stationIds: [...full4StopsSB].reverse(),
      carCount: 10,
      division: 'A',
      description: 'New Lots, Eastern Pkwy, Lexington Ave Express & Jerome Ave • New Lots Av → Utica Av → Atlantic Av → Joralemon Tube → Grand Central → 125 St → Yankee Stadium → Woodlawn (35 stops)',
    }),
    buildShiftFromChain({
      id: '5_SB',
      routeId: '5',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Southbound Express → Flatbush Av',
      headsign: 'FLATBUSH AV-BROOKLYN COLLEGE',
      chain: extendedCoreChains['5_SB'],
      stationIds: full5StopsSB,
      carCount: 10,
      division: 'A',
      description: 'Dyre Ave, White Plains Rd, Lexington Ave Express, Eastern Pkwy & Nostrand • Eastchester–Dyre Av → E 180 St → 125 St → Grand Central → Joralemon Tube → Atlantic Av → Flatbush Av (35 stops)',
    }),
    buildShiftFromChain({
      id: '5_NB',
      routeId: '5',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Northbound Express → Eastchester–Dyre Av',
      headsign: 'EASTCHESTER-DYRE AV',
      chain: extendedCoreChains['5_NB'],
      stationIds: [...full5StopsSB].reverse(),
      carCount: 10,
      division: 'A',
      description: 'Nostrand Ave, Eastern Pkwy, Lexington Ave Express, White Plains Rd & Dyre Ave • Flatbush Av → Atlantic Av → Joralemon Tube → Grand Central → 125 St → E 180 St → Eastchester–Dyre Av (35 stops)',
    }),
    buildShiftFromChain({
      id: '6_SB',
      routeId: '6',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Southbound Local → Brooklyn Bridge',
      headsign: 'BROOKLYN BRIDGE-CITY HALL',
      chain: extendedCoreChains['6_SB'],
      stationIds: full6StopsSB,
      carCount: 10,
      division: 'A',
      description: 'Pelham & Lexington Ave Local • Pelham Bay Park → Parkchester → Hunts Point Av → 125 St → 86 St → Grand Central → Union Sq → Brooklyn Bridge–City Hall (38 stops)',
    }),
    buildShiftFromChain({
      id: '6_NB',
      routeId: '6',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Northbound Local → Pelham Bay Park',
      headsign: 'PELHAM BAY PARK',
      chain: extendedCoreChains['6_NB'],
      stationIds: [...full6StopsSB].reverse(),
      carCount: 10,
      division: 'A',
      description: 'Lexington Ave & Pelham Local • Brooklyn Bridge–City Hall → Union Sq → Grand Central → 86 St → 125 St → Hunts Point Av → Parkchester → Pelham Bay Park (38 stops)',
    }),
  ];

  // Generate full-route AI spawns across all 14 extended core shifts (Q, N, B, D, 4, 5, 6 SB & NB)
  for (const sh of extendedCoreShifts) {
    const len = sh.totalLength;
    const count = Math.max(3, Math.min(7, Math.floor((len - 800) / 3800)));
    const step = (len - 900) / count;
    const phaseBias = ['N', 'D', '5'].includes(sh.routeId) ? 1650 : 0;
    for (let idx = 0; idx < count; idx++) {
      const initS = Math.round(550 + phaseBias + idx * step);
      if (initS > 260 && initS < len - 260) {
        extraAiSpawns.push({
          id: `AI_FULL_${sh.id}_${idx + 1}`,
          routeId: sh.routeId,
          routeColor: sh.routeColor,
          routeTextColor: sh.routeTextColor,
          edgeIds: sh.edgeIds,
          initialS: initS,
          carCount: sh.carCount,
          maxSpeedMph: 42,
          stopStationIds: sh.scheduledStops.map((s) => s.stationId),
          loop: true,
        });
      }
    }
  }

  return {
    extendedCoreShifts,
    extraShifts,
    extraAiSpawns,
  };
}
