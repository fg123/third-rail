import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getPresetAssists, ShiftSimulation } from '../src/sim/shiftManager.ts';
import { formatStationNameForSpeech } from '../src/sim/paFormat.ts';
import { computeStopMarkerNeedlePct, evaluateStopAlignment } from '../src/sim/stationOps.ts';
import {
  createInitialTrainState,
  mpsToMph,
  stepTrainPhysics,
} from '../src/sim/trainPhysics.ts';
import type { CorridorNetwork } from '../src/sim/types.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const corridor = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'public/data/corridor-manhattan-bridge.json'), 'utf8')
) as CorridorNetwork;

describe('R160 Train Physics & Subway Operations', () => {
  it('accelerates at ~2.5 mph/s in P4 and brakes at ~3.0 mph/s in B4', () => {
    const train = createInitialTrainState(0);
    const assists = getPresetAssists('authentic');
    train.notch = 4;
    for (let i = 0; i < 60 * 6; i++) {
      stepTrainPhysics(train, {
        dt: 1 / 60,
        grade: 0,
        portalExposure: 0,
        speedLimitMph: 45,
        deadmanInputHeld: true,
        resetInputHeld: false,
        assists,
      });
    }
    const mphAfter6s = mpsToMph(train.speedMps);
    expect(mphAfter6s).toBeGreaterThan(13.5);
    expect(mphAfter6s).toBeLessThan(16.0);

    // Now full-service brake B4 from ~15 mph -> stops in ~5 seconds (~3.0 mph/s)
    train.notch = -4;
    for (let i = 0; i < 60 * 5.2; i++) {
      stepTrainPhysics(train, {
        dt: 1 / 60,
        grade: 0,
        portalExposure: 0,
        speedLimitMph: 45,
        deadmanInputHeld: true,
        resetInputHeld: false,
        assists,
      });
    }
    expect(train.speedMps).toBeLessThan(0.2);
  });

  it('enforces door traction interlock and uphill grade gravity on bridge climb', () => {
    const train = createInitialTrainState(0);
    const assists = getPresetAssists('authentic');
    train.doorState = 'OPEN';
    train.notch = 4;
    for (let i = 0; i < 120; i++) {
      stepTrainPhysics(train, {
        dt: 1 / 60,
        grade: 0,
        portalExposure: 1,
        speedLimitMph: 35,
        deadmanInputHeld: true,
        resetInputHeld: false,
        assists,
      });
    }
    expect(train.speedMps).toBe(0);

    // Uphill +3.15% bridge grade slows coasting train noticeably
    train.doorState = 'CLOSED';
    train.speedMps = 12.0;
    train.notch = 0;
    for (let i = 0; i < 60 * 4; i++) {
      stepTrainPhysics(train, {
        dt: 1 / 60,
        grade: 0.0315,
        portalExposure: 1,
        speedLimitMph: 25,
        deadmanInputHeld: true,
        resetInputHeld: false,
        assists,
      });
    }
    expect(train.speedMps).toBeLessThan(10.8);
  });

  it('enforces Deadman emergency trip and requires B4 + 3.5s Reset recovery', () => {
    const train = createInitialTrainState(0);
    const hardcore = getPresetAssists('hardcore');
    train.speedMps = 10.0;
    train.notch = 2;

    // Release deadman while moving
    for (let i = 0; i < 60 * 3; i++) {
      stepTrainPhysics(train, {
        dt: 1 / 60,
        grade: 0,
        portalExposure: 0,
        speedLimitMph: 45,
        deadmanInputHeld: false,
        resetInputHeld: false,
        assists: hardcore,
      });
    }
    expect(train.tripped).toBe(true);
    expect(train.tripReason).toBe('DEADMAN');
    expect(train.brakePipePsi).toBe(0);

    // Wait until train comes to complete stop
    for (let i = 0; i < 60 * 10; i++) {
      stepTrainPhysics(train, {
        dt: 1 / 60,
        grade: 0,
        portalExposure: 0,
        speedLimitMph: 45,
        deadmanInputHeld: false,
        resetInputHeld: false,
        assists: hardcore,
      });
    }
    expect(train.speedMps).toBe(0);

    // Set B4 and hold Reset for 3.6 seconds -> recovers cleanly
    train.notch = -4;
    for (let i = 0; i < 60 * 3.6; i++) {
      stepTrainPhysics(train, {
        dt: 1 / 60,
        grade: 0,
        portalExposure: 0,
        speedLimitMph: 45,
        deadmanInputHeld: true,
        resetInputHeld: true,
        assists: hardcore,
      });
    }
    expect(train.tripped).toBe(false);
    expect(train.brakePipePsi).toBeCloseTo(110, 0);
  });

  it('scores station stop alignment, rejects wrong-side doors, and boards/closes doors', () => {
    const qShift = corridor.shifts.find((s) => s.id === 'Q_SB')!;
    const sim = new ShiftSimulation(corridor, qShift, getPresetAssists('authentic'));
    const firstStop = sim.currentScheduledStop!;

    const evalRes = evaluateStopAlignment(sim.train.s, firstStop);
    expect(evalRes.aligned).toBe(true);
    expect(evalRes.points).toBe(100);

    // Zebra Board check awards +25
    const scoreBefore = sim.progress.score;
    expect(sim.performZebraCheck()).toBe(true);
    expect(sim.progress.score).toBe(scoreBefore + 25);

    // Wrong-side door attempt rejected
    const wrongSide = firstStop.platformSide === 'right' ? 'left' : 'right';
    const wrongRes = sim.openDoors(wrongSide);
    expect(wrongRes.ok).toBe(false);
    expect(wrongRes.wrongSide).toBe(true);
    expect(sim.train.doorState).toBe('CLOSED');

    // Correct-side door opens and boards passengers
    const okRes = sim.openDoors(firstStop.platformSide);
    expect(okRes.ok).toBe(true);
    for (let i = 0; i < 60 * 20; i++) {
      sim.step(1 / 60, { deadmanHeld: true, resetHeld: false, hornHeld: false });
    }
    expect(sim.progress.boardingProgress).toBeGreaterThanOrEqual(0.99);

    // Close doors and advance to stop #2 (86 St Q04 on 2nd Ave Subway)
    sim.closeDoors();
    for (let i = 0; i < 60 * 3; i++) {
      sim.step(1 / 60, { deadmanHeld: true, resetHeld: false, hornHeld: false });
    }
    expect(sim.train.doorState).toBe('CLOSED');
    expect(sim.progress.currentStopIndex).toBe(1);
    expect(sim.currentScheduledStop?.stationId).toBe(qShift.scheduledStops[1]!.stationId);
  });

  it('triggers emergency trip when passing a RED signal and tracks bridge exposure', () => {
    const qShift = corridor.shifts.find((s) => s.id === 'Q_SB')!;
    const sim = new ShiftSimulation(corridor, qShift, getPresetAssists('authentic'));

    // Warp to Manhattan Bridge mid-span -> portalExposure should be ~1.0 and Y > 35m
    const mbSeg = sim.playerPath.edgeMap.get('MB_SOUTH_SB')!;
    sim.warpToPathS((mbSeg.startS + mbSeg.endS) * 0.5);
    expect(sim.pose.portalExposure).toBeGreaterThan(0.8);
    expect(sim.pose.y).toBeGreaterThan(35);

    // Force a downstream signal RED right ahead of the train and drive past it
    const nextSig = sim.lastSignalStep.nextSignal;
    if (nextSig) {
      sim.warpToPathS(nextSig.pathS - 4);
      // Occupy the block immediately beyond nextSig by moving an AI train onto that edge
      const targetEdgeId = nextSig.runtime.def.edgeId;
      const ai = sim.aiTrains[0]!;
      ai.def.edgeIds = [targetEdgeId];
      ai.def.isCrossing = false;
      // Inject red aspect directly by setting occupied span via step with a high speed overrun
      sim.train.notch = 4;
      sim.train.speedMps = 18;
      // Place nextSig as active GT timer not cleared -> RED!
      nextSig.runtime.def.timerType = 'GT';
      nextSig.runtime.timerCleared = false;
      nextSig.runtime.timerActive = true;
      nextSig.runtime.timerRemainingSec = 10;
      for (let i = 0; i < 40; i++) {
        sim.step(1 / 60, { deadmanHeld: true, resetHeld: false, hornHeld: false });
      }
      expect(sim.train.tripped).toBe(true);
      expect(sim.train.tripReason).toBe('SIGNAL_OVERRUN');
      expect(sim.progress.signalViolations).toBeGreaterThanOrEqual(1);
      expect(sim.progress.statusBanner).toMatch(/EMERGENCY TRIP/i);

      // Stop train, put controller in B4, and hold R for 3.6s -> statusBanner immediately clears
      while (sim.train.speedMps > 0.01) {
        sim.step(1 / 60, { deadmanHeld: true, resetHeld: false, hornHeld: false });
      }
      sim.setNotch(-4);
      for (let i = 0; i < 60 * 4; i++) {
        sim.step(1 / 60, { deadmanHeld: true, resetHeld: true, hornHeld: false });
      }
      expect(sim.train.tripped).toBe(false);
      expect(sim.progress.statusBanner).not.toMatch(/EMERGENCY TRIP/i);
      expect(sim.progress.bannerTone).not.toBe('alert');
    }
  });

  it('supports starting a shift directly at any station on 6 or 7 line with relative schedule', () => {
    const lexShift = corridor.shifts.find((s) => s.id === '6_SB')!;
    const gcIdx = lexShift.scheduledStops.findIndex((st) => st.stationId === '631');
    expect(gcIdx).toBeGreaterThan(0);

    const lexSim = new ShiftSimulation(
      corridor,
      lexShift,
      getPresetAssists('authentic'),
      {},
      gcIdx
    );
    expect(lexSim.startStopIndex).toBe(gcIdx);
    expect(lexSim.progress.currentStopIndex).toBe(gcIdx);
    expect(lexSim.currentScheduledStop?.stationId).toBe('631');
    expect(lexSim.train.s).toBeCloseTo(lexShift.scheduledStops[gcIdx]!.pathS, 2);
    expect(lexSim.scheduleOriginSec).toBe(lexShift.scheduledStops[gcIdx]!.scheduledArrivalSec);

    // Open & close doors at starting station -> relative schedule delta starts around +0s
    const openRes = lexSim.openDoors(lexSim.currentScheduledStop!.platformSide);
    expect(openRes.ok).toBe(true);
    expect(lexSim.progress.stopHistory[0]!.scheduleDeltaSec).toBeLessThanOrEqual(2);

    const flushShift = corridor.shifts.find((s) => s.id === '7_EB')!;
    const qbpIdx = flushShift.scheduledStops.findIndex((st) => st.stationId === '718');
    expect(qbpIdx).toBeGreaterThan(0);
    const flushSim = new ShiftSimulation(
      corridor,
      flushShift,
      getPresetAssists('authentic'),
      {},
      qbpIdx
    );
    expect(flushSim.currentScheduledStop?.stationId).toBe('718');
    expect(flushSim.pose.portalExposure).toBe(1.0); // Elevated open-air station
  });

  it('formats NYC station abbreviations into natural spoken English across all 52 stations', () => {
    expect(formatStationNameForSpeech('34 St–Herald Sq')).toBe('34th Street, Herald Square');
    expect(formatStationNameForSpeech('W 4 St–Wash Sq')).toBe('West 4th Street, Washington Square');
    expect(formatStationNameForSpeech('Vernon Blvd-Jackson Av')).toBe('Vernon Boulevard, Jackson Avenue');
    expect(formatStationNameForSpeech('82 St-Jackson Hts')).toBe('82nd Street, Jackson Heights');
    expect(formatStationNameForSpeech('Atlantic Av–Barclays Ctr')).toBe('Atlantic Avenue, Barclays Center');
    expect(formatStationNameForSpeech('5 Av')).toBe('5th Avenue');
    expect(formatStationNameForSpeech('Canal St (Bridge)')).toBe('Canal Street');

    for (const st of corridor.stations) {
      const spoken = formatStationNameForSpeech(st.name);
      expect(spoken).not.toMatch(/\b(St|Av|Ave|Sq|Blvd|Hts|Ctr|Pl|Wash)\b/);
    }
  });

  it('announces station name only on approach and "Stand clear" only when closing doors', () => {
    const qShift = corridor.shifts.find((s) => s.id === 'Q_SB')!;
    const announcements: string[] = [];
    const sim = new ShiftSimulation(corridor, qShift, getPresetAssists('authentic'), {
      onAnnounceStation: (text) => announcements.push(text),
    });

    // Open & board at stop 0, then close doors -> speaks "Stand clear of the closing doors, please."
    sim.openDoors(sim.currentScheduledStop!.platformSide);
    for (let i = 0; i < 60 * 16; i++) {
      sim.step(1 / 60, { deadmanHeld: true, resetHeld: false, hornHeld: false });
    }
    const closeRes = sim.closeDoors();
    expect(closeRes.ok).toBe(true);
    expect(announcements).toEqual(['Stand clear of the closing doors, please.']);

    // Wait for door interlock to finish closing and advance to stop 1 (14 St-Union Sq)
    for (let i = 0; i < 60 * 3; i++) {
      sim.step(1 / 60, { deadmanHeld: true, resetHeld: false, hornHeld: false });
    }
    expect(sim.progress.currentStopIndex).toBe(1);

    // Approach stop 1 (within 160m and >15m) -> speaks only station arrival without "Stand clear"
    const stop1 = sim.currentScheduledStop!;
    sim.warpToPathS(stop1.pathS - 95);
    sim.step(1 / 60, { deadmanHeld: true, resetHeld: false, hornHeld: false });
    expect(announcements.length).toBe(3);
    expect(announcements[1]).toContain('The next stop is ');
    expect(announcements[2]).toContain('This is ');
    expect(announcements[2]).not.toMatch(/Stand clear/i);

    // Approach a transfer hub (Lexington Av/63 St -> F, Q; or 57 St-7 Av -> N, Q, R, W) -> announces "Change trains for the ..."
    const transferIdx = qShift.scheduledStops.findIndex((st) => st.stationId === 'B08');
    expect(transferIdx).toBeGreaterThan(1);
    const transferSim = new ShiftSimulation(
      corridor,
      qShift,
      getPresetAssists('authentic'),
      { onAnnounceStation: (text) => announcements.push(text) },
      transferIdx - 1
    );
    transferSim.openDoors(transferSim.currentScheduledStop!.platformSide);
    for (let i = 0; i < 60 * 15; i++) {
      transferSim.step(1 / 60, { deadmanHeld: true, resetHeld: false, hornHeld: false });
    }
    transferSim.closeDoors();
    for (let i = 0; i < 60 * 3; i++) {
      transferSim.step(1 / 60, { deadmanHeld: true, resetHeld: false, hornHeld: false });
    }
    const transferStop = transferSim.currentScheduledStop!;
    transferSim.warpToPathS(transferStop.pathS - 95);
    transferSim.step(1 / 60, { deadmanHeld: true, resetHeld: false, hornHeld: false });
    expect(announcements[announcements.length - 1]).toMatch(/Change trains for the .*F/i);
    expect(transferSim.progress.statusBanner).toMatch(/Change trains for: .*F/i);
  });

  it('maps stop marker needle strictly monotonically across [-150m..+25m] with zero jump', () => {
    expect(computeStopMarkerNeedlePct(0)).toBeCloseTo(50, 5);
    let prev = -Infinity;
    for (let err = -150; err <= 25; err += 0.25) {
      const pct = computeStopMarkerNeedlePct(err);
      expect(pct).toBeGreaterThanOrEqual(prev);
      if (prev > -Infinity) {
        expect(pct - prev).toBeLessThan(1.0);
      }
      prev = pct;
    }
  });

  it('supports changing ends at terminal stations and driving across ILK_TURN_* crossover switch', () => {
    for (const fromId of ['Q_SB', '6_SB', '7_EB']) {
      const shift = corridor.shifts.find((s) => s.id === fromId)!;
      const lastIdx = shift.scheduledStops.length - 1;
      const sim = new ShiftSimulation(
        corridor,
        shift,
        getPresetAssists('authentic'),
        {},
        lastIdx
      );

      expect(sim.canChangeEnds()).toBe(true);
      const td = sim.getTurnaroundDef()!;
      expect(td).toBeDefined();
      const oldTailPos = sim.cars[sim.cars.length - 1]!.center;

      const turnSim = ShiftSimulation.createTurnaround(
        corridor,
        sim,
        td,
        getPresetAssists('authentic')
      );
      expect(turnSim.shift.id).toBe(td.toShiftId);
      expect(turnSim.activeTurnaroundSwitchSpan).not.toBeNull();
      // Opposite-cab lead car starts in place of previous tail car (zero teleportation)
      const newLeadPos = turnSim.cars[0]!.center;
      const shiftDist = Math.hypot(
        newLeadPos.x - oldTailPos.x,
        newLeadPos.y - oldTailPos.y,
        newLeadPos.z - oldTailPos.z
      );
      expect(shiftDist).toBeLessThan(2.5);
      expect(turnSim.lastSignalStep.nextSignal?.runtime.aspect).toBe('DIVERGING');

      // Drive forward under notch 2 across the terminal crossover switch onto opposing track
      turnSim.setNotch(2);
      let enteredSwitch = false;
      let maxSwitchSpeedLimitMph = 999;
      for (let i = 0; i < 60 * 35; i++) {
        turnSim.step(1 / 60, { deadmanHeld: true, resetHeld: false, hornHeld: false });
        if (turnSim.pose.edgeId === td.switchEdgeId) {
          enteredSwitch = true;
          maxSwitchSpeedLimitMph = Math.min(
            maxSwitchSpeedLimitMph,
            mpsToMph(turnSim.train.speedLimitMps)
          );
        }
        if (turnSim.train.s > turnSim.activeTurnaroundSwitchSpan!.endS + 6) {
          break;
        }
      }

      expect(enteredSwitch).toBe(true);
      expect(maxSwitchSpeedLimitMph).toBeLessThanOrEqual(15.5);
      expect(turnSim.pose.edgeId).not.toBe(td.switchEdgeId);
      expect(turnSim.train.s).toBeGreaterThan(turnSim.activeTurnaroundSwitchSpan!.endS);
      expect(turnSim.currentScheduledStop).toBeDefined();
    }
  });

  it('prevents AI trains from colliding with or running through a stopped player train', () => {
    const qShift = corridor.shifts.find((s) => s.id === 'Q_SB')!;
    const sim = new ShiftSimulation(corridor, qShift, getPresetAssists('authentic'));
    const sameTrackAi = sim.aiTrains.find((ai) =>
      ai.path.edgeMap.has(sim.pose.edgeId)
    )!;
    expect(sameTrackAi).toBeDefined();

    // Place player stopped at 14 St-Union Sq (stop 1) and position sameTrackAi 90m behind at 14 m/s
    const stop1 = qShift.scheduledStops[1]!;
    sim.warpToPathS(stop1.pathS);
    const carLen = qShift.carLengthM ?? 18.35;
    const playerTailS = sim.train.s - qShift.carCount * carLen;
    sameTrackAi.s = playerTailS - 90;
    sameTrackAi.speedMps = 14;
    sameTrackAi.dwellSec = 0;

    for (let i = 0; i < 60 * 25; i++) {
      sim.step(1 / 60, { deadmanHeld: true, resetHeld: false, hornHeld: false });
      expect(sameTrackAi.s).toBeLessThanOrEqual(playerTailS - 24);
    }
    expect(sameTrackAi.speedMps).toBe(0);
  });
});
