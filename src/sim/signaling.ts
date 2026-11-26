import type {
  AssistSettings,
  CorridorNetwork,
  SignalDef,
  SignalRuntimeState,
  SpeedZoneDef,
  TrackEdge,
} from './types.ts';
import { edgeToPathS, type TrackPath } from './trackMath.ts';
import { mphToMps } from './trainPhysics.ts';

export interface OccupiedSpan {
  trainId: string;
  edgeId: string;
  startS: number;
  endS: number;
}

export interface SignalSystem {
  states: Map<string, SignalRuntimeState>;
  pathSignals: Array<{
    pathS: number;
    runtime: SignalRuntimeState;
  }>;
  edgesBySignalOrder: Map<string, SignalDef[]>;
  edgeById: Map<string, TrackEdge>;
  nextSameEdgeBySigId: Map<string, SignalDef | null>;
  downstreamBySigId: Map<string, SignalDef | null>;
  upstreamBySigId: Map<string, SignalDef[]>;
  blockEndBySigId: Map<string, number>;
  prevNonGreenIds: Set<string>;
}

export function createSignalSystem(
  network: CorridorNetwork,
  playerPath: TrackPath
): SignalSystem {
  const states = new Map<string, SignalRuntimeState>();
  const edgesBySignalOrder = new Map<string, SignalDef[]>();
  const edgeById = new Map<string, TrackEdge>();
  for (const e of network.edges) {
    edgeById.set(e.id, e);
  }

  for (const sig of network.signals) {
    const rt: SignalRuntimeState = {
      def: sig,
      aspect:
        sig.isHomeSignal &&
        sig.speedLimitAfterMph !== undefined &&
        sig.speedLimitAfterMph <= 25
          ? 'DIVERGING'
          : 'GREEN',
      tripArmAngleRad: 0,
      timerRemainingSec: 0,
      timerActive: false,
      timerCleared: false,
      occupiedBy: null,
    };
    states.set(sig.id, rt);
    const arr = edgesBySignalOrder.get(sig.edgeId) ?? [];
    arr.push(sig);
    edgesBySignalOrder.set(sig.edgeId, arr);
  }

  for (const arr of edgesBySignalOrder.values()) {
    arr.sort((a, b) => a.s - b.s);
  }

  const nextSameEdgeBySigId = new Map<string, SignalDef | null>();
  const downstreamBySigId = new Map<string, SignalDef | null>();
  const upstreamBySigId = new Map<string, SignalDef[]>();
  const blockEndBySigId = new Map<string, number>();

  for (const [edgeId, arr] of edgesBySignalOrder) {
    const edge = edgeById.get(edgeId);
    const edgeLen = edge ? edge.length : 0;
    for (let i = 0; i < arr.length; i++) {
      const sig = arr[i]!;
      const nextSame = i + 1 < arr.length ? arr[i + 1]! : null;
      nextSameEdgeBySigId.set(sig.id, nextSame);
      blockEndBySigId.set(sig.id, nextSame ? nextSame.s + 20 : edgeLen);
      let downstream = nextSame;
      if (!downstream && edge) {
        for (const nextId of edge.nextEdgeIds) {
          const nextArr = edgesBySignalOrder.get(nextId);
          if (nextArr && nextArr.length > 0) {
            downstream = nextArr[0]!;
            break;
          }
        }
      }
      downstreamBySigId.set(sig.id, downstream);
      if (downstream) {
        const up = upstreamBySigId.get(downstream.id);
        if (up) up.push(sig);
        else upstreamBySigId.set(downstream.id, [sig]);
      }
    }
  }

  const pathSignals: Array<{ pathS: number; runtime: SignalRuntimeState }> = [];
  for (const sig of network.signals) {
    const pS = edgeToPathS(playerPath, sig.edgeId, sig.s);
    if (pS !== null) {
      const runtime = states.get(sig.id)!;
      pathSignals.push({ pathS: pS, runtime });
    }
  }
  pathSignals.sort((a, b) => a.pathS - b.pathS);

  return {
    states,
    pathSignals,
    edgesBySignalOrder,
    edgeById,
    nextSameEdgeBySigId,
    downstreamBySigId,
    upstreamBySigId,
    blockEndBySigId,
    prevNonGreenIds: new Set<string>(),
  };
}

/**
 * Checks whether any train span overlaps the block immediately ahead of `sig`.
 * Checks remaining length of `sig.edgeId` plus up to 240m into `nextEdgeIds`.
 */
