import type {
  DoorSide,
  ScheduledStop,
  ShiftProgress,
  StationDef,
  StopScoreEntry,
  TimeOfDay,
  TrainState,
} from './types.ts';
import { canOpenDoors, commandCloseDoors, commandOpenDoors } from './trainPhysics.ts';

export const STOP_MARKER_KNEE_M = 16;
export const STOP_MARKER_MAX_APPROACH_M = 150;

/**
 * Smooth, strictly monotonic hyperbolic mapping from stop error (trainS - stop.pathS)
 * in meters to horizontal HUD bar percentage [2..98], with 0.0 m at 50%.
 */
export function computeStopMarkerNeedlePct(errorM: number): number {
  const normMax =
    STOP_MARKER_MAX_APPROACH_M / (STOP_MARKER_MAX_APPROACH_M + STOP_MARKER_KNEE_M);
  const f = errorM / (Math.abs(errorM) + STOP_MARKER_KNEE_M);
  const pct = 50 + (f / normMax) * 48;
  return Math.max(2, Math.min(98, pct));
}

export interface StopEvaluation {
  aligned: boolean;
  errorM: number; // positive = overshot past marker, negative = undershot
  absErrorM: number;
  points: number;
  label: string;
}

export function evaluateStopAlignment(
  trainS: number,
  stop: ScheduledStop
): StopEvaluation {
  const errorM = trainS - stop.pathS;
  const absErrorM = Math.abs(errorM);

  if (absErrorM <= 1.5) {
    return {
      aligned: true,
      errorM,
      absErrorM,
      points: 100,
      label: 'PERFECT STOP',
    };
  }
  if (absErrorM <= 4.5) {
    return {
      aligned: true,
      errorM,
      absErrorM,
      points: 75,
      label: 'GOOD STOP',
    };
  }
  if (absErrorM <= 10.0) {
    return {
      aligned: true,
      errorM,
      absErrorM,
      points: 40,
      label: 'ACCEPTABLE STOP',
    };
  }
  return {
    aligned: false,
    errorM,
    absErrorM,
    points: 0,
    label: errorM > 0 ? 'OVERSHOT MARKER' : 'SHORT OF MARKER',
  };
}

export interface StationDemandEstimate {
  boardingCount: number;
  alightingCount: number;
  totalPax: number;
  dwellSec: number;
  crowdRatio: number; // 0.16 .. 1.0 fraction of platform NPC pool visible
  demandLabel: string;
}

