import type {
  AiSpawnDef,
  CarTransform,
  CorridorNetwork,
  SignalDef,
  TimeOfDay,
} from './types.ts';
import {
  buildTrackPath,
  edgeToPathS,
  sampleConsistCars,
  type CompiledEdge,
  type TrackPath,
} from './trackMath.ts';
import { buildTrainOccupiedSpans, type OccupiedSpan, type SignalSystem } from './signaling.ts';
import { mphToMps, R160_SPEC } from './trainPhysics.ts';

export interface AiStopPoint {
  stationId: string;
  pathS: number;
}

export interface AiTrainRuntime {
  def: AiSpawnDef;
  path: TrackPath;
  s: number;
  speedMps: number;
  stops: AiStopPoint[];
  nextStopIdx: number;
  dwellSec: number;
  terminalStuckSec: number;
  pathSignals: Array<{ pathS: number; sig: SignalDef }>;
}

export function aiCarLengthM(routeId: string): number {
  return ['1', '2', '3', '4', '5', '6', '6X', '7', '7X'].includes(routeId)
    ? 15.65
    : R160_SPEC.carLengthM;
}

function computeForwardGapToSpan(
  path: TrackPath,
  headS: number,
  span: OccupiedSpan
): number | null {
  const seg = path.edgeMap.get(span.edgeId);
  if (!seg || seg.endS <= headS) return null;
  const offset = seg.localSOffset ?? 0;
  const spanPathStartS = seg.startS + (span.startS - offset);
  const spanPathEndS = seg.startS + (span.endS - offset);
  if (spanPathEndS > headS - 4) {
    return spanPathStartS - headS;
  }
  return null;
}