function findBlockOccupier(
  sig: SignalDef,
  sys: SignalSystem,
  occByEdge: Map<string, OccupiedSpan[]>
): string | null {
  const blockEndOnSameEdge = sys.blockEndBySigId.get(sig.id) ?? 0;
  const sameOccs = occByEdge.get(sig.edgeId);
  if (sameOccs) {
    for (let i = 0; i < sameOccs.length; i++) {
      const occ = sameOccs[i]!;
      if (occ.endS > sig.s + 2.0 && occ.startS < blockEndOnSameEdge) {
        return occ.trainId;
      }
    }
  }

  if (!sys.nextSameEdgeBySigId.get(sig.id)) {
    const edge = sys.edgeById.get(sig.edgeId);
    if (edge) {
      for (let j = 0; j < edge.nextEdgeIds.length; j++) {
        const nextId = edge.nextEdgeIds[j]!;
        const nextOccs = occByEdge.get(nextId);
        if (!nextOccs) continue;
        const nextSigs = sys.edgesBySignalOrder.get(nextId);
        const lookaheadEnd = nextSigs && nextSigs.length > 0 ? nextSigs[0]!.s + 20 : 220;
        for (let i = 0; i < nextOccs.length; i++) {
          const occ = nextOccs[i]!;
          if (occ.startS < lookaheadEnd && occ.endS > 0.5) {
            return occ.trainId;
          }
        }
      }
    }
  }

  return null;
}

export interface SignalStepResult {
  overranSignal: SignalDef | null;
  nextSignal: {
    runtime: SignalRuntimeState;
    distanceM: number;
    pathS: number;
  } | null;
  activeTimer: SignalRuntimeState | null;
}

