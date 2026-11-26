import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildEdgeLookup,
  buildTrackPath,
  buildTurnaroundTrackPath,
  edgeToPathS,
} from '../src/sim/trackMath.ts';
import { aiCarLengthM } from '../src/sim/aiTraffic.ts';
import { buildTrainOccupiedSpans } from '../src/sim/signaling.ts';
import type { CorridorNetwork, SystemOverview } from '../src/sim/types.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

describe('Compiled NYC Subway Schematic Network', () => {
  const overview = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'public/data/nyc-system-overview.json'), 'utf8')
  ) as SystemOverview;
  const corridor = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'public/data/corridor-manhattan-bridge.json'), 'utf8')
  ) as CorridorNetwork;

  it('loads all MTA system overview stations (496) and routes (>=20) as live 3D stations', () => {
    expect(overview.stations.length).toBe(496);
    expect(corridor.stations.length).toBe(496);
    expect(overview.routes.length).toBeGreaterThanOrEqual(20);
    const corridorStations = overview.stations.filter(
      (s) => s.corridorId === 'manhattan-bridge'
    );
    expect(corridorStations.length).toBe(496);
  });

  it('includes all 52 playable shifts across all NYC Subway & SIR lines with zero gaps and smooth joins', () => {
    const ids = corridor.shifts.map((s) => s.id).sort();
    expect(ids).toEqual([
      '1_NB', '1_SB',
      '2_NB', '2_SB',
      '3_NB', '3_SB',
      '4_NB', '4_SB',
      '5_NB', '5_SB',
      '6_NB', '6_SB',
      '7_EB', '7_WB',
      'A_NB', 'A_SB',
      'B_NB', 'B_SB',
      'C_NB', 'C_SB',
      'D_NB', 'D_SB',
      'E_NB', 'E_SB',
      'F_NB', 'F_SB',
      'G_NB', 'G_SB',
      'J_NB', 'J_SB',
      'L_NB', 'L_SB',
      'M_NB', 'M_SB',
      'N_NB', 'N_SB',
      'Q_NB', 'Q_SB',
      'R_NB', 'R_SB',
      'SIR_NB', 'SIR_SB',
      'S_42_NB', 'S_42_SB',
      'S_FK_NB', 'S_FK_SB',
      'S_RK_NB', 'S_RK_SB',
      'W_NB', 'W_SB',
      'Z_NB', 'Z_SB',
    ]);

    const edgeMap = new Map(corridor.edges.map((e) => [e.id, e]));
    for (const sh of corridor.shifts) {
      expect(sh.scheduledStops.length).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < sh.edgeIds.length - 1; i++) {
        const a = edgeMap.get(sh.edgeIds[i]!)!;
        const b = edgeMap.get(sh.edgeIds[i + 1]!)!;
        expect(a).toBeDefined();
        expect(b).toBeDefined();
        const end = a.points[a.points.length - 1]!;
        const start = b.points[0]!;
        const gap = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z);
        expect(gap).toBeLessThan(0.05);

        const prev = a.points[a.points.length - 2]!;
        const next = b.points[1]!;
        const tA = [end.x - prev.x, end.y - prev.y, end.z - prev.z];
        const lA = Math.hypot(tA[0]!, tA[1]!, tA[2]!);
        const tB = [next.x - start.x, next.y - start.y, next.z - start.z];
        const lB = Math.hypot(tB[0]!, tB[1]!, tB[2]!);
        const dot =
          (tA[0]! * tB[0]! + tA[1]! * tB[1]! + tA[2]! * tB[2]!) / (lA * lB);
        expect(dot).toBeGreaterThanOrEqual(0.985);
      }
    }
  });

  it('enforces NYC subway grade limit (<=3.65%) and valid bridge/skyline geometry', () => {
    for (const edge of corridor.edges) {
      for (let i = 1; i < edge.points.length; i++) {
        const p0 = edge.points[i - 1]!;
        const p1 = edge.points[i]!;
        const horiz = Math.hypot(p1.x - p0.x, p1.z - p0.z);
        if (horiz > 0.5) {
          const grade = Math.abs(p1.y - p0.y) / horiz;
          expect(grade).toBeLessThanOrEqual(0.0365);
        }
      }
    }
    expect(corridor.bridgeSpec.crownElevation).toBeGreaterThanOrEqual(40);
    expect(corridor.skylineBuildings.length).toBeGreaterThanOrEqual(500);
    expect(corridor.signals.length).toBeGreaterThanOrEqual(400);
    const structs = new Set(corridor.edges.map((e) => e.structure));
    expect(structs.has('elevated')).toBe(true);
    expect(structs.has('bored_tube')).toBe(true);
    expect(structs.has('cut_and_cover')).toBe(true);
  });

  it('verifies DeKalb bypass vs stopping behavior across Q/N/B/D and full stops on 6/7', () => {
    const byId = new Map(corridor.shifts.map((s) => [s.id, s]));
    expect(byId.get('Q_SB')!.scheduledStops.some((s) => s.stationId === 'R30')).toBe(true);
    expect(byId.get('B_SB')!.scheduledStops.some((s) => s.stationId === 'R30')).toBe(true);
    expect(byId.get('N_SB')!.scheduledStops.some((s) => s.stationId === 'R30')).toBe(false);
    expect(byId.get('D_SB')!.scheduledStops.some((s) => s.stationId === 'R30')).toBe(false);
    expect(byId.get('6_SB')!.scheduledStops.length).toBe(38);
    expect(byId.get('7_EB')!.scheduledStops.length).toBe(22);
    expect(byId.get('Q_SB')!.scheduledStops.length).toBe(29);
    expect(byId.get('N_SB')!.scheduledStops.length).toBe(28);
    expect(byId.get('B_SB')!.scheduledStops.length).toBe(37);
    expect(byId.get('D_SB')!.scheduledStops.length).toBe(36);

    // Exact IRL platform/door configurations on IRT Flushing Line (7 train)
    const eb7 = new Map(byId.get('7_EB')!.scheduledStops.map((s) => [s.stationId, s]));
    const wb7 = new Map(byId.get('7_WB')!.scheduledStops.map((s) => [s.stationId, s]));
    expect(eb7.get('721')!.platformSide).toBe('right'); // Vernon Blvd side platform
    expect(wb7.get('721')!.platformSide).toBe('right');
    expect(eb7.get('720')!.platformSide).toBe('right'); // Hunters Point side platform
    expect(wb7.get('720')!.platformSide).toBe('right');
    expect(eb7.get('719')!.platformSide).toBe('right'); // Court Sq 2-track side platform
    expect(wb7.get('719')!.platformSide).toBe('right');
    expect(eb7.get('718')!.platformSide).toBe('left');  // Queensboro Plaza Upper (7/N/W island)
    expect(wb7.get('718')!.platformSide).toBe('right'); // Queensboro Plaza Lower (7/N/W island)
    expect(eb7.get('712')!.platformSide).toBe('left');  // 61 St-Woodside Express Island
    expect(eb7.get('707')!.platformSide).toBe('left');  // Junction Blvd Express Island

    // Full-Length Express 4 (Woodlawn -> New Lots Av, 35 stops) & 5 (Eastchester-Dyre Av -> Flatbush Av, 35 stops)
    const edgeMap = new Map(corridor.edges.map((e) => [e.id, e]));
    const expected4SB = [
      '401', '402', '405', '406', '407', '408', '409', '410', '411', '412', '413', '414', '415', '416',
      '621', '626', '629', '631', '635', '640', '418', '419', '420', '423', '234', '235', '239', '250',
      '251', '252', '253', '254', '255', '256', '257',
    ];
    const expected5SB = [
      '501', '502', '503', '504', '505', '213', '214', '215', '216', '217', '218', '219', '220', '221', '222',
      '621', '626', '629', '631', '635', '640', '418', '419', '420', '423', '234', '235', '239',
      '241', '242', '243', '244', '245', '246', '247',
    ];
    expect(byId.get('4_SB')!.scheduledStops.map((s) => s.stationId)).toEqual(expected4SB);
    expect(byId.get('4_NB')!.scheduledStops.map((s) => s.stationId)).toEqual([...expected4SB].reverse());
    expect(byId.get('5_SB')!.scheduledStops.map((s) => s.stationId)).toEqual(expected5SB);
    expect(byId.get('5_NB')!.scheduledStops.map((s) => s.stationId)).toEqual([...expected5SB].reverse());

    // Center island platforms at Bowling Green (420), Borough Hall (423) & President St (241) open LEFT doors
    const leftIslandIds = new Set(['420', '423', '241']);
    for (const expId of ['4_SB', '4_NB', '5_SB', '5_NB']) {
      const sh = byId.get(expId)!;
      for (const stop of sh.scheduledStops) {
        expect(stop.platformSide).toBe(leftIslandIds.has(stop.stationId) ? 'left' : 'right');
      }
    }
    const lowSb = edgeMap.get('LEX_EXP_LOW_SB')!;
    const mainSb = edgeMap.get('LEX_EXP_MAIN_SB')!;
    expect(lowSb.points[0]!.y).toBeLessThan(-2.5);
    expect(mainSb.points[mainSb.points.length - 1]!.y).toBeGreaterThan(2.0);

    // 51 St (630) tight upper local track spacing (<5.5m) & LEX_LOC_UP_SB binding
    const s6Stop51 = byId.get('6_SB')!.scheduledStops.find((s) => s.stationId === '630')!;
    expect(s6Stop51.edgeId).toBe('LEX_LOC_UP_SB');
    expect(s6Stop51.platformSide).toBe('right');
    const upSb = edgeMap.get('LEX_LOC_UP_SB')!;
    const upNb = edgeMap.get('LEX_LOC_UP_NB')!;
    const pUpSb = upSb.points[upSb.points.length - 3]!;
    let minUpDist = Infinity;
    for (const p of upNb.points) {
      const d = Math.hypot(p.x - pUpSb.x, p.z - pUpSb.z);
      if (d < minUpDist) minUpDist = d;
    }
    expect(minUpDist).toBeLessThan(5.5);
  });

  it('guarantees zero platform-track overlaps and zero non-switch 3D track collisions', () => {
    const edgeBoxes = corridor.edges.map((e) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const p of e.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZ) maxZ = p.z;
      }
      return { e, minX, maxX, minY, maxY, minZ, maxZ };
    });

    const platOverlaps: string[] = [];
    for (const st of corridor.stations) {
      for (const pl of st.platforms) {
        const halfW = pl.width * 0.5;
        for (const p of pl.centerPoints) {
          for (const eb of edgeBoxes) {
            if (p.y < eb.minY - 4.3 || p.y > eb.maxY + 4.3) continue;
            if (
              p.x < eb.minX - 10 ||
              p.x > eb.maxX + 10 ||
              p.z < eb.minZ - 10 ||
              p.z > eb.maxZ + 10
            ) {
              continue;
            }
            const e = eb.e;
            const isIrt =
              e.bundleId.startsWith('IRT_') ||
              e.id.startsWith('FL7_') ||
              e.id.startsWith('LEX_') ||
              e.id.startsWith('NW_');
            const carHalf = isIrt ? 1.36 : 1.48;
            const minReq = halfW + carHalf - 0.15;
            for (let k = 0; k < e.points.length; k += 2) {
              const ep = e.points[k]!;
              if (Math.abs(ep.y - p.y) > 4.2) continue;
              const d = Math.hypot(ep.x - p.x, ep.z - p.z);
              if (d < minReq) {
                platOverlaps.push(`${st.id}/${pl.id} vs ${e.id} d=${d.toFixed(2)}`);
                break;
              }
            }
          }
        }
      }
    }
    expect(platOverlaps).toEqual([]);

    const connected = (a: (typeof corridor.edges)[number], b: (typeof corridor.edges)[number]) =>
      a.nextEdgeIds.includes(b.id) ||
      a.prevEdgeIds.includes(b.id) ||
      b.nextEdgeIds.includes(a.id) ||
      b.prevEdgeIds.includes(a.id);

    const trackCollisions: string[] = [];
    for (let i = 0; i < edgeBoxes.length; i++) {
      const b1 = edgeBoxes[i]!;
      const e1 = b1.e;
      if (e1.id.startsWith('ILK_')) continue;
      for (let j = i + 1; j < edgeBoxes.length; j++) {
        const b2 = edgeBoxes[j]!;
        const e2 = b2.e;
        if (e2.id.startsWith('ILK_') || connected(e1, e2)) continue;
        if (b1.maxY < b2.minY - 4.3 || b1.minY > b2.maxY + 4.3) continue;
        if (
          b1.maxX < b2.minX - 5 ||
          b1.minX > b2.maxX + 5 ||
          b1.maxZ < b2.minZ - 5 ||
          b1.minZ > b2.maxZ + 5
        ) {
          continue;
        }
        let hit = false;
        for (let a = 4; a < e1.points.length - 4 && !hit; a += 2) {
          const p1 = e1.points[a]!;
          for (let b = 4; b < e2.points.length - 4; b += 2) {
            const p2 = e2.points[b]!;
            if (Math.abs(p1.y - p2.y) > 4.2) continue;
            const dh = Math.hypot(p1.x - p2.x, p1.z - p2.z);
            if (dh < 2.8) {
              trackCollisions.push(`${e1.id} vs ${e2.id} dh=${dh.toFixed(2)}`);
              hit = true;
              break;
            }
          }
        }
      }
    }
    expect(trackCollisions).toEqual([]);
  });

  it('compiles seamless terminal crossover switches (ILK_TURN_*) for all 52 shifts', () => {
    const turnarounds = corridor.turnarounds ?? [];
    expect(turnarounds.length).toBe(52);
    const edgeLookup = buildEdgeLookup(corridor);

    for (const td of turnarounds) {
      expect(td.switchEdgeId.startsWith('ILK_TURN_')).toBe(true);
      const swEdge = edgeLookup.get(td.switchEdgeId)?.edge;
      expect(swEdge).toBeDefined();
      expect(swEdge!.maxSpeedMph).toBe(15);

      const toShift = corridor.shifts.find((s) => s.id === td.toShiftId)!;
      expect(toShift).toBeDefined();

      const built = buildTurnaroundTrackPath(td, toShift, edgeLookup);
      const segs = built.path.segments;
      expect(segs.length).toBeGreaterThanOrEqual(3);

      for (let i = 0; i < segs.length - 1; i++) {
        const ptsA = segs[i]!.compiled.edge.points;
        const ptsB = segs[i + 1]!.compiled.edge.points;
        const pEnd = ptsA[ptsA.length - 1]!;
        const pStart = ptsB[0]!;
        const gap = Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y, pEnd.z - pStart.z);
        expect(gap).toBeLessThan(0.05);

        const prev = ptsA[ptsA.length - 2]!;
        const next = ptsB[1]!;
        const dxA = pEnd.x - prev.x;
        const dyA = pEnd.y - prev.y;
        const dzA = pEnd.z - prev.z;
        const dxB = next.x - pStart.x;
        const dyB = next.y - pStart.y;
        const dzB = next.z - pStart.z;
        const dot =
          (dxA * dxB + dyA * dyB + dzA * dzB) /
          (Math.hypot(dxA, dyA, dzA) * Math.hypot(dxB, dyB, dzB));
        expect(dot).toBeGreaterThanOrEqual(0.99);
      }

      for (const stop of toShift.scheduledStops.slice(1)) {
        const mappedS = edgeToPathS(built.path, stop.edgeId, stop.stopS);
        expect(mappedS).not.toBeNull();
        expect(mappedS!).toBeGreaterThan(built.switchEndS);
      }
    }
  });

  it('spawns dense 2-5 min headway AI trains across all corridors without initial overlap', () => {
    expect(corridor.aiSpawns.length).toBeGreaterThanOrEqual(38);
    const edgeLookup = buildEdgeLookup(corridor);

    const byEdge = new Map<string, Array<{ id: string; startS: number; endS: number }>>();
    for (const spawn of corridor.aiSpawns) {
      if (spawn.isCrossing) continue;
      const path = buildTrackPath(spawn.edgeIds, edgeLookup);
      const carLen = aiCarLengthM(spawn.routeId);
      const len = spawn.carCount * carLen;
      const initS = Math.max(len + 20, Math.min(path.totalLength - 40, spawn.initialS));
      const spans = buildTrainOccupiedSpans(spawn.id, path, initS, len);
      for (const sp of spans) {
        const arr = byEdge.get(sp.edgeId) ?? [];
        arr.push({ id: spawn.id, startS: sp.startS, endS: sp.endS });
        byEdge.set(sp.edgeId, arr);
      }
    }

    const overlaps: string[] = [];
    for (const [edgeId, list] of byEdge) {
      list.sort((a, b) => a.startS - b.startS);
      for (let i = 1; i < list.length; i++) {
        const prev = list[i - 1]!;
        const curr = list[i]!;
        const gap = curr.startS - prev.endS;
        if (gap < 300) {
          overlaps.push(`${edgeId}: ${prev.id} [${prev.startS.toFixed(0)}..${prev.endS.toFixed(0)}] vs ${curr.id} [${curr.startS.toFixed(0)}..${curr.endS.toFixed(0)}] gap=${gap.toFixed(0)}m`);
        }
      }
    }
    expect(overlaps).toEqual([]);
  });

  it('matches every station platform level (underground vs open-air) against MTA station data and models 1/2/3 as a 4-track trunk', () => {
    const csvLines = fs
      .readFileSync(path.resolve(__dirname, '../data/raw/mta-stations.csv'), 'utf8')
      .trim()
      .split(/\r?\n/);
    const hdr = csvLines[0]!.split(',');
    const idCol = hdr.indexOf('GTFS Stop ID');
    const structCol = hdr.indexOf('Structure');
    const nameCol = hdr.indexOf('Stop Name');
    const csvStruct = new Map<string, { structure: string; name: string }>();
    for (let i = 1; i < csvLines.length; i++) {
      const cols = csvLines[i]!.split(',');
      csvStruct.set(cols[idCol]!, { structure: cols[structCol]!, name: cols[nameCol]! });
    }

    const edgeById = new Map(corridor.edges.map((e) => [e.id, e]));
    const mismatches: string[] = [];
    for (const st of corridor.stations) {
      const real = csvStruct.get(st.gtfsStopId);
      if (!real) continue;
      for (const b of st.stops) {
        const e = edgeById.get(b.edgeId);
        if (!e) continue;
        const pts = e.points;
        let y = pts[pts.length - 1]!.y;
        for (let i = 1; i < pts.length; i++) {
          if (pts[i]!.s >= b.stopS) {
            const a = pts[i - 1]!;
            const c = pts[i]!;
            const t = (b.stopS - a.s) / Math.max(1e-6, c.s - a.s);
            y = a.y + (c.y - a.y) * t;
            break;
          }
        }
        const expectedStruct =
          real.structure === 'Subway'
            ? 'cut_and_cover'
            : real.structure === 'Open Cut'
              ? 'open_cut'
              : real.structure === 'At Grade' || real.structure === 'Embankment'
                ? 'at_grade'
                : 'elevated';
        const builtStruct =
          e.structure === 'portal'
            ? y >= 0.8
              ? 'elevated'
              : 'cut_and_cover'
            : e.structure === 'bored_tube'
              ? 'cut_and_cover'
              : e.structure.startsWith('bridge')
                ? 'elevated'
                : e.structure;
        if (builtStruct !== expectedStruct) {
          mismatches.push(`${st.id} (${real.name}) real=${real.structure} built=${e.structure} edge=${e.id}`);
        }
      }
    }
    expect(mismatches).toEqual([]);

    // Verify all major 4-track Express/Local trunks (1/2/3, 4/5/6, N/Q/R/W, B/D/F/M, A/C/E, E/F/M/R, D/N/R)
    for (const eid of [
      'IRT7AV_SB_LOC', 'IRT7AV_SB_EXP',
      'IND8AV_UP_SB_LOC', 'IND8AV_UP_SB_EXP',
      'IND8AV_MID_SB_LOC', 'IND8AV_MID_SB_EXP',
      'INDFUL_SB_LOC', 'INDFUL_SB_EXP',
      'INDQBL_SB_LOC', 'INDQBL_SB_EXP',
      'BMT4AV_N_SB_LOC', 'BMT4AV_N_SB_EXP',
      'BMT4AV_S_SB_LOC', 'BMT4AV_S_SB_EXP',
    ]) {
      expect(corridor.edges.find((e) => e.id === eid)?.laneCount).toBe(4);
    }
    expect(corridor.shifts.find((s) => s.id === '1_SB')!.edgeIds).toContain('IRT7AV_SB_LOC');
    expect(corridor.shifts.find((s) => s.id === '2_SB')!.edgeIds).toContain('IRT7AV_SB_EXP');
    expect(corridor.shifts.find((s) => s.id === '3_SB')!.edgeIds).toContain('IRT7AV_SB_EXP');
    expect(corridor.shifts.find((s) => s.id === 'A_SB')!.edgeIds).toContain('IND8AV_UP_SB_EXP');
    expect(corridor.shifts.find((s) => s.id === 'C_SB')!.edgeIds).toContain('IND8AV_UP_SB_LOC');
    expect(corridor.shifts.find((s) => s.id === 'E_SB')!.edgeIds).toContain('INDQBL_SB_EXP');
    expect(corridor.shifts.find((s) => s.id === 'F_SB')!.edgeIds).toContain('IND6_SB_LOC');
    expect(corridor.shifts.find((s) => s.id === 'M_SB')!.edgeIds).toContain('INDQBL_SB_LOC');
    expect(corridor.shifts.find((s) => s.id === 'R_SB')!.edgeIds).toContain('BMT4AV_N_SB_LOC');
    expect(corridor.shifts.find((s) => s.id === 'D_SB')!.edgeIds).toContain('BMT4AV_N_SB_EXP');
    expect(corridor.shifts.find((s) => s.id === 'N_SB')!.edgeIds).toContain('BMT4AV_S_SB_EXP');
  });
});