export function createAiTrains(
  network: CorridorNetwork,
  edgeLookup: Map<string, CompiledEdge>,
  playerInitialSpans: OccupiedSpan[] = [],
  timeOfDay: TimeOfDay = 'day'
): AiTrainRuntime[] {
  const result: AiTrainRuntime[] = [];
  const stationById = new Map(network.stations.map((st) => [st.id, st]));
  const signalsByEdge = new Map<string, SignalDef[]>();
  for (const sig of network.signals) {
    const arr = signalsByEdge.get(sig.edgeId);
    if (arr) arr.push(sig);
    else signalsByEdge.set(sig.edgeId, [sig]);
  }

  // Scale AI traffic headways authentically by NYC service period:
  // - AM / PM Rush: 100% full rush-hour service (2-4 min headways) + extra rush-hour peak trains on long corridors
  // - Midday: ~65% service (6-8 min headways)
  // - Late Night: ~30% service (15-20 min headways)
  const isRush = timeOfDay === 'am_rush' || timeOfDay === 'pm_rush';
  const keepRatio = isRush ? 1.0 : timeOfDay === 'day' ? 0.65 : 0.3;
  const routeCounters = new Map<string, number>();

  const selectedSpawns: AiSpawnDef[] = [];
  for (const spawn of network.aiSpawns) {
    if (spawn.edgeIds.length === 0) continue;
    const key = `${spawn.routeId}_${spawn.edgeIds[0]}`;
    const idx = routeCounters.get(key) ?? 0;
    routeCounters.set(key, idx + 1);

    // Always keep at least 1 train per corridor; thin evenly for Midday / Late Night
    if (idx === 0 || (idx * keepRatio) - Math.floor(idx * keepRatio) < keepRatio) {
      selectedSpawns.push(spawn);
    }
    // During AM/PM Rush, inject an extra mid-gap rush-hour train on every 2nd spawn for packed 2-3 min headways!
    if (isRush && idx % 2 === 0 && spawn.loop) {
      selectedSpawns.push({
        ...spawn,
        id: `${spawn.id}_RUSH`,
        initialS: spawn.initialS + 1450,
      });
    }
  }

  for (const spawn of selectedSpawns) {
    if (spawn.edgeIds.length === 0) continue;
    const path = buildTrackPath(spawn.edgeIds, edgeLookup);
    const carLen = aiCarLengthM(spawn.routeId);
    const trainLen = spawn.carCount * carLen;
    const stops: AiStopPoint[] = [];

    const candidateStations =
      spawn.stopStationIds.length > 0
        ? spawn.stopStationIds.map((id) => stationById.get(id)).filter((s) => s !== undefined)
        : network.stations;
    for (const st of candidateStations) {
      for (const bind of st.stops) {
        if (!path.edgeMap.has(bind.edgeId)) continue;
        const pS = edgeToPathS(path, bind.edgeId, bind.stopS);
        if (pS !== null) {
          stops.push({ stationId: st.id, pathS: pS });
        }
      }
    }
    stops.sort((a, b) => a.pathS - b.pathS);

    const pathSignals: Array<{ pathS: number; sig: SignalDef }> = [];
    for (const seg of path.segments) {
      const edgeSigs = signalsByEdge.get(seg.compiled.edge.id);
      if (!edgeSigs) continue;
      for (let i = 0; i < edgeSigs.length; i++) {
        const sig = edgeSigs[i]!;
        const pS = edgeToPathS(path, sig.edgeId, sig.s);
        if (pS !== null) {
          pathSignals.push({ pathS: pS, sig });
        }
      }
    }
    pathSignals.sort((a, b) => a.pathS - b.pathS);

    const minStartS = trainLen + 20;
    const maxStartS = Math.max(minStartS, path.totalLength - 40);
    if (spawn.id.endsWith('_RUSH') && spawn.initialS > maxStartS - 400) {
      continue;
    }
    let initialS = Math.max(minStartS, Math.min(maxStartS, spawn.initialS));

    // If this AI spawn overlaps or sits immediately behind the player's starting station berth,
    // advance it by +520m downstream (or hold it >= 280m upstream) so it never spawns inside the player!
    for (const pSpan of playerInitialSpans) {
      const seg = path.edgeMap.get(pSpan.edgeId);
      if (!seg) continue;
      const offset = seg.localSOffset ?? 0;
      const playerTailOnAiPath = seg.startS + (pSpan.startS - offset);
      const playerHeadOnAiPath = seg.startS + (pSpan.endS - offset);
      if (initialS > playerTailOnAiPath - 260 && initialS - trainLen < playerHeadOnAiPath + 380) {
        if (playerHeadOnAiPath + trainLen + 450 <= maxStartS) {
          initialS = playerHeadOnAiPath + trainLen + 450;
        } else if (playerTailOnAiPath - 320 >= minStartS) {
          initialS = playerTailOnAiPath - 320;
        }
      }
    }

    let nextStopIdx = stops.findIndex((st) => st.pathS > initialS + 15);
    if (nextStopIdx < 0) nextStopIdx = 0;

    result.push({
      def: spawn,
      path,
      s: initialS,
      speedMps: mphToMps(Math.min(spawn.maxSpeedMph, 24)),
      stops,
      nextStopIdx,
      dwellSec: 0,
      terminalStuckSec: 0,
      pathSignals,
    });
  }

  return result;
}

export function getAiOccupiedSpans(trains: AiTrainRuntime[]): OccupiedSpan[] {
  const spans: OccupiedSpan[] = [];
  for (const tr of trains) {
    if (tr.def.isCrossing) continue;
    const length = tr.def.carCount * aiCarLengthM(tr.def.routeId);
    spans.push(...buildTrainOccupiedSpans(tr.def.id, tr.path, tr.s, length));
  }
  return spans;
}

