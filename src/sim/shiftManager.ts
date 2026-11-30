import type {
  AssistSettings,
  CarTransform,
  CorridorNetwork,
  DoorSide,
  MasterNotch,
  RealismPreset,
  ScheduledStop,
  ShiftDef,
  ShiftProgress,
  ShiftReport,
  StationDef,
  TerminalTurnaroundDef,
  TimeOfDay,
  TrackPose,
  TrainState,
} from './types.ts';
import {
  buildEdgeLookup,
  buildTrackPath,
  buildTurnaroundTrackPath,
  edgeToPathS,
  sampleConsistCars,
  samplePath,
  type CompiledEdge,
  type TrackPath,
} from './trackMath.ts';
import { formatStationNameForSpeech } from './paFormat.ts';
import {
  createInitialTrainState,
  mpsToMph,
  R160_SPEC,
  stepDoors,
  stepTrainPhysics,
  triggerEmergencyTrip,
} from './trainPhysics.ts';
import {
  buildTrainOccupiedSpans,
  createSignalSystem,
  getActiveSpeedLimitMph,
  stepSignalSystem,
  type SignalStepResult,
  type SignalSystem,
} from './signaling.ts';
import {
  createAiTrains,
  getAiOccupiedSpans,
  stepAiTrains,
  type AiTrainRuntime,
} from './aiTraffic.ts';
import {
  evaluateStopAlignment,
  tryCloseStationDoors,
  tryOpenStationDoors,
  tryPerformZebraCheck,
} from './stationOps.ts';

export function getPresetAssists(preset: RealismPreset): AssistSettings {
  switch (preset) {
    case 'hardcore':
      return {
        deadmanBypass: false,
        stopMarkerGuide: false,
        signalHudOverlay: false,
        autoCloseWarning: false,
        paAnnouncements: true,
        forgivingTimers: false,
      };
    case 'relaxed':
      return {
        deadmanBypass: true,
        stopMarkerGuide: true,
        signalHudOverlay: true,
        autoCloseWarning: true,
        paAnnouncements: true,
        forgivingTimers: true,
      };
    case 'authentic':
    default:
      return {
        deadmanBypass: true,
        stopMarkerGuide: true,
        signalHudOverlay: true,
        autoCloseWarning: true,
        paAnnouncements: true,
        forgivingTimers: true,
      };
  }
}

export interface ShiftSessionEvents {
  onPlayChime?: () => void;
  onPlayHorn?: () => void;
  onPlayTripSound?: () => void;
  onAnnounceStation?: (text: string) => void;
}

export interface ShiftInputFrame {
  deadmanHeld: boolean;
  resetHeld: boolean;
  hornHeld: boolean;
}

export interface TurnaroundSwitchSpan {
  startS: number;
  endS: number;
  switchEdgeId: string;
}

interface TurnaroundInit {
  playerPath: TrackPath;
  initialHeadS: number;
  switchSpan: TurnaroundSwitchSpan;
  terminalName: string;
  scheduleOriginSec: number;
}

export class ShiftSimulation {
  readonly network: CorridorNetwork;
  readonly shift: ShiftDef;
  readonly edgeLookup: Map<string, CompiledEdge>;
  readonly playerPath: TrackPath;
  readonly signals: SignalSystem;
  readonly aiTrains: AiTrainRuntime[];
  readonly stationById: Map<string, StationDef>;
  readonly activeTurnaroundSwitchSpan: TurnaroundSwitchSpan | null;

  assists: AssistSettings;
  train: TrainState;
  progress: ShiftProgress;
  pose: TrackPose;
  cars: CarTransform[];
  lastSignalStep: SignalStepResult;
  readonly startStopIndex: number;
  readonly scheduleOriginSec: number;
  timeOfDay: TimeOfDay;
  private lastAnnouncedStopIdx = -1;
  private events: ShiftSessionEvents;