function hashStationSeed(id: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

/**
 * Computes realistic NYC Subway station boarding/alighting counts, dwell time,
 * and visible platform crowd ratio based on time of day (AM Rush / Midday / PM Rush / Late Night),
 * station hub/transfer prominence, and Manhattan CBD vs outer-borough commuter flow.
 */
export function computeStationDemand(
  station: StationDef | undefined,
  timeOfDay: TimeOfDay = 'day',
  stopIndex = 0,
  isTerminal = false
): StationDemandEstimate {
  const busy = station?.busyness ?? 0.6;
  const routeCount = station?.routes.length ?? 1;
  const hubFactor = 1 + Math.min(0.65, Math.max(0, routeCount - 1) * 0.15);

  // Manhattan CBD (Financial District through Midtown ~60th St in our world XZ coordinates)
  const cx = station?.center.x ?? 0;
  const cz = station?.center.z ?? 0;
  const isManhattanCbd = cx >= -2400 && cx <= 1700 && cz >= -6600 && cz <= 1400;

  let boardMult = 1.0;
  let alightMult = 1.0;
  let crowdBase = 0.65;
  let demandLabel = 'Midday';

  if (timeOfDay === 'am_rush') {
    demandLabel = 'AM Rush';
    if (isManhattanCbd) {
      // Morning commuters pouring OFF trains in Midtown/FiDi + heavy transfers
      boardMult = 1.25;
      alightMult = 1.95;
      crowdBase = 0.94;
    } else {
      // Morning commuters packing outer-borough platforms heading inbound
      boardMult = 1.65;
      alightMult = 0.65;
      crowdBase = 0.88;
    }
  } else if (timeOfDay === 'pm_rush') {
    demandLabel = 'PM Rush';
    if (isManhattanCbd) {
      // Evening commuters packing Midtown/FiDi platforms heading home
      boardMult = 2.05;
      alightMult = 1.15;
      crowdBase = 1.0;
    } else {
      // Evening commuters pouring OFF trains at outer-borough hubs
      boardMult = 0.7;
      alightMult = 1.6;
      crowdBase = 0.72;
    }
  } else if (timeOfDay === 'night') {
    demandLabel = 'Late Night';
    boardMult = isManhattanCbd ? 0.28 : 0.18;
    alightMult = isManhattanCbd ? 0.22 : 0.24;
    crowdBase = isManhattanCbd ? 0.26 : 0.17;
  } else {
    demandLabel = 'Midday';
    boardMult = isManhattanCbd ? 1.05 : 0.78;
    alightMult = isManhattanCbd ? 1.0 : 0.75;
    crowdBase = isManhattanCbd ? 0.68 : 0.52;
  }

  // Subtle organic per-station variance (+/- 15%)
  const jitter = 0.85 + hashStationSeed(station?.id ?? 'ST', stopIndex + 17) * 0.3;
  const baseFlow = (18 + busy * 62) * hubFactor * jitter;

  let boardingCount = Math.max(3, Math.round(baseFlow * boardMult));
  let alightingCount = Math.max(2, Math.round(baseFlow * alightMult));
  if (isTerminal) {
    // At terminals everyone remaining alights; fewer board at the very end
    alightingCount = Math.round(alightingCount * 1.45);
    boardingCount = Math.max(4, Math.round(boardingCount * 0.35));
  }

  const totalPax = boardingCount + alightingCount;
  // Dwell time driven directly by actual people getting off + getting on + door cycle overhead
  const dwellSec = Math.round(
    Math.max(6, Math.min(34, 3.5 + alightingCount * 0.052 + boardingCount * 0.068))
  );
  const crowdRatio = Math.max(
    0.15,
    Math.min(1.0, crowdBase * (0.62 + busy * 0.48))
  );

  return {
    boardingCount,
    alightingCount,
    totalPax,
    dwellSec,
    crowdRatio,
    demandLabel,
  };
}

export function computeDwellDurationSec(
  station: StationDef | undefined,
  timeOfDay: TimeOfDay = 'day',
  stopIndex = 0,
  isTerminal = false
): number {
  return computeStationDemand(station, timeOfDay, stopIndex, isTerminal).dwellSec;
}

export function tryPerformZebraCheck(
  progress: ShiftProgress,
  train: TrainState,
  currentStop: ScheduledStop | undefined
): boolean {
  if (!currentStop) return false;
  if (progress.phase !== 'AT_STATION_ALIGNED' && progress.phase !== 'BOARDING') {
    return false;
  }
  if (train.speedMps > 0.25 || progress.zebraCheckedThisStop) return false;
  progress.zebraCheckedThisStop = true;
  progress.score += 25;
  progress.statusBanner = `Zebra Board verified (+25 pts) — Open ${currentStop.platformSide.toUpperCase()} doors`;
  progress.bannerTone = 'good';
  return true;
}

export function tryOpenStationDoors(
  progress: ShiftProgress,
  train: TrainState,
  requestedSide: DoorSide | 'auto',
  currentStop: ScheduledStop | undefined,
  station: StationDef | undefined,
  scheduleOriginSec = 0,
  timeOfDay: TimeOfDay = 'day',
  stopIndex = 0
): { ok: boolean; wrongSide: boolean; message: string } {
  if (!currentStop) {
    return { ok: false, wrongSide: false, message: 'No scheduled station stop active' };
  }
  if (!canOpenDoors(train)) {
    return {
      ok: false,
      wrongSide: false,
      message: 'Stop completely and hold brake (B1–B4) before opening doors',
    };
  }

  const evalRes = evaluateStopAlignment(train.s, currentStop);
  if (!evalRes.aligned) {
    return {
      ok: false,
      wrongSide: false,
      message: `Align within 10 m of 10-car stop marker (${evalRes.errorM > 0 ? '+' : ''}${evalRes.errorM.toFixed(1)} m)`,
    };
  }

  const sideToOpen: DoorSide =
    requestedSide === 'auto' ? currentStop.platformSide : requestedSide;

  if (sideToOpen !== currentStop.platformSide) {
    progress.wrongDoorWarningSec = 3.0;
    progress.score = Math.max(0, progress.score - 20);
    const existing = progress.stopHistory[progress.stopHistory.length - 1];
    if (existing && existing.stationId === currentStop.stationId) {
      existing.wrongDoorCount += 1;
    }
    progress.statusBanner = `WRONG SIDE! Platform is on the ${currentStop.platformSide.toUpperCase()} side!`;
    progress.bannerTone = 'alert';
    return {
      ok: false,
      wrongSide: true,
      message: `Platform is on ${currentStop.platformSide.toUpperCase()} side`,
    };
  }

  const opened = commandOpenDoors(train, sideToOpen);
  if (!opened) {
    return { ok: false, wrongSide: false, message: 'Doors busy' };
  }

  if (!progress.doorsOpenedThisStop) {
    progress.doorsOpenedThisStop = true;
    progress.phase = 'BOARDING';
    const demand = computeStationDemand(
      station,
      timeOfDay,
      stopIndex,
      Boolean(currentStop.isTerminal)
    );
    progress.boardingRequiredSec = demand.dwellSec;
    progress.boardingElapsedSec = 0;
    progress.boardingProgress = 0;
    progress.boardingCount = demand.boardingCount;
    progress.alightingCount = demand.alightingCount;

    const scheduleDelta = Math.round(
      progress.elapsedSec - (currentStop.scheduledArrivalSec - scheduleOriginSec)
    );
    const pax = demand.totalPax;
    progress.passengersMoved += pax;
    // Award stop-alignment points + 1 point per passenger carried!
    progress.score += evalRes.points + pax;

    const entry: StopScoreEntry = {
      stationId: currentStop.stationId,
      stationName: currentStop.stationName,
      stopErrorM: evalRes.errorM,
      stopPoints: evalRes.points + pax,
      zebraBonus: progress.zebraCheckedThisStop ? 25 : 0,
      scheduleDeltaSec: scheduleDelta,
      wrongDoorCount: 0,
      passengersServed: pax,
    };
    progress.stopHistory.push(entry);
    progress.statusBanner = `${evalRes.label} (${evalRes.errorM >= 0 ? '+' : ''}${evalRes.errorM.toFixed(1)}m, +${evalRes.points} stop / +${pax} pax pts) — ${demand.alightingCount} off / ${demand.boardingCount} on (~${demand.dwellSec}s)`;
    progress.bannerTone = 'good';
  }

  return { ok: true, wrongSide: false, message: 'Doors opening' };
}

export function tryCloseStationDoors(
  progress: ShiftProgress,
  train: TrainState,
  currentStop: ScheduledStop | undefined
): { ok: boolean; earlyClose: boolean; message: string } {
  if (train.doorState === 'CLOSED' || train.doorState === 'CLOSING') {
    return { ok: false, earlyClose: false, message: 'Doors already closed' };
  }

  const earlyClose = progress.phase === 'BOARDING' && progress.boardingProgress < 0.99;
  if (earlyClose) {
    progress.score = Math.max(0, progress.score - 25);
  }
  commandCloseDoors(train);

  if (currentStop && progress.doorsOpenedThisStop) {
    progress.statusBanner = earlyClose
      ? 'Doors closing early (-25 pts) — Wait for DOORS CLOSED lamp'
      : 'Stand clear of the closing doors...';
    progress.bannerTone = earlyClose ? 'warn' : 'info';
  }
  return { ok: true, earlyClose, message: 'Doors closing' };
}
