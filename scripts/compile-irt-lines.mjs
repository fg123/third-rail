/**
 * Programmatic Compiler for IRT Lexington Ave / Eastern Pkwy / Nostrand Ave (4 / 5 / 6 Trains)
 * & IRT Flushing Line (7 Train)
 * Uses official MTA GTFS shapes (4..S05R, 5..S28R, 6..S01R & 7..N35R), MTA Stations CSV coordinates,
 * GTFS schedules, smooth C1 trapezoidal grades, and exact IRL platform/double-deck layouts.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

function vAdd(a, b) {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}
function vSub(a, b) {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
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
 * Peak derivative is only 1.1765x average slope, keeping steep NYC grades <= 3.2%.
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

function findIndexAtS(spinePts, targetS) {
  let bestIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < spinePts.length; i++) {
    const d = Math.abs(spinePts[i].s - targetS);
    if (d < bestDiff) {
      bestDiff = d;
      bestIdx = i;
    }
  }
  return bestIdx;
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
    const y = yFn(p.s, totalS);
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
      y: yFn(p.s, totalS),
      z: p.z,
    }))
  );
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
  const count = Math.max(10, Math.round(totalLen / stepM));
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
  for (let pass = 0; pass < 2; pass++) {
    const next = cur.map((p) => ({ ...p }));
    for (let i = 2; i < cur.length - 2; i++) {
      next[i].x = 0.22 * cur[i - 1].x + 0.56 * cur[i].x + 0.22 * cur[i + 1].x;
      next[i].z = 0.22 * cur[i - 1].z + 0.56 * cur[i].z + 0.22 * cur[i + 1].z;
    }
    cur = next;
  }
  return recomputeS(cur);
}

function buildCubicHermite3D(p0, t0, p1, t1, steps = 36, scaleFactor = 0.42, recomputeS) {
  const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z);
  const scale = dist * scaleFactor;
  const raw = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const u2 = u * u;
    const u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    raw.push({
      x: h00 * p0.x + h10 * (t0.x * scale) + h01 * p1.x + h11 * (t1.x * scale),
      y: h00 * p0.y + h10 * (t0.y * scale) + h01 * p1.y + h11 * (t1.y * scale),
      z: h00 * p0.z + h10 * (t0.z * scale) + h01 * p1.z + h11 * (t1.z * scale),
    });
  }
  return recomputeS(raw);
}

async function loadGtfsShapesXZ(gtfsDir, shapeIds, toXZ) {
  const txt = await fs.readFile(path.join(gtfsDir, 'shapes.txt'), 'utf8');
  const lines = txt.trim().split(/\r?\n/);
  const wanted = new Set(shapeIds);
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

export async function appendIrt6And7Lines(ctx) {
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

  const registerEdge = (edge) => {
    edges.push(edge);
    edgeById.set(edge.id, edge);
  };

  const gtfsShapes = await loadGtfsShapesXZ(
    gtfsDir,
    ['4..S05R', '5..S28R', '6..S01R', '7..N35R'],
    toXZ
  );

  // =========================================================================
  // 1. IRT 4 / 5 / 6 CORRIDOR: 125 St (Harlem) -> Lower Manhattan -> Joralemon St Tube ->
  //    Brooklyn (Borough Hall, Nevins St, Atlantic Av-Barclays Ctr, Franklin Av,
  //    Crown Hts-Utica Av on 4 & Nostrand Ave Branch to Flatbush Av-Brooklyn College on 5)
  // =========================================================================
  const lexIdsSB = [
    '621', '622', '623', '624', '625',
    '626', '627', '628', '629', '630', '631', '632', '633',
    '634', '635', '636', '637', '638', '639', '640',
  ];
  const lowerManhIdsSB = ['418', '419', '420'];
  const bklynMainIdsSB = ['423', '234', '235', '236', '237', '238', '239', '248', '249', '250'];
  const nostrandIdsSB = ['241', '242', '243', '244', '245', '246', '247'];
  const allMainIds = [...lexIdsSB, ...lowerManhIdsSB, ...bklynMainIdsSB];
  const mainCoords = allMainIds.map((id) => ({ id, xz: stXZ(id), name: stName(id) }));

  const raw4Shape = gtfsShapes.get('4..S05R');
  let raw4Segment = raw4Shape;
  if (raw4Shape && raw4Shape.length > 400) {
    const findClosest = (xz) => {
      let best = 0;
      let d2 = Infinity;
      raw4Shape.forEach((p, idx) => {
        const cur = (p.x - xz.x) ** 2 + (p.z - xz.z) ** 2;
        if (cur < d2) {
          d2 = cur;
          best = idx;
        }
      });
      return best;
    };
    const iStart = findClosest(mainCoords[0].xz); // 621 (125 St)
    const iEnd = findClosest(mainCoords[mainCoords.length - 1].xz); // 250 (Crown Hts-Utica Av)
    raw4Segment = raw4Shape.slice(Math.min(iStart, iEnd), Math.max(iStart, iEnd) + 1);
  }

  const irtMainSpine2D = buildUniformResampledSpine(
    raw4Segment && raw4Segment.length > 40 ? raw4Segment : mainCoords.map((c) => c.xz),
    340,
    300,
    recomputeS,
    8
  );

  const mainS = new Map();
  for (const c of mainCoords) {
    mainS.set(c.id, projectStationSOntoSpine(irtMainSpine2D, c.xz));
  }

  const s630 = mainS.get('630'); // 51 St
  const s631 = mainS.get('631'); // Grand Central-42 St
  const s635 = mainS.get('635'); // 14 St-Union Sq
  const s637 = mainS.get('637'); // Bleecker St
  const s640 = mainS.get('640'); // Brooklyn Bridge-City Hall
  const s418 = mainS.get('418'); // Fulton St
  const s420 = mainS.get('420'); // Bowling Green
  const s423 = mainS.get('423'); // Borough Hall
  const s234 = mainS.get('234'); // Nevins St
  const s235 = mainS.get('235'); // Atlantic Av-Barclays Ctr
  const s239 = mainS.get('239'); // Franklin Av-Medgar Evers College
  const s250 = mainS.get('250'); // Crown Hts-Utica Av

  // Boundary indices along the 22.25 km 125 St -> Crown Hts-Utica Av spine
  const idxLexDeckSplit = findIndexAtS(irtMainSpine2D, s630 + 115);
  const idxLexSouthEnd = findIndexAtS(irtMainSpine2D, s640 + 280);
  const idxJorTubeStart = findIndexAtS(irtMainSpine2D, s420 + 125);
  const idxJorTubeEnd = findIndexAtS(irtMainSpine2D, s423 - 135);
  const idxEpkyStart = findIndexAtS(irtMainSpine2D, (s423 + s234) * 0.5);
  const idxEpkySplit = findIndexAtS(irtMainSpine2D, s239 + 145);

  const sLexDeckSplit = irtMainSpine2D[idxLexDeckSplit].s;
  const sLexSouthEnd = irtMainSpine2D[idxLexSouthEnd].s;
  const sJorTubeStart = irtMainSpine2D[idxJorTubeStart].s;
  const sJorTubeEnd = irtMainSpine2D[idxJorTubeEnd].s;
  const sJorMid = (sJorTubeStart + sJorTubeEnd) * 0.5;
  const sEpkyStart = irtMainSpine2D[idxEpkyStart].s;
  const sEpkySplit = irtMainSpine2D[idxEpkySplit].s;

  // Vertical elevation functions:
  // - 125 St..51 St: Upper Local (+3.5m) over Lower Express (-4.0m)
  // - Grand Central: +3.5m (clears 7 line at -12.5m)
  // - 14 St-Union Sq: +2.5m (clears L at -7.8m)
  // - Bleecker..Brooklyn Bridge: +5.8m (clears BMT Canal Bridge at -2.6m & J/Z at -11.5m)
  // - Fulton..Bowling Green: descends smoothly to -7.0m
  // - Joralemon St East River Tubes: dives to -26.0m under East River
  // - Borough Hall..Nevins..Atlantic..Utica: -5.5m (clears BMT DeKalb +2.0m & BMT Brighton/4th Av +4.0m by >= 7.5m!)
  const yLexLocal = (s) => {
    if (s <= s631) return 3.5;
    if (s <= s635) return rampScalar(s, s631 + 120, s635 - 120, 3.5, 2.5);
    return rampScalar(s, s635 + 120, s637 - 120, 2.5, 5.8);
  };
  const latLexLocal = (s) => {
    if (s <= s630 + 130) return 2.4;
    return rampScalar(s, s630 + 130, s630 + 300, 2.4, 9.2);
  };
  const yIrtMainExpress = (s) => {
    if (s < s631 - 115) return rampScalar(s, s630 + 280, s631 - 115, -4.0, 3.5);
    if (s <= sLexSouthEnd) return yLexLocal(s);
    if (s <= sJorTubeStart) return rampScalar(s, sLexSouthEnd, sJorTubeStart, 5.8, -6.5);
    if (s <= sJorMid) return rampScalar(s, sJorTubeStart, sJorMid, -6.5, -26.0);
    if (s <= sJorTubeEnd) return rampScalar(s, sJorMid, sJorTubeEnd, -26.0, -5.5);
    return -5.5;
  };
  const latIrtMainExpress = (s) => {
    if (s <= sLexSouthEnd) return 2.4;
    if (s <= s420 - 135) return 2.4;
    if (s <= sJorTubeStart) return rampScalar(s, s420 - 135, s420 - 85, 2.4, 3.8);
    if (s <= sJorTubeEnd) return 3.8; // Joralemon twin cast-iron tubes + Borough Hall / Bowling Green island clearance
    if (s <= sEpkyStart) return rampScalar(s, s423 + 100, sEpkyStart, 3.8, 2.4);
    return 2.4;
  };
  const latEpkyLocal = () => 9.2;

  const lexSpineLocal = spineWithY(irtMainSpine2D, yLexLocal, recomputeS);
  const irtMainSpineExp = spineWithY(irtMainSpine2D, yIrtMainExpress, recomputeS);

  // 1a. Lexington Ave Trunk Edges (125 St -> Brooklyn Bridge-City Hall)
  const lexLocUpSbPts = buildOffsetSlice(
    irtMainSpine2D,
    0,
    idxLexDeckSplit,
    2.4,
    yLexLocal,
    false,
    recomputeS
  );
  const lexLocUpNbPts = buildOffsetSlice(
    irtMainSpine2D,
    0,
    idxLexDeckSplit,
    -2.4,
    yLexLocal,
    true,
    recomputeS
  );
  const lexSbLocPts = buildOffsetSlice(
    irtMainSpine2D,
    idxLexDeckSplit,
    idxLexSouthEnd,
    (s) => latLexLocal(s),
    yLexLocal,
    false,
    recomputeS
  );
  const lexNbLocPts = buildOffsetSlice(
    irtMainSpine2D,
    idxLexDeckSplit,
    idxLexSouthEnd,
    (s) => -latLexLocal(s),
    yLexLocal,
    true,
    recomputeS
  );
  const lexExpLowSbPts = buildOffsetSlice(
    irtMainSpine2D,
    0,
    idxLexDeckSplit,
    2.4,
    yIrtMainExpress,
    false,
    recomputeS
  );
  const lexExpLowNbPts = buildOffsetSlice(
    irtMainSpine2D,
    0,
    idxLexDeckSplit,
    -2.4,
    yIrtMainExpress,
    true,
    recomputeS
  );
  const lexExpMainSbPts = buildOffsetSlice(
    irtMainSpine2D,
    idxLexDeckSplit,
    idxLexSouthEnd,
    2.4,
    yIrtMainExpress,
    false,
    recomputeS
  );
  const lexExpMainNbPts = buildOffsetSlice(
    irtMainSpine2D,
    idxLexDeckSplit,
    idxLexSouthEnd,
    -2.4,
    yIrtMainExpress,
    true,
    recomputeS
  );

  // 1b. Lower Manhattan (Fulton St, Wall St, Bowling Green) + Joralemon St East River Tubes + Borough Hall
  const lexLowSbPts = buildOffsetSlice(
    irtMainSpine2D,
    idxLexSouthEnd,
    idxJorTubeStart,
    latIrtMainExpress,
    yIrtMainExpress,
    false,
    recomputeS
  );
  const lexLowNbPts = buildOffsetSlice(
    irtMainSpine2D,
    idxLexSouthEnd,
    idxJorTubeStart,
    (s) => -latIrtMainExpress(s),
    yIrtMainExpress,
    true,
    recomputeS
  );
  const jorTubeSbPts = buildOffsetSlice(
    irtMainSpine2D,
    idxJorTubeStart,
    idxJorTubeEnd,
    latIrtMainExpress,
    yIrtMainExpress,
    false,
    recomputeS
  );
  const jorTubeNbPts = buildOffsetSlice(
    irtMainSpine2D,
    idxJorTubeStart,
    idxJorTubeEnd,
    (s) => -latIrtMainExpress(s),
    yIrtMainExpress,
    true,
    recomputeS
  );
  const jorBkSbPts = buildOffsetSlice(
    irtMainSpine2D,
    idxJorTubeEnd,
    idxEpkyStart,
    latIrtMainExpress,
    yIrtMainExpress,
    false,
    recomputeS
  );
  const jorBkNbPts = buildOffsetSlice(
    irtMainSpine2D,
    idxJorTubeEnd,
    idxEpkyStart,
    (s) => -latIrtMainExpress(s),
    yIrtMainExpress,
    true,
    recomputeS
  );

  // 1c. Eastern Parkway 4-Track Trunk (Nevins St -> Atlantic Av-Barclays Ctr -> Franklin Av)
  //     & Eastern Parkway East (Franklin Av -> Nostrand Av -> Kingston Av -> Crown Hts-Utica Av)
  const epkyExpSbPts = buildOffsetSlice(
    irtMainSpine2D,
    idxEpkyStart,
    idxEpkySplit,
    2.4,
    yIrtMainExpress,
    false,
    recomputeS
  );
  const epkyExpNbPts = buildOffsetSlice(
    irtMainSpine2D,
    idxEpkyStart,
    idxEpkySplit,
    -2.4,
    yIrtMainExpress,
    true,
    recomputeS
  );
  const epkyLocSbPts = buildOffsetSlice(
    irtMainSpine2D,
    idxEpkyStart,
    irtMainSpine2D.length - 1,
    latEpkyLocal,
    yIrtMainExpress,
    false,
    recomputeS
  );
  const epkyLocNbPts = buildOffsetSlice(
    irtMainSpine2D,
    idxEpkyStart,
    irtMainSpine2D.length - 1,
    (s) => -latEpkyLocal(s),
    yIrtMainExpress,
    true,
    recomputeS
  );
  const epkyUticaSbPts = buildOffsetSlice(
    irtMainSpine2D,
    idxEpkySplit,
    irtMainSpine2D.length - 1,
    2.4,
    yIrtMainExpress,
    false,
    recomputeS
  );
  const epkyUticaNbPts = buildOffsetSlice(
    irtMainSpine2D,
    idxEpkySplit,
    irtMainSpine2D.length - 1,
    -2.4,
    yIrtMainExpress,
    true,
    recomputeS
  );

  // 1d. IRT Nostrand Avenue Line (5 Train: diverges south of Franklin Av -> Flatbush Av-Brooklyn College)
  const nostCoords = nostrandIdsSB.map((id) => ({ id, xz: stXZ(id), name: stName(id) }));
  const raw5Shape = gtfsShapes.get('5..S28R');
  let raw5NostSegment = null;
  if (raw5Shape && raw5Shape.length > 580) {
    const findClosest5 = (xz) => {
      let best = 0;
      let d2 = Infinity;
      raw5Shape.forEach((p, idx) => {
        const cur = (p.x - xz.x) ** 2 + (p.z - xz.z) ** 2;
        if (cur < d2) {
          d2 = cur;
          best = idx;
        }
      });
      return best;
    };
    const i241 = findClosest5(nostCoords[0].xz); // 241 (President St)
    const i247 = findClosest5(nostCoords[nostCoords.length - 1].xz); // 247 (Flatbush Av)
    raw5NostSegment = raw5Shape.slice(i241, i247 + 1);
  }
  const nostSpine2D = buildUniformResampledSpine(
    raw5NostSegment && raw5NostSegment.length > 5 ? raw5NostSegment : nostCoords.map((c) => c.xz),
    115,
    280,
    recomputeS,
    8
  );
  const nostS = new Map();
  for (const c of nostCoords) {
    nostS.set(c.id, projectStationSOntoSpine(nostSpine2D, c.xz));
  }
  const yNostrand = () => -11.5;
  const nostSpine3D = spineWithY(nostSpine2D, yNostrand, recomputeS);

  const nostSbPts = buildOffsetSlice(
    nostSpine2D,
    0,
    nostSpine2D.length - 1,
    2.4,
    yNostrand,
    false,
    recomputeS
  );
  const nostNbPts = buildOffsetSlice(
    nostSpine2D,
    0,
    nostSpine2D.length - 1,
    -2.4,
    yNostrand,
    true,
    recomputeS
  );

  // Real-life Rogers Junction vertical profile helper: stays flat across the Eastern Pkwy turnout
  // before descending into Nostrand Ave (zero floor/ceiling clipping across EPKY tracks!).
  const reprofileConnectorY = (pts, y0, y1, f0, f1) => {
    const total = Math.max(1e-3, pts[pts.length - 1].s);
    const out = pts.map((p) => {
      const f = p.s / total;
      let y;
      if (f <= f0) y = y0;
      else if (f >= f1) y = y1;
      else {
        const u = (f - f0) / Math.max(1e-4, f1 - f0);
        const s3 = u * u * (3 - 2 * u);
        y = y0 + (y1 - y0) * s3;
      }
      return { ...p, y: Number(y.toFixed(3)) };
    });
    return recomputeS(out);
  };

  // Tangent-matched Hermite junction connectors from Eastern Pkwy Express (idxEpkySplit) into Nostrand Ave (5 Train)
  const epkySbEndPt = epkyExpSbPts[epkyExpSbPts.length - 1];
  const epkySbEndTan = vNorm(vSub(epkySbEndPt, epkyExpSbPts[epkyExpSbPts.length - 2]));
  const nostSbStartPt = nostSbPts[0];
  const nostSbStartTan = vNorm(vSub(nostSbPts[1], nostSbStartPt));
  const jctNostSbPts = reprofileConnectorY(
    buildCubicHermite3D(
      epkySbEndPt,
      epkySbEndTan,
      nostSbStartPt,
      nostSbStartTan,
      64,
      0.55,
      recomputeS
    ),
    epkySbEndPt.y,
    nostSbStartPt.y,
    0.50,
    1.0
  );

  const nostNbEndPt = nostNbPts[nostNbPts.length - 1];
  const nostNbEndTan = vNorm(vSub(nostNbEndPt, nostNbPts[nostNbPts.length - 2]));
  const epkyNbStartPt = epkyExpNbPts[0];
  const epkyNbStartTan = vNorm(vSub(epkyExpNbPts[1], epkyNbStartPt));
  const jctNostNbPts = reprofileConnectorY(
    buildCubicHermite3D(
      nostNbEndPt,
      nostNbEndTan,
      epkyNbStartPt,
      epkyNbStartTan,
      64,
      0.55,
      recomputeS
    ),
    nostNbEndPt.y,
    epkyNbStartPt.y,
    0.0,
    0.47
  );

  const irtMainEdges = [
    {
      id: 'LEX_LOC_UP_SB',
      bundleId: 'IRT_LEX_LOC_UP',
      name: 'Lexington Ave SB Local (Upper Deck)',
      laneIndex: 0,
      laneCount: 2,
      structure: 'cut_and_cover',
      points: lexLocUpSbPts,
      maxSpeedMph: 42,
      nextEdgeIds: ['LEX_SB_LOC'],
      prevEdgeIds: [],
    },
    {
      id: 'LEX_LOC_UP_NB',
      bundleId: 'IRT_LEX_LOC_UP',
      name: 'Lexington Ave NB Local (Upper Deck)',
      laneIndex: 1,
      laneCount: 2,
      structure: 'cut_and_cover',
      points: lexLocUpNbPts,
      maxSpeedMph: 42,
      nextEdgeIds: [],
      prevEdgeIds: ['LEX_NB_LOC'],
    },
    {
      id: 'LEX_SB_LOC',
      bundleId: 'IRT_LEX_TRUNK',
      name: 'Lexington Ave SB Local',
      laneIndex: 0,
      laneCount: 4,
      structure: 'cut_and_cover',
      points: lexSbLocPts,
      maxSpeedMph: 42,
      nextEdgeIds: [],
      prevEdgeIds: ['LEX_LOC_UP_SB'],
    },
    {
      id: 'LEX_EXP_LOW_SB',
      bundleId: 'IRT_LEX_EXP_LOW',
      name: 'Lexington Ave SB Express (Lower Deck)',
      laneIndex: 0,
      laneCount: 2,
      structure: 'cut_and_cover',
      points: lexExpLowSbPts,
      maxSpeedMph: 50,
      nextEdgeIds: ['LEX_EXP_MAIN_SB'],
      prevEdgeIds: [],
    },
    {
      id: 'LEX_EXP_MAIN_SB',
      bundleId: 'IRT_LEX_TRUNK',
      name: 'Lexington Ave SB Express',
      laneIndex: 1,
      laneCount: 4,
      structure: 'cut_and_cover',
      points: lexExpMainSbPts,
      maxSpeedMph: 48,
      nextEdgeIds: ['LEX_LOW_SB'],
      prevEdgeIds: ['LEX_EXP_LOW_SB'],
    },
    {
      id: 'LEX_EXP_MAIN_NB',
      bundleId: 'IRT_LEX_TRUNK',
      name: 'Lexington Ave NB Express',
      laneIndex: 2,
      laneCount: 4,
      structure: 'cut_and_cover',
      points: lexExpMainNbPts,
      maxSpeedMph: 48,
      nextEdgeIds: ['LEX_EXP_LOW_NB'],
      prevEdgeIds: ['LEX_LOW_NB'],
    },
    {
      id: 'LEX_EXP_LOW_NB',
      bundleId: 'IRT_LEX_EXP_LOW',
      name: 'Lexington Ave NB Express (Lower Deck)',
      laneIndex: 1,
      laneCount: 2,
      structure: 'cut_and_cover',
      points: lexExpLowNbPts,
      maxSpeedMph: 50,
      nextEdgeIds: [],
      prevEdgeIds: ['LEX_EXP_MAIN_NB'],
    },
    {
      id: 'LEX_NB_LOC',
      bundleId: 'IRT_LEX_TRUNK',
      name: 'Lexington Ave NB Local',
      laneIndex: 3,
      laneCount: 4,
      structure: 'cut_and_cover',
      points: lexNbLocPts,
      maxSpeedMph: 42,
      nextEdgeIds: ['LEX_LOC_UP_NB'],
      prevEdgeIds: [],
    },
    {
      id: 'LEX_LOW_SB',
      bundleId: 'IRT_LEX_LOWER',
      name: 'Lower Broadway / Financial District SB (4/5)',
      laneIndex: 0,
      laneCount: 2,
      structure: 'cut_and_cover',
      points: lexLowSbPts,
      maxSpeedMph: 40,
      nextEdgeIds: ['JOR_TUBE_SB'],
      prevEdgeIds: ['LEX_EXP_MAIN_SB'],
    },
    {
      id: 'LEX_LOW_NB',
      bundleId: 'IRT_LEX_LOWER',
      name: 'Lower Broadway / Financial District NB (4/5)',
      laneIndex: 1,
      laneCount: 2,
      structure: 'cut_and_cover',
      points: lexLowNbPts,
      maxSpeedMph: 40,
      nextEdgeIds: ['LEX_EXP_MAIN_NB'],
      prevEdgeIds: ['JOR_TUBE_NB'],
    },
    {
      id: 'JOR_TUBE_SB',
      bundleId: 'IRT_JORALEMON_TUBE',
      name: 'Joralemon St East River Tube SB (4/5)',
      laneIndex: 0,
      laneCount: 1,
      structure: 'bored_tube',
      points: jorTubeSbPts,
      maxSpeedMph: 42,
      nextEdgeIds: ['JOR_BK_SB'],
      prevEdgeIds: ['LEX_LOW_SB'],
    },
    {
      id: 'JOR_TUBE_NB',
      bundleId: 'IRT_JORALEMON_TUBE',
      name: 'Joralemon St East River Tube NB (4/5)',
      laneIndex: 0,
      laneCount: 1,
      structure: 'bored_tube',
      points: jorTubeNbPts,
      maxSpeedMph: 42,
      nextEdgeIds: ['LEX_LOW_NB'],
      prevEdgeIds: ['JOR_BK_NB'],
    },
    {
      id: 'JOR_BK_SB',
      bundleId: 'IRT_JORALEMON_BK',
      name: 'Joralemon / Fulton Mall SB (Borough Hall)',
      laneIndex: 0,
      laneCount: 2,
      structure: 'cut_and_cover',
      points: jorBkSbPts,
      maxSpeedMph: 36,
      nextEdgeIds: ['EPKY_EXP_SB'],
      prevEdgeIds: ['JOR_TUBE_SB'],
    },
    {
      id: 'JOR_BK_NB',
      bundleId: 'IRT_JORALEMON_BK',
      name: 'Joralemon / Fulton Mall NB (Borough Hall)',
      laneIndex: 1,
      laneCount: 2,
      structure: 'cut_and_cover',
      points: jorBkNbPts,
      maxSpeedMph: 36,
      nextEdgeIds: ['JOR_TUBE_NB'],
      prevEdgeIds: ['EPKY_EXP_NB'],
    },
    {
      id: 'EPKY_LOC_SB',
      bundleId: 'IRT_EPKY_TRUNK',
      name: 'Eastern Parkway SB Local (2/3)',
      laneIndex: 0,
      laneCount: 4,
      structure: 'cut_and_cover',
      points: epkyLocSbPts,
      maxSpeedMph: 40,
      nextEdgeIds: [],
      prevEdgeIds: [],
    },
    {
      id: 'EPKY_EXP_SB',
      bundleId: 'IRT_EPKY_TRUNK',
      name: 'Eastern Parkway SB Express (4/5)',
      laneIndex: 1,
      laneCount: 4,
      structure: 'cut_and_cover',
      points: epkyExpSbPts,
      maxSpeedMph: 46,
      nextEdgeIds: ['EPKY_UTICA_SB', 'ILK_EPKY_TO_NOST_SB'],
      prevEdgeIds: ['JOR_BK_SB'],
    },
    {
      id: 'EPKY_EXP_NB',
      bundleId: 'IRT_EPKY_TRUNK',
      name: 'Eastern Parkway NB Express (4/5)',
      laneIndex: 2,
      laneCount: 4,
      structure: 'cut_and_cover',
      points: epkyExpNbPts,
      maxSpeedMph: 46,
      nextEdgeIds: ['JOR_BK_NB'],
      prevEdgeIds: ['EPKY_UTICA_NB', 'ILK_NOST_TO_EPKY_NB'],
    },
    {
      id: 'EPKY_LOC_NB',
      bundleId: 'IRT_EPKY_TRUNK',
      name: 'Eastern Parkway NB Local (2/3)',
      laneIndex: 3,
      laneCount: 4,
      structure: 'cut_and_cover',
      points: epkyLocNbPts,
      maxSpeedMph: 40,
      nextEdgeIds: [],
      prevEdgeIds: [],
    },
    {
      id: 'EPKY_UTICA_SB',
      bundleId: 'IRT_EPKY_EAST',
      name: 'Eastern Parkway East SB Express (4 to Utica Av)',
      laneIndex: 1,
      laneCount: 4,
      structure: 'cut_and_cover',
      points: epkyUticaSbPts,
      maxSpeedMph: 45,
      nextEdgeIds: [],
      prevEdgeIds: ['EPKY_EXP_SB'],
    },
    {
      id: 'EPKY_UTICA_NB',
      bundleId: 'IRT_EPKY_EAST',
      name: 'Eastern Parkway East NB Express (4 from Utica Av)',
      laneIndex: 2,
      laneCount: 4,
      structure: 'cut_and_cover',
      points: epkyUticaNbPts,
      maxSpeedMph: 45,
      nextEdgeIds: ['EPKY_EXP_NB'],
      prevEdgeIds: [],
    },
    {
      id: 'ILK_EPKY_TO_NOST_SB',
      bundleId: 'IRT_NOSTRAND_JCT',
      name: 'Rogers Junction Flyover SB (5 to Nostrand Ave)',
      laneIndex: 0,
      laneCount: 1,
      structure: 'cut_and_cover',
      points: jctNostSbPts,
      maxSpeedMph: 25,
      nextEdgeIds: ['NOST_SB'],
      prevEdgeIds: ['EPKY_EXP_SB'],
    },
    {
      id: 'ILK_NOST_TO_EPKY_NB',
      bundleId: 'IRT_NOSTRAND_JCT',
      name: 'Rogers Junction Flyover NB (5 from Nostrand Ave)',
      laneIndex: 0,
      laneCount: 1,
      structure: 'cut_and_cover',
      points: jctNostNbPts,
      maxSpeedMph: 25,
      nextEdgeIds: ['EPKY_EXP_NB'],
      prevEdgeIds: ['NOST_NB'],
    },
    {
      id: 'NOST_SB',
      bundleId: 'IRT_NOSTRAND',
      name: 'Nostrand Ave SB (2/5 to Flatbush Av)',
      laneIndex: 0,
      laneCount: 2,
      structure: 'cut_and_cover',
      points: nostSbPts,
      maxSpeedMph: 40,
      nextEdgeIds: [],
      prevEdgeIds: ['ILK_EPKY_TO_NOST_SB'],
    },
    {
      id: 'NOST_NB',
      bundleId: 'IRT_NOSTRAND',
      name: 'Nostrand Ave NB (2/5 from Flatbush Av)',
      laneIndex: 1,
      laneCount: 2,
      structure: 'cut_and_cover',
      points: nostNbPts,
      maxSpeedMph: 40,
      nextEdgeIds: ['ILK_NOST_TO_EPKY_NB'],
      prevEdgeIds: [],
    },
  ];

  for (const ie of irtMainEdges) {
    registerEdge({
      id: ie.id,
      bundleId: ie.bundleId,
      name: ie.name,
      laneIndex: ie.laneIndex,
      laneCount: ie.laneCount,
      structure: ie.structure,
      maxSpeedMph: ie.maxSpeedMph,
      length: ie.points[ie.points.length - 1].s,
      points: ie.points,
      nextEdgeIds: ie.nextEdgeIds,
      prevEdgeIds: ie.prevEdgeIds,
    });
  }

  // 1e. Build Stations along Lexington Ave (125 St -> Brooklyn Bridge), Lower Manhattan, & Eastern Parkway
  const lexExpressIslands = new Set(['640', '635', '631']);
  const lexTwoLevelExpress = new Set(['621', '626', '629']);
  const epkyExpressIslands = new Set(['234', '235', '239', '250']);
  const epkyLocalSides = new Set(['236', '237', '238', '248', '249']);
  const platLen = 183.5;

  for (const c of mainCoords) {
    const sc = mainS.get(c.id);
    const yc = Number(
      (sc <= sLexSouthEnd ? yLexLocal(sc) : yIrtMainExpress(sc)).toFixed(2)
    );

    if (lexExpressIslands.has(c.id)) {
      const pW = buildPlatformCenterline(lexSpineLocal, sc, 5.8, platLen);
      const pE = buildPlatformCenterline(lexSpineLocal, sc, -5.8, platLen);
      stations.push({
        id: c.id,
        gtfsStopId: c.id,
        name: c.name,
        division: 'A',
        line: 'IRT Lexington Ave',
        routes: ['4', '5', '6'],
        tileTrimColor: '#00933C',
        columnColor: '#1E5B3E',
        style: c.id === '635' ? 'union_green' : 'bmt_local',
        busyness: c.id === '631' || c.id === '635' ? 0.96 : 0.85,
        center: { x: c.xz.x, y: yc, z: c.xz.z },
        platforms: [
          { id: `${c.id}_P_SB`, name: 'Downtown / Brooklyn', type: 'island', width: 3.8, height: 1.12, length: platLen, centerPoints: pW, wallSide: 'none' },
          { id: `${c.id}_P_NB`, name: 'Uptown / Bronx', type: 'island', width: 3.8, height: 1.12, length: platLen, centerPoints: pE, wallSide: 'none' },
        ],
        stops: [
          makeStopBinding('LEX_SB_LOC', pW, c.xz),
          makeStopBinding('LEX_EXP_MAIN_SB', pW, c.xz),
          makeStopBinding('LEX_EXP_MAIN_NB', pE, c.xz),
          makeStopBinding('LEX_NB_LOC', pE, c.xz),
        ],
      });
    } else if (lexTwoLevelExpress.has(c.id)) {
      // 125 St (621), 86 St (626) & 59 St (629): Upper Local (+3.5m) + Lower Express (-4.0m) -> RIGHT doors!
      const pW = buildPlatformCenterline(lexSpineLocal, sc, 6.02, platLen);
      const pE = buildPlatformCenterline(lexSpineLocal, sc, -6.02, platLen);
      const pExpW = buildPlatformCenterline(irtMainSpineExp, sc, 6.02, platLen);
      const pExpE = buildPlatformCenterline(irtMainSpineExp, sc, -6.02, platLen);
      stations.push({
        id: c.id,
        gtfsStopId: c.id,
        name: c.name,
        division: 'A',
        line: 'IRT Lexington Ave (2-Level Express/Local)',
        routes: ['4', '5', '6'],
        tileTrimColor: '#00933C',
        columnColor: '#1E5B3E',
        style: 'bmt_local',
        busyness: 0.92,
        center: { x: c.xz.x, y: yc, z: c.xz.z },
        platforms: [
          { id: `${c.id}_P_SB`, name: 'Downtown Local (Upper)', type: 'side', width: 4.2, height: 1.12, length: platLen, centerPoints: pW, wallSide: 'right' },
          { id: `${c.id}_P_NB`, name: 'Uptown Local (Upper)', type: 'side', width: 4.2, height: 1.12, length: platLen, centerPoints: pE, wallSide: 'left' },
          { id: `${c.id}_P_EXP_SB`, name: 'Downtown Express (Lower)', type: 'side', width: 4.2, height: 1.12, length: platLen, centerPoints: pExpW, wallSide: 'right' },
          { id: `${c.id}_P_EXP_NB`, name: 'Uptown Express (Lower)', type: 'side', width: 4.2, height: 1.12, length: platLen, centerPoints: pExpE, wallSide: 'left' },
        ],
        stops: [
          makeStopBinding('LEX_LOC_UP_SB', pW, c.xz),
          makeStopBinding('LEX_LOC_UP_NB', pE, c.xz),
          makeStopBinding('LEX_EXP_LOW_SB', pExpW, c.xz),
          makeStopBinding('LEX_EXP_LOW_NB', pExpE, c.xz),
        ],
      });
    } else if (lexIdsSB.includes(c.id)) {
      const isUpperTight = sc <= sLexDeckSplit;
      const latOff = isUpperTight ? 6.02 : 12.82;
      const sbEdgeId = isUpperTight ? 'LEX_LOC_UP_SB' : 'LEX_SB_LOC';
      const nbEdgeId = isUpperTight ? 'LEX_LOC_UP_NB' : 'LEX_NB_LOC';
      const pW = buildPlatformCenterline(lexSpineLocal, sc, latOff, platLen);
      const pE = buildPlatformCenterline(lexSpineLocal, sc, -latOff, platLen);
      stations.push({
        id: c.id,
        gtfsStopId: c.id,
        name: c.name,
        division: 'A',
        line: isUpperTight ? 'IRT Lexington Ave (Upper Local Deck)' : 'IRT Lexington Ave',
        routes: ['6'],
        tileTrimColor: '#00933C',
        columnColor: '#1E5B3E',
        style: 'bmt_local',
        busyness: c.id === '625' || c.id === '639' || c.id === '630' ? 0.82 : 0.68,
        center: { x: c.xz.x, y: yc, z: c.xz.z },
        platforms: [
          { id: `${c.id}_P_SB`, name: 'Downtown Local', type: 'side', width: 4.2, height: 1.12, length: platLen, centerPoints: pW, wallSide: 'right' },
          { id: `${c.id}_P_NB`, name: 'Uptown Local', type: 'side', width: 4.2, height: 1.12, length: platLen, centerPoints: pE, wallSide: 'left' },
        ],
        stops: [
          makeStopBinding(sbEdgeId, pW, c.xz),
          makeStopBinding(nbEdgeId, pE, c.xz),
        ],
      });
    } else if (c.id === '418' || c.id === '419') {
      // Fulton St (418) & Wall St (419): 2-track Lower Broadway SIDE platforms -> RIGHT doors!
      const pW = buildPlatformCenterline(irtMainSpineExp, sc, 6.02, platLen);
      const pE = buildPlatformCenterline(irtMainSpineExp, sc, -6.02, platLen);
      stations.push({
        id: c.id,
        gtfsStopId: c.id,
        name: c.name,
        division: 'A',
        line: 'IRT Lexington Ave (Lower Broadway)',
        routes: ['4', '5'],
        tileTrimColor: '#00933C',
        columnColor: '#1E5B3E',
        style: 'bmt_local',
        busyness: 0.92,
        center: { x: c.xz.x, y: yc, z: c.xz.z },
        platforms: [
          { id: `${c.id}_P_SB`, name: 'Southbound → Brooklyn', type: 'side', width: 4.2, height: 1.12, length: platLen, centerPoints: pW, wallSide: 'right' },
          { id: `${c.id}_P_NB`, name: 'Uptown → Bronx', type: 'side', width: 4.2, height: 1.12, length: platLen, centerPoints: pE, wallSide: 'left' },
        ],
        stops: [
          makeStopBinding('LEX_LOW_SB', pW, c.xz),
          makeStopBinding('LEX_LOW_NB', pE, c.xz),
        ],
      });
    } else if (c.id === '420' || c.id === '423') {
      // Bowling Green (420) & Borough Hall (423): center island between +/-3.8m tracks -> LEFT doors!
      const sbEdge = c.id === '420' ? 'LEX_LOW_SB' : 'JOR_BK_SB';
      const nbEdge = c.id === '420' ? 'LEX_LOW_NB' : 'JOR_BK_NB';
      const pIsl = buildPlatformCenterline(irtMainSpineExp, sc, 0, platLen);
      stations.push({
        id: c.id,
        gtfsStopId: c.id,
        name: c.name,
        division: 'A',
        line: c.id === '420' ? 'IRT Lexington Ave' : 'IRT Eastern Parkway',
        routes: ['4', '5'],
        tileTrimColor: '#00933C',
        columnColor: '#1E5B3E',
        style: 'union_green',
        busyness: 0.91,
        center: { x: c.xz.x, y: yc, z: c.xz.z },
        platforms: [
          { id: `${c.id}_P_ISL`, name: 'Island Platform', type: 'island', width: 4.6, height: 1.12, length: platLen, centerPoints: pIsl, wallSide: 'none' },
        ],
        stops: [
          makeStopBinding(sbEdge, pIsl, c.xz),
          makeStopBinding(nbEdge, pIsl, c.xz),
        ],
      });
    } else if (epkyExpressIslands.has(c.id)) {
      // Nevins St (234), Atlantic Av-Barclays Ctr (235), Franklin Av (239) & Crown Hts-Utica Av (250):
      // 4-track Eastern Parkway express stations with twin islands at +/-5.8m -> RIGHT doors for 4/5 Express!
      const sbExpEdge = c.id === '250' ? 'EPKY_UTICA_SB' : 'EPKY_EXP_SB';
      const nbExpEdge = c.id === '250' ? 'EPKY_UTICA_NB' : 'EPKY_EXP_NB';
      const pS = buildPlatformCenterline(irtMainSpineExp, sc, 5.8, platLen);
      const pN = buildPlatformCenterline(irtMainSpineExp, sc, -5.8, platLen);
      stations.push({
        id: c.id,
        gtfsStopId: c.id,
        name: c.id === '235' ? 'Atlantic Av–Barclays Ctr (IRT)' : c.name,
        division: 'A',
        line: 'IRT Eastern Parkway',
        routes: c.id === '250' ? ['3', '4'] : ['2', '3', '4', '5'],
        tileTrimColor: '#00933C',
        columnColor: '#1E5B3E',
        style: c.id === '235' ? 'atlantic_modern' : 'union_green',
        busyness: c.id === '235' || c.id === '250' ? 0.95 : 0.86,
        center: { x: c.xz.x, y: yc, z: c.xz.z },
        platforms: [
          { id: `${c.id}_P_SB`, name: 'Brooklyn Express / Local', type: 'island', width: 3.8, height: 1.12, length: platLen, centerPoints: pS, wallSide: 'none' },
          { id: `${c.id}_P_NB`, name: 'Manhattan Express / Local', type: 'island', width: 3.8, height: 1.12, length: platLen, centerPoints: pN, wallSide: 'none' },
        ],
        stops: [
          makeStopBinding('EPKY_LOC_SB', pS, c.xz),
          makeStopBinding(sbExpEdge, pS, c.xz),
          makeStopBinding(nbExpEdge, pN, c.xz),
          makeStopBinding('EPKY_LOC_NB', pN, c.xz),
        ],
      });
    } else if (epkyLocalSides.has(c.id)) {
      // Bergen St (236), Grand Army Plaza (237), Eastern Pkwy-Brooklyn Museum (238), Nostrand Av (248), Kingston Av (249):
      // Visible local stations along Eastern Parkway!
      const pS = buildPlatformCenterline(irtMainSpineExp, sc, 12.82, platLen);
      const pN = buildPlatformCenterline(irtMainSpineExp, sc, -12.82, platLen);
      stations.push({
        id: c.id,
        gtfsStopId: c.id,
        name: c.name,
        division: 'A',
        line: 'IRT Eastern Parkway Local',
        routes: ['2', '3'],
        tileTrimColor: '#EE352E',
        columnColor: '#7F1D1D',
        style: 'bmt_local',
        busyness: 0.72,
        center: { x: c.xz.x, y: yc, z: c.xz.z },
        platforms: [
          { id: `${c.id}_P_SB`, name: 'Eastbound Local', type: 'side', width: 4.2, height: 1.12, length: platLen, centerPoints: pS, wallSide: 'right' },
          { id: `${c.id}_P_NB`, name: 'Manhattan Local', type: 'side', width: 4.2, height: 1.12, length: platLen, centerPoints: pN, wallSide: 'left' },
        ],
        stops: [
          makeStopBinding('EPKY_LOC_SB', pS, c.xz),
          makeStopBinding('EPKY_LOC_NB', pN, c.xz),
        ],
      });
    }
  }

  // 1f. Build Nostrand Avenue Branch Stations (241 President St -> 247 Flatbush Av-Brooklyn College)
  for (const c of nostCoords) {
    const sc = nostS.get(c.id);
    const yc = -11.5;
    if (c.id === '241') {
      // President St-Medgar Evers College: single center island platform -> LEFT doors!
      const pIsl = buildPlatformCenterline(nostSpine3D, sc, 0, platLen);
      stations.push({
        id: c.id,
        gtfsStopId: c.id,
        name: c.name,
        division: 'A',
        line: 'IRT Nostrand Ave',
        routes: ['2', '5'],
        tileTrimColor: '#00933C',
        columnColor: '#1E5B3E',
        style: 'bmt_local',
        busyness: 0.78,
        center: { x: c.xz.x, y: yc, z: c.xz.z },
        platforms: [
          { id: '241_P_ISL', name: 'Nostrand Island Platform', type: 'island', width: 2.0, height: 1.12, length: platLen, centerPoints: pIsl, wallSide: 'none' },
        ],
        stops: [
          makeStopBinding('NOST_SB', pIsl, c.xz),
          makeStopBinding('NOST_NB', pIsl, c.xz),
        ],
      });
    } else {
      // Sterling St (242), Winthrop St (243), Church Av (244), Beverly Rd (245), Newkirk Av (246), Flatbush Av-Brooklyn College (247):
      // 2-track side platforms -> RIGHT doors!
      const pW = buildPlatformCenterline(nostSpine3D, sc, 6.02, platLen);
      const pE = buildPlatformCenterline(nostSpine3D, sc, -6.02, platLen);
      stations.push({
        id: c.id,
        gtfsStopId: c.id,
        name: c.name,
        division: 'A',
        line: 'IRT Nostrand Ave',
        routes: ['2', '5'],
        tileTrimColor: '#00933C',
        columnColor: '#1E5B3E',
        style: c.id === '247' ? 'atlantic_modern' : 'bmt_local',
        busyness: c.id === '244' || c.id === '247' ? 0.92 : 0.76,
        center: { x: c.xz.x, y: yc, z: c.xz.z },
        platforms: [
          { id: `${c.id}_P_SB`, name: 'Southbound → Flatbush Av', type: 'side', width: 4.2, height: 1.12, length: platLen, centerPoints: pW, wallSide: 'right' },
          { id: `${c.id}_P_NB`, name: 'Northbound → Manhattan / Bronx', type: 'side', width: 4.2, height: 1.12, length: platLen, centerPoints: pE, wallSide: 'left' },
        ],
        stops: [
          makeStopBinding('NOST_SB', pW, c.xz),
          makeStopBinding('NOST_NB', pE, c.xz),
        ],
      });
    }
  }

  // =========================================================================
  // 2. IRT 7 TRAIN (FLUSHING LINE: 34 St-Hudson Yards <-> Flushing-Main St, 22 Stations)
  // =========================================================================
  const flushIdsEB = [
    '726', '725', '724', '723', '721', '720', '719', '718', '716', '715', '714',
    '713', '712', '711', '710', '709', '708', '707', '706', '705', '702', '701',
  ];
  const flushCoords = flushIdsEB.map((id) => ({ id, xz: stXZ(id), name: stName(id) }));

  const raw7Shape = gtfsShapes.get('7..N35R');
  const flushSpine2D = buildUniformResampledSpine(
    raw7Shape && raw7Shape.length > 100 ? raw7Shape : flushCoords.map((c) => c.xz),
    280,
    280,
    recomputeS,
    8
  );

  const flushS = new Map();
  for (const c of flushCoords) {
    flushS.set(c.id, projectStationSOntoSpine(flushSpine2D, c.xz));
  }

  const s723 = flushS.get('723');
  const s721 = flushS.get('721');
  const s720 = flushS.get('720');
  const s719 = flushS.get('719');
  const s718 = flushS.get('718');
  const s716 = flushS.get('716');
  const s702 = flushS.get('702');
  const s701 = flushS.get('701');
  const sSteinwayMid = (s723 + s721) * 0.5;

  const idxTubeStart = findIndexAtS(flushSpine2D, s723 + 125);
  const idxLicStart = findIndexAtS(flushSpine2D, s721 - 125);
  const idxPortalWStart = findIndexAtS(flushSpine2D, s720 + 115);
  const idxCsqStart = findIndexAtS(flushSpine2D, s719 - 115);
  const idxQbpEnter = findIndexAtS(flushSpine2D, s718 - 120);
  const idxQbpExit = findIndexAtS(flushSpine2D, s718 + 120);
  const idxQnsStart = findIndexAtS(flushSpine2D, s716 - 260);
  const idxPortalEStart = findIndexAtS(flushSpine2D, s702 + 120);
  const idxFlushEndStart = findIndexAtS(flushSpine2D, s701 - 135);

  const sTubeStart = flushSpine2D[idxTubeStart].s;
  const sLicStart = flushSpine2D[idxLicStart].s;
  const sPortalWStart = flushSpine2D[idxPortalWStart].s;
  const sCsqStart = flushSpine2D[idxCsqStart].s;
  const sQbpEnter = flushSpine2D[idxQbpEnter].s;
  const sQbpExit = flushSpine2D[idxQbpExit].s;
  const sQnsStart = flushSpine2D[idxQnsStart].s;
  const sPortalEStart = flushSpine2D[idxPortalEStart].s;
  const sFlushEndStart = flushSpine2D[idxFlushEndStart].s;

  const sCsqExit = s719 + 115;
  const sQbpInVertDone = sCsqExit + (sQbpEnter - sCsqExit) * 0.6;
  const sQbpOutLatDone = sQbpExit + 250;

  const yFlushingBase = (s) => {
    if (s <= sTubeStart) return -12.5;
    if (s <= sSteinwayMid) return rampScalar(s, sTubeStart, sSteinwayMid, -12.5, -24.5);
    if (s <= sLicStart) return rampScalar(s, sSteinwayMid, sLicStart, -24.5, -4.5);
    if (s <= sPortalWStart) return rampScalar(s, s721 + 110, s720 - 110, -4.5, -2.0);
    if (s <= sCsqStart) return rampScalar(s, sPortalWStart, sCsqStart, -2.0, 11.5);
    if (s <= sCsqExit) return 11.5;
    if (s >= sQnsStart && s <= sPortalEStart) return 12.5;
    if (s > sPortalEStart) return rampScalar(s, sPortalEStart, sFlushEndStart, 12.5, -3.0);
    return 12.5;
  };

  const yFlushingEB = (s) => {
    if (s > sCsqExit && s < sQbpEnter) return rampScalar(s, sCsqExit, sQbpInVertDone, 11.5, 16.0);
    if (s >= sQbpEnter && s <= sQbpExit) return 16.0;
    if (s > sQbpExit && s < sQnsStart) return rampScalar(s, sQbpOutLatDone, sQnsStart, 16.0, 12.5);
    return yFlushingBase(s);
  };

  const yFlushingWB = (s) => {
    if (s > sCsqExit && s < sQbpEnter) return rampScalar(s, sCsqExit, sQbpInVertDone, 11.5, 9.5);
    if (s >= sQbpEnter && s <= sQbpExit) return 9.5;
    if (s > sQbpExit && s < sQnsStart) return rampScalar(s, sQbpOutLatDone, sQnsStart, 9.5, 12.5);
    return yFlushingBase(s);
  };

  const latFlushingEB = (s) => {
    if (s <= sTubeStart) return 3.9;
    if (s <= sLicStart) return rampScalar(s, sTubeStart, sLicStart, 3.9, 3.2);
    if (s <= sCsqExit) return 3.2;
    if (s <= sQbpEnter) return rampScalar(s, sQbpInVertDone, sQbpEnter, 3.2, 3.8);
    if (s <= sQbpExit) return 3.8;
    if (s <= sQnsStart) return rampScalar(s, sQbpExit, sQbpOutLatDone, 3.8, 6.4);
    if (s <= sPortalEStart) return 6.4;
    if (s <= sFlushEndStart) return rampScalar(s, sPortalEStart, sFlushEndStart, 6.4, 3.9);
    return 3.9;
  };

  const latFlushingWB = (s) => {
    if (s <= sTubeStart) return -3.9;
    if (s <= sLicStart) return rampScalar(s, sTubeStart, sLicStart, -3.9, -3.2);
    if (s <= sCsqExit) return -3.2;
    if (s <= sQbpEnter) return rampScalar(s, sQbpInVertDone, sQbpEnter, -3.2, 3.8);
    if (s <= sQbpExit) return 3.8;
    if (s <= sQnsStart) return rampScalar(s, sQbpExit, sQbpOutLatDone, 3.8, -6.4);
    if (s <= sPortalEStart) return -6.4;
    if (s <= sFlushEndStart) return rampScalar(s, sPortalEStart, sFlushEndStart, -6.4, -3.9);
    return -3.9;
  };

  const flushSpineEB3D = spineWithY(flushSpine2D, yFlushingEB, recomputeS);
  const flushSpineWB3D = spineWithY(flushSpine2D, yFlushingWB, recomputeS);

  const segDefs = [
    { key: 'MANH', a: 0, b: idxTubeStart, structure: 'cut_and_cover', laneCount: 2, maxSpeed: 40, name: 'Flushing Manhattan Deep', bundle: 'IRT_7_MANH' },
    { key: 'STEINWAY', a: idxTubeStart, b: idxLicStart, structure: 'bored_tube', laneCount: 1, maxSpeed: 40, name: 'Steinway East River Tubes', bundle: 'IRT_7_STEINWAY' },
    { key: 'LIC', a: idxLicStart, b: idxPortalWStart, structure: 'cut_and_cover', laneCount: 2, maxSpeed: 38, name: 'Vernon / Hunters Point Tunnel', bundle: 'IRT_7_LIC' },
    { key: 'PORTAL_W', a: idxPortalWStart, b: idxCsqStart, structure: 'portal', laneCount: 2, maxSpeed: 22, name: 'Hunters Point Elevated Portal Curve', bundle: 'IRT_7_PORTAL_W' },
    { key: 'EL_CSQ', a: idxCsqStart, b: idxQbpEnter, structure: 'elevated', laneCount: 2, maxSpeed: 25, name: 'Court Sq / 23rd St Viaduct', bundle: 'IRT_7_CSQ' },
    { key: 'EL_QBP', a: idxQbpEnter, b: idxQbpExit, structure: 'elevated', laneCount: 2, maxSpeed: 30, name: 'Queensboro Plaza Double-Deck', bundleUp: 'IRT_7_QBP_UP', bundleLo: 'IRT_7_QBP_LO' },
    { key: 'EL_QBP_OUT', a: idxQbpExit, b: idxQnsStart, structure: 'elevated', laneCount: 2, maxSpeed: 32, name: 'Sunnyside Viaduct Ramp', bundle: 'IRT_7_QBP_OUT' },
    { key: 'EL_QNS', a: idxQnsStart, b: idxPortalEStart, structure: 'elevated', laneCount: 3, maxSpeed: 45, name: 'Queens Blvd / Roosevelt Elevated Viaduct', bundle: 'IRT_7_QNS' },
    { key: 'PORTAL_E', a: idxPortalEStart, b: idxFlushEndStart, structure: 'portal', laneCount: 2, maxSpeed: 35, name: 'Flushing Portal East', bundle: 'IRT_7_PORTAL_E' },
    { key: 'FLUSH', a: idxFlushEndStart, b: flushSpine2D.length - 1, structure: 'cut_and_cover', laneCount: 2, maxSpeed: 35, name: 'Flushing–Main St Terminal', bundle: 'IRT_7_FLUSH' },
  ];

  const flushEbChain = [];
  const flushWbChain = [];
  for (let idx = 0; idx < segDefs.length; idx++) {
    const seg = segDefs[idx];
    const ebId = `FL7_${seg.key}_EB`;
    const wbId = `FL7_${seg.key}_WB`;
    const ebPts = buildOffsetSlice(flushSpine2D, seg.a, seg.b, latFlushingEB, yFlushingEB, false, recomputeS);
    const wbPts = buildOffsetSlice(flushSpine2D, seg.a, seg.b, latFlushingWB, yFlushingWB, true, recomputeS);

    registerEdge({
      id: ebId,
      bundleId: seg.bundleUp ?? seg.bundle,
      name: `${seg.name} EB`,
      laneIndex: 0,
      laneCount: seg.laneCount,
      structure: seg.structure,
      maxSpeedMph: seg.maxSpeed,
      length: ebPts[ebPts.length - 1].s,
      points: ebPts,
      nextEdgeIds: idx < segDefs.length - 1 ? [`FL7_${segDefs[idx + 1].key}_EB`] : [],
      prevEdgeIds: idx > 0 ? [`FL7_${segDefs[idx - 1].key}_EB`] : [],
    });
    flushEbChain.push(ebId);

    registerEdge({
      id: wbId,
      bundleId: seg.bundleLo ?? seg.bundle,
      name: `${seg.name} WB`,
      laneIndex: seg.bundleLo ? 0 : seg.laneCount === 1 ? 0 : seg.laneCount - 1,
      laneCount: seg.laneCount,
      structure: seg.structure,
      maxSpeedMph: seg.maxSpeed,
      length: wbPts[wbPts.length - 1].s,
      points: wbPts,
      nextEdgeIds: idx > 0 ? [`FL7_${segDefs[idx - 1].key}_WB`] : [],
      prevEdgeIds: idx < segDefs.length - 1 ? [`FL7_${segDefs[idx + 1].key}_WB`] : [],
    });
    flushWbChain.unshift(wbId);
  }

  const nwUpPts = buildOffsetSlice(flushSpine2D, idxQbpEnter, idxQbpExit, -3.8, yFlushingEB, false, recomputeS);
  registerEdge({
    id: 'NW_QBP_UP_EB',
    bundleId: 'IRT_7_QBP_UP',
    name: 'Astoria N/W Queensboro Plaza Upper',
    laneIndex: 1,
    laneCount: 2,
    structure: 'elevated',
    maxSpeedMph: 30,
    length: nwUpPts[nwUpPts.length - 1].s,
    points: nwUpPts,
    nextEdgeIds: [],
    prevEdgeIds: [],
  });
  const nwLoPts = buildOffsetSlice(flushSpine2D, idxQbpEnter, idxQbpExit, -3.8, yFlushingWB, true, recomputeS);
  registerEdge({
    id: 'NW_QBP_LO_WB',
    bundleId: 'IRT_7_QBP_LO',
    name: 'Astoria N/W Queensboro Plaza Lower',
    laneIndex: 1,
    laneCount: 2,
    structure: 'elevated',
    maxSpeedMph: 30,
    length: nwLoPts[nwLoPts.length - 1].s,
    points: nwLoPts,
    nextEdgeIds: [],
    prevEdgeIds: [],
  });

  const elExpPts = buildOffsetSlice(
    flushSpine2D,
    idxQnsStart,
    idxPortalEStart,
    0,
    yFlushingBase,
    false,
    recomputeS
  );
  registerEdge({
    id: 'FL7_EL_EXP_EB',
    bundleId: 'IRT_7_QNS',
    name: 'Queens Elevated Center Express',
    laneIndex: 1,
    laneCount: 3,
    structure: 'elevated',
    maxSpeedMph: 50,
    length: elExpPts[elExpPts.length - 1].s,
    points: elExpPts,
    nextEdgeIds: [],
    prevEdgeIds: [],
  });

  const elevatedStationIds = new Set([
    '719', '718', '716', '715', '714', '713', '712',
    '711', '710', '709', '708', '707', '706', '705', '702',
  ]);
  const expressIslandQueensIds = new Set(['712', '707']);
  const express7Ids = new Set(['726', '725', '724', '723', '721', '720', '719', '718', '712', '707', '702', '701']);

  const edgeForStationS = (s, dir) => {
    const idx = findIndexAtS(flushSpine2D, s);
    for (const seg of segDefs) {
      if (idx >= seg.a && idx <= seg.b) {
        return `FL7_${seg.key}_${dir}`;
      }
    }
    return `FL7_FLUSH_${dir}`;
  };

  for (const c of flushCoords) {
    const sc = flushS.get(c.id);
    const yc = Number(yFlushingEB(sc).toFixed(2));
    const isEl = elevatedStationIds.has(c.id);
    const ebEdgeId = edgeForStationS(sc, 'EB');
    const wbEdgeId = edgeForStationS(sc, 'WB');
    const stRoutes = express7Ids.has(c.id) ? ['7', '<7>'] : ['7'];

    if (c.id === '718') {
      const pQbpUp = buildPlatformCenterline(flushSpineEB3D, sc, 0, platLen);
      const pQbpLo = buildPlatformCenterline(flushSpineWB3D, sc, 0, platLen);
      stations.push({
        id: '718',
        gtfsStopId: '718',
        name: c.name,
        division: 'A',
        line: 'IRT Flushing / BMT Astoria (Double-Deck)',
        routes: ['7', '<7>', 'N', 'W'],
        tileTrimColor: '#B933AD',
        columnColor: '#6D28D9',
        style: 'bmt_local',
        busyness: 0.94,
        center: { x: c.xz.x, y: 16.0, z: c.xz.z },
        isElevated: true,
        platforms: [
          { id: '718_P_UP', name: 'Upper Level (To Flushing / Astoria)', type: 'island', width: 4.6, height: 1.12, length: platLen, centerPoints: pQbpUp, wallSide: 'none' },
          { id: '718_P_LO', name: 'Lower Level (To Manhattan)', type: 'island', width: 4.6, height: 1.12, length: platLen, centerPoints: pQbpLo, wallSide: 'none' },
        ],
        stops: [
          makeStopBinding('FL7_EL_QBP_EB', pQbpUp, c.xz),
          makeStopBinding('FL7_EL_QBP_WB', pQbpLo, c.xz),
        ],
      });
    } else if (c.id === '719') {
      const pS = buildPlatformCenterline(flushSpineEB3D, sc, 6.7, platLen);
      const pN = buildPlatformCenterline(flushSpineWB3D, sc, -6.7, platLen);
      stations.push({
        id: '719',
        gtfsStopId: '719',
        name: c.name,
        division: 'A',
        line: 'IRT Flushing (Elevated)',
        routes: stRoutes,
        tileTrimColor: '#B933AD',
        columnColor: '#6D28D9',
        style: 'bmt_local',
        busyness: 0.9,
        center: { x: c.xz.x, y: yc, z: c.xz.z },
        isElevated: true,
        platforms: [
          { id: '719_P_EB', name: 'Eastbound → Flushing', type: 'side', width: 4.0, height: 1.12, length: platLen, centerPoints: pS, wallSide: 'right' },
          { id: '719_P_WB', name: 'Westbound → Manhattan', type: 'side', width: 4.0, height: 1.12, length: platLen, centerPoints: pN, wallSide: 'left' },
        ],
        stops: [
          makeStopBinding(ebEdgeId, pS, c.xz),
          makeStopBinding(wbEdgeId, pN, c.xz),
        ],
      });
    } else if (expressIslandQueensIds.has(c.id)) {
      const pS = buildPlatformCenterline(flushSpineEB3D, sc, 3.2, platLen);
      const pN = buildPlatformCenterline(flushSpineWB3D, sc, -3.2, platLen);
      stations.push({
        id: c.id,
        gtfsStopId: c.id,
        name: c.name,
        division: 'A',
        line: 'IRT Flushing Express (Elevated)',
        routes: stRoutes,
        tileTrimColor: '#B933AD',
        columnColor: '#6D28D9',
        style: 'bmt_local',
        busyness: 0.92,
        center: { x: c.xz.x, y: yc, z: c.xz.z },
        isElevated: true,
        platforms: [
          { id: `${c.id}_P_EB`, name: 'Eastbound Local/Express', type: 'island', width: 3.4, height: 1.12, length: platLen, centerPoints: pS, wallSide: 'none' },
          { id: `${c.id}_P_WB`, name: 'Westbound Local/Express', type: 'island', width: 3.4, height: 1.12, length: platLen, centerPoints: pN, wallSide: 'none' },
        ],
        stops: [
          makeStopBinding(ebEdgeId, pS, c.xz),
          makeStopBinding(wbEdgeId, pN, c.xz),
        ],
      });
    } else if (isEl) {
      const pS = buildPlatformCenterline(flushSpineEB3D, sc, 9.8, platLen);
      const pN = buildPlatformCenterline(flushSpineWB3D, sc, -9.8, platLen);
      stations.push({
        id: c.id,
        gtfsStopId: c.id,
        name: c.name,
        division: 'A',
        line: 'IRT Flushing (Elevated)',
        routes: stRoutes,
        tileTrimColor: '#B933AD',
        columnColor: '#6D28D9',
        style: 'bmt_local',
        busyness: c.id === '702' ? 0.85 : 0.7,
        center: { x: c.xz.x, y: yc, z: c.xz.z },
        isElevated: true,
        platforms: [
          { id: `${c.id}_P_EB`, name: 'Eastbound → Flushing', type: 'side', width: 3.8, height: 1.12, length: platLen, centerPoints: pS, wallSide: 'right' },
          { id: `${c.id}_P_WB`, name: 'Westbound → Manhattan', type: 'side', width: 3.8, height: 1.12, length: platLen, centerPoints: pN, wallSide: 'left' },
        ],
        stops: [
          makeStopBinding(ebEdgeId, pS, c.xz),
          makeStopBinding(wbEdgeId, pN, c.xz),
        ],
      });
    } else if (c.id === '721' || c.id === '720') {
      const pS = buildPlatformCenterline(flushSpineEB3D, sc, 6.85, platLen);
      const pN = buildPlatformCenterline(flushSpineWB3D, sc, -6.85, platLen);
      stations.push({
        id: c.id,
        gtfsStopId: c.id,
        name: c.name,
        division: 'A',
        line: 'IRT Flushing',
        routes: stRoutes,
        tileTrimColor: '#B933AD',
        columnColor: '#5B21B6',
        style: 'ind_local',
        busyness: 0.82,
        center: { x: c.xz.x, y: yc, z: c.xz.z },
        isElevated: false,
        platforms: [
          { id: `${c.id}_P_EB`, name: 'Eastbound → Flushing', type: 'side', width: 4.2, height: 1.12, length: platLen, centerPoints: pS, wallSide: 'right' },
          { id: `${c.id}_P_WB`, name: 'Westbound → Manhattan', type: 'side', width: 4.2, height: 1.12, length: platLen, centerPoints: pN, wallSide: 'left' },
        ],
        stops: [
          makeStopBinding(ebEdgeId, pS, c.xz),
          makeStopBinding(wbEdgeId, pN, c.xz),
        ],
      });
    } else {
      const pIsland = buildPlatformCenterline(flushSpineEB3D, sc, 0, platLen);
      stations.push({
        id: c.id,
        gtfsStopId: c.id,
        name: c.name,
        division: 'A',
        line: 'IRT Flushing',
        routes: stRoutes,
        tileTrimColor: '#B933AD',
        columnColor: '#5B21B6',
        style: c.id === '726' ? 'atlantic_modern' : 'ind_local',
        busyness: c.id === '725' || c.id === '723' || c.id === '701' ? 0.96 : 0.84,
        center: { x: c.xz.x, y: yc, z: c.xz.z },
        isElevated: false,
        platforms: [
          { id: `${c.id}_P_ISL`, name: 'Flushing Island Platform', type: 'island', width: 4.8, height: 1.12, length: platLen, centerPoints: pIsland, wallSide: 'none' },
        ],
        stops: [
          makeStopBinding(ebEdgeId, pIsland, c.xz),
          makeStopBinding(wbEdgeId, pIsland, c.xz),
        ],
      });
    }
  }

  // =========================================================================
  // 3. SHIFTS & AI TRAFFIC FOR 4 / 5 / 6 / 7 TRAINS
  // =========================================================================
  const stationById = new Map(stations.map((st) => [st.id, st]));

  const buildIrtShift = ({
    id,
    routeId,
    routeColor,
    routeTextColor,
    direction,
    directionLabel,
    headsign,
    chain,
    stationIds,
    carCount,
    description,
  }) => {
    const dirNum = direction === 'SB' || direction === 'EB' ? '1' : '0';
    const gtfsMap = gtfsDurations.get(`${routeId}_${dirNum}`)?.map;

    let cursorS = 0;
    const edgeOffsets = new Map();
    for (const eid of chain) {
      edgeOffsets.set(eid, cursorS);
      cursorS += edgeById.get(eid).length;
    }

    const scheduledStops = [];
    let firstGtfsOffset = null;
    let fallbackTime = 0;

    for (let i = 0; i < stationIds.length; i++) {
      const sid = stationIds[i];
      const st = stationById.get(sid);
      const bind = st.stops.find((b) => edgeOffsets.has(b.edgeId));
      if (!bind) throw new Error(`Shift ${id} missing stop binding for station ${sid}`);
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
      } else if (!gtfsEntry) {
        const prevS = scheduledStops[i - 1].pathS;
        const distM = Math.max(150, pathS - prevS);
        const avgMs = routeId === '4' || routeId === '5' ? 14.5 : 10.8;
        const segRunSec = Math.round(distM / avgMs + 16);
        arrSec = scheduledStops[i - 1].scheduledDepartureSec + segRunSec;
        depSec = arrSec + 18;
      }
      if (i > 0 && scheduledStops[i - 1].scheduledDepartureSec >= arrSec) {
        const prevS = scheduledStops[i - 1].pathS;
        const distM = Math.max(150, pathS - prevS);
        const segRunSec = Math.round(distM / 11.2 + 12);
        arrSec = scheduledStops[i - 1].scheduledDepartureSec + segRunSec;
        depSec = arrSec + 18;
      }
      fallbackTime = depSec + 75;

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

    return {
      id,
      routeId,
      routeColor,
      routeTextColor,
      direction,
      directionLabel,
      headsign,
      carCount,
      division: 'A',
      carLengthM: 15.65,
      carWidthM: 2.72,
      edgeIds: chain,
      totalLength: Number(cursorS.toFixed(2)),
      scheduledStops,
      totalDurationSec: scheduledStops[scheduledStops.length - 1]?.scheduledArrivalSec ?? 1200,
      description,
    };
  };

  const lexIdsNB = [...lexIdsSB].reverse();
  const route4IdsSB = ['621', '626', '629', '631', '635', '640', '418', '419', '420', '423', '234', '235', '239', '250'];
  const route4IdsNB = [...route4IdsSB].reverse();
  const route5IdsSB = ['621', '626', '629', '631', '635', '640', '418', '419', '420', '423', '234', '235', '239', '241', '242', '243', '244', '245', '246', '247'];
  const route5IdsNB = [...route5IdsSB].reverse();
  const flushIdsWB = [...flushIdsEB].reverse();

  const chain4SB = ['LEX_EXP_LOW_SB', 'LEX_EXP_MAIN_SB', 'LEX_LOW_SB', 'JOR_TUBE_SB', 'JOR_BK_SB', 'EPKY_EXP_SB', 'EPKY_UTICA_SB'];
  const chain4NB = ['EPKY_UTICA_NB', 'EPKY_EXP_NB', 'JOR_BK_NB', 'JOR_TUBE_NB', 'LEX_LOW_NB', 'LEX_EXP_MAIN_NB', 'LEX_EXP_LOW_NB'];
  const chain5SB = ['LEX_EXP_LOW_SB', 'LEX_EXP_MAIN_SB', 'LEX_LOW_SB', 'JOR_TUBE_SB', 'JOR_BK_SB', 'EPKY_EXP_SB', 'ILK_EPKY_TO_NOST_SB', 'NOST_SB'];
  const chain5NB = ['NOST_NB', 'ILK_NOST_TO_EPKY_NB', 'EPKY_EXP_NB', 'JOR_BK_NB', 'JOR_TUBE_NB', 'LEX_LOW_NB', 'LEX_EXP_MAIN_NB', 'LEX_EXP_LOW_NB'];
  const epkyLocIdsSB = ['234', '235', '236', '237', '238', '239', '248', '249', '250'];
  const epkyLocIdsNB = [...epkyLocIdsSB].reverse();

  const irtShifts = [
    buildIrtShift({
      id: '4_SB',
      routeId: '4',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Southbound Express → Brooklyn',
      headsign: 'CROWN HTS-UTICA AV',
      chain: chain4SB,
      stationIds: route4IdsSB,
      carCount: 10,
      description: 'Lexington Ave & Eastern Pkwy Express • 125 St → Grand Central → Fulton/Bowling Green → Joralemon Tube → Borough Hall → Atlantic Av → Crown Hts–Utica Av (14 stops)',
    }),
    buildIrtShift({
      id: '4_NB',
      routeId: '4',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Northbound Express → Harlem / Bronx',
      headsign: 'WOODLAWN',
      chain: chain4NB,
      stationIds: route4IdsNB,
      carCount: 10,
      description: 'Eastern Pkwy & Lexington Ave Express • Crown Hts–Utica Av → Atlantic Av → Joralemon Tube → Bowling Green → Grand Central → 125 St (14 stops)',
    }),
    buildIrtShift({
      id: '5_SB',
      routeId: '5',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Southbound Express → Flatbush Av',
      headsign: 'FLATBUSH AV-BROOKLYN COLLEGE',
      chain: chain5SB,
      stationIds: route5IdsSB,
      carCount: 10,
      description: 'Lexington Ave, Eastern Pkwy & Nostrand Ave • 125 St → Grand Central → Joralemon Tube → Atlantic Av → Franklin Av → Flatbush Av–Brooklyn College (20 stops)',
    }),
    buildIrtShift({
      id: '5_NB',
      routeId: '5',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Northbound Express → Harlem / Bronx',
      headsign: 'EASTCHESTER-DYRE AV',
      chain: chain5NB,
      stationIds: route5IdsNB,
      carCount: 10,
      description: 'Nostrand Ave, Eastern Pkwy & Lexington Ave • Flatbush Av–Brooklyn College → Franklin Av → Atlantic Av → Joralemon Tube → Grand Central → 125 St (20 stops)',
    }),
    buildIrtShift({
      id: '6_SB',
      routeId: '6',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      direction: 'SB',
      directionLabel: 'Southbound → Brooklyn Bridge',
      headsign: 'BROOKLYN BRIDGE-CITY HALL',
      chain: ['LEX_LOC_UP_SB', 'LEX_SB_LOC'],
      stationIds: lexIdsSB,
      carCount: 10,
      description: 'Lexington Ave Local • 125 St → 86 St → Grand Central → Union Sq → Canal St → Brooklyn Bridge–City Hall (20 stops)',
    }),
    buildIrtShift({
      id: '6_NB',
      routeId: '6',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      direction: 'NB',
      directionLabel: 'Northbound → 125 St / Pelham',
      headsign: 'PELHAM BAY PARK',
      chain: ['LEX_NB_LOC', 'LEX_LOC_UP_NB'],
      stationIds: lexIdsNB,
      carCount: 10,
      description: 'Lexington Ave Local • Brooklyn Bridge–City Hall → Canal St → Union Sq → Grand Central → 86 St → 125 St (20 stops)',
    }),
    buildIrtShift({
      id: '7_EB',
      routeId: '7',
      routeColor: '#B933AD',
      routeTextColor: '#FFFFFF',
      direction: 'EB',
      directionLabel: 'Eastbound → Flushing–Main St',
      headsign: 'FLUSHING-MAIN ST',
      chain: flushEbChain,
      stationIds: flushIdsEB,
      carCount: 11,
      description: 'Flushing Local • Hudson Yards → Grand Central → Steinway Tube → Court Sq → Queensboro Plaza Upper → Flushing (22 stops)',
    }),
    buildIrtShift({
      id: '7_WB',
      routeId: '7',
      routeColor: '#B933AD',
      routeTextColor: '#FFFFFF',
      direction: 'WB',
      directionLabel: 'Westbound → 34 St–Hudson Yds',
      headsign: '34 ST-HUDSON YARDS',
      chain: flushWbChain,
      stationIds: flushIdsWB,
      carCount: 11,
      description: 'Flushing Local • Flushing → Queensboro Plaza Lower → Court Sq → Steinway Tube → Times Sq → Hudson Yards (22 stops)',
    }),
  ];

  const irtAiSpawns = [
    // Lexington Ave / Eastern Pkwy / Nostrand Ave Express 4 & 5 (SB & NB ~22-25 km -> 6 staggered express trains per direction)
    {
      id: 'AI_4_LEX_SB_1',
      routeId: '4',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: chain4SB,
      initialS: 1200,
      carCount: 10,
      maxSpeedMph: 46,
      stopStationIds: route4IdsSB,
      loop: true,
    },
    {
      id: 'AI_5_LEX_SB_2',
      routeId: '5',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: chain5SB,
      initialS: 4800,
      carCount: 10,
      maxSpeedMph: 46,
      stopStationIds: route5IdsSB,
      loop: true,
    },
    {
      id: 'AI_4_LEX_SB_3',
      routeId: '4',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: chain4SB,
      initialS: 8600,
      carCount: 10,
      maxSpeedMph: 46,
      stopStationIds: route4IdsSB,
      loop: true,
    },
    {
      id: 'AI_5_LEX_SB_4',
      routeId: '5',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: chain5SB,
      initialS: 12600,
      carCount: 10,
      maxSpeedMph: 44,
      stopStationIds: route5IdsSB,
      loop: true,
    },
    {
      id: 'AI_4_EPKY_SB_5',
      routeId: '4',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: chain4SB,
      initialS: 16800,
      carCount: 10,
      maxSpeedMph: 45,
      stopStationIds: route4IdsSB,
      loop: true,
    },
    {
      id: 'AI_5_NOST_SB_6',
      routeId: '5',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: chain5SB,
      initialS: 21500,
      carCount: 10,
      maxSpeedMph: 40,
      stopStationIds: route5IdsSB,
      loop: true,
    },
    {
      id: 'AI_4_LEX_NB_1',
      routeId: '4',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: chain4NB,
      initialS: 1100,
      carCount: 10,
      maxSpeedMph: 46,
      stopStationIds: route4IdsNB,
      loop: true,
    },
    {
      id: 'AI_5_NOST_NB_2',
      routeId: '5',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: chain5NB,
      initialS: 1400,
      carCount: 10,
      maxSpeedMph: 40,
      stopStationIds: route5IdsNB,
      loop: true,
    },
    {
      id: 'AI_4_EPKY_NB_3',
      routeId: '4',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: chain4NB,
      initialS: 4600,
      carCount: 10,
      maxSpeedMph: 45,
      stopStationIds: route4IdsNB,
      loop: true,
    },
    {
      id: 'AI_5_LEX_NB_4',
      routeId: '5',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: chain5NB,
      initialS: 11200,
      carCount: 10,
      maxSpeedMph: 45,
      stopStationIds: route5IdsNB,
      loop: true,
    },
    {
      id: 'AI_4_LEX_NB_5',
      routeId: '4',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: chain4NB,
      initialS: 13200,
      carCount: 10,
      maxSpeedMph: 46,
      stopStationIds: route4IdsNB,
      loop: true,
    },
    {
      id: 'AI_5_LEX_NB_6',
      routeId: '5',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: chain5NB,
      initialS: 20400,
      carCount: 10,
      maxSpeedMph: 46,
      stopStationIds: route5IdsNB,
      loop: true,
    },
    // Eastern Parkway Local 2 / 3 AI trains on outer local tracks (Nevins St <-> Utica Av)
    {
      id: 'AI_2_EPKY_LOC_SB',
      routeId: '2',
      routeColor: '#EE352E',
      routeTextColor: '#FFFFFF',
      edgeIds: ['EPKY_LOC_SB'],
      initialS: 900,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: epkyLocIdsSB,
      loop: true,
    },
    {
      id: 'AI_3_EPKY_LOC_SB',
      routeId: '3',
      routeColor: '#EE352E',
      routeTextColor: '#FFFFFF',
      edgeIds: ['EPKY_LOC_SB'],
      initialS: 3400,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: epkyLocIdsSB,
      loop: true,
    },
    {
      id: 'AI_2_EPKY_LOC_NB',
      routeId: '2',
      routeColor: '#EE352E',
      routeTextColor: '#FFFFFF',
      edgeIds: ['EPKY_LOC_NB'],
      initialS: 1100,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: epkyLocIdsNB,
      loop: true,
    },
    {
      id: 'AI_3_EPKY_LOC_NB',
      routeId: '3',
      routeColor: '#EE352E',
      routeTextColor: '#FFFFFF',
      edgeIds: ['EPKY_LOC_NB'],
      initialS: 3600,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: epkyLocIdsNB,
      loop: true,
    },
    // Lexington Ave Local 6 (125 St <-> Brooklyn Bridge ~12.3 km -> 4 staggered local trains per direction)
    {
      id: 'AI_6_LEX_SB_1',
      routeId: '6',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: ['LEX_LOC_UP_SB', 'LEX_SB_LOC'],
      initialS: 950,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: lexIdsSB,
      loop: true,
    },
    {
      id: 'AI_6_LEX_SB_2',
      routeId: '6',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: ['LEX_LOC_UP_SB', 'LEX_SB_LOC'],
      initialS: 3950,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: lexIdsSB,
      loop: true,
    },
    {
      id: 'AI_6_LEX_SB_3',
      routeId: '6',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: ['LEX_LOC_UP_SB', 'LEX_SB_LOC'],
      initialS: 6950,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: lexIdsSB,
      loop: true,
    },
    {
      id: 'AI_6_LEX_SB_4',
      routeId: '6',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: ['LEX_LOC_UP_SB', 'LEX_SB_LOC'],
      initialS: 9950,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: lexIdsSB,
      loop: true,
    },
    {
      id: 'AI_6_LEX_NB_1',
      routeId: '6',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: ['LEX_NB_LOC', 'LEX_LOC_UP_NB'],
      initialS: 1100,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: lexIdsNB,
      loop: true,
    },
    {
      id: 'AI_6_LEX_NB_2',
      routeId: '6',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: ['LEX_NB_LOC', 'LEX_LOC_UP_NB'],
      initialS: 4100,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: lexIdsNB,
      loop: true,
    },
    {
      id: 'AI_6_LEX_NB_3',
      routeId: '6',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: ['LEX_NB_LOC', 'LEX_LOC_UP_NB'],
      initialS: 7100,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: lexIdsNB,
      loop: true,
    },
    {
      id: 'AI_6_LEX_NB_4',
      routeId: '6',
      routeColor: '#00933C',
      routeTextColor: '#FFFFFF',
      edgeIds: ['LEX_NB_LOC', 'LEX_LOC_UP_NB'],
      initialS: 10100,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: lexIdsNB,
      loop: true,
    },
    // Flushing 7 Local EB & WB (17.1 km -> 4 staggered trains per direction) + <7> Express + QBP N/W
    {
      id: 'AI_7_EB_1',
      routeId: '7',
      routeColor: '#B933AD',
      routeTextColor: '#FFFFFF',
      edgeIds: flushEbChain,
      initialS: 1100,
      carCount: 11,
      maxSpeedMph: 40,
      stopStationIds: flushIdsEB,
      loop: true,
    },
    {
      id: 'AI_7_EB_2',
      routeId: '7',
      routeColor: '#B933AD',
      routeTextColor: '#FFFFFF',
      edgeIds: flushEbChain,
      initialS: 5100,
      carCount: 11,
      maxSpeedMph: 40,
      stopStationIds: flushIdsEB,
      loop: true,
    },
    {
      id: 'AI_7_EB_3',
      routeId: '7',
      routeColor: '#B933AD',
      routeTextColor: '#FFFFFF',
      edgeIds: flushEbChain,
      initialS: 9300,
      carCount: 11,
      maxSpeedMph: 40,
      stopStationIds: flushIdsEB,
      loop: true,
    },
    {
      id: 'AI_7_EB_4',
      routeId: '7',
      routeColor: '#B933AD',
      routeTextColor: '#FFFFFF',
      edgeIds: flushEbChain,
      initialS: 13500,
      carCount: 11,
      maxSpeedMph: 40,
      stopStationIds: flushIdsEB,
      loop: true,
    },
    {
      id: 'AI_7X_EL_EB_1',
      routeId: '7X',
      routeColor: '#B933AD',
      routeTextColor: '#FFFFFF',
      edgeIds: ['FL7_EL_EXP_EB'],
      initialS: 1400,
      carCount: 11,
      maxSpeedMph: 46,
      stopStationIds: [],
      loop: true,
    },
    {
      id: 'AI_7X_EL_EB_2',
      routeId: '7X',
      routeColor: '#B933AD',
      routeTextColor: '#FFFFFF',
      edgeIds: ['FL7_EL_EXP_EB'],
      initialS: 4900,
      carCount: 11,
      maxSpeedMph: 46,
      stopStationIds: [],
      loop: true,
    },
    {
      id: 'AI_7_OPP_WB_1',
      routeId: '7',
      routeColor: '#B933AD',
      routeTextColor: '#FFFFFF',
      edgeIds: flushWbChain,
      initialS: 1300,
      carCount: 11,
      maxSpeedMph: 40,
      stopStationIds: flushIdsWB,
      loop: true,
    },
    {
      id: 'AI_7_OPP_WB_2',
      routeId: '7',
      routeColor: '#B933AD',
      routeTextColor: '#FFFFFF',
      edgeIds: flushWbChain,
      initialS: 5400,
      carCount: 11,
      maxSpeedMph: 40,
      stopStationIds: flushIdsWB,
      loop: true,
    },
    {
      id: 'AI_7_OPP_WB_3',
      routeId: '7',
      routeColor: '#B933AD',
      routeTextColor: '#FFFFFF',
      edgeIds: flushWbChain,
      initialS: 9600,
      carCount: 11,
      maxSpeedMph: 40,
      stopStationIds: flushIdsWB,
      loop: true,
    },
    {
      id: 'AI_7_OPP_WB_4',
      routeId: '7',
      routeColor: '#B933AD',
      routeTextColor: '#FFFFFF',
      edgeIds: flushWbChain,
      initialS: 13800,
      carCount: 11,
      maxSpeedMph: 40,
      stopStationIds: flushIdsWB,
      loop: true,
    },
    {
      id: 'AI_W_QBP_EB',
      routeId: 'W',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      edgeIds: ['NW_QBP_UP_EB'],
      initialS: 145,
      carCount: 6,
      maxSpeedMph: 22,
      stopStationIds: [],
      loop: true,
      isCrossing: true,
    },
    {
      id: 'AI_N_QBP_WB',
      routeId: 'N',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      edgeIds: ['NW_QBP_LO_WB'],
      initialS: 155,
      carCount: 6,
      maxSpeedMph: 22,
      stopStationIds: [],
      loop: true,
      isCrossing: true,
    },
  ];

  const licCoords = {
    courtSq: stXZ('719'),
    queensboroPlaza: stXZ('718'),
    huntersPoint: stXZ('720'),
    woodside: stXZ('712'),
  };

  return { irtShifts, irtAiSpawns, licCoords };
}