  constructor(
    network: CorridorNetwork,
    shift: ShiftDef,
    assists: AssistSettings,
    events: ShiftSessionEvents = {},
    startStopIndex = 0,
    turnaroundInit?: TurnaroundInit,
    timeOfDay: TimeOfDay = 'day'
  ) {
    this.network = network;
    this.shift = shift;
    this.assists = { ...assists };
    this.events = events;
    this.timeOfDay = timeOfDay;

    this.edgeLookup = buildEdgeLookup(network);
    this.playerPath = turnaroundInit?.playerPath ?? buildTrackPath(shift.edgeIds, this.edgeLookup);
    this.activeTurnaroundSwitchSpan = turnaroundInit?.switchSpan ?? null;
    this.signals = createSignalSystem(network, this.playerPath);

    this.stationById = new Map<string, StationDef>();
    for (const st of network.stations) {
      this.stationById.set(st.id, st);
    }

    const clampedIdx =
      shift.scheduledStops.length > 0
        ? Math.max(0, Math.min(shift.scheduledStops.length - 1, startStopIndex))
        : -1;
    const firstStop = clampedIdx >= 0 ? shift.scheduledStops[clampedIdx] : undefined;
    const carLen = shift.carLengthM ?? R160_SPEC.carLengthM;
    this.startStopIndex = Math.max(0, clampedIdx);
    this.scheduleOriginSec =
      turnaroundInit?.scheduleOriginSec ?? (firstStop?.scheduledArrivalSec ?? 0);

    const startS =
      turnaroundInit?.initialHeadS ??
      (firstStop ? firstStop.pathS : shift.carCount * carLen + 20);
    this.train = createInitialTrainState(startS);
    this.pose = samplePath(this.playerPath, this.train.s);
    this.cars = sampleConsistCars(
      this.playerPath,
      this.train.s,
      shift.carCount,
      carLen
    );

    const initialPlayerSpans = buildTrainOccupiedSpans(
      'PLAYER',
      this.playerPath,
      this.train.s,
      shift.carCount * carLen
    );
    if (turnaroundInit) {
      // Reserve the crossover switch and departure throat (~620m past the switch) so no AI train spawns inside the terminal throat
      const reserveSpans = buildTrainOccupiedSpans(
        'PLAYER',
        this.playerPath,
        Math.min(this.playerPath.totalLength, turnaroundInit.switchSpan.endS + 620),
        Math.min(this.playerPath.totalLength, turnaroundInit.switchSpan.endS + 620)
      );
      initialPlayerSpans.push(...reserveSpans);
    }
    this.aiTrains = createAiTrains(network, this.edgeLookup, initialPlayerSpans, this.timeOfDay);

    this.progress = {
      elapsedSec: 0,
      currentStopIndex: clampedIdx,
      phase: turnaroundInit ? 'DRIVING' : firstStop ? 'AT_STATION_ALIGNED' : 'DRIVING',
      boardingProgress: 0,
      boardingRequiredSec: 12,
      boardingElapsedSec: 0,
      boardingCount: 0,
      alightingCount: 0,
      zebraCheckedThisStop: false,
      doorsOpenedThisStop: false,
      wrongDoorWarningSec: 0,
      score: 100,
      signalViolations: 0,
      speedingSeconds: 0,
      harshBrakeEvents: 0,
      passengersMoved: 0,
      stopHistory: [],
      statusBanner: turnaroundInit
        ? `Changed ends at ${turnaroundInit.terminalName} — Depart at 15 MPH through crossover switch to ${shift.headsign}`
        : firstStop
          ? `${this.startStopIndex === 0 ? 'Origin terminal' : 'Starting station'}: ${firstStop.stationName} — Open ${firstStop.platformSide.toUpperCase()} doors to board`
          : `Proceed along ${shift.routeId} route`,
      bannerTone: 'info',
    };

    const initLimit = getActiveSpeedLimitMph(
      network,
      this.pose.edgeId,
      this.pose.localS,
      this.pose.maxSpeedMph
    );
    this.train.speedLimitMps = initLimit / 2.23693629;

    this.lastSignalStep = stepSignalSystem(
      this.signals,
      network,
      this.train.s,
      this.train.s,
      this.collectAllOccupiers(),
      0,
      this.assists
    );
  }