export function stepSignalSystem(
  sys: SignalSystem,
  _network: CorridorNetwork,
  prevHeadS: number,
  headS: number,
  occupiers: OccupiedSpan[],
  dt: number,
  assists: AssistSettings
): SignalStepResult {
  // 1. Update timers for player path signals
  let activeTimer: SignalRuntimeState | null = null;
  for (const ps of sys.pathSignals) {
    const rt = ps.runtime;
    const def = rt.def;
    if (def.timerType === 'NONE') continue;

    const approachStart = ps.pathS - def.timerApproachDist;
    // Start timer when head enters approach zone and hasn't passed signal
    if (headS >= approachStart && headS <= ps.pathS + 5) {
      if (!rt.timerActive && !rt.timerCleared) {
        rt.timerActive = true;
        const targetMps = Math.max(4, mphToMps(def.timerSpeedMph || 20));
        const baseDuration = def.timerApproachDist / targetMps;
        rt.timerRemainingSec = assists.forgivingTimers ? baseDuration * 0.78 : baseDuration;
      }
      if (rt.timerActive && !rt.timerCleared) {
        rt.timerRemainingSec = Math.max(0, rt.timerRemainingSec - dt);
        if (rt.timerRemainingSec <= 0) {
          rt.timerCleared = true;
          rt.timerActive = false;
        } else {
          activeTimer = rt;
        }
      }
    } else if (headS < approachStart - 60) {
      // Reset if player warped backward during debug
      rt.timerActive = false;
      rt.timerCleared = false;
      rt.timerRemainingSec = 0;
    }
  }

  // 2. Sparse update: only evaluate signals on occupied edges, their upstream edges, player path signals, and previously non-green signals!
  const occByEdge = new Map<string, OccupiedSpan[]>();
  const candidateEdges = new Set<string>();
  for (let i = 0; i < occupiers.length; i++) {
    const occ = occupiers[i]!;
    const arr = occByEdge.get(occ.edgeId);
    if (arr) arr.push(occ);
    else occByEdge.set(occ.edgeId, [occ]);
    candidateEdges.add(occ.edgeId);
    const e = sys.edgeById.get(occ.edgeId);
    if (e) {
      for (let j = 0; j < e.prevEdgeIds.length; j++) {
        candidateEdges.add(e.prevEdgeIds[j]!);
      }
    }
  }

  // Reset previously RED/YELLOW signals back to their default CLEAR aspect first
  for (const prevId of sys.prevNonGreenIds) {
    const rt = sys.states.get(prevId);
    if (!rt) continue;
    rt.occupiedBy = null;
    rt.tripArmAngleRad = 0;
    rt.aspect =
      rt.def.isHomeSignal &&
      rt.def.speedLimitAfterMph !== undefined &&
      rt.def.speedLimitAfterMph <= 25
        ? 'DIVERGING'
        : 'GREEN';
  }
  sys.prevNonGreenIds.clear();

  const redSignals: SignalDef[] = [];
  const checkedSigIds = new Set<string>();

  const evalSignalRed = (rt: SignalRuntimeState) => {
    if (checkedSigIds.has(rt.def.id)) return;
    checkedSigIds.add(rt.def.id);
    const occupier = findBlockOccupier(rt.def, sys, occByEdge);
    rt.occupiedBy = occupier;
    const timerHoldingRed =
      rt.def.timerType !== 'NONE' &&
      !rt.timerCleared &&
      (rt.timerActive || isWithinTimerHold(rt, sys, headS));
    if (occupier !== null || timerHoldingRed) {
      rt.aspect = 'RED';
      rt.tripArmAngleRad = Math.PI / 2;
      sys.prevNonGreenIds.add(rt.def.id);
      redSignals.push(rt.def);
    }
  };

  for (const edgeId of candidateEdges) {
    const sigs = sys.edgesBySignalOrder.get(edgeId);
    if (!sigs) continue;
    for (let i = 0; i < sigs.length; i++) {
      const rt = sys.states.get(sigs[i]!.id);
      if (rt) evalSignalRed(rt);
    }
  }
  for (let i = 0; i < sys.pathSignals.length; i++) {
    evalSignalRed(sys.pathSignals[i]!.runtime);
  }

  // 3. Second pass: propagate YELLOW to immediate upstream signal of each RED signal
  for (let i = 0; i < redSignals.length; i++) {
    const upList = sys.upstreamBySigId.get(redSignals[i]!.id);
    if (!upList) continue;
    for (let j = 0; j < upList.length; j++) {
      const upRt = sys.states.get(upList[j]!.id);
      if (upRt && upRt.aspect !== 'RED') {
        upRt.aspect = 'YELLOW';
        upRt.tripArmAngleRad = 0;
        sys.prevNonGreenIds.add(upRt.def.id);
      }
    }
  }

  // 4. Detect RED signal overrun along player path
  let overranSignal: SignalDef | null = null;
  if (headS > prevHeadS) {
    for (const ps of sys.pathSignals) {
      if (prevHeadS <= ps.pathS && headS > ps.pathS) {
        if (ps.runtime.aspect === 'RED') {
          overranSignal = ps.runtime.def;
          break;
        }
      }
    }
  }

  // 5. Find next upcoming signal ahead of train nose
  let nextSignal: SignalStepResult['nextSignal'] = null;
  for (const ps of sys.pathSignals) {
    if (ps.pathS >= headS - 1.0) {
      nextSignal = {
        runtime: ps.runtime,
        distanceM: Math.max(0, ps.pathS - headS),
        pathS: ps.pathS,
      };
      break;
    }
  }

  return {
    overranSignal,
    nextSignal,
    activeTimer,
  };
}

function isWithinTimerHold(
  rt: SignalRuntimeState,
  sys: SignalSystem,
  headS: number
): boolean {
  const entry = sys.pathSignals.find((p) => p.runtime === rt);
  if (!entry) return false;
  const dist = entry.pathS - headS;
  // Hold grade/station timer red before approach until train arrives and runs down timer
  return dist >= -2 && dist <= rt.def.timerApproachDist + 140;
}

export function getActiveSpeedLimitMph(
  network: CorridorNetwork,
  edgeId: string,
  localS: number,
  edgeDefaultMph: number
): number {
  let limit = edgeDefaultMph;
  for (const z of network.speedZones as SpeedZoneDef[]) {
    if (z.edgeId === edgeId && localS >= z.startS && localS <= z.endS) {
      limit = Math.min(limit, z.limitMph);
    }
  }
  return limit;
}

export function buildTrainOccupiedSpans(
  trainId: string,
  path: TrackPath,
  headS: number,
  consistLengthM: number
): OccupiedSpan[] {
  const tailS = Math.max(0, headS - consistLengthM);
  const spans: OccupiedSpan[] = [];
  for (const seg of path.segments) {
    if (seg.endS <= tailS || seg.startS >= headS) continue;
    const offset = seg.localSOffset ?? 0;
    const localStart = Math.max(0, tailS - seg.startS) + offset;
    const localEnd = Math.min(seg.compiled.length, headS - seg.startS) + offset;
    if (localEnd > localStart) {
      spans.push({
        trainId,
        edgeId: seg.compiled.edge.id,
        startS: localStart,
        endS: localEnd,
      });
    }
  }
  return spans;
}