export function stepAiTrains(
  trains: AiTrainRuntime[],
  signals: SignalSystem,
  dt: number,
  playerSpans: OccupiedSpan[] = []
): void {
  const trainPositions = trains.map((tr) => ({
    tr,
    carLen: aiCarLengthM(tr.def.routeId),
    spans: buildTrainOccupiedSpans(tr.def.id, tr.path, tr.s, tr.def.carCount * aiCarLengthM(tr.def.routeId)),
  }));

  const spansByEdge = new Map<string, Array<{ tr: AiTrainRuntime; span: OccupiedSpan }>>();
  for (const item of trainPositions) {
    for (const sp of item.spans) {
      const arr = spansByEdge.get(sp.edgeId);
      if (arr) arr.push({ tr: item.tr, span: sp });
      else spansByEdge.set(sp.edgeId, [{ tr: item.tr, span: sp }]);
    }
  }

  const relayLoopTrainToOrigin = (
    tr: AiTrainRuntime,
    trainLen: number
  ) => {
    const minStartS = trainLen + 20;
    let bestSpawnS = minStartS;
    for (let offset = 0; offset < tr.path.totalLength - minStartS - 300; offset += 420) {
      const candS = minStartS + offset;
      let candClear = true;
      for (const pSpan of playerSpans) {
        const g = computeForwardGapToSpan(tr.path, candS - trainLen - 40, pSpan);
        if (g !== null && g < trainLen + 180) {
          candClear = false;
          break;
        }
      }
      if (candClear) {
        for (const other of trainPositions) {
          if (other.tr === tr) continue;
          for (const oSpan of other.spans) {
            const g = computeForwardGapToSpan(tr.path, candS - trainLen - 40, oSpan);
            if (g !== null && g < trainLen + 140) {
              candClear = false;
              break;
            }
          }
          if (!candClear) break;
        }
      }
      if (candClear) {
        bestSpawnS = candS;
        break;
      }
    }
    tr.s = bestSpawnS;
    tr.speedMps = mphToMps(Math.min(tr.def.maxSpeedMph, 18));
    tr.dwellSec = 0;
    tr.terminalStuckSec = 0;
    tr.nextStopIdx = tr.stops.findIndex((st) => st.pathS > tr.s + 15);
    if (tr.nextStopIdx < 0) tr.nextStopIdx = 0;
  };

  for (const item of trainPositions) {
    const tr = item.tr;
    const trainLen = tr.def.carCount * item.carLen;
    if (tr.dwellSec > 0) {
      tr.dwellSec = Math.max(0, tr.dwellSec - dt);
      tr.speedMps = 0;
      if (tr.dwellSec === 0 && tr.stops.length > 0) {
        const wasLastStop = tr.nextStopIdx === tr.stops.length - 1;
        if (wasLastStop && tr.def.loop) {
          // Terminal dwell complete: relay/turn back cleanly out of the terminal berth so following trains & the player are never blocked!
          relayLoopTrainToOrigin(tr, trainLen);
        } else {
          tr.nextStopIdx = (tr.nextStopIdx + 1) % tr.stops.length;
        }
      }
      continue;
    }

    let targetSpeedMps = mphToMps(tr.def.maxSpeedMph);
    const maxDecel = 1.15;

    // 1. Respect red & yellow wayside signals ahead (check all signals within 220m ahead, not just the first!)
    for (const ps of tr.pathSignals) {
      const dist = ps.pathS - tr.s;
      if (dist <= 0) continue;
      if (dist > 220) break;
      const sigRt = signals.states.get(ps.sig.id);
      if (sigRt && sigRt.aspect === 'RED' && sigRt.occupiedBy !== tr.def.id) {
        const stopDist = Math.max(0, dist - 12);
        const safeSpeed = stopDist <= 1.5 ? 0 : Math.sqrt(Math.max(0, 2 * maxDecel * stopDist));
        targetSpeedMps = Math.min(targetSpeedMps, safeSpeed);
        break;
      } else if (sigRt && sigRt.aspect === 'YELLOW' && sigRt.occupiedBy !== tr.def.id) {
        targetSpeedMps = Math.min(targetSpeedMps, mphToMps(18));
      }
    }

    // 2. Maintain safe headway spacing behind ANY train ahead on the path (both PLAYER and other AI trains, across current AND downstream edges!)
    let minObstacleGap: number | null = null;
    for (const pSpan of playerSpans) {
      const gap = computeForwardGapToSpan(tr.path, tr.s, pSpan);
      if (gap !== null && gap > -18 && gap < 320) {
        if (minObstacleGap === null || gap < minObstacleGap) {
          minObstacleGap = gap;
        }
      }
    }
    for (const seg of tr.path.segments) {
      if (seg.endS < tr.s - 20 || seg.startS > tr.s + 330) continue;
      const edgeSpans = spansByEdge.get(seg.compiled.edge.id);
      if (!edgeSpans) continue;
      for (let k = 0; k < edgeSpans.length; k++) {
        const entry = edgeSpans[k]!;
        if (entry.tr === tr) continue;
        const gap = computeForwardGapToSpan(tr.path, tr.s, entry.span);
        if (gap !== null && gap > -18 && gap < 320) {
          if (minObstacleGap === null || gap < minObstacleGap) {
            minObstacleGap = gap;
          }
        }
      }
    }
    if (minObstacleGap !== null) {
      const safeDist = Math.max(0, minObstacleGap - 34);
      const headwaySpeed =
        safeDist <= 1.5 ? 0 : Math.sqrt(Math.max(0, 2 * 1.15 * safeDist));
      targetSpeedMps = Math.min(targetSpeedMps, headwaySpeed);
      if (safeDist <= 1.5 && tr.speedMps < 1.2) {
        tr.speedMps = 0;
      }
    }

    // 3. Approach next station stop
    if (tr.stops.length > 0) {
      const targetStop = tr.stops[tr.nextStopIdx];
      if (targetStop) {
        const dist = targetStop.pathS - tr.s;
        if (dist >= -1.5 && dist < 140) {
          const brakeSpeed =
            dist <= 0.5 ? 0 : Math.sqrt(Math.max(0, 2 * 1.0 * dist));
          targetSpeedMps = Math.min(targetSpeedMps, brakeSpeed);
          if (dist <= 1.2 && tr.speedMps < 0.8) {
            tr.s = targetStop.pathS;
            tr.speedMps = 0;
            tr.dwellSec = 10;
            continue;
          }
        } else if (dist < -5 && tr.s > targetStop.pathS) {
          // Passed stop marker cleanly
          tr.nextStopIdx = (tr.nextStopIdx + 1) % tr.stops.length;
        }
      }
    }

    if (tr.speedMps < targetSpeedMps) {
      tr.speedMps = Math.min(targetSpeedMps, tr.speedMps + 0.95 * dt);
    } else if (tr.speedMps > targetSpeedMps) {
      tr.speedMps = Math.max(targetSpeedMps, tr.speedMps - 1.45 * dt);
    }

    // Hard physical anti-collision clamp so an AI train can never move past a stopped train ahead
    const maxStep =
      minObstacleGap !== null ? Math.max(0, minObstacleGap - 28) : Infinity;
    tr.s += Math.min(tr.speedMps * dt, maxStep);

    // Anti-deadlock guard near terminal throats (e.g., Astoria–Ditmars Blvd where N & W converge):
    // if a looping AI train sits stopped near the end of its route for > 12s, relay it cleanly out of the terminal!
    if (tr.def.loop && tr.s >= tr.path.totalLength - 520 && tr.speedMps < 0.25) {
      tr.terminalStuckSec += dt;
    } else {
      tr.terminalStuckSec = 0;
    }

    if (tr.s >= tr.path.totalLength - 25 || (tr.def.loop && tr.terminalStuckSec >= 12)) {
      if (tr.def.loop) {
        relayLoopTrainToOrigin(tr, trainLen);
      } else {
        tr.s = tr.path.totalLength - 25;
        tr.speedMps = 0;
      }
    }
  }
}

export function sampleAiConsist(tr: AiTrainRuntime): CarTransform[] {
  return sampleConsistCars(tr.path, tr.s, tr.def.carCount, aiCarLengthM(tr.def.routeId));
}