  /**
   * Creates a live return-trip simulation starting from the opposite cab at the terminal platform
   * and routing forward through the physical terminal crossover switch (`ILK_TURN_*`).
   */
  static createTurnaround(
    network: CorridorNetwork,
    fromSim: ShiftSimulation,
    turnaround: TerminalTurnaroundDef,
    assists: AssistSettings,
    events: ShiftSessionEvents = {}
  ): ShiftSimulation {
    const toShift = network.shifts.find((s) => s.id === turnaround.toShiftId);
    if (!toShift) {
      throw new Error(`Opposite shift ${turnaround.toShiftId} not found`);
    }

    const edgeLookup = buildEdgeLookup(network);
    const built = buildTurnaroundTrackPath(turnaround, toShift, edgeLookup);
    const carLen = toShift.carLengthM ?? R160_SPEC.carLengthM;
    const trainLen = toShift.carCount * carLen;

    const lastArrivalStop =
      fromSim.shift.scheduledStops[fromSim.shift.scheduledStops.length - 1];
    const fallbackLocalS = lastArrivalStop?.stopS ?? turnaround.stubFromS - 30;
    const rawOldLocalS =
      fromSim.pose.edgeId === turnaround.arrivalEdgeId
        ? fromSim.pose.localS
        : fallbackLocalS;
    const clampedOldLocalS = Math.max(
      turnaround.stubToS + trainLen + 4,
      Math.min(turnaround.stubFromS - 2, rawOldLocalS)
    );
    const initialHeadS = Math.min(
      built.switchStartS - 3,
      Math.max(trainLen + 2, turnaround.stubFromS - clampedOldLocalS + trainLen)
    );

    const returnStops: ScheduledStop[] = [];
    for (const stop of toShift.scheduledStops.slice(1)) {
      const pS = edgeToPathS(built.path, stop.edgeId, stop.stopS);
      if (pS !== null) {
        returnStops.push({ ...stop, pathS: pS });
      }
    }

    const turnaroundShift: ShiftDef = {
      ...toShift,
      edgeIds: built.path.segments.map((seg) => seg.compiled.edge.id),
      totalLength: built.path.totalLength,
      scheduledStops: returnStops,
    };

    const termStation = network.stations.find((st) => st.id === turnaround.terminalStationId);
    return new ShiftSimulation(
      network,
      turnaroundShift,
      assists,
      events,
      0,
      {
        playerPath: built.path,
        initialHeadS,
        switchSpan: {
          startS: built.switchStartS,
          endS: built.switchEndS,
          switchEdgeId: turnaround.switchEdgeId,
        },
        terminalName: termStation?.name ?? lastArrivalStop?.stationName ?? 'Terminal',
        scheduleOriginSec: toShift.scheduledStops[0]?.scheduledArrivalSec ?? 0,
      },
      fromSim.timeOfDay
    );
  }

  getTurnaroundDef(): TerminalTurnaroundDef | undefined {
    return this.network.turnarounds?.find((t) => t.fromShiftId === this.shift.id);
  }

  canChangeEnds(): boolean {
    const td = this.getTurnaroundDef();
    if (!td) return false;
    if (this.train.speedMps > 0.25) return false;
    if (this.train.doorState !== 'CLOSED') return false;
    if (this.progress.phase === 'COMPLETED') return true;
    const lastIdx = this.shift.scheduledStops.length - 1;
    const lastStop = this.shift.scheduledStops[lastIdx];
    return (
      lastIdx >= 0 &&
      lastStop !== undefined &&
      this.progress.currentStopIndex === lastIdx &&
      Math.abs(this.train.s - lastStop.pathS) <= 15
    );
  }

  private getPlayerOccupiedSpans() {
    const carLen = this.shift.carLengthM ?? R160_SPEC.carLengthM;
    return buildTrainOccupiedSpans(
      'PLAYER',
      this.playerPath,
      this.train.s,
      this.shift.carCount * carLen
    );
  }

  private collectAllOccupiers() {
    const ai = getAiOccupiedSpans(this.aiTrains);
    const player = this.getPlayerOccupiedSpans();
    return [...ai, ...player];
  }

  get currentScheduledStop(): ScheduledStop | undefined {
    if (
      this.progress.currentStopIndex < 0 ||
      this.progress.currentStopIndex >= this.shift.scheduledStops.length
    ) {
      return undefined;
    }
    return this.shift.scheduledStops[this.progress.currentStopIndex];
  }

  setNotch(notch: MasterNotch): void {
    if (this.train.tripped && notch > -4) {
      return;
    }
    this.train.notch = notch;
  }

  stepNotch(delta: -1 | 1): void {
    const next = Math.max(-5, Math.min(4, this.train.notch + delta)) as MasterNotch;
    this.setNotch(next);
  }

  performZebraCheck(): boolean {
    return tryPerformZebraCheck(this.progress, this.train, this.currentScheduledStop);
  }

