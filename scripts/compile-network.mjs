#!/usr/bin/env node
/**
 * Programmatic NYC Subway Network Compiler
 * Transforms data/raw/ (MTA Stations CSV, MTA Static GTFS, OSM Overpass Tracks & Skyline)
 * into:
 *   1) public/data/nyc-system-overview.json  (all ~496 NYC stations & 29 MTA routes)
 *   2) public/data/corridor-manhattan-bridge.json (3D life-size B/D/N/Q Manhattan Bridge Corridor)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { appendIrt6And7Lines } from './compile-irt-lines.mjs';
import { appendFullNycSubwayLines } from './compile-full-nyc.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const RAW_DIR = path.join(ROOT, 'data', 'raw');
const GTFS_DIR = path.join(RAW_DIR, 'gtfs');
const OUT_DIR = path.join(ROOT, 'public', 'data');

// Exact Manhattan Bridge mid-span from OpenStreetMap
const ORIGIN_LAT = 40.7071;
const ORIGIN_LON = -73.99045;
const COS_LAT = Math.cos((ORIGIN_LAT * Math.PI) / 180);

function toXZ(lat, lon) {
  return {
    x: (lon - ORIGIN_LON) * 111320 * COS_LAT,
    z: -(lat - ORIGIN_LAT) * 110540,
  };
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function parseCsvObjects(text) {
  const lines = text.trim().split(/\r?\n/);
  const headers = parseCsvLine(lines[0]);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const cols = parseCsvLine(lines[i]);
    const obj = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = cols[j] ?? '';
    }
    rows.push(obj);
  }
  return rows;
}

function simplifyDP(points, toleranceM) {
  if (points.length <= 2) return points;
  let maxDist = 0;
  let index = 0;
  const [x1, z1] = points[0];
  const [x2, z2] = points[points.length - 1];
  const dx = x2 - x1;
  const dz = z2 - z1;
  const lenSq = dx * dx + dz * dz;

  for (let i = 1; i < points.length - 1; i++) {
    const [px, pz] = points[i];
    let dist;
    if (lenSq < 1e-9) {
      dist = Math.hypot(px - x1, pz - z1);
    } else {
      const t = Math.max(0, Math.min(1, ((px - x1) * dx + (pz - z1) * dz) / lenSq));
      dist = Math.hypot(px - (x1 + t * dx), pz - (z1 + t * dz));
    }
    if (dist > maxDist) {
      maxDist = dist;
      index = i;
    }
  }

  if (maxDist > toleranceM) {
    const left = simplifyDP(points.slice(0, index + 1), toleranceM);
    const right = simplifyDP(points.slice(index), toleranceM);
    return [...left.slice(0, -1), ...right];
  }
  return [points[0], points[points.length - 1]];
}

// ---------- Vector & Spline Utilities ----------
const vAdd = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const vSub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const vScale = (a, s) => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const vLen = (a) => Math.hypot(a.x, a.y, a.z);
const vNorm = (a) => {
  const l = vLen(a);
  return l < 1e-8 ? { x: 0, y: 0, z: -1 } : { x: a.x / l, y: a.y / l, z: a.z / l };
};
const vDot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const vCross = (a, b) => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const smoothstep = (t) => {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
};

function sampleCatmullRom3D(waypoints, sampleStepM = 8) {
  if (waypoints.length < 2) return waypoints.map((p, i) => ({ ...p, s: i }));
  // First build dense polyline with centripetal/chordal Catmull-Rom
  const dense = [];
  const pts = [
    vAdd(waypoints[0], vSub(waypoints[0], waypoints[1])),
    ...waypoints,
    vAdd(
      waypoints[waypoints.length - 1],
      vSub(waypoints[waypoints.length - 1], waypoints[waypoints.length - 2])
    ),
  ];

  for (let i = 1; i < pts.length - 2; i++) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2];
    const segDist = Math.max(1, vLen(vSub(p2, p1)));
    const steps = Math.max(4, Math.ceil(segDist / sampleStepM));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1.x +
          (-p0.x + p2.x) * t +
          (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
          (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
      const y =
        0.5 *
        (2 * p1.y +
          (-p0.y + p2.y) * t +
          (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
          (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
      const z =
        0.5 *
        (2 * p1.z +
          (-p0.z + p2.z) * t +
          (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 +
          (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3);
      dense.push({ x, y, z });
    }
  }
  dense.push({ ...waypoints[waypoints.length - 1] });
  return recomputeS(dense);
}

function recomputeS(pts) {
  let s = 0;
  return pts.map((p, i) => {
    if (i > 0) {
      s += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y, p.z - pts[i - 1].z);
    }
    return {
      x: Number(p.x.toFixed(3)),
      y: Number(p.y.toFixed(3)),
      z: Number(p.z.toFixed(3)),
      s: Number(s.toFixed(3)),
      ...(p.maxSpeedMph !== undefined ? { maxSpeedMph: p.maxSpeedMph } : {}),
    };
  });
}

function samplePolylineAtS(pts, sTarget) {
  const total = pts[pts.length - 1].s;
  const s = Math.max(0, Math.min(total, sTarget));
  let idx = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    if (pts[i].s <= s && s <= pts[i + 1].s) {
      idx = i;
      break;
    }
  }
  const p0 = pts[idx];
  const p1 = pts[idx + 1] ?? p0;
  const span = Math.max(1e-6, p1.s - p0.s);
  const t = (s - p0.s) / span;
  const pos = {
    x: p0.x + (p1.x - p0.x) * t,
    y: p0.y + (p1.y - p0.y) * t,
    z: p0.z + (p1.z - p0.z) * t,
  };
  const back = pts[Math.max(0, idx - 1)];
  const fwd = pts[Math.min(pts.length - 1, idx + 2)];
  const tan = vNorm(vSub(fwd, back));
  const right = vNorm(vCross(tan, { x: 0, y: 1, z: 0 }));
  return { pos, tan, right };
}

function offsetCurve(basePts, offsetFn, yFn = null) {
  const out = [];
  for (let i = 0; i < basePts.length; i++) {
    const prev = basePts[Math.max(0, i - 1)];
    const next = basePts[Math.min(basePts.length - 1, i + 1)];
    const tan = vNorm(vSub(next, prev));
    const right = vNorm(vCross(tan, { x: 0, y: 1, z: 0 }));
    const p = basePts[i];
    const lat = typeof offsetFn === 'function' ? offsetFn(p.s, basePts[basePts.length - 1].s) : offsetFn;
    const y = yFn ? yFn(p.s, basePts[basePts.length - 1].s, p.y) : p.y;
    out.push({
      x: p.x + right.x * lat,
      y,
      z: p.z + right.z * lat,
    });
  }
  return recomputeS(out);
}

function buildConnectorPoints(
  pStart,
  tanStart,
  pEnd,
  tanEnd,
  steps = 22,
  handleScaleStart = 0.42,
  handleScaleEnd = handleScaleStart
) {
  const dist = vLen(vSub(pEnd, pStart));
  const c1 = vAdd(pStart, vScale(tanStart, dist * handleScaleStart));
  const c2 = vSub(pEnd, vScale(tanEnd, dist * handleScaleEnd));
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x = u * u * u * pStart.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * pEnd.x;
    const y = u * u * u * pStart.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * pEnd.y;
    const z = u * u * u * pStart.z + 3 * u * u * t * c1.z + 3 * u * t * t * c2.z + t * t * t * pEnd.z;
    pts.push({ x, y, z });
  }
  return recomputeS(pts);
}

function parseTimeSec(hhmmss) {
  if (!hhmmss) return null;
  const parts = hhmmss.split(':').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

// ---------- Build System Overview JSON ----------
async function buildSystemOverview(stationRows) {
  const routesCsv = await fs.readFile(path.join(GTFS_DIR, 'routes.txt'), 'utf8');
  const tripsCsv = await fs.readFile(path.join(GTFS_DIR, 'trips.txt'), 'utf8');
  const shapesCsv = await fs.readFile(path.join(GTFS_DIR, 'shapes.txt'), 'utf8');

  const routeRows = parseCsvObjects(routesCsv);
  const tripRows = parseCsvObjects(tripsCsv);
  const shapeRows = parseCsvObjects(shapesCsv);

  // Pick up to 3 representative shape IDs per route_id
  const shapesByRoute = new Map();
  for (const tr of tripRows) {
    if (!tr.route_id || !tr.shape_id) continue;
    let set = shapesByRoute.get(tr.route_id);
    if (!set) {
      set = new Set();
      shapesByRoute.set(tr.route_id, set);
    }
    if (set.size < 3) set.add(tr.shape_id);
  }

  const wantedShapeIds = new Set();
  for (const s of shapesByRoute.values()) {
    for (const id of s) wantedShapeIds.add(id);
  }

  const rawShapes = new Map();
  for (const sh of shapeRows) {
    if (!wantedShapeIds.has(sh.shape_id)) continue;
    let arr = rawShapes.get(sh.shape_id);
    if (!arr) {
      arr = [];
      rawShapes.set(sh.shape_id, arr);
    }
    arr.push({
      seq: Number(sh.shape_pt_sequence),
      lat: Number(sh.shape_pt_lat),
      lon: Number(sh.shape_pt_lon),
    });
  }

  const routes = routeRows.map((r) => {
    const shapeIds = [...(shapesByRoute.get(r.route_id) ?? [])];
    const shapes = shapeIds
      .map((sid) => {
        const pts = (rawShapes.get(sid) ?? [])
          .sort((a, b) => a.seq - b.seq)
          .map((p) => {
            const xz = toXZ(p.lat, p.lon);
            return [Number(xz.x.toFixed(1)), Number(xz.z.toFixed(1))];
          });
        return simplifyDP(pts, 18);
      })
      .filter((s) => s.length >= 2);

    let division = 'B';
    if (/^[1-7]|GS|FS/.test(r.route_short_name)) division = 'A';
    if (/^SI/.test(r.route_id)) division = 'SIR';

    return {
      id: r.route_id,
      shortName: r.route_short_name || r.route_id,
      longName: r.route_long_name || r.route_id,
      color: `#${r.route_color || '808183'}`,
      textColor: `#${r.route_text_color || 'FFFFFF'}`,
      division,
      shapes,
    };
  });

  const CORRIDOR_GTFS_IDS = new Set([
    'R17',
    'R18',
    'R19',
    'R20',
    'R21',
    'R22',
    'R23',
    'Q01',
    'R30',
    'R31',
    'D17',
    'D18',
    'D19',
    'D20',
    'D21',
    'D22',
    'D24',
    // IRT 4/5/6 Lexington Ave, Joralemon Tube, Eastern Pkwy & Nostrand Ave (125 St -> Brooklyn)
    '621', '622', '623', '624', '625',
    '626', '627', '628', '629', '630', '631', '632', '633',
    '634', '635', '636', '637', '638', '639', '640',
    '418', '419', '420', '423',
    '234', '235', '236', '237', '238', '239', '248', '249', '250',
    '241', '242', '243', '244', '245', '246', '247',
    // IRT 7 Train (Flushing Line: 34 St-Hudson Yards -> Flushing-Main St)
    '726', '725', '724', '723', '721', '720', '719', '718', '716', '715', '714',
    '713', '712', '711', '710', '709', '708', '707', '706', '705', '702', '701',
  ]);

  const stations = stationRows
    .filter((row) => row['GTFS Latitude'] && row['GTFS Longitude'])
    .map((row) => {
      const lat = Number(row['GTFS Latitude']);
      const lon = Number(row['GTFS Longitude']);
      const xz = toXZ(lat, lon);
      const gtfsStopId = row['GTFS Stop ID'];
      return {
        gtfsStopId,
        stationId: row['Station ID'],
        complexId: row['Complex ID'],
        name: row['Stop Name'],
        division: row['Division'] === 'IRT' ? 'A' : row['Division'] === 'SIR' ? 'SIR' : 'B',
        line: row['Line'],
        borough: row['Borough'],
        routes: row['Daytime Routes'].trim().split(/\s+/).filter(Boolean),
        structure: row['Structure'],
        x: Number(xz.x.toFixed(1)),
        z: Number(xz.z.toFixed(1)),
        lat,
        lon,
        corridorId: 'manhattan-bridge',
      };
    });

  return {
    meta: {
      originLat: ORIGIN_LAT,
      originLon: ORIGIN_LON,
      stationCount: stations.length,
      routeCount: routes.length,
      generatedAt: new Date().toISOString(),
    },
    routes,
    stations,
  };
}

// ---------- GTFS Travel Time Extractor ----------
async function extractGtfsSegmentDurations() {
  const tripsCsv = await fs.readFile(path.join(GTFS_DIR, 'trips.txt'), 'utf8');
  const stopTimesCsv = await fs.readFile(path.join(GTFS_DIR, 'stop_times.txt'), 'utf8');

  const routeDirTrips = new Map();
  const wantedTripIds = new Set();
  for (const line of tripsCsv.trim().split(/\r?\n/).slice(1)) {
    const c = line.split(',');
    const route = c[0];
    const tripId = c[1];
    const service = c[2];
    const dir = c[4];
    if (!/Weekday/i.test(service)) continue;
    const key = `${route}_${dir}`;
    const arr = routeDirTrips.get(key) ?? [];
    if (arr.length < 40) {
      arr.push(tripId);
      wantedTripIds.add(tripId);
      routeDirTrips.set(key, arr);
    }
  }

  const tripStops = new Map();
  for (const line of stopTimesCsv.trim().split(/\r?\n/).slice(1)) {
    const c = line.split(',');
    const tripId = c[0];
    if (!wantedTripIds.has(tripId)) continue;
    const arr = tripStops.get(tripId) ?? [];
    arr.push({
      stopId: c[1].replace(/[NS]$/, ''),
      arrSec: parseTimeSec(c[2]),
      depSec: parseTimeSec(c[3]),
      seq: Number(c[4]),
    });
    tripStops.set(tripId, arr);
  }

  const requiredPairs = {
    Q_1: ['Q01', 'D24'],
    Q_0: ['D24', 'Q01'],
    N_1: ['Q01', 'R31'],
    N_0: ['R31', 'Q01'],
    B_1: ['D22', 'D24'],
    B_0: ['D24', 'D22'],
    D_1: ['D22', 'R31'],
    D_0: ['R31', 'D22'],
    '4_1': ['621', '250'],
    '4_0': ['250', '621'],
    '5_1': ['621', '247'],
    '5_0': ['247', '621'],
    '6_1': ['621', '640'],
    '6_0': ['640', '621'],
    '7_1': ['726', '701'],
    '7_0': ['701', '726'],
  };

  const durations = new Map();
  for (const [key, tripIds] of routeDirTrips.entries()) {
    const [reqA, reqB] = requiredPairs[key] ?? [];
    let bestStops = [];
    for (const tid of tripIds) {
      const stops = (tripStops.get(tid) ?? []).sort((a, b) => a.seq - b.seq);
      if (stops.length === 0) continue;
      const firstDep = stops[0].depSec ?? 0;
      if (firstDep < 8 * 3600 || firstDep > 19 * 3600) continue;
      const idxA = reqA ? stops.findIndex((s) => s.stopId === reqA) : 0;
      const idxB = reqB ? stops.findIndex((s) => s.stopId === reqB) : stops.length - 1;
      if (idxA >= 0 && idxB > idxA) {
        const span = (stops[idxB].arrSec ?? 0) - (stops[idxA].depSec ?? 0);
        if (span > 120 && span < 4800) {
          bestStops = stops;
          break;
        }
      }
      if (bestStops.length === 0) bestStops = stops;
    }

    const map = new Map();
    if (bestStops.length > 0) {
      const base = bestStops[0].arrSec ?? 0;
      for (const st of bestStops) {
        map.set(st.stopId, {
          arrOffset: (st.arrSec ?? base) - base,
          depOffset: (st.depSec ?? base) - base,
        });
      }
    }
    durations.set(key, { list: bestStops, map });
  }
  return durations;
}

// ---------- Corridor Network Compiler ----------
async function buildCorridorNetwork(stationRows, gtfsDurations) {
  const byGtfsId = new Map();
  for (const row of stationRows) {
    byGtfsId.set(row['GTFS Stop ID'], row);
  }

  const stXZ = (gtfsId) => {
    const r = byGtfsId.get(gtfsId);
    if (!r) throw new Error(`Missing MTA station ${gtfsId}`);
    return toXZ(Number(r['GTFS Latitude']), Number(r['GTFS Longitude']));
  };

  // Real projected coordinates from MTA CSV + OSM Manhattan Bridge centerline
  const P_R17 = stXZ('R17'); // 34 St-Herald Sq BMT
  const P_R18 = stXZ('R18'); // 28 St BMT
  const P_R19 = stXZ('R19'); // 23 St BMT
  const P_R20 = stXZ('R20'); // 14 St-Union Sq BMT
  const P_R21 = stXZ('R21'); // 8 St-NYU BMT
  const P_R22 = stXZ('R22'); // Prince St BMT
  const P_R23 = stXZ('R23'); // Canal St BMT Upper
  const P_Q01 = stXZ('Q01'); // Canal St Bridge Lower

  const P_D17 = stXZ('D17'); // 34 St-Herald Sq 6th Ave
  const P_D18 = stXZ('D18'); // 23 St 6th Ave
  const P_D19 = stXZ('D19'); // 14 St 6th Ave
  const P_D20 = stXZ('D20'); // W 4 St-Wash Sq 6th Ave
  const P_D21 = stXZ('D21'); // Broadway-Lafayette St
  const P_D22 = stXZ('D22'); // Grand St

  const P_R30 = stXZ('R30'); // DeKalb Ave
  const P_D24 = stXZ('D24'); // Atlantic Ave Brighton
  const P_R31 = stXZ('R31'); // Atlantic Ave 4th Ave

  // Exact OSM Manhattan Bridge Centerline
  const MB_MANH = toXZ(40.71437, -73.99458); // (-348.5, -803.6)
  const MB_MID = { x: 0, z: 0 };
  const MB_BKLN = toXZ(40.69975, -73.98643); // (339.2, 812.5)
  const mbAxis = vNorm({
    x: MB_BKLN.x - MB_MANH.x,
    y: 0,
    z: MB_BKLN.z - MB_MANH.z,
  });
  const mbRight = vNorm(vCross(mbAxis, { x: 0, y: 1, z: 0 })); // West-South side (+right = South side N/Q, -right = North side B/D)

  // Helper to place point with bridge centerline lateral offset
  const bridgePt = (alongM, latOffset, y) => ({
    x: MB_MID.x + mbAxis.x * alongM + mbRight.x * latOffset,
    y,
    z: MB_MID.z + mbAxis.z * alongM + mbRight.z * latOffset,
  });

  // Manhattan Bridge longitudinal profile (m relative to MB_MID):
  // Smooth C1 profile: constant +/-3.30% ramps with a 480m parabolic vertical curve at the crown.
  const bridgeElevation = (alongM) => {
    const absM = Math.abs(alongM);
    const crestHalf = 240;
    const slope = 0.033;
    if (absM <= crestHalf) {
      const c = slope / (2 * crestHalf);
      return 41.5 - c * absM * absM;
    }
    const yAtJoin = 41.5 - (slope * crestHalf) / 2; // 37.54m
    return yAtJoin - (absM - crestHalf) * slope;
  };

  // Build bridge centerline reference points (-880m .. +1040m)
  const bridgeSpinePts = [];
  for (let m = -880; m <= 1040; m += 20) {
    const p = bridgePt(m, 0, bridgeElevation(m));
    bridgeSpinePts.push(p);
  }
  const bridgeSpine = recomputeS(bridgeSpinePts);

  // ---------- 1. BMT BROADWAY TRUNK (4 tracks: Herald Sq -> Prince St -> Canal Split) ----------
  const bwWaypoints = [
    { x: P_R17.x + 28, y: 3.0, z: P_R17.z - 220 }, // North tail beyond Herald Sq
    { x: P_R17.x, y: 3.0, z: P_R17.z }, // 34 St-Herald Sq
    { x: P_R18.x, y: 3.0, z: P_R18.z }, // 28 St
    { x: P_R19.x, y: 3.0, z: P_R19.z }, // 23 St
    { x: P_R20.x, y: 2.5, z: P_R20.z }, // 14 St-Union Sq
    { x: P_R21.x, y: 2.0, z: P_R21.z }, // 8 St-NYU
    { x: P_R22.x, y: 1.5, z: P_R22.z }, // Prince St
    { x: P_R22.x - 95, y: 1.5, z: P_R22.z + 150 }, // Pre-Canal split point (north of Canal St Upper)
  ];
  const bwMainSpline = sampleCatmullRom3D(bwWaypoints, 8);

  // Express station widenings at Herald Sq & Union Sq
  const projectAlongSpline = (spline, ptXZ) => {
    let bestS = 0;
    let bestD = Infinity;
    for (const p of spline) {
      const d = Math.hypot(p.x - ptXZ.x, p.z - ptXZ.z);
      if (d < bestD) {
        bestD = d;
        bestS = p.s;
      }
    }
    return bestS;
  };

  const sBwHerald = projectAlongSpline(bwMainSpline, P_R17);
  const sBw28 = projectAlongSpline(bwMainSpline, P_R18);
  const sBw23 = projectAlongSpline(bwMainSpline, P_R19);
  const sBwUnion = projectAlongSpline(bwMainSpline, P_R20);
  const sBw8 = projectAlongSpline(bwMainSpline, P_R21);
  const sBwPrince = projectAlongSpline(bwMainSpline, P_R22);

  // Lateral offset helper for 4-track trunk with wide island express stations
  const expressStationFlare = (s, stationCenters, baseLaneOffset, expressStationOffset) => {
    let flare = 0;
    for (const sc of stationCenters) {
      const dist = Math.abs(s - sc);
      if (dist < 195) {
        // Flat inside 95m half-platform, smooth S-curve over 100m outside
        if (dist <= 95) flare = Math.max(flare, 1);
        else flare = Math.max(flare, 1 - smoothstep((dist - 95) / 100));
      }
    }
    return baseLaneOffset + (expressStationOffset - baseLaneOffset) * flare;
  };

  const bwLaneBase = [5.94, 1.98, -1.98, -5.94]; // Right-hand running: West(+right)=SB, East(-right)=NB
  const bwLaneExpStation = [12.9, 3.1, -3.1, -12.9]; // With 6.6m islands at +/-8.0m!
  const bwStationCenters = [sBwHerald, sBwUnion];

  // Build BMT Broadway Mainline (4 edges)
  const edges = [];
  const addEdge = (edge) => {
    edges.push({
      ...edge,
      length: Number(edge.points[edge.points.length - 1].s.toFixed(3)),
      nextEdgeIds: edge.nextEdgeIds ?? [],
      prevEdgeIds: edge.prevEdgeIds ?? [],
    });
  };

  const bwIds = ['BW_SB_LOC', 'BW_SB_EXP', 'BW_NB_EXP', 'BW_NB_LOC'];
  for (let lane = 0; lane < 4; lane++) {
    const isNB = lane >= 2;
    let pts = offsetCurve(bwMainSpline, (s) =>
      expressStationFlare(s, bwStationCenters, bwLaneBase[lane], bwLaneExpStation[lane])
    );
    if (isNB) pts = recomputeS([...pts].reverse());
    addEdge({
      id: bwIds[lane],
      bundleId: 'BMT_BROADWAY_TRUNK',
      name: `BMT Broadway ${bwIds[lane]}`,
      laneIndex: lane,
      laneCount: 4,
      structure: 'cut_and_cover',
      maxSpeedMph: 45,
      points: pts,
    });
  }

  // ---------- 1b. Canal St Upper Local (R/W AI route) + Canal St Bridge Lower (N/Q) ----------
  const bwUpperLocalWaypoints = [
    bwMainSpline[bwMainSpline.length - 1],
    { x: P_R23.x + 55, y: 4.5, z: P_R23.z - 140 },
    { x: P_R23.x + 20, y: 5.5, z: P_R23.z - 55 },
    { x: P_R23.x, y: 5.5, z: P_R23.z }, // Canal St Upper
    { x: P_R23.x - 160, y: 5.5, z: P_R23.z + 320 }, // Toward City Hall
  ];
  const bwUpperSplineRaw = sampleCatmullRom3D(bwUpperLocalWaypoints, 8);
  const bwUpperSpline = offsetCurve(bwUpperSplineRaw, 0, (s) => {
    if (s <= 230) return 1.5 + (5.5 - 1.5) * smoothstep(s / 230);
    return 5.5;
  });
  const sCanalUpper = projectAlongSpline(bwUpperSpline, P_R23);

  // Connect BW_SB_LOC / BW_NB_LOC through Canal St Upper (outer tracks +/- 5.94m)
  addEdge({
    id: 'BW_CANAL_UP_SB_LOC',
    bundleId: 'BMT_CANAL_UPPER',
    name: 'Canal St Upper SB Local',
    laneIndex: 0,
    laneCount: 4,
    structure: 'cut_and_cover',
    maxSpeedMph: 35,
    points: offsetCurve(bwUpperSpline, 5.94),
  });
  addEdge({
    id: 'BW_CANAL_UP_NB_LOC',
    bundleId: 'BMT_CANAL_UPPER',
    name: 'Canal St Upper NB Local',
    laneIndex: 3,
    laneCount: 4,
    structure: 'cut_and_cover',
    maxSpeedMph: 35,
    points: recomputeS([...offsetCurve(bwUpperSpline, -5.94)].reverse()),
  });

  // Canal St Lower Level (Bridge Line) Spine — tangent-matched Hermite entry + straight station + Hermite portal exit!
  const canalStationDir = vNorm({ x: 0.78, y: 0, z: 0.625 }); // Curves southeast along Canal St toward Manhattan Bridge
  const canalStationRight = vNorm(vCross(canalStationDir, { x: 0, y: 1, z: 0 }));
  const canalCenterPt = { x: P_Q01.x + 42, y: -2.6, z: P_Q01.z - 6 };
  const canalEntryCenter = vSub(canalCenterPt, vScale(canalStationDir, 100));
  const canalExitCenter = vAdd(canalCenterPt, vScale(canalStationDir, 100));

  const buildStationConnectorEdge = (
    id,
    bundleId,
    fromPos,
    fromTan,
    stationEntryCenter,
    stationExitCenter,
    stationDir,
    stationRight,
    stationOffset,
    stationY,
    portalPos,
    portalTan,
    isNB,
    maxSpeedMph,
    entryHandleStart = 0.42,
    entryHandleEnd = 0.42
  ) => {
    const entryPt = vAdd(stationEntryCenter, vScale(stationRight, stationOffset));
    const exitPt = vAdd(stationExitCenter, vScale(stationRight, stationOffset));
    const entrySeg = buildConnectorPoints(
      fromPos,
      fromTan,
      entryPt,
      stationDir,
      26,
      entryHandleStart,
      entryHandleEnd
    );
    const platSeg = [];
    for (let k = 1; k <= 12; k++) {
      const f = k / 12;
      platSeg.push({
        x: entryPt.x + (exitPt.x - entryPt.x) * f,
        y: stationY,
        z: entryPt.z + (exitPt.z - entryPt.z) * f,
      });
    }
    const exitSeg = buildConnectorPoints(exitPt, stationDir, portalPos, portalTan, 28, 0.42, 0.42);
    const combinedXZ = [...entrySeg, ...platSeg, ...exitSeg.slice(1)];
    const withS = recomputeS(combinedXZ);
    const entryLen = entrySeg[entrySeg.length - 1].s;
    const platEndS = entryLen + vLen(vSub(exitPt, entryPt));
    const totalS = withS[withS.length - 1].s;
    const profiled = withS.map((p) => {
      let y = stationY;
      if (p.s <= entryLen) {
        y = fromPos.y + (stationY - fromPos.y) * smoothstep(p.s / Math.max(1, entryLen));
      } else if (p.s > platEndS) {
        const u = (p.s - platEndS) / Math.max(1, totalS - platEndS);
        y = stationY + (portalPos.y - stationY) * u;
      }
      return { x: p.x, y: Number(y.toFixed(3)), z: p.z };
    });
    const finalPts = isNB ? recomputeS([...profiled].reverse()) : recomputeS(profiled);
    addEdge({
      id,
      bundleId,
      name: id,
      laneIndex: isNB ? 1 : 0,
      laneCount: 2,
      structure: 'cut_and_cover',
      maxSpeedMph,
      points: finalPts,
    });
  };

  // Build centerline reference for Canal St Lower platform geometry
  const canalPlatLine = [];
  for (let d = -92; d <= 92; d += 15.3) {
    const p = vAdd(canalCenterPt, vScale(canalStationDir, d));
    canalPlatLine.push({ x: p.x, y: -2.6, z: p.z, s: d + 92 });
  }
  const bwSbExpPts = edges.find((e) => e.id === 'BW_SB_EXP').points;
  const bwSbEndPos = bwSbExpPts[bwSbExpPts.length - 1];
  const bwSbEndTan = vNorm(vSub(bwSbEndPos, bwSbExpPts[bwSbExpPts.length - 3]));
  const bwNbExpPts = edges.find((e) => e.id === 'BW_NB_EXP').points;
  const bwNbStartPos = bwNbExpPts[0];
  const bwNbStartTan = vNorm(vSub(bwNbExpPts[2], bwNbStartPos));

  buildStationConnectorEdge(
    'BW_CANAL_LOW_SB',
    'BMT_CANAL_BRIDGE',
    bwSbEndPos,
    bwSbEndTan,
    canalEntryCenter,
    canalExitCenter,
    canalStationDir,
    canalStationRight,
    2.15,
    -2.6,
    bridgePt(-880, 14.5, bridgeElevation(-880)),
    mbAxis,
    false,
    25,
    0.66,
    0.24
  );
  buildStationConnectorEdge(
    'BW_CANAL_LOW_NB',
    'BMT_CANAL_BRIDGE',
    bwNbStartPos,
    vScale(bwNbStartTan, -1),
    canalEntryCenter,
    canalExitCenter,
    canalStationDir,
    canalStationRight,
    -2.15,
    -2.6,
    bridgePt(-880, 10.5, bridgeElevation(-880)),
    mbAxis,
    true,
    25,
    0.66,
    0.24
  );

  // ---------- 2. IND 6TH AVE TRUNK + CHRYSTIE ST / GRAND ST CONNECTION (B/D) ----------
  const indWaypoints = [
    { x: P_D17.x + 25, y: -4.0, z: P_D17.z - 220 }, // North tail beyond Herald Sq 6th Ave
    { x: P_D17.x, y: -4.0, z: P_D17.z }, // 34 St-Herald Sq IND
    { x: P_D18.x, y: -4.0, z: P_D18.z }, // 23 St IND
    { x: P_D19.x, y: -4.0, z: P_D19.z }, // 14 St IND
    { x: P_D20.x, y: -4.0, z: P_D20.z }, // W 4 St-Wash Sq IND
    { x: P_D21.x, y: -3.5, z: P_D21.z }, // Broadway-Lafayette St
    { x: P_D21.x + 85, y: -3.2, z: P_D21.z + 180 }, // Chrystie St curve split
  ];
  const indMainSpline = sampleCatmullRom3D(indWaypoints, 8);
  const sIndHerald = projectAlongSpline(indMainSpline, P_D17);
  const sIndW4 = projectAlongSpline(indMainSpline, P_D20);
  const sIndBwayLaf = projectAlongSpline(indMainSpline, P_D21);

  const indIds = ['IND6_SB_LOC', 'IND6_SB_EXP', 'IND6_NB_EXP', 'IND6_NB_LOC'];
  const indCenters = [sIndHerald, sIndW4, sIndBwayLaf];
  for (let lane = 0; lane < 4; lane++) {
    const isNB = lane >= 2;
    let pts = offsetCurve(indMainSpline, (s) =>
      expressStationFlare(s, indCenters, bwLaneBase[lane], bwLaneExpStation[lane])
    );
    if (isNB) pts = recomputeS([...pts].reverse());
    addEdge({
      id: indIds[lane],
      bundleId: 'IND_6AV_TRUNK',
      name: `IND 6th Ave ${indIds[lane]}`,
      laneIndex: lane,
      laneCount: 4,
      structure: 'cut_and_cover',
      maxSpeedMph: 45,
      points: pts,
    });
  }

  // Chrystie St / Grand St Connector to Manhattan Bridge North Tracks (-10.5m SB, -14.5m NB)
  const grandStationDir = vNorm({ x: -0.1, y: 0, z: 0.995 }); // Down Chrystie St
  const grandStationRight = vNorm(vCross(grandStationDir, { x: 0, y: 1, z: 0 }));
  const grandCenterPt = { x: P_D22.x, y: 4.8, z: P_D22.z };
  const grandEntryCenter = vSub(grandCenterPt, vScale(grandStationDir, 95));
  const grandExitCenter = vAdd(grandCenterPt, vScale(grandStationDir, 95));

  const indSbExpPts = edges.find((e) => e.id === 'IND6_SB_EXP').points;
  const indSbEndPos = indSbExpPts[indSbExpPts.length - 1];
  const indSbEndTan = vNorm(vSub(indSbEndPos, indSbExpPts[indSbExpPts.length - 3]));
  const indNbExpPts = edges.find((e) => e.id === 'IND6_NB_EXP').points;
  const indNbStartPos = indNbExpPts[0];
  const indNbStartTan = vNorm(vSub(indNbExpPts[2], indNbStartPos));

  buildStationConnectorEdge(
    'IND_CHRYSTIE_SB',
    'IND_CHRYSTIE',
    indSbEndPos,
    indSbEndTan,
    grandEntryCenter,
    grandExitCenter,
    grandStationDir,
    grandStationRight,
    2.15,
    4.8,
    bridgePt(-880, -10.5, bridgeElevation(-880)),
    mbAxis,
    false,
    30
  );
  buildStationConnectorEdge(
    'IND_CHRYSTIE_NB',
    'IND_CHRYSTIE',
    indNbStartPos,
    vScale(indNbStartTan, -1),
    grandEntryCenter,
    grandExitCenter,
    grandStationDir,
    grandStationRight,
    -2.15,
    4.8,
    bridgePt(-880, -14.5, bridgeElevation(-880)),
    mbAxis,
    true,
    30
  );

  // ---------- 3. MANHATTAN BRIDGE 4 TRACKS (-880m .. +1040m) ----------
  const makeBridgeEdge = (id, latOffset, isNB, laneIdx) => {
    const pts = [];
    for (let m = -880; m <= 1040; m += 20) {
      const st = Math.abs(m) <= 880 ? 'bridge_manhattan' : 'bridge_approach';
      const p = bridgePt(m, latOffset, bridgeElevation(m));
      pts.push({ ...p, maxSpeedMph: 25, _st: st });
    }
    const ordered = isNB ? recomputeS([...pts].reverse()) : recomputeS(pts);
    addEdge({
      id,
      bundleId: 'MANHATTAN_BRIDGE',
      name: id,
      laneIndex: laneIdx,
      laneCount: 4,
      structure: 'bridge_manhattan',
      maxSpeedMph: 25,
      points: ordered,
    });
  };
  makeBridgeEdge('MB_NORTH_NB', -14.5, true, 0);
  makeBridgeEdge('MB_NORTH_SB', -10.5, false, 1);
  makeBridgeEdge('MB_SOUTH_NB', 10.5, true, 2);
  makeBridgeEdge('MB_SOUTH_SB', 14.5, false, 3);

  // ---------- 4. BROOKLYN APPROACH + DEKALB INTERLOCKING & 6-TRACK STATION ----------
  const dekalbDir = vNorm({ x: P_D24.x - P_R30.x, y: 0, z: P_D24.z - P_R30.z });
  const dekalbEntryCenter = {
    x: P_R30.x - dekalbDir.x * 165,
    y: 2.0,
    z: P_R30.z - dekalbDir.z * 165,
  };
  const dekalbExitCenter = {
    x: P_R30.x + dekalbDir.x * 165,
    y: 2.0,
    z: P_R30.z + dekalbDir.z * 165,
  };
  const dekalbSpine = sampleCatmullRom3D(
    [dekalbEntryCenter, { x: P_R30.x, y: 2.0, z: P_R30.z }, dekalbExitCenter],
    8
  );
  const sDeKalb = projectAlongSpline(dekalbSpine, P_R30);

  // DeKalb 6 parallel tracks (Right-Hand NYC Orientation: +right=SB, -right=NB):
  const dekalbLanes = [
    { id: 'DK_SB_OUT', lat: 15.5, nb: false },
    { id: 'DK_SB_IN', lat: 5.3, nb: false },
    { id: 'DK_SB_BYP', lat: 1.8, nb: false },
    { id: 'DK_NB_BYP', lat: -1.8, nb: true },
    { id: 'DK_NB_IN', lat: -5.3, nb: true },
    { id: 'DK_NB_OUT', lat: -15.5, nb: true },
  ];
  for (let i = 0; i < dekalbLanes.length; i++) {
    const dl = dekalbLanes[i];
    let pts = offsetCurve(dekalbSpine, dl.lat);
    if (dl.nb) pts = recomputeS([...pts].reverse());
    addEdge({
      id: dl.id,
      bundleId: 'DEKALB_STATION',
      name: `DeKalb Ave ${dl.id}`,
      laneIndex: i,
      laneCount: 6,
      structure: 'cut_and_cover',
      maxSpeedMph: 25,
      points: pts,
    });
  }

  // Brooklyn Portal <-> DeKalb Interlocking switch connectors!
  const getEdgeEnd = (edgeId, atEnd) => {
    const e = edges.find((x) => x.id === edgeId);
    const pts = e.points;
    if (atEnd) {
      const p = pts[pts.length - 1];
      const prev = pts[pts.length - 3];
      return { pos: p, tan: vNorm(vSub(p, prev)) };
    } else {
      const p = pts[0];
      const next = pts[2];
      return { pos: p, tan: vNorm(vSub(next, p)) };
    }
  };

  const addSwitchConnector = (id, fromEdgeId, toEdgeId, maxSpeedMph = 20, structure = 'portal') => {
    const start = getEdgeEnd(fromEdgeId, true);
    const end = getEdgeEnd(toEdgeId, false);
    const pts = buildConnectorPoints(start.pos, start.tan, end.pos, end.tan, 28);
    addEdge({
      id,
      bundleId: 'DEKALB_INTERLOCKING',
      name: id,
      laneIndex: 0,
      laneCount: 1,
      structure,
      maxSpeedMph,
      points: pts,
    });
  };

  // Southbound Bridge -> DeKalb Interlocking:
  // Q: MB_SOUTH_SB -> DK_SB_IN (stops at DeKalb)
  // N: MB_SOUTH_SB -> DK_SB_BYP (bypasses DeKalb!)
  // B: MB_NORTH_SB -> DK_SB_IN (crosses over into DeKalb Brighton stopping track!)
  // D: MB_NORTH_SB -> DK_SB_BYP (bypasses DeKalb!)
  addSwitchConnector('ILK_S_TO_DK_IN_SB', 'MB_SOUTH_SB', 'DK_SB_IN', 20, 'portal');
  addSwitchConnector('ILK_S_TO_DK_BYP_SB', 'MB_SOUTH_SB', 'DK_SB_BYP', 25, 'portal');
  addSwitchConnector('ILK_N_TO_DK_IN_SB', 'MB_NORTH_SB', 'DK_SB_IN', 20, 'portal');
  addSwitchConnector('ILK_N_TO_DK_BYP_SB', 'MB_NORTH_SB', 'DK_SB_BYP', 25, 'portal');

  // Northbound DeKalb Interlocking -> Bridge:
  addSwitchConnector('ILK_DK_IN_TO_S_NB', 'DK_NB_IN', 'MB_SOUTH_NB', 20, 'portal');
  addSwitchConnector('ILK_DK_BYP_TO_S_NB', 'DK_NB_BYP', 'MB_SOUTH_NB', 25, 'portal');
  addSwitchConnector('ILK_DK_IN_TO_N_NB', 'DK_NB_IN', 'MB_NORTH_NB', 20, 'portal');
  addSwitchConnector('ILK_DK_BYP_TO_N_NB', 'DK_NB_BYP', 'MB_NORTH_NB', 25, 'portal');

  // ---------- 5. ATLANTIC AVE - BARCLAYS CTR (BRIGHTON 2-TRACK & 4TH AVE 4-TRACK) ----------
  const brightonEnd = { x: P_D24.x + 110, y: 4.0, z: P_D24.z + 240 };
  const brightonStart = { x: P_D24.x - 105, y: 3.4, z: P_D24.z - 210 };
  const brightonSpine = sampleCatmullRom3D(
    [brightonStart, { x: P_D24.x, y: 4.0, z: P_D24.z }, brightonEnd],
    8
  );
  const sAtlanticBrighton = projectAlongSpline(brightonSpine, P_D24);
  addEdge({
    id: 'BRIGHTON_SB',
    bundleId: 'BMT_BRIGHTON',
    name: 'Atlantic Ave Brighton SB',
    laneIndex: 0,
    laneCount: 2,
    structure: 'cut_and_cover',
    maxSpeedMph: 35,
    points: offsetCurve(brightonSpine, 5.2),
  });
  addEdge({
    id: 'BRIGHTON_NB',
    bundleId: 'BMT_BRIGHTON',
    name: 'Atlantic Ave Brighton NB',
    laneIndex: 1,
    laneCount: 2,
    structure: 'cut_and_cover',
    maxSpeedMph: 35,
    points: recomputeS([...offsetCurve(brightonSpine, -5.2)].reverse()),
  });

  const fourthStart = { x: P_R31.x - 75, y: 3.4, z: P_R31.z - 215 };
  const fourthEnd = { x: P_R31.x + 80, y: 4.0, z: P_R31.z + 240 };
  const fourthSpine = sampleCatmullRom3D(
    [fourthStart, { x: P_R31.x, y: 4.0, z: P_R31.z }, fourthEnd],
    8
  );
  const sAtlantic4th = projectAlongSpline(fourthSpine, P_R31);
  const faLanes = [
    { id: 'FA_SB_LOC', lat: 12.9, nb: false },
    { id: 'FA_SB_EXP', lat: 3.1, nb: false },
    { id: 'FA_NB_EXP', lat: -3.1, nb: true },
    { id: 'FA_NB_LOC', lat: -12.9, nb: true },
  ];
  for (let i = 0; i < faLanes.length; i++) {
    let pts = offsetCurve(fourthSpine, faLanes[i].lat);
    if (faLanes[i].nb) pts = recomputeS([...pts].reverse());
    addEdge({
      id: faLanes[i].id,
      bundleId: 'BMT_4AV',
      name: `Atlantic Ave 4th Ave ${faLanes[i].id}`,
      laneIndex: i,
      laneCount: 4,
      structure: 'cut_and_cover',
      maxSpeedMph: 35,
      points: pts,
    });
  }

  // DeKalb -> Atlantic Connectors
  addSwitchConnector('DK_IN_TO_BRIGHTON_SB', 'DK_SB_IN', 'BRIGHTON_SB', 25, 'cut_and_cover');
  addSwitchConnector('BRIGHTON_TO_DK_IN_NB', 'BRIGHTON_NB', 'DK_NB_IN', 25, 'cut_and_cover');
  addSwitchConnector('DK_BYP_TO_FA_EXP_SB', 'DK_SB_BYP', 'FA_SB_EXP', 30, 'cut_and_cover');
  addSwitchConnector('FA_EXP_TO_DK_BYP_NB', 'FA_NB_EXP', 'DK_NB_BYP', 30, 'cut_and_cover');

  // DeKalb Outer <-> Atlantic 4th Ave Local (shared by R train!)
  addSwitchConnector('DK_OUT_TO_FA_LOC_SB', 'DK_SB_OUT', 'FA_SB_LOC', 25, 'cut_and_cover');
  addSwitchConnector('FA_LOC_TO_DK_OUT_NB', 'FA_NB_LOC', 'DK_NB_OUT', 25, 'cut_and_cover');

  // Connect graph prev/next pointers for mainline edges
  const linkEdges = (aId, bId) => {
    const a = edges.find((e) => e.id === aId);
    const b = edges.find((e) => e.id === bId);
    if (a && b) {
      if (!a.nextEdgeIds.includes(bId)) a.nextEdgeIds.push(bId);
      if (!b.prevEdgeIds.includes(aId)) b.prevEdgeIds.push(aId);
    }
  };
  const shiftEdgeChains = {
    Q_SB: ['BW_SB_EXP', 'BW_CANAL_LOW_SB', 'MB_SOUTH_SB', 'ILK_S_TO_DK_IN_SB', 'DK_SB_IN', 'DK_IN_TO_BRIGHTON_SB', 'BRIGHTON_SB'],
    Q_NB: ['BRIGHTON_NB', 'BRIGHTON_TO_DK_IN_NB', 'DK_NB_IN', 'ILK_DK_IN_TO_S_NB', 'MB_SOUTH_NB', 'BW_CANAL_LOW_NB', 'BW_NB_EXP'],
    N_SB: ['BW_SB_EXP', 'BW_CANAL_LOW_SB', 'MB_SOUTH_SB', 'ILK_S_TO_DK_BYP_SB', 'DK_SB_BYP', 'DK_BYP_TO_FA_EXP_SB', 'FA_SB_EXP'],
    N_NB: ['FA_NB_EXP', 'FA_EXP_TO_DK_BYP_NB', 'DK_NB_BYP', 'ILK_DK_BYP_TO_S_NB', 'MB_SOUTH_NB', 'BW_CANAL_LOW_NB', 'BW_NB_EXP'],
    B_SB: ['IND6_SB_EXP', 'IND_CHRYSTIE_SB', 'MB_NORTH_SB', 'ILK_N_TO_DK_IN_SB', 'DK_SB_IN', 'DK_IN_TO_BRIGHTON_SB', 'BRIGHTON_SB'],
    B_NB: ['BRIGHTON_NB', 'BRIGHTON_TO_DK_IN_NB', 'DK_NB_IN', 'ILK_DK_IN_TO_N_NB', 'MB_NORTH_NB', 'IND_CHRYSTIE_NB', 'IND6_NB_EXP'],
    D_SB: ['IND6_SB_EXP', 'IND_CHRYSTIE_SB', 'MB_NORTH_SB', 'ILK_N_TO_DK_BYP_SB', 'DK_SB_BYP', 'DK_BYP_TO_FA_EXP_SB', 'FA_SB_EXP'],
    D_NB: ['FA_NB_EXP', 'FA_EXP_TO_DK_BYP_NB', 'DK_NB_BYP', 'ILK_DK_BYP_TO_N_NB', 'MB_NORTH_NB', 'IND_CHRYSTIE_NB', 'IND6_NB_EXP'],
  };
  for (const chain of Object.values(shiftEdgeChains)) {
    for (let i = 0; i < chain.length - 1; i++) {
      linkEdges(chain[i], chain[i + 1]);
    }
  }
  linkEdges('BW_SB_LOC', 'BW_CANAL_UP_SB_LOC');
  linkEdges('BW_CANAL_UP_NB_LOC', 'BW_NB_LOC');
  linkEdges('DK_SB_OUT', 'DK_OUT_TO_FA_LOC_SB');
  linkEdges('DK_OUT_TO_FA_LOC_SB', 'FA_SB_LOC');
  linkEdges('FA_NB_LOC', 'FA_LOC_TO_DK_OUT_NB');
  linkEdges('FA_LOC_TO_DK_OUT_NB', 'DK_NB_OUT');

  // ---------- 6. STATIONS & PLATFORMS (Mathematical platformSide!) ----------
  const edgeById = new Map(edges.map((e) => [e.id, e]));
  const sampleEdge = (edgeId, s) => samplePolylineAtS(edgeById.get(edgeId).points, s);
  const projectOnEdge = (edgeId, ptXZ) => {
    const pts = edgeById.get(edgeId).points;
    let bestS = 0;
    let bestD = Infinity;
    for (const p of pts) {
      const d = Math.hypot(p.x - ptXZ.x, p.z - ptXZ.z);
      if (d < bestD) {
        bestD = d;
        bestS = p.s;
      }
    }
    return bestS;
  };

  const buildPlatformCenterline = (spine, centerS, latOffset, length = 183.5) => {
    const half = length / 2;
    const pts = [];
    for (let ds = -half; ds <= half; ds += 15) {
      const smp = samplePolylineAtS(spine, centerS + ds);
      pts.push({
        x: Number((smp.pos.x + smp.right.x * latOffset).toFixed(3)),
        y: Number(smp.pos.y.toFixed(3)),
        z: Number((smp.pos.z + smp.right.z * latOffset).toFixed(3)),
      });
    }
    const lastSmp = samplePolylineAtS(spine, centerS + half);
    pts.push({
      x: Number((lastSmp.pos.x + lastSmp.right.x * latOffset).toFixed(3)),
      y: Number(lastSmp.pos.y.toFixed(3)),
      z: Number((lastSmp.pos.z + lastSmp.right.z * latOffset).toFixed(3)),
    });
    return pts;
  };

  const makeStopBinding = (edgeId, platformCenterPts, targetXZ, platformLength = 183.5) => {
    const e = edgeById.get(edgeId);
    // Find midpoint of platform along edge, then place 10-car stop marker at +0.498 * platformLength
    // so a full 10-car B-Division consist (183.5m) sits 100% flush inside the platform with zero rear overhang!
    const midPlatform = platformCenterPts[Math.floor(platformCenterPts.length / 2)];
    const midS = projectOnEdge(edgeId, targetXZ ?? midPlatform);
    const stopS = Math.min(e.length - 12, Math.max(190, midS + platformLength * 0.498));
    const headPose = sampleEdge(edgeId, stopS);
    const midPose = sampleEdge(edgeId, Math.max(15, stopS - platformLength * 0.498));
    const toPlat = vSub(midPlatform, midPose.pos);
    const dotRight = vDot(toPlat, midPose.right);
    const platformSide = dotRight >= 0 ? 'right' : 'left';
    const sideSign = platformSide === 'right' ? 1 : -1;

    // 10-car stop marker & Zebra Board hung along platform edge / ceiling near operator cab (+2.4m ahead of stopS)
    const markerPos = {
      x: Number((headPose.pos.x + headPose.right.x * sideSign * 2.25 + headPose.tan.x * 1.5).toFixed(3)),
      y: Number((headPose.pos.y + 2.45).toFixed(3)),
      z: Number((headPose.pos.z + headPose.right.z * sideSign * 2.25 + headPose.tan.z * 1.5).toFixed(3)),
    };
    const zebraPos = {
      x: Number((headPose.pos.x + headPose.right.x * sideSign * 2.6 + headPose.tan.x * 6.0).toFixed(3)),
      y: Number((headPose.pos.y + 2.55).toFixed(3)),
      z: Number((headPose.pos.z + headPose.right.z * sideSign * 2.6 + headPose.tan.z * 6.0).toFixed(3)),
    };
    return {
      edgeId,
      stopS: Number(stopS.toFixed(2)),
      platformSide,
      markerPos,
      markerTangent: headPose.tan,
      zebraBoardPos: zebraPos,
      zebraBoardNormal: vScale(headPose.right, -sideSign),
      stopWindowHalfM: 10,
    };
  };

  const stations = [];

  // 1) 34 St-Herald Sq (BMT Broadway)
  {
    const westIsland = buildPlatformCenterline(bwMainSpline, sBwHerald, 8.0, 183.5);
    const eastIsland = buildPlatformCenterline(bwMainSpline, sBwHerald, -8.0, 183.5);
    stations.push({
      id: 'R17',
      gtfsStopId: 'R17',
      name: '34 St–Herald Sq',
      division: 'B',
      line: 'BMT Broadway',
      routes: ['N', 'Q', 'R', 'W'],
      tileTrimColor: '#D4AF37',
      columnColor: '#C49A28',
      style: 'herald_gold',
      busyness: 0.95,
      center: { x: P_R17.x, y: 3.0, z: P_R17.z },
      platforms: [
        { id: 'R17_P_SB', name: 'Downtown / Brooklyn', type: 'island', width: 6.6, height: 1.12, length: 183.5, centerPoints: westIsland, wallSide: 'none' },
        { id: 'R17_P_NB', name: 'Uptown / Queens', type: 'island', width: 6.6, height: 1.12, length: 183.5, centerPoints: eastIsland, wallSide: 'none' },
      ],
      stops: [
        makeStopBinding('BW_SB_LOC', westIsland, P_R17),
        makeStopBinding('BW_SB_EXP', westIsland, P_R17),
        makeStopBinding('BW_NB_EXP', eastIsland, P_R17),
        makeStopBinding('BW_NB_LOC', eastIsland, P_R17),
      ],
    });
  }

  // 2) 28 St & 23 St (BMT Local side stations visible while passing on express!)
  for (const [id, name, sPos, pXZ] of [
    ['R18', '28 St', sBw28, P_R18],
    ['R19', '23 St', sBw23, P_R19],
    ['R21', '8 St–NYU', sBw8, P_R21],
    ['R22', 'Prince St', sBwPrince, P_R22],
  ]) {
    const westSide = buildPlatformCenterline(bwMainSpline, sPos, 9.8, 175);
    const eastSide = buildPlatformCenterline(bwMainSpline, sPos, -9.8, 175);
    stations.push({
      id,
      gtfsStopId: id,
      name,
      division: 'B',
      line: 'BMT Broadway Local',
      routes: ['R', 'W'],
      tileTrimColor: '#486884',
      columnColor: '#3B546B',
      style: 'bmt_local',
      busyness: 0.5,
      center: { x: pXZ.x, y: 2.2, z: pXZ.z },
      platforms: [
        { id: `${id}_P_SB`, name: 'Downtown', type: 'side', width: 4.5, height: 1.12, length: 175, centerPoints: westSide, wallSide: 'right' },
        { id: `${id}_P_NB`, name: 'Uptown', type: 'side', width: 4.5, height: 1.12, length: 175, centerPoints: eastSide, wallSide: 'left' },
      ],
      stops: [
        makeStopBinding('BW_SB_LOC', westSide, pXZ, 175),
        makeStopBinding('BW_NB_LOC', eastSide, pXZ, 175),
      ],
    });
  }

  // 3) 14 St-Union Sq (BMT Broadway Express)
  {
    const westIsland = buildPlatformCenterline(bwMainSpline, sBwUnion, 8.0, 183.5);
    const eastIsland = buildPlatformCenterline(bwMainSpline, sBwUnion, -8.0, 183.5);
    stations.push({
      id: 'R20',
      gtfsStopId: 'R20',
      name: '14 St–Union Sq',
      division: 'B',
      line: 'BMT Broadway',
      routes: ['N', 'Q', 'R', 'W'],
      tileTrimColor: '#2E7D32',
      columnColor: '#2E6B34',
      style: 'union_green',
      busyness: 0.96,
      center: { x: P_R20.x, y: 2.5, z: P_R20.z },
      platforms: [
        { id: 'R20_P_SB', name: 'Downtown / Brooklyn', type: 'island', width: 6.6, height: 1.12, length: 183.5, centerPoints: westIsland, wallSide: 'none' },
        { id: 'R20_P_NB', name: 'Uptown / Queens', type: 'island', width: 6.6, height: 1.12, length: 183.5, centerPoints: eastIsland, wallSide: 'none' },
      ],
      stops: [
        makeStopBinding('BW_SB_LOC', westIsland, P_R20),
        makeStopBinding('BW_SB_EXP', westIsland, P_R20),
        makeStopBinding('BW_NB_EXP', eastIsland, P_R20),
        makeStopBinding('BW_NB_LOC', eastIsland, P_R20),
      ],
    });
  }

  // 4) Canal St (Upper Local) + Canal St (Lower Bridge Line)
  {
    const westSide = buildPlatformCenterline(bwUpperSpline, sCanalUpper, 9.8, 175);
    const eastSide = buildPlatformCenterline(bwUpperSpline, sCanalUpper, -9.8, 175);
    stations.push({
      id: 'R23',
      gtfsStopId: 'R23',
      name: 'Canal St (Upper)',
      division: 'B',
      line: 'BMT Broadway Local',
      routes: ['R', 'W'],
      tileTrimColor: '#8B4513',
      columnColor: '#4A5D6E',
      style: 'canal_bmt',
      busyness: 0.72,
      center: { x: P_R23.x, y: 6.2, z: P_R23.z },
      platforms: [
        { id: 'R23_P_SB', name: 'Downtown', type: 'side', width: 4.5, height: 1.12, length: 175, centerPoints: westSide, wallSide: 'right' },
        { id: 'R23_P_NB', name: 'Uptown', type: 'side', width: 4.5, height: 1.12, length: 175, centerPoints: eastSide, wallSide: 'left' },
      ],
      stops: [
        makeStopBinding('BW_CANAL_UP_SB_LOC', westSide, P_R23, 175),
        makeStopBinding('BW_CANAL_UP_NB_LOC', eastSide, P_R23, 175),
      ],
    });

    const lowWest = buildPlatformCenterline(canalPlatLine, 92, 6.0, 183.5);
    const lowEast = buildPlatformCenterline(canalPlatLine, 92, -6.0, 183.5);
    stations.push({
      id: 'Q01',
      gtfsStopId: 'Q01',
      name: 'Canal St (Bridge)',
      division: 'B',
      line: 'BMT Manhattan Bridge',
      routes: ['N', 'Q'],
      tileTrimColor: '#A0522D',
      columnColor: '#375A7F',
      style: 'canal_bmt',
      busyness: 0.85,
      center: { x: canalCenterPt.x, y: -2.6, z: canalCenterPt.z },
      hasWestBellmouthStubs: true,
      platforms: [
        { id: 'Q01_P_SB', name: 'Brooklyn via Bridge', type: 'side', width: 4.5, height: 1.12, length: 183.5, centerPoints: lowWest, wallSide: 'right' },
        { id: 'Q01_P_NB', name: 'Uptown Broadway Exp', type: 'side', width: 4.5, height: 1.12, length: 183.5, centerPoints: lowEast, wallSide: 'left' },
      ],
      stops: [
        makeStopBinding('BW_CANAL_LOW_SB', lowWest, canalCenterPt),
        makeStopBinding('BW_CANAL_LOW_NB', lowEast, canalCenterPt),
      ],
    });
  }

  // 5) IND 6th Ave Stations: 34 St-Herald Sq IND, W 4 St, Broadway-Lafayette, Grand St
  {
    const d17W = buildPlatformCenterline(indMainSpline, sIndHerald, 8.0, 183.5);
    const d17E = buildPlatformCenterline(indMainSpline, sIndHerald, -8.0, 183.5);
    stations.push({
      id: 'D17',
      gtfsStopId: 'D17',
      name: '34 St–Herald Sq (6 Av)',
      division: 'B',
      line: 'IND 6th Avenue',
      routes: ['B', 'D', 'F', 'M'],
      tileTrimColor: '#FF6319',
      columnColor: '#C85A17',
      style: 'herald_gold',
      busyness: 0.94,
      center: { x: P_D17.x, y: -4.0, z: P_D17.z },
      platforms: [
        { id: 'D17_P_SB', name: 'Downtown / Brooklyn', type: 'island', width: 6.6, height: 1.12, length: 183.5, centerPoints: d17W, wallSide: 'none' },
        { id: 'D17_P_NB', name: 'Uptown / Bronx', type: 'island', width: 6.6, height: 1.12, length: 183.5, centerPoints: d17E, wallSide: 'none' },
      ],
      stops: [
        makeStopBinding('IND6_SB_EXP', d17W, P_D17),
        makeStopBinding('IND6_SB_LOC', d17W, P_D17),
        makeStopBinding('IND6_NB_EXP', d17E, P_D17),
        makeStopBinding('IND6_NB_LOC', d17E, P_D17),
      ],
    });

    // 23 St (D18) & 14 St (D19) IND 6th Ave Local Side Platforms
    for (const [sid, sname, ptXZ] of [
      ['D18', '23 St (6 Av)', P_D18],
      ['D19', '14 St (6 Av)', P_D19],
    ]) {
      const sLoc = projectAlongSpline(indMainSpline, ptXZ);
      const pW = buildPlatformCenterline(indMainSpline, sLoc, 9.72, 183.5);
      const pE = buildPlatformCenterline(indMainSpline, sLoc, -9.72, 183.5);
      stations.push({
        id: sid,
        gtfsStopId: sid,
        name: sname,
        division: 'B',
        line: 'IND 6th Avenue',
        routes: ['F', 'M'],
        tileTrimColor: '#FF6319',
        columnColor: '#7A3E18',
        style: 'ind_local',
        busyness: 0.8,
        center: { x: ptXZ.x, y: -4.0, z: ptXZ.z },
        platforms: [
          { id: `${sid}_P_SB`, name: 'Downtown Local', type: 'side', width: 3.9, height: 1.12, length: 183.5, centerPoints: pW, wallSide: 'right' },
          { id: `${sid}_P_NB`, name: 'Uptown Local', type: 'side', width: 3.9, height: 1.12, length: 183.5, centerPoints: pE, wallSide: 'left' },
        ],
        stops: [
          makeStopBinding('IND6_SB_LOC', pW, ptXZ),
          makeStopBinding('IND6_NB_LOC', pE, ptXZ),
        ],
      });
    }

    const d20W = buildPlatformCenterline(indMainSpline, sIndW4, 8.0, 183.5);
    const d20E = buildPlatformCenterline(indMainSpline, sIndW4, -8.0, 183.5);
    stations.push({
      id: 'D20',
      gtfsStopId: 'D20',
      name: 'W 4 St–Wash Sq',
      division: 'B',
      line: 'IND 6th Avenue',
      routes: ['B', 'D', 'F', 'M'],
      tileTrimColor: '#3A7CA5',
      columnColor: '#2F6690',
      style: 'ind_local',
      busyness: 0.9,
      center: { x: P_D20.x, y: -4.0, z: P_D20.z },
      platforms: [
        { id: 'D20_P_SB', name: 'Downtown / Brooklyn', type: 'island', width: 6.6, height: 1.12, length: 183.5, centerPoints: d20W, wallSide: 'none' },
        { id: 'D20_P_NB', name: 'Uptown / Bronx', type: 'island', width: 6.6, height: 1.12, length: 183.5, centerPoints: d20E, wallSide: 'none' },
      ],
      stops: [
        makeStopBinding('IND6_SB_EXP', d20W, P_D20),
        makeStopBinding('IND6_SB_LOC', d20W, P_D20),
        makeStopBinding('IND6_NB_EXP', d20E, P_D20),
        makeStopBinding('IND6_NB_LOC', d20E, P_D20),
      ],
    });

    const d21W = buildPlatformCenterline(indMainSpline, sIndBwayLaf, 8.0, 183.5);
    const d21E = buildPlatformCenterline(indMainSpline, sIndBwayLaf, -8.0, 183.5);
    stations.push({
      id: 'D21',
      gtfsStopId: 'D21',
      name: 'Broadway–Lafayette St',
      division: 'B',
      line: 'IND 6th Avenue',
      routes: ['B', 'D', 'F', 'M'],
      tileTrimColor: '#2D6A4F',
      columnColor: '#40916C',
      style: 'ind_local',
      busyness: 0.85,
      center: { x: P_D21.x, y: -3.5, z: P_D21.z },
      platforms: [
        { id: 'D21_P_SB', name: 'Downtown / Brooklyn', type: 'island', width: 6.6, height: 1.12, length: 183.5, centerPoints: d21W, wallSide: 'none' },
        { id: 'D21_P_NB', name: 'Uptown / Bronx', type: 'island', width: 6.6, height: 1.12, length: 183.5, centerPoints: d21E, wallSide: 'none' },
      ],
      stops: [
        makeStopBinding('IND6_SB_EXP', d21W, P_D21),
        makeStopBinding('IND6_SB_LOC', d21W, P_D21),
        makeStopBinding('IND6_NB_EXP', d21E, P_D21),
        makeStopBinding('IND6_NB_LOC', d21E, P_D21),
      ],
    });

    const grandPlatLine = [];
    for (let d = -92; d <= 92; d += 15.3) {
      const p = vAdd(grandCenterPt, vScale(grandStationDir, d));
      grandPlatLine.push({ x: p.x, y: 4.8, z: p.z, s: d + 92 });
    }
    const d22W = buildPlatformCenterline(grandPlatLine, 92, 6.0, 183.5);
    const d22E = buildPlatformCenterline(grandPlatLine, 92, -6.0, 183.5);
    stations.push({
      id: 'D22',
      gtfsStopId: 'D22',
      name: 'Grand St',
      division: 'B',
      line: 'IND Chrystie St',
      routes: ['B', 'D'],
      tileTrimColor: '#E07A5F',
      columnColor: '#C85A17',
      style: 'grand_ind',
      busyness: 0.82,
      center: { x: P_D22.x, y: 4.8, z: P_D22.z },
      hasSecondAveFalseWalls: true,
      platforms: [
        { id: 'D22_P_SB', name: 'Brooklyn via Bridge', type: 'side', width: 4.5, height: 1.12, length: 183.5, centerPoints: d22W, wallSide: 'right' },
        { id: 'D22_P_NB', name: 'Uptown 6th Ave', type: 'side', width: 4.5, height: 1.12, length: 183.5, centerPoints: d22E, wallSide: 'left' },
      ],
      stops: [
        makeStopBinding('IND_CHRYSTIE_SB', d22W, P_D22),
        makeStopBinding('IND_CHRYSTIE_NB', d22E, P_D22),
      ],
    });
  }

  // 6) DeKalb Ave (6-track, 2 wide islands, 2 center express bypass tracks!)
  {
    const dkW = buildPlatformCenterline(dekalbSpine, sDeKalb, 10.4, 183.5);
    const dkE = buildPlatformCenterline(dekalbSpine, sDeKalb, -10.4, 183.5);
    stations.push({
      id: 'R30',
      gtfsStopId: 'R30',
      name: 'DeKalb Av',
      division: 'B',
      line: 'BMT DeKalb Interlocking',
      routes: ['B', 'Q', 'R'],
      tileTrimColor: '#2A9D8F',
      columnColor: '#264653',
      style: 'dekalb_6track',
      busyness: 0.88,
      center: { x: P_R30.x, y: 2.0, z: P_R30.z },
      platforms: [
        { id: 'R30_P_SB', name: 'Southbound Brighton / 4th Av', type: 'island', width: 7.0, height: 1.12, length: 183.5, centerPoints: dkW, wallSide: 'none' },
        { id: 'R30_P_NB', name: 'Manhattan via Bridge / Tunnel', type: 'island', width: 7.0, height: 1.12, length: 183.5, centerPoints: dkE, wallSide: 'none' },
      ],
      stops: [
        makeStopBinding('DK_SB_OUT', dkW, P_R30),
        makeStopBinding('DK_SB_IN', dkW, P_R30),
        makeStopBinding('DK_NB_IN', dkE, P_R30),
        makeStopBinding('DK_NB_OUT', dkE, P_R30),
      ],
    });
  }

  // 7) Atlantic Ave-Barclays Ctr (Brighton 2-track & 4th Ave 4-track)
  {
    const brIsland = buildPlatformCenterline(brightonSpine, sAtlanticBrighton, 0, 183.5);
    stations.push({
      id: 'D24',
      gtfsStopId: 'D24',
      name: 'Atlantic Av–Barclays Ctr',
      division: 'B',
      line: 'BMT Brighton',
      routes: ['B', 'Q'],
      tileTrimColor: '#F4A261',
      columnColor: '#2B4C7E',
      style: 'atlantic_modern',
      busyness: 0.95,
      center: { x: P_D24.x, y: 4.0, z: P_D24.z },
      platforms: [
        { id: 'D24_P_ISL', name: 'Brighton Line Island', type: 'island', width: 7.2, height: 1.12, length: 183.5, centerPoints: brIsland, wallSide: 'none' },
      ],
      stops: [
        makeStopBinding('BRIGHTON_SB', brIsland, P_D24),
        makeStopBinding('BRIGHTON_NB', brIsland, P_D24),
      ],
    });

    const faW = buildPlatformCenterline(fourthSpine, sAtlantic4th, 8.0, 183.5);
    const faE = buildPlatformCenterline(fourthSpine, sAtlantic4th, -8.0, 183.5);
    stations.push({
      id: 'R31',
      gtfsStopId: 'R31',
      name: 'Atlantic Av–Barclays Ctr',
      division: 'B',
      line: 'BMT 4th Avenue',
      routes: ['D', 'N', 'R'],
      tileTrimColor: '#E76F51',
      columnColor: '#2B4C7E',
      style: 'atlantic_modern',
      busyness: 0.95,
      center: { x: P_R31.x, y: 4.0, z: P_R31.z },
      platforms: [
        { id: 'R31_P_SB', name: 'Southbound 4th Ave', type: 'island', width: 6.6, height: 1.12, length: 183.5, centerPoints: faW, wallSide: 'none' },
        { id: 'R31_P_NB', name: 'Manhattan Express / Local', type: 'island', width: 6.6, height: 1.12, length: 183.5, centerPoints: faE, wallSide: 'none' },
      ],
      stops: [
        makeStopBinding('FA_SB_LOC', faW, P_R31),
        makeStopBinding('FA_SB_EXP', faW, P_R31),
        makeStopBinding('FA_NB_EXP', faE, P_R31),
        makeStopBinding('FA_NB_LOC', faE, P_R31),
      ],
    });
  }

  const { irtShifts, irtAiSpawns, licCoords } = await appendIrt6And7Lines({
    byGtfsId,
    gtfsDir: GTFS_DIR,
    toXZ,
    sampleCatmullRom3D,
    recomputeS,
    offsetCurve,
    buildPlatformCenterline,
    makeStopBinding,
    gtfsDurations,
    edges,
    edgeById,
    stations,
  });

  const { extendedCoreShifts, extraShifts, extraAiSpawns } = await appendFullNycSubwayLines({
    byGtfsId,
    gtfsDir: GTFS_DIR,
    toXZ,
    recomputeS,
    buildPlatformCenterline,
    makeStopBinding,
    gtfsDurations,
    edges,
    edgeById,
    stations,
  });

  // Enrich every station's routes with all connecting routes in its MTA Complex ID so PA & HUD announce full transfers!
  const routesByComplexId = new Map();
  for (const row of stationRows) {
    const cid = row['Complex ID'];
    if (!cid) continue;
    const rts = (row['Daytime Routes'] || '').trim().split(/\s+/).filter(Boolean);
    let set = routesByComplexId.get(cid);
    if (!set) {
      set = new Set();
      routesByComplexId.set(cid, set);
    }
    for (const r of rts) set.add(r);
  }
  for (const st of stations) {
    const row = byGtfsId.get(st.gtfsStopId);
    const cid = row?.['Complex ID'];
    const complexSet = cid ? routesByComplexId.get(cid) : null;
    if (complexSet) {
      for (const r of complexSet) {
        if (!st.routes.includes(r)) {
          st.routes.push(r);
        }
      }
    }
  }

  // ---------- 7. SIGNALS, TIMERS & SPEED ZONES ----------
  const signals = [];
  const speedZones = [];
  let sigIdx = 1;

  for (const edge of edges) {
    // Speed zones on Bridge downgrade & Interlockings
    if (edge.id.startsWith('MB_')) {
      speedZones.push({
        edgeId: edge.id,
        startS: 0,
        endS: edge.length,
        limitMph: 25,
        reason: 'Manhattan Bridge Structural Limit (25 MPH)',
      });
    } else if (edge.id.startsWith('ILK_')) {
      speedZones.push({
        edgeId: edge.id,
        startS: 0,
        endS: edge.length,
        limitMph: 20,
        reason: 'DeKalb Interlocking Switch Limit (20 MPH)',
      });
    }

    // Place wayside signals every ~230m on core/interlocking edges and ~580m on long trunk corridors
    const sigStep = edge.length > 7500 ? 580 : 230;
    const count = Math.max(1, Math.floor(edge.length / sigStep));
    const step = edge.length / (count + 0.35);
    for (let k = 1; k <= count; k++) {
      const s = Number(Math.min(edge.length - 18, k * step).toFixed(1));
      const smp = samplePolylineAtS(edge.points, s);
      let timerType = 'NONE';
      let timerSpeedMph = 25;
      let timerApproachDist = 140;
      let isHomeSignal = edge.id.startsWith('ILK_') || (k === count && edge.nextEdgeIds.length > 0);

      // Grade Timer (GT) on Manhattan Bridge downgrades & portal approaches
      if (edge.id.startsWith('MB_') && s > edge.length * 0.52 && k === count) {
        timerType = 'GT';
        timerSpeedMph = 20;
        timerApproachDist = 150;
      }
      // Station Timer (ST) on station approaches / interlocking entrances
      if (
        (edge.id === 'BW_SB_EXP' || edge.id === 'IND6_SB_EXP') &&
        k === Math.floor(count * 0.55)
      ) {
        timerType = 'ST';
        timerSpeedMph = 20;
        timerApproachDist = 120;
      }

      const prefix = edge.id.startsWith('MB_NORTH')
        ? 'H'
        : edge.id.startsWith('MB_SOUTH')
          ? 'A'
          : edge.id.startsWith('DK')
            ? 'DK'
            : 'B';
      signals.push({
        id: `SIG_${sigIdx++}`,
        edgeId: edge.id,
        s,
        position: {
          x: Number((smp.pos.x + smp.right.x * 2.05).toFixed(3)),
          y: Number((smp.pos.y + 2.25).toFixed(3)),
          z: Number((smp.pos.z + smp.right.z * 2.05).toFixed(3)),
        },
        tangent: smp.tan,
        right: smp.right,
        timerType,
        timerSpeedMph,
        timerApproachDist,
        isHomeSignal,
        label: `${prefix}-${100 + sigIdx}`,
        speedLimitAfterMph: edge.maxSpeedMph,
      });
    }
  }

  // ---------- 8. SHIFTS (8 PLAYABLE ROUTES: Q/N/B/D SB & NB) ----------
  const stationById = new Map(stations.map((st) => [st.id, st]));

  const buildShift = (id, routeId, direction, headsign, stationIds, description) => {
    const chain = shiftEdgeChains[id];
    const isBway = routeId === 'Q' || routeId === 'N';
    const routeColor = isBway ? '#FCCC0A' : '#FF6319';
    const routeTextColor = isBway ? '#111111' : '#FFFFFF';
    const dirNum = direction === 'SB' ? '1' : '0';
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
      if (!bind) {
        throw new Error(`Shift ${id} missing stop binding for station ${sid}`);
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
        arrSec = scheduledStops[i - 1].scheduledDepartureSec + 85;
        depSec = arrSec + 20;
      }
      fallbackTime = depSec + 95;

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
      directionLabel: direction === 'SB' ? 'Southbound → Brooklyn' : 'Northbound → Manhattan',
      headsign,
      carCount: 10,
      edgeIds: chain,
      totalLength: Number(cursorS.toFixed(2)),
      scheduledStops,
      totalDurationSec: scheduledStops[scheduledStops.length - 1]?.scheduledArrivalSec ?? 720,
      description,
    };
  };

  const shifts = [
    ...extendedCoreShifts,
    ...irtShifts.filter((s) => s.routeId === '7'),
    ...extraShifts,
  ];

  // ---------- 9. PERPENDICULAR MULTI-LEVEL CROSSING TUNNELS ----------
  const P_L03 = stXZ('L03');
  const P_M20 = stXZ('M20');
  const crossingTunnels = [
    {
      id: 'CROSS_L_14ST',
      name: 'BMT Canarsie Line (L)',
      routes: ['L'],
      width: 11,
      height: 5.5,
      points: [
        { x: P_L03.x - 180, y: -7.8, z: P_L03.z - 55 },
        { x: P_L03.x + 180, y: -7.8, z: P_L03.z + 55 },
      ],
    },
    {
      id: 'CROSS_ACE_W4',
      name: 'IND 8th Ave Upper (A/C/E)',
      routes: ['A', 'C', 'E'],
      width: 18,
      height: 5.5,
      points: [
        { x: P_D20.x - 20, y: 6.8, z: P_D20.z - 170 },
        { x: P_D20.x + 20, y: 6.8, z: P_D20.z + 170 },
      ],
    },
  ];

  // ---------- 10. AI TRAFFIC SPAWNS (Dense 2-5 min Headways across BMT / IND) ----------
  const aiSpawns = [
    // Broadway Local R / W (SB & NB, ~4.18 km each -> 2 trains per direction ~2 km apart)
    {
      id: 'AI_R_SB_LOCAL_1',
      routeId: 'R',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      edgeIds: ['BW_SB_LOC', 'BW_CANAL_UP_SB_LOC'],
      initialS: 750,
      carCount: 10,
      maxSpeedMph: 35,
      stopStationIds: ['R17', 'R18', 'R19', 'R20', 'R21', 'R22', 'R23'],
      loop: true,
    },
    {
      id: 'AI_W_SB_LOCAL_2',
      routeId: 'W',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      edgeIds: ['BW_SB_LOC', 'BW_CANAL_UP_SB_LOC'],
      initialS: 2700,
      carCount: 10,
      maxSpeedMph: 35,
      stopStationIds: ['R17', 'R18', 'R19', 'R20', 'R21', 'R22', 'R23'],
      loop: true,
    },
    {
      id: 'AI_W_NB_LOCAL_1',
      routeId: 'W',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      edgeIds: ['BW_CANAL_UP_NB_LOC', 'BW_NB_LOC'],
      initialS: 650,
      carCount: 10,
      maxSpeedMph: 35,
      stopStationIds: ['R23', 'R22', 'R21', 'R20', 'R19', 'R18', 'R17'],
      loop: true,
    },
    {
      id: 'AI_R_NB_LOCAL_2',
      routeId: 'R',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      edgeIds: ['BW_CANAL_UP_NB_LOC', 'BW_NB_LOC'],
      initialS: 2600,
      carCount: 10,
      maxSpeedMph: 35,
      stopStationIds: ['R23', 'R22', 'R21', 'R20', 'R19', 'R18', 'R17'],
      loop: true,
    },
    // 6th Ave Local F / M (SB & NB, ~3.5 km each -> 2 trains per direction)
    {
      id: 'AI_F_SB_6AV_1',
      routeId: 'F',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      edgeIds: ['IND6_SB_LOC'],
      initialS: 750,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: ['D17', 'D20', 'D21'],
      loop: true,
    },
    {
      id: 'AI_M_SB_6AV_2',
      routeId: 'M',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      edgeIds: ['IND6_SB_LOC'],
      initialS: 2350,
      carCount: 8,
      maxSpeedMph: 36,
      stopStationIds: ['D17', 'D20', 'D21'],
      loop: true,
    },
    {
      id: 'AI_M_NB_6AV_1',
      routeId: 'M',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      edgeIds: ['IND6_NB_LOC'],
      initialS: 600,
      carCount: 8,
      maxSpeedMph: 36,
      stopStationIds: ['D21', 'D20', 'D17'],
      loop: true,
    },
    {
      id: 'AI_F_NB_6AV_2',
      routeId: 'F',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      edgeIds: ['IND6_NB_LOC'],
      initialS: 2250,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: ['D21', 'D20', 'D17'],
      loop: true,
    },
    // Manhattan Bridge Express Q & N Southbound (shared Broadway Express -> staggered >= 1.5 km)
    {
      id: 'AI_Q_BRIDGE_SB_1',
      routeId: 'Q',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      edgeIds: shiftEdgeChains.Q_SB,
      initialS: 1050,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: ['R17', 'R20', 'Q01', 'R30', 'D24'],
      loop: true,
    },
    {
      id: 'AI_N_BRIDGE_SB_1',
      routeId: 'N',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      edgeIds: shiftEdgeChains.N_SB,
      initialS: 2750,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: ['R17', 'R20', 'Q01', 'R31'],
      loop: true,
    },
    {
      id: 'AI_Q_BRIDGE_SB_2',
      routeId: 'Q',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      edgeIds: shiftEdgeChains.Q_SB,
      initialS: 4650,
      carCount: 10,
      maxSpeedMph: 35,
      stopStationIds: ['R17', 'R20', 'Q01', 'R30', 'D24'],
      loop: true,
    },
    {
      id: 'AI_N_BRIDGE_SB_2',
      routeId: 'N',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      edgeIds: shiftEdgeChains.N_SB,
      initialS: 6350,
      carCount: 10,
      maxSpeedMph: 36,
      stopStationIds: ['R17', 'R20', 'Q01', 'R31'],
      loop: true,
    },
    // Manhattan Bridge Express Q & N Northbound (all staggered >= 1.4 km on shared edges)
    {
      id: 'AI_Q_OPP_NB_1',
      routeId: 'Q',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      edgeIds: shiftEdgeChains.Q_NB,
      initialS: 900,
      carCount: 10,
      maxSpeedMph: 35,
      stopStationIds: ['D24', 'R30', 'Q01', 'R20', 'R17'],
      loop: true,
    },
    {
      id: 'AI_N_OPP_NB_1',
      routeId: 'N',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      edgeIds: shiftEdgeChains.N_NB,
      initialS: 2450,
      carCount: 10,
      maxSpeedMph: 36,
      stopStationIds: ['R31', 'Q01', 'R20', 'R17'],
      loop: true,
    },
    {
      id: 'AI_Q_OPP_NB_2',
      routeId: 'Q',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      edgeIds: shiftEdgeChains.Q_NB,
      initialS: 4450,
      carCount: 10,
      maxSpeedMph: 36,
      stopStationIds: ['D24', 'R30', 'Q01', 'R20', 'R17'],
      loop: true,
    },
    {
      id: 'AI_N_OPP_NB_2',
      routeId: 'N',
      routeColor: '#FCCC0A',
      routeTextColor: '#111111',
      edgeIds: shiftEdgeChains.N_NB,
      initialS: 6700,
      carCount: 10,
      maxSpeedMph: 38,
      stopStationIds: ['R31', 'Q01', 'R20', 'R17'],
      loop: true,
    },
    // Manhattan Bridge North Side B & D Southbound
    {
      id: 'AI_B_BRIDGE_SB_1',
      routeId: 'B',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      edgeIds: shiftEdgeChains.B_SB,
      initialS: 1200,
      carCount: 10,
      maxSpeedMph: 34,
      stopStationIds: ['D17', 'D20', 'D21', 'D22', 'R30', 'D24'],
      loop: true,
    },
    {
      id: 'AI_D_BRIDGE_SB_1',
      routeId: 'D',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      edgeIds: shiftEdgeChains.D_SB,
      initialS: 3000,
      carCount: 10,
      maxSpeedMph: 36,
      stopStationIds: ['D17', 'D20', 'D21', 'D22', 'R31'],
      loop: true,
    },
    {
      id: 'AI_B_BRIDGE_SB_2',
      routeId: 'B',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      edgeIds: shiftEdgeChains.B_SB,
      initialS: 5400,
      carCount: 10,
      maxSpeedMph: 35,
      stopStationIds: ['D17', 'D20', 'D21', 'D22', 'R30', 'D24'],
      loop: true,
    },
    {
      id: 'AI_D_BRIDGE_SB_2',
      routeId: 'D',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      edgeIds: shiftEdgeChains.D_SB,
      initialS: 7600,
      carCount: 10,
      maxSpeedMph: 36,
      stopStationIds: ['D17', 'D20', 'D21', 'D22', 'R31'],
      loop: true,
    },
    // Manhattan Bridge North Side B & D Northbound
    {
      id: 'AI_B_BRIDGE_NB_1',
      routeId: 'B',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      edgeIds: shiftEdgeChains.B_NB,
      initialS: 1650,
      carCount: 10,
      maxSpeedMph: 35,
      stopStationIds: ['D24', 'R30', 'D22', 'D21', 'D20', 'D17'],
      loop: true,
    },
    {
      id: 'AI_D_BRIDGE_NB_1',
      routeId: 'D',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      edgeIds: shiftEdgeChains.D_NB,
      initialS: 3600,
      carCount: 10,
      maxSpeedMph: 36,
      stopStationIds: ['R31', 'D22', 'D21', 'D20', 'D17'],
      loop: true,
    },
    {
      id: 'AI_B_BRIDGE_NB_2',
      routeId: 'B',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      edgeIds: shiftEdgeChains.B_NB,
      initialS: 5600,
      carCount: 10,
      maxSpeedMph: 36,
      stopStationIds: ['D24', 'R30', 'D22', 'D21', 'D20', 'D17'],
      loop: true,
    },
    {
      id: 'AI_D_BRIDGE_NB_2',
      routeId: 'D',
      routeColor: '#FF6319',
      routeTextColor: '#FFFFFF',
      edgeIds: shiftEdgeChains.D_NB,
      initialS: 7400,
      carCount: 10,
      maxSpeedMph: 36,
      stopStationIds: ['R31', 'D22', 'D21', 'D20', 'D17'],
      loop: true,
    },
    ...irtAiSpawns,
    ...extraAiSpawns,
  ];

  // Ensure every non-crossing AI spawn has >= 420m initial headway clearance on all shared edges
  const allocatedByEdge = new Map();
  const filteredAiSpawns = [];
  for (const sp of aiSpawns) {
    if (sp.isCrossing) {
      filteredAiSpawns.push(sp);
      continue;
    }
    const carLen = ['1', '2', '3', '4', '5', '6', '6X', '7', '7X'].includes(sp.routeId) ? 15.65 : 18.35;
    const consistLen = sp.carCount * carLen;
    let totalLen = 0;
    const segs = [];
    for (const eid of sp.edgeIds) {
      const e = edgeById.get(eid);
      if (!e) continue;
      segs.push({ edgeId: eid, startS: totalLen, endS: totalLen + e.length, len: e.length });
      totalLen += e.length;
    }
    if (totalLen < consistLen + 80) continue;

    let placed = false;
    for (let tryIdx = 0; tryIdx < 16 && !placed; tryIdx++) {
      const delta = tryIdx === 0 ? 0 : (tryIdx % 2 === 1 ? 1 : -1) * Math.ceil(tryIdx / 2) * 480;
      const candS = sp.initialS + delta;
      if (candS < consistLen + 25 || candS > totalLen - 45) continue;
      const tailS = Math.max(0, candS - consistLen);
      const candSpans = [];
      let conflict = false;
      for (const seg of segs) {
        if (seg.endS <= tailS || seg.startS >= candS) continue;
        const lStart = Math.max(0, tailS - seg.startS);
        const lEnd = Math.min(seg.len, candS - seg.startS);
        if (lEnd <= lStart) continue;
        const existing = allocatedByEdge.get(seg.edgeId) ?? [];
        for (const ex of existing) {
          if (lStart < ex.endS + 360 && lEnd + 360 > ex.startS) {
            conflict = true;
            break;
          }
        }
        if (conflict) break;
        candSpans.push({ edgeId: seg.edgeId, startS: lStart, endS: lEnd });
      }
      if (!conflict && candSpans.length > 0) {
        sp.initialS = candS;
        for (const cs of candSpans) {
          const arr = allocatedByEdge.get(cs.edgeId) ?? [];
          arr.push({ startS: cs.startS, endS: cs.endS });
          allocatedByEdge.set(cs.edgeId, arr);
        }
        filteredAiSpawns.push(sp);
        placed = true;
      }
    }
  }
  aiSpawns.length = 0;
  aiSpawns.push(...filteredAiSpawns);

  // ---------- 11. REAL OSM SKYLINE BUILDINGS AROUND MANHATTAN BRIDGE ----------
  const osmSky = JSON.parse(
    await fs.readFile(path.join(RAW_DIR, 'osm-bridge-skyline.json'), 'utf8')
  );
  const osmNodes = new Map();
  for (const el of osmSky.elements) {
    if (el.type === 'node') osmNodes.set(el.id, el);
  }

  const rawBuildings = [];
  for (const el of osmSky.elements) {
    if (el.type !== 'way' || !el.tags?.building || !Array.isArray(el.nodes) || el.nodes.length < 4) {
      continue;
    }
    let h = parseFloat(el.tags.height);
    if (Number.isNaN(h)) {
      const lvls = parseFloat(el.tags['building:levels']);
      h = Number.isNaN(lvls) ? 18 : lvls * 3.6;
    }
    if (h < 12) continue;

    const poly = [];
    for (let i = 0; i < el.nodes.length - 1; i++) {
      const nd = osmNodes.get(el.nodes[i]);
      if (!nd) continue;
      const xz = toXZ(nd.lat, nd.lon);
      poly.push([Number(xz.x.toFixed(1)), Number(xz.z.toFixed(1))]);
    }
    if (poly.length < 3) continue;

    // Centroid check: keep buildings within 1,650m of Manhattan Bridge & NOT intersecting bridge deck strip!
    let cx = 0;
    let cz = 0;
    for (const [px, pz] of poly) {
      cx += px;
      cz += pz;
    }
    cx /= poly.length;
    cz /= poly.length;
    const distOrigin = Math.hypot(cx, cz);
    if (distOrigin > 1700) continue;

    // Exclude buildings directly overlapping the bridge deck corridor (+/- 24m)
    const along = cx * mbAxis.x + cz * mbAxis.z;
    const across = Math.abs(cx * mbRight.x + cz * mbRight.z);
    if (Math.abs(along) < 1020 && across < 26) continue;

    // Simplify footprint to max 10 vertices
    const simp = simplifyDP(poly, 1.5).slice(0, 10);
    if (simp.length < 3) continue;

    rawBuildings.push({
      id: `BLDG_${el.id}`,
      footprint: simp,
      height: Number(h.toFixed(1)),
      color: el.tags['building:colour'] || (h > 90 ? '#6F869E' : '#9AA3AB'),
      _score: h * 2.5 - distOrigin * 0.08,
    });
  }

  rawBuildings.sort((a, b) => b._score - a._score);
  const skylineBuildings = rawBuildings.slice(0, 750).map(({ _score, ...rest }) => rest);

  // Add Long Island City / Court Square / Queens Plaza Landmark Towers (all >= 32m clear of elevated tracks)
  if (licCoords) {
    const licSpecs = [
      // One Court Square (Citicorp Building) just West of Court Sq station
      { id: 'LIC_ONE_COURT_SQ', cx: licCoords.courtSq.x - 86, cz: licCoords.courtSq.z - 12, w: 46, d: 46, h: 200, color: '#9CC2DC' },
      // Skyline Tower (tallest in Queens) along 23rd St north of Court Sq
      { id: 'LIC_SKYLINE_TOWER', cx: licCoords.courtSq.x + 88, cz: licCoords.courtSq.z - 135, w: 38, d: 38, h: 237, color: '#6E95B5' },
      // Altair / 44th Dr glass towers surrounding Court Sq
      { id: 'LIC_CSQ_TOWER_E', cx: licCoords.courtSq.x + 76, cz: licCoords.courtSq.z + 24, w: 34, d: 34, h: 145, color: '#7D9AB5' },
      { id: 'LIC_CSQ_TOWER_SW', cx: licCoords.courtSq.x - 95, cz: licCoords.courtSq.z + 92, w: 36, d: 32, h: 118, color: '#8A9AA8' },
      { id: 'LIC_CSQ_TOWER_NW', cx: licCoords.courtSq.x - 165, cz: licCoords.courtSq.z - 95, w: 42, d: 36, h: 162, color: '#647C94' },
      { id: 'LIC_CSQ_JACKSON_1', cx: licCoords.courtSq.x - 82, cz: licCoords.courtSq.z - 175, w: 34, d: 34, h: 132, color: '#7A8E9E' },
      { id: 'LIC_CSQ_JACKSON_2', cx: licCoords.courtSq.x + 150, cz: licCoords.courtSq.z - 60, w: 40, d: 34, h: 108, color: '#8D8F94' },
      { id: 'LIC_CSQ_45AV_1', cx: licCoords.courtSq.x + 115, cz: licCoords.courtSq.z + 110, w: 38, d: 32, h: 92, color: '#9E8C7A' },
      // Hunters Point / LIC Waterfront mid/high-rises near portal
      { id: 'LIC_HP_TOWER_N', cx: licCoords.huntersPoint.x - 110, cz: licCoords.huntersPoint.z - 115, w: 40, d: 36, h: 110, color: '#6C849A' },
      { id: 'LIC_HP_TOWER_S', cx: licCoords.huntersPoint.x + 125, cz: licCoords.huntersPoint.z + 115, w: 42, d: 34, h: 86, color: '#968273' },
      // Queensboro Plaza & Queens Plaza South/North commercial & residential towers
      { id: 'LIC_QBP_NORTH_1', cx: licCoords.queensboroPlaza.x - 75, cz: licCoords.queensboroPlaza.z - 110, w: 42, d: 36, h: 158, color: '#6B8CA8' },
      { id: 'LIC_QBP_NORTH_2', cx: licCoords.queensboroPlaza.x + 65, cz: licCoords.queensboroPlaza.z - 120, w: 38, d: 34, h: 142, color: '#7C93A6' },
      { id: 'LIC_QBP_SOUTH_1', cx: licCoords.queensboroPlaza.x - 45, cz: licCoords.queensboroPlaza.z + 110, w: 44, d: 36, h: 128, color: '#647687' },
      { id: 'LIC_QBP_SOUTH_2', cx: licCoords.queensboroPlaza.x + 95, cz: licCoords.queensboroPlaza.z + 105, w: 40, d: 36, h: 112, color: '#877B72' },
      { id: 'LIC_QBP_EAST_1', cx: licCoords.queensboroPlaza.x + 195, cz: licCoords.queensboroPlaza.z - 85, w: 44, d: 34, h: 96, color: '#8D959E' },
      { id: 'LIC_QBP_WEST_1', cx: licCoords.queensboroPlaza.x - 190, cz: licCoords.queensboroPlaza.z + 85, w: 40, d: 36, h: 124, color: '#738A9E' },
      // Woodside brick neighborhood blocks flanking Roosevelt Ave
      { id: 'QNS_WOOD_N', cx: licCoords.woodside.x - 40, cz: licCoords.woodside.z - 95, w: 48, d: 34, h: 36, color: '#9E7460' },
      { id: 'QNS_WOOD_S', cx: licCoords.woodside.x + 45, cz: licCoords.woodside.z + 95, w: 48, d: 34, h: 42, color: '#8C6B5B' },
    ];
    for (const sp of licSpecs) {
      const hw = sp.w * 0.5;
      const hd = sp.d * 0.5;
      let blocked = false;
      for (const edge of edges) {
        if (!edge.id.startsWith('FL7_') && !edge.id.startsWith('NW_QBP')) continue;
        for (const p of edge.points) {
          if (Math.hypot(p.x - sp.cx, p.z - sp.cz) < Math.hypot(hw, hd) + 22) {
            blocked = true;
            break;
          }
        }
        if (blocked) break;
      }
      if (!blocked) {
        skylineBuildings.push({
          id: sp.id,
          footprint: [
            [Number((sp.cx - hw).toFixed(1)), Number((sp.cz - hd).toFixed(1))],
            [Number((sp.cx + hw).toFixed(1)), Number((sp.cz - hd).toFixed(1))],
            [Number((sp.cx + hw).toFixed(1)), Number((sp.cz + hd).toFixed(1))],
            [Number((sp.cx - hw).toFixed(1)), Number((sp.cz + hd).toFixed(1))],
          ],
          height: sp.h,
          color: sp.color,
        });
      }
    }
  }

  // ---------- 11B. TERMINAL TURNBACK CROSSOVER SWITCHES (ILK_TURN_*) ----------
  const sampleEdgePoseAtS = (edge, localS) => {
    const pts = edge.points;
    const clamped = Math.max(0, Math.min(edge.length, localS));
    for (let j = 1; j < pts.length; j++) {
      if (pts[j].s >= clamped || j === pts.length - 1) {
        const a = pts[j - 1];
        const b = pts[j];
        const t = Math.max(0, Math.min(1, (clamped - a.s) / Math.max(1e-6, b.s - a.s)));
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dy, dz) || 1;
        return {
          x: a.x + dx * t,
          y: a.y + dy * t,
          z: a.z + dz * t,
          tan: { x: dx / len, y: dy / len, z: dz / len },
        };
      }
    }
    const p = pts[0];
    return { x: p.x, y: p.y, z: p.z, tan: { x: 0, y: 0, z: -1 } };
  };

  const sampleShiftPathAtS = (edgeIds, s) => {
    let acc = 0;
    for (let i = 0; i < edgeIds.length; i++) {
      const e = edgeById.get(edgeIds[i]);
      if (acc + e.length >= s || i === edgeIds.length - 1) {
        const localS = Math.max(0, Math.min(e.length, s - acc));
        const pose = sampleEdgePoseAtS(e, localS);
        return { edge: e, localS, ...pose };
      }
      acc += e.length;
    }
    const e0 = edgeById.get(edgeIds[0]);
    return { edge: e0, localS: 0, ...sampleEdgePoseAtS(e0, 0) };
  };

  const turnarounds = [];
  const createdTurnSwitches = new Map();

  for (const shA of shifts) {
    const oppDir =
      shA.direction === 'SB'
        ? 'NB'
        : shA.direction === 'NB'
          ? 'SB'
          : shA.direction === 'EB'
            ? 'WB'
            : 'EB';
    const prefixA = shA.id.replace(/_(SB|NB|EB|WB)$/, '');
    const shB = shifts.find((s) => s.id === `${prefixA}_${oppDir}`);
    if (!shB) continue;

    const lastA = shA.scheduledStops[shA.scheduledStops.length - 1];
    const firstB = shB.scheduledStops[0];
    if (!lastA || !firstB) continue;

    const trainLen = shA.carCount * (shA.carLengthM || 18.35);
    const sA_sw = Math.max(12, lastA.pathS - Math.max(trainLen, 183.5) - 28);
    const pA = sampleShiftPathAtS(shA.edgeIds, sA_sw);

    let bestS = firstB.pathS;
    let bestSep = Infinity;
    const minSearchS = Math.max(0, firstB.pathS - 50);
    const maxSearchS = Math.min(shB.totalLength, firstB.pathS + 300);
    for (let s = minSearchS; s <= maxSearchS; s += 2) {
      const q = sampleShiftPathAtS(shB.edgeIds, s);
      const d = Math.hypot(q.x - pA.x, q.z - pA.z);
      if (d < bestSep) {
        bestSep = d;
        bestS = s;
      }
    }

    const crossFwd = bestSep > 15 ? 115 : 85;
    const secondStopS = shB.scheduledStops[1]?.pathS ?? shB.totalLength;
    const sB_sw = Math.min(shB.totalLength - 10, secondStopS - 35, bestS + crossFwd);
    const pB = sampleShiftPathAtS(shB.edgeIds, sB_sw);

    const swKey = `${shA.id}__${pA.edge.id}__TO__${pB.edge.id}`;
    const switchEdgeId = `ILK_TURN_${swKey}`;

    if (!createdTurnSwitches.has(swKey)) {
      const tStart = { x: -pA.tan.x, y: -pA.tan.y, z: -pA.tan.z };
      const tEnd = { x: pB.tan.x, y: pB.tan.y, z: pB.tan.z };
      const lead = 2.0;
      const qA = vAdd(pA, vScale(tStart, lead));
      const qB = vSub(pB, vScale(tEnd, lead));
      const dist = Math.hypot(qB.x - qA.x, qB.y - qA.y, qB.z - qA.z);
      const scale = dist * 0.48;
      const samples = 56;
      const swRawPts = [{ x: pA.x, y: pA.y, z: pA.z }, qA];
      for (let i = 1; i < samples; i++) {
        const u = i / samples;
        const u2 = u * u;
        const u3 = u2 * u;
        const h00 = 2 * u3 - 3 * u2 + 1;
        const h10 = u3 - 2 * u2 + u;
        const h01 = -2 * u3 + 3 * u2;
        const h11 = u3 - u2;
        swRawPts.push({
          x: h00 * qA.x + h10 * (tStart.x * scale) + h01 * qB.x + h11 * (tEnd.x * scale),
          y: h00 * qA.y + h10 * (tStart.y * scale) + h01 * qB.y + h11 * (tEnd.y * scale),
          z: h00 * qA.z + h10 * (tStart.z * scale) + h01 * qB.z + h11 * (tEnd.z * scale),
        });
      }
      swRawPts.push(qB, { x: pB.x, y: pB.y, z: pB.z });
      const swPts = recomputeS(swRawPts);
      const swLen = swPts[swPts.length - 1].s;
      const swStruct =
        pA.edge.structure === 'elevated' && pB.edge.structure === 'elevated'
          ? 'elevated'
          : pA.edge.structure === 'open_cut' && pB.edge.structure === 'open_cut'
            ? 'open_cut'
            : pA.edge.structure === 'at_grade' && pB.edge.structure === 'at_grade'
              ? 'at_grade'
              : pA.edge.structure === 'portal' || pB.edge.structure === 'portal'
                ? 'portal'
                : 'cut_and_cover';
      const swEdge = {
        id: switchEdgeId,
        bundleId: 'TERMINAL_INTERLOCKING',
        name: `Terminal X-Over ${pA.edge.id} -> ${pB.edge.id}`,
        laneIndex: 0,
        laneCount: 1,
        structure: swStruct,
        maxSpeedMph: 15,
        length: Number(swLen.toFixed(2)),
        points: swPts,
        nextEdgeIds: [pB.edge.id],
        prevEdgeIds: [pA.edge.id],
      };
      edges.push(swEdge);
      edgeById.set(switchEdgeId, swEdge);
      createdTurnSwitches.set(swKey, swEdge);

      speedZones.push({
        edgeId: switchEdgeId,
        startS: 0,
        endS: swEdge.length,
        limitMph: 15,
        reason: 'Terminal Crossover Switch (15 MPH)',
      });

      const sigS = Math.min(4.0, swEdge.length * 0.2);
      const sigSmp = sampleEdgePoseAtS(swEdge, sigS);
      const sigTan = sigSmp.tan;
      const sigRight = vNorm(vCross(sigTan, { x: 0, y: 1, z: 0 }));
      signals.push({
        id: `SIG_${switchEdgeId}`,
        edgeId: switchEdgeId,
        s: Number(sigS.toFixed(1)),
        position: {
          x: Number((sigSmp.x + sigRight.x * 1.45).toFixed(3)),
          y: Number(sigSmp.y.toFixed(3)),
          z: Number((sigSmp.z + sigRight.z * 1.45).toFixed(3)),
        },
        tangent: sigTan,
        right: sigRight,
        timerType: 'NONE',
        timerSpeedMph: 15,
        timerApproachDist: 80,
        isHomeSignal: true,
        label: 'X-OVER',
        speedLimitAfterMph: 15,
      });
    }

    turnarounds.push({
      fromShiftId: shA.id,
      toShiftId: shB.id,
      terminalStationId: lastA.stationId,
      switchEdgeId,
      arrivalEdgeId: pA.edge.id,
      stubFromS: Number(Math.min(pA.edge.length, lastA.stopS + 30).toFixed(2)),
      stubToS: Number(pA.localS.toFixed(2)),
      mergeEdgeId: pB.edge.id,
      mergeLocalS: Number(pB.localS.toFixed(2)),
      terminalPlatformSide: lastA.platformSide === 'left' ? 'right' : 'left',
    });
  }

  // ---------- 12. COMPILER HARD SELF-VALIDATION ----------
  const errors = [];
  for (const sh of shifts) {
    for (let i = 0; i < sh.edgeIds.length - 1; i++) {
      const eA = edgeById.get(sh.edgeIds[i]);
      const eB = edgeById.get(sh.edgeIds[i + 1]);
      const pEnd = eA.points[eA.points.length - 1];
      const pStart = eB.points[0];
      const gap = vLen(vSub(pEnd, pStart));
      if (gap > 0.05) {
        errors.push(`Shift ${sh.id} gap ${gap.toFixed(3)}m between ${eA.id} and ${eB.id}`);
      }
      const tEnd = vNorm(vSub(eA.points[eA.points.length - 1], eA.points[eA.points.length - 2]));
      const tStart = vNorm(vSub(eB.points[1], eB.points[0]));
      const dot = vDot(tEnd, tStart);
      if (dot < 0.985) {
        const deg = (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
        errors.push(
          `Shift ${sh.id} tangent kink (${deg.toFixed(1)} deg, dot=${dot.toFixed(3)}) between ${eA.id} and ${eB.id}`
        );
      }
    }
    for (const stop of sh.scheduledStops) {
      const e = edgeById.get(stop.edgeId);
      if (!e || stop.stopS < 0 || stop.stopS > e.length) {
        errors.push(`Shift ${sh.id} invalid stopS ${stop.stopS} on ${stop.edgeId}`);
      }
    }
  }
  for (const e of edges) {
    for (let i = 1; i < e.points.length; i++) {
      const p0 = e.points[i - 1];
      const p1 = e.points[i];
      const horiz = Math.hypot(p1.x - p0.x, p1.z - p0.z);
      if (horiz > 0.5) {
        const grade = Math.abs(p1.y - p0.y) / horiz;
        if (grade > 0.0365) {
          errors.push(`Edge ${e.id} grade ${(grade * 100).toFixed(2)}% > 3.65% at s=${p1.s}`);
        }
      }
    }
  }
  // Assert zero crossing-tunnel intersections with any track edge envelope
  for (const ct of crossingTunnels) {
    const p0 = ct.points[0];
    const p1 = ct.points[1];
    const minX = Math.min(p0.x, p1.x) - ct.width / 2;
    const maxX = Math.max(p0.x, p1.x) + ct.width / 2;
    const minZ = Math.min(p0.z, p1.z) - ct.width / 2;
    const maxZ = Math.max(p0.z, p1.z) + ct.width / 2;
    const minY = p0.y - ct.height / 2;
    const maxY = p0.y + ct.height / 2;
    for (const e of edges) {
      for (const p of e.points) {
        if (
          p.x >= minX &&
          p.x <= maxX &&
          p.z >= minZ &&
          p.z <= maxZ &&
          p.y + 4.8 >= minY &&
          p.y - 0.5 <= maxY
        ) {
          errors.push(`Crossing tunnel ${ct.id} overlaps edge ${e.id} at s=${p.s} y=${p.y}`);
          break;
        }
      }
    }
  }
  // Assert Canal Lower vs Canal Upper separation past the split apron
  for (const lowId of ['BW_CANAL_LOW_SB', 'BW_CANAL_LOW_NB']) {
    const low = edgeById.get(lowId);
    const up = edgeById.get(lowId === 'BW_CANAL_LOW_SB' ? 'BW_CANAL_UP_SB_LOC' : 'BW_CANAL_UP_NB_LOC');
    for (const pl of low.points) {
      const distFromSplit = lowId.endsWith('_SB') ? pl.s : low.length - pl.s;
      if (distFromSplit < 40) continue;
      for (const pu of up.points) {
        const dXZ = Math.hypot(pl.x - pu.x, pl.z - pu.z);
        const dY = Math.abs(pl.y - pu.y);
        if (dXZ < 3.6 && dY < 5.5) {
          errors.push(
            `Canal clearance violation ${lowId} vs ${up.id}: dXZ=${dXZ.toFixed(2)}m dY=${dY.toFixed(2)}m at s=${pl.s}`
          );
          break;
        }
      }
    }
  }
  if (errors.length > 0) {
    throw new Error(`Network validation failed:\n  - ${errors.join('\n  - ')}`);
  }

  const totalTrackMeters = edges.reduce((acc, e) => acc + e.length, 0);
  const bbNorth = toXZ(40.7084, -73.9989);
  const bbSouth = toXZ(40.7031, -73.9935);

  return {
    meta: {
      corridorId: 'manhattan-bridge',
      name: 'B / D / N / Q / 6 / 7 NYC Subway 3D Network',
      generatedAt: new Date().toISOString(),
      originLat: ORIGIN_LAT,
      originLon: ORIGIN_LON,
      trackCount: edges.length,
      totalTrackMeters: Number(totalTrackMeters.toFixed(1)),
      stationCount: stations.length,
      signalCount: signals.length,
      buildingCount: skylineBuildings.length,
    },
    bridgeSpec: {
      manhattanAnchorage: bridgePt(-878, 0, bridgeElevation(-878)),
      manhattanTower: bridgePt(-440, 0, bridgeElevation(-440)),
      midSpan: bridgePt(0, 0, bridgeElevation(0)),
      brooklynTower: bridgePt(440, 0, bridgeElevation(440)),
      brooklynAnchorage: bridgePt(881, 0, bridgeElevation(881)),
      axisTangent: mbAxis,
      axisRight: mbRight,
      totalLength: 2000,
      mainSpanLength: 880,
      sideSpanLength: 438,
      deckWidth: 36.6,
      towerHeightAboveWater: 102.4,
      crownElevation: bridgeElevation(0),
      brooklynBridgeAnchorNorth: { x: bbNorth.x, y: 20, z: bbNorth.z },
      brooklynBridgeAnchorSouth: { x: bbSouth.x, y: 20, z: bbSouth.z },
    },
    edges,
    stations,
    signals,
    speedZones,
    shifts,
    turnarounds,
    aiSpawns,
    crossingTunnels,
    skylineBuildings,
  };
}

async function main() {
  const stationsCsvText = await fs.readFile(path.join(RAW_DIR, 'mta-stations.csv'), 'utf8');
  const stationRows = parseCsvObjects(stationsCsvText);

  await fs.mkdir(OUT_DIR, { recursive: true });

  console.log('[compile-network] Building nyc-system-overview.json...');
  const overview = await buildSystemOverview(stationRows);
  await fs.writeFile(
    path.join(OUT_DIR, 'nyc-system-overview.json'),
    JSON.stringify(overview),
    'utf8'
  );

  console.log('[compile-network] Extracting GTFS schedules & building corridor-manhattan-bridge.json...');
  const gtfsDurations = await extractGtfsSegmentDurations();
  const corridor = await buildCorridorNetwork(stationRows, gtfsDurations);
  await fs.writeFile(
    path.join(OUT_DIR, 'corridor-manhattan-bridge.json'),
    JSON.stringify(corridor),
    'utf8'
  );

  console.log('[compile-network] SUCCESS!');
  console.log(`  System Overview: ${overview.meta.stationCount} stations, ${overview.meta.routeCount} routes`);
  console.log(
    `  Corridor: ${corridor.meta.trackCount} track edges (${(corridor.meta.totalTrackMeters / 1000).toFixed(2)} km), ${corridor.meta.stationCount} stations, ${corridor.meta.signalCount} signals, ${corridor.shifts.length} playable shifts, ${corridor.meta.buildingCount} real OSM buildings`
  );
}

main().catch((err) => {
  console.error('[compile-network] FATAL:', err);
  process.exit(1);
});