  openDoors(side: DoorSide | 'auto'): { ok: boolean; wrongSide: boolean; message: string } {
    const stop = this.currentScheduledStop;
    const station = stop ? this.stationById.get(stop.stationId) : undefined;
    return tryOpenStationDoors(
      this.progress,
      this.train,
      side,
      stop,
      station,
      this.scheduleOriginSec,
      this.timeOfDay,
      this.progress.currentStopIndex
    );
  }

  closeDoors(): { ok: boolean; earlyClose: boolean; message: string } {
    const res = tryCloseStationDoors(this.progress, this.train, this.currentScheduledStop);
    if (res.ok) {
      this.events.onPlayChime?.();
      if (this.assists.paAnnouncements) {
        this.events.onAnnounceStation?.('Stand clear of the closing doors, please.');
      }
    }
    return res;
  }

  warpToPathS(targetS: number): void {
    const carLen = this.shift.carLengthM ?? R160_SPEC.carLengthM;
    const trainLen = this.shift.carCount * carLen;
    const clamped = Math.max(
      trainLen + 10,
      Math.min(this.playerPath.totalLength - 15, targetS)
    );
    this.train.s = clamped;
    this.train.speedMps = 0;
    this.train.accelMps2 = 0;
    this.train.notch = -2;
    this.train.tripped = false;
    this.train.tripReason = 'NONE';
    this.train.brakePipePsi = 110;
    this.train.doorState = 'CLOSED';
    this.train.openSide = null;
    this.train.doorProgress = 0;

    // Clear any same-track AI train within [-260m .. +380m] of the warped player berth so the station ahead isn't blocked
    const pSpans = this.getPlayerOccupiedSpans();
    for (const ai of this.aiTrains) {
      const aiLen = ai.def.carCount * (['4', '5', '6', '7', '7X'].includes(ai.def.routeId) ? 15.65 : 18.35);
      for (const pSpan of pSpans) {
        const seg = ai.path.edgeMap.get(pSpan.edgeId);
        if (!seg) continue;
        const offset = seg.localSOffset ?? 0;
        const pTailOnAi = seg.startS + (pSpan.startS - offset);
        const pHeadOnAi = seg.startS + (pSpan.endS - offset);
        if (ai.s > pTailOnAi - 260 && ai.s - aiLen < pHeadOnAi + 380) {
          const minAiS = aiLen + 20;
          const maxAiS = Math.max(minAiS, ai.path.totalLength - 40);
          ai.s = pHeadOnAi + aiLen + 450 <= maxAiS ? pHeadOnAi + aiLen + 450 : Math.max(minAiS, pTailOnAi - 320);
          ai.dwellSec = 0;
          ai.nextStopIdx = ai.stops.findIndex((st) => st.pathS > ai.s + 15);
          if (ai.nextStopIdx < 0) ai.nextStopIdx = 0;
        }
      }
    }

    // Advance currentStopIndex to the nearest stop >= clamped - 12
    const idx = this.shift.scheduledStops.findIndex((st) => st.pathS >= clamped - 12);
    this.progress.currentStopIndex =
      idx >= 0 ? idx : Math.max(0, this.shift.scheduledStops.length - 1);
    this.progress.zebraCheckedThisStop = false;
    this.progress.doorsOpenedThisStop = false;
    this.progress.boardingProgress = 0;
    this.progress.boardingElapsedSec = 0;

    this.pose = samplePath(this.playerPath, this.train.s);
    const nextStop = this.currentScheduledStop;
    const atStop = nextStop && Math.abs(nextStop.pathS - this.train.s) < 10;
    this.progress.phase = atStop ? 'AT_STATION_ALIGNED' : 'DRIVING';
    this.progress.statusBanner = atStop
      ? `Aligned at ${nextStop.stationName} — Open ${nextStop.platformSide.toUpperCase()} doors`
      : this.pose.structure === 'bridge_manhattan' || this.pose.structure === 'bridge_approach'
        ? 'Crossing Manhattan Bridge — Maintain 25 MPH'
        : nextStop
          ? `Proceed to ${nextStop.stationName} (${Math.round(nextStop.pathS - this.train.s)}m)`
          : 'Proceed to Terminal';
    this.cars = sampleConsistCars(
      this.playerPath,
      this.train.s,
      this.shift.carCount,
      this.shift.carLengthM ?? R160_SPEC.carLengthM
    );
  }

  step(dt: number, input: ShiftInputFrame): void {
    if (this.progress.phase === 'COMPLETED') {
      stepAiTrains(this.aiTrains, this.signals, dt, this.getPlayerOccupiedSpans());
      return;
    }

    this.progress.elapsedSec += dt;
    if (this.progress.wrongDoorWarningSec > 0) {
      this.progress.wrongDoorWarningSec = Math.max(0, this.progress.wrongDoorWarningSec - dt);
    }

    this.train.hornActive = input.hornHeld;

    const prevS = this.train.s;
    const prePose = samplePath(this.playerPath, prevS);
    const activeLimitMph = getActiveSpeedLimitMph(
      this.network,
      prePose.edgeId,
      prePose.localS,
      prePose.maxSpeedMph
    );

    stepTrainPhysics(this.train, {
      dt,
      grade: prePose.grade,
      portalExposure: prePose.portalExposure,
      speedLimitMph: activeLimitMph,
      deadmanInputHeld: input.deadmanHeld,
      resetInputHeld: input.resetHeld,
      assists: this.assists,
    });
    stepDoors(this.train, dt);

    // Clamp at end of shift track
    if (this.train.s >= this.playerPath.totalLength - 4) {
      this.train.s = this.playerPath.totalLength - 4;
      this.train.speedMps = 0;
    }

    this.pose = samplePath(this.playerPath, this.train.s);
    this.cars = sampleConsistCars(
      this.playerPath,
      this.train.s,
      this.shift.carCount,
      this.shift.carLengthM ?? R160_SPEC.carLengthM
    );

    // Update AI & signals
    const playerSpans = this.getPlayerOccupiedSpans();
    const occupiers = [...getAiOccupiedSpans(this.aiTrains), ...playerSpans];
    this.lastSignalStep = stepSignalSystem(
      this.signals,
      this.network,
      prevS,
      this.train.s,
      occupiers,
      dt,
      this.assists
    );
    stepAiTrains(this.aiTrains, this.signals, dt, playerSpans);

    if (this.lastSignalStep.overranSignal && !this.train.tripped) {
      triggerEmergencyTrip(this.train, 'SIGNAL_OVERRUN');
      this.progress.signalViolations += 1;
      this.progress.score = Math.max(0, this.progress.score - 150);
      this.progress.statusBanner = `TRIPPED AT RED SIGNAL ${this.lastSignalStep.overranSignal.label}! Stop, move to B4/EMER & hold R to reset`;
      this.progress.bannerTone = 'alert';
      this.events.onPlayTripSound?.();
    }

    // Track speeding & harsh braking penalties
    const speedMph = mpsToMph(this.train.speedMps);
    if (speedMph > activeLimitMph + 3.0) {
      this.progress.speedingSeconds += dt;
      if (speedMph > activeLimitMph + 12.0 && !this.train.tripped && !this.assists.forgivingTimers) {
        triggerEmergencyTrip(this.train, 'OVERSPEED');
        this.events.onPlayTripSound?.();
      }
    }
    if (Math.abs(this.train.jerkMps3) > 3.2 && this.train.speedMps > 2.5) {
      this.progress.harshBrakeEvents += 1;
    }

    // Update station boarding / approach state machine
    this.updateStationStateMachine(dt);
  }

  private updateStationStateMachine(dt: number): void {
    const stop = this.currentScheduledStop;
    if (!stop) {
      this.progress.phase = 'COMPLETED';
      return;
    }

    const distToStop = stop.pathS - this.train.s;

    // Station approach PA announcement (with transfer connections!)
    if (
      this.assists.paAnnouncements &&
      distToStop < 160 &&
      distToStop > 15 &&
      this.lastAnnouncedStopIdx !== this.progress.currentStopIndex
    ) {
      this.lastAnnouncedStopIdx = this.progress.currentStopIndex;
      const stDef = this.stationById.get(stop.stationId);
      const transfers = (stDef?.routes ?? []).filter(
        (r) =>
          r !== this.shift.routeId &&
          !r.startsWith('<') &&
          r !== '6X' &&
          r !== '7X' &&
          r !== 'FX'
      );
      let transferSpeech = '';
      if (transfers.length === 1) {
        transferSpeech = ` Change trains for the ${transfers[0]}.`;
      } else if (transfers.length > 1) {
        const head = transfers.slice(0, -1).join(', ');
        const tail = transfers[transfers.length - 1];
        transferSpeech = ` Change trains for the ${head}, and ${tail}.`;
      }
      this.events.onAnnounceStation?.(
        `This is ${formatStationNameForSpeech(stop.stationName)}.${transferSpeech}`
      );
    }

    // Missed station detection (overshot > 14 m past marker without opening doors)
    if (
      !this.progress.doorsOpenedThisStop &&
      this.train.s > stop.pathS + 14 &&
      this.progress.currentStopIndex < this.shift.scheduledStops.length - 1
    ) {
      this.progress.score = Math.max(0, this.progress.score - 120);
      this.progress.stopHistory.push({
        stationId: stop.stationId,
        stationName: stop.stationName,
        stopErrorM: this.train.s - stop.pathS,
        stopPoints: 0,
        zebraBonus: 0,
        scheduleDeltaSec: Math.round(
          this.progress.elapsedSec - (stop.scheduledArrivalSec - this.scheduleOriginSec)
        ),
        wrongDoorCount: 0,
        passengersServed: 0,
      });
      this.progress.statusBanner = `MISSED STATION: ${stop.stationName} (-120 pts)`;
      this.progress.bannerTone = 'alert';
      this.advanceToNextStop();
      return;
    }

    // Boarding progression
    if (this.progress.doorsOpenedThisStop) {
      if (this.train.doorState === 'OPEN' || this.train.doorState === 'OPENING') {
        this.progress.boardingElapsedSec += dt;
        this.progress.boardingProgress = Math.min(
          1,
          this.progress.boardingElapsedSec / Math.max(1, this.progress.boardingRequiredSec)
        );
        if (this.progress.boardingProgress >= 1) {
          this.progress.statusBanner = `Boarding complete (${this.progress.alightingCount} off / ${this.progress.boardingCount} on) at ${stop.stationName} — Close doors (C)`;
          this.progress.bannerTone = 'good';
        } else if (this.progress.boardingElapsedSec > 1.8) {
          const remSec = Math.max(
            1,
            Math.ceil(this.progress.boardingRequiredSec - this.progress.boardingElapsedSec)
          );
          this.progress.statusBanner = `Boarding at ${stop.stationName} • ${this.progress.alightingCount} off / ${this.progress.boardingCount} on • ${remSec}s left`;
          this.progress.bannerTone = 'info';
        }
      } else if (this.train.doorState === 'CLOSED') {
        // Doors closed after servicing stop!
        if (this.progress.currentStopIndex >= this.shift.scheduledStops.length - 1) {
          this.progress.phase = 'COMPLETED';
          this.progress.statusBanner = `SHIFT COMPLETE — Arrived at ${stop.stationName}!`;
          this.progress.bannerTone = 'good';
        } else {
          this.progress.phase = 'READY_TO_DEPART';
          this.advanceToNextStop();
        }
      }
      return;
    }

    // Approaching / Stopped at station
    const evalRes = evaluateStopAlignment(this.train.s, stop);
    if (this.train.speedMps < 0.2 && evalRes.aligned) {
      this.progress.phase = 'AT_STATION_ALIGNED';
      if (this.progress.wrongDoorWarningSec <= 0) {
        const zebraHint = this.progress.zebraCheckedThisStop
          ? ''
          : 'Press Z (Zebra Check) + ';
        this.progress.statusBanner = `Aligned at ${stop.stationName} (${evalRes.errorM >= 0 ? '+' : ''}${evalRes.errorM.toFixed(1)}m) — ${zebraHint}Open ${stop.platformSide.toUpperCase()} doors`;
        this.progress.bannerTone = 'good';
      }
    } else {
      this.progress.phase = 'DRIVING';
      if (this.train.tripped) {
        this.progress.statusBanner = `EMERGENCY TRIP (${this.train.tripReason}) — Stop, set B4/EMER & hold R to reset`;
        this.progress.bannerTone = 'alert';
      } else if (this.train.deadmanWarning) {
        this.progress.statusBanner = 'DEADMAN WARNING — Hold Space or Mouse on Controller!';
        this.progress.bannerTone = 'alert';
      } else if (distToStop > 0 && distToStop < 160) {
        const stDef = this.stationById.get(stop.stationId);
        const transfers = (stDef?.routes ?? []).filter(
          (r) =>
            r !== this.shift.routeId &&
            !r.startsWith('<') &&
            r !== '6X' &&
            r !== '7X' &&
            r !== 'FX'
        );
        const xferTag = transfers.length > 0 ? ` • Change trains for: ${transfers.join(' ')}` : '';
        this.progress.statusBanner = `Approaching ${stop.stationName} (${Math.round(distToStop)}m) — ${stop.platformSide.toUpperCase()} doors${xferTag}`;
        this.progress.bannerTone = 'info';
      } else if (
        this.activeTurnaroundSwitchSpan &&
        this.train.s >= this.activeTurnaroundSwitchSpan.startS - 10 &&
        this.train.s <= this.activeTurnaroundSwitchSpan.endS + 4
      ) {
        this.progress.statusBanner = `Crossing terminal switch to ${this.shift.directionLabel} track (15 MPH max)`;
        this.progress.bannerTone = 'info';
      } else if (
        this.activeTurnaroundSwitchSpan &&
        this.train.s > this.activeTurnaroundSwitchSpan.endS + 4 &&
        this.progress.statusBanner.startsWith('Crossing terminal switch')
      ) {
        this.progress.statusBanner = `Proceed to ${stop.stationName} (${Math.round(distToStop)}m)`;
        this.progress.bannerTone = 'info';
      } else if (mpsToMph(this.train.speedMps) > this.train.speedLimitMps * 2.23693629 + 2) {
        this.progress.statusBanner = `OVER SPEED LIMIT (${Math.round(mpsToMph(this.train.speedLimitMps))} MPH)`;
        this.progress.bannerTone = 'warn';
      } else if (this.progress.wrongDoorWarningSec <= 0) {
        this.progress.statusBanner =
          this.pose.structure === 'bridge_manhattan' || this.pose.structure === 'bridge_approach'
            ? 'Crossing Manhattan Bridge — Maintain 25 MPH'
            : `Proceed to ${stop.stationName} (${Math.round(Math.max(0, distToStop))}m)`;
        this.progress.bannerTone = 'info';
      }
    }
  }

  private advanceToNextStop(): void {
    this.progress.currentStopIndex += 1;
    this.progress.zebraCheckedThisStop = false;
    this.progress.doorsOpenedThisStop = false;
    this.progress.boardingProgress = 0;
    this.progress.boardingElapsedSec = 0;
    this.progress.phase = 'DRIVING';
    const next = this.currentScheduledStop;
    if (next) {
      this.progress.statusBanner = `Proceed to ${next.stationName} (${Math.round(next.pathS - this.train.s)}m)`;
      this.progress.bannerTone = 'info';
      if (this.assists.paAnnouncements) {
        this.events.onAnnounceStation?.(
          `The next stop is ${formatStationNameForSpeech(next.stationName)}.`
        );
      }
    }
  }

  buildReport(): ShiftReport {
    const stops = this.progress.stopHistory;
    const avgStopErrorM =
      stops.length > 0
        ? stops.reduce((acc, s) => acc + Math.abs(s.stopErrorM), 0) / stops.length
        : 0;
    const speedPenalty = Math.round(this.progress.speedingSeconds * 2);
    const finalScore = Math.max(0, Math.round(this.progress.score - speedPenalty));

    let grade: ShiftReport['grade'] = 'D';
    if (finalScore >= 750 && this.progress.signalViolations === 0) grade = 'S';
    else if (finalScore >= 600 && this.progress.signalViolations === 0) grade = 'A';
    else if (finalScore >= 450) grade = 'B';
    else if (finalScore >= 280) grade = 'C';

    const lastStop = stops[stops.length - 1];
    return {
      shift: this.shift,
      totalScore: finalScore,
      grade,
      totalElapsedSec: Math.round(this.progress.elapsedSec),
      finalScheduleDeltaSec: lastStop ? lastStop.scheduleDeltaSec : 0,
      signalViolations: this.progress.signalViolations,
      speedingSeconds: Math.round(this.progress.speedingSeconds),
      harshBrakeEvents: this.progress.harshBrakeEvents,
      passengersMoved: this.progress.passengersMoved,
      avgStopErrorM: Number(avgStopErrorM.toFixed(2)),
      stops,
    };
  }
}
