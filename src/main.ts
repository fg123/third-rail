import './ui/styles.css';
import { SoundEngine } from './audio/soundEngine.ts';
import type { CabControlAction, CameraMode } from './render/cabInterior.ts';
import { WorldRenderer } from './render/worldRenderer.ts';
import { getPresetAssists, ShiftSimulation } from './sim/shiftManager.ts';
import { samplePath } from './sim/trackMath.ts';
import type {
  CorridorNetwork,
  DoorSide,
  RealismPreset,
  ShiftDef,
  SystemOverview,
  TimeOfDay,
} from './sim/types.ts';
import { HudController } from './ui/hud.ts';
import { SystemMapModal } from './ui/systemMap.ts';

declare global {
  interface Window {
    __SUBWAY_DEBUG__?: {
      startShift: (shiftId?: string, tod?: TimeOfDay, startStopIndex?: number) => void;
      warpToS: (s: number) => void;
      warpToBridge: () => void;
      getStopPathS: (stopIdx?: number) => number;
      setCamera: (mode: CameraMode) => void;
      setTimeOfDay: (tod: TimeOfDay) => void;
      openDoors: (side?: DoorSide | 'auto') => void;
      closeDoors: () => void;
      setNotch: (n: number) => void;
      openMap: (open?: boolean) => void;
      changeEnds: () => boolean;
      getState: () => Record<string, unknown>;
    };
  }
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('sim-canvas') as HTMLCanvasElement;
  const uiRoot = document.getElementById('ui-root') as HTMLElement;

  const [corridorRes, overviewRes] = await Promise.all([
    fetch('/data/corridor-manhattan-bridge.json'),
    fetch('/data/nyc-system-overview.json'),
  ]);
  if (!corridorRes.ok || !overviewRes.ok) {
    throw new Error('Failed to load NYC Subway schematic datasets from /data/');
  }

  const network = (await corridorRes.json()) as CorridorNetwork;
  const overview = (await overviewRes.json()) as SystemOverview;

  const sound = new SoundEngine();
  let activeSim: ShiftSimulation | null = null;
  let paused = true;
  let reportShown = false;
  let lastShiftId = 'Q_SB';
  let lastStartStopIndex = 0;
  let lastTod: TimeOfDay = 'day';
  let lastPreset: RealismPreset = 'authentic';

  const keysHeld = new Set<string>();
  let uiHornHeld = false;
  let uiResetHeld = false;
  let controllerHover = false;

  const handleCabAction = (action: CabControlAction) => {
    sound.unlock();
    if (!activeSim) return;
    switch (action) {
      case 'openLeft': {
        const res = activeSim.openDoors('left');
        if (res.wrongSide) sound.playBuzzer();
        break;
      }
      case 'openRight': {
        const res = activeSim.openDoors('right');
        if (res.wrongSide) sound.playBuzzer();
        break;
      }
      case 'closeDoors':
        activeSim.closeDoors();
        break;
      case 'zebra':
        activeSim.performZebraCheck();
        break;
      case 'horn':
        uiHornHeld = true;
        setTimeout(() => {
          uiHornHeld = false;
        }, 420);
        break;
      case 'emergency':
        activeSim.setNotch(-5);
        sound.playTripDump();
        break;
      case 'reset':
        uiResetHeld = true;
        setTimeout(() => {
          uiResetHeld = false;
        }, 3600);
        break;
      case 'headlight':
        activeSim.train.headlightsOn = !activeSim.train.headlightsOn;
        break;
      case 'wiper':
        activeSim.train.wiperOn = !activeSim.train.wiperOn;
        break;
    }
  };

  const renderer = new WorldRenderer(canvas, network, {
    onCabButton: handleCabAction,
    onControllerDragStep: (delta) => {
      sound.unlock();
      activeSim?.stepNotch(delta);
    },
    onControllerHover: (hovering) => {
      controllerHover = hovering;
    },
  });

  const launchShift = (
    shiftDef: ShiftDef,
    tod: TimeOfDay,
    preset: RealismPreset,
    startStopIndex = 0
  ) => {
    sound.unlock();
    lastShiftId = shiftDef.id;
    lastStartStopIndex = startStopIndex;
    lastTod = tod;
    lastPreset = preset;
    reportShown = false;

    activeSim = new ShiftSimulation(
      network,
      shiftDef,
      getPresetAssists(preset),
      {
        onPlayChime: () => sound.playDoorChime(),
        onPlayHorn: () => {},
        onPlayTripSound: () => sound.playTripDump(),
        onAnnounceStation: (txt) => sound.announce(txt),
      },
      startStopIndex,
      undefined,
      tod
    );

    renderer.attachSimulation(activeSim);
    renderer.setTimeOfDay(tod);
    renderer.setCameraMode('cab');
    hud.prepareShift(activeSim, 'cab');
    hud.setPaused(false);
    paused = false;
  };

  const triggerChangeEnds = (): boolean => {
    if (!activeSim) return false;
    const td = activeSim.getTurnaroundDef();
    if (!td || !activeSim.canChangeEnds()) return false;
    sound.unlock();
    lastShiftId = td.toShiftId;
    lastStartStopIndex = 0;
    reportShown = false;

    activeSim = ShiftSimulation.createTurnaround(
      network,
      activeSim,
      td,
      getPresetAssists(lastPreset),
      {
        onPlayChime: () => sound.playDoorChime(),
        onPlayHorn: () => {},
        onPlayTripSound: () => sound.playTripDump(),
        onAnnounceStation: (txt) => sound.announce(txt),
      }
    );

    const camMode = renderer.getCameraMode();
    renderer.attachSimulation(activeSim);
    renderer.setTimeOfDay(lastTod);
    hud.prepareShift(activeSim, camMode);
    hud.setPaused(false);
    paused = false;
    return true;
  };

  const systemMap = new SystemMapModal(
    overview,
    network.shifts,
    () => {
      systemMap.setVisible(false);
    },
    (shiftId, startIdx) => {
      const sh = network.shifts.find((s) => s.id === shiftId);
      if (sh) {
        launchShift(sh, lastTod, lastPreset, startIdx);
      }
    }
  );
  uiRoot.appendChild(systemMap.backdrop);

  const hud = new HudController(uiRoot, network, {
    onStartShift: (shiftId, tod, preset, startStopIndex = 0) => {
      const sh = network.shifts.find((s) => s.id === shiftId) ?? network.shifts[0]!;
      launchShift(sh, tod, preset, startStopIndex);
    },
    onOpenSystemMap: () => {
      sound.unlock();
      systemMap.setVisible(!systemMap.isVisible());
    },
    onStepNotch: (delta) => {
      sound.unlock();
      activeSim?.stepNotch(delta);
    },
    onZebraCheck: () => {
      sound.unlock();
      activeSim?.performZebraCheck();
    },
    onOpenDoors: (side) => {
      sound.unlock();
      if (!activeSim) return;
      const res = activeSim.openDoors(side);
      if (res.wrongSide) sound.playBuzzer();
    },
    onCloseDoors: () => {
      sound.unlock();
      activeSim?.closeDoors();
    },
    onHornDown: () => {
      sound.unlock();
      uiHornHeld = true;
    },
    onHornUp: () => {
      uiHornHeld = false;
    },
    onEmergency: () => {
      sound.unlock();
      if (!activeSim) return;
      activeSim.setNotch(-5);
      sound.playTripDump();
    },
    onResetHold: (held) => {
      sound.unlock();
      uiResetHeld = held;
    },
    onCameraMode: (mode) => {
      renderer.setCameraMode(mode);
      hud.updateCameraActive(mode);
    },
    onChangeEnds: () => {
      triggerChangeEnds();
    },
    onTimeOfDayChange: (tod) => {
      lastTod = tod;
      if (activeSim) activeSim.timeOfDay = tod;
      renderer.setTimeOfDay(tod);
    },
    onAssistsChange: (assists) => {
      if (activeSim) activeSim.assists = assists;
    },
    onToggleMute: () => {
      sound.unlock();
      const next = !sound.isMuted();
      sound.setMuted(next);
      return next;
    },
    onVolumeChange: (vol01) => {
      sound.unlock();
      sound.setVolume(vol01);
    },
    getVolume: () => sound.getVolume(),
    getAudioStatus: () => sound.getAudioStatus(),
    onTogglePause: () => {
      if (!activeSim) return;
      paused = !paused;
      hud.setPaused(paused);
    },
    onRestartShift: () => {
      const sh = network.shifts.find((s) => s.id === lastShiftId) ?? network.shifts[0]!;
      launchShift(sh, lastTod, lastPreset, lastStartStopIndex);
    },
    onReturnToDispatcher: () => {
      paused = true;
    },
  });
  hud.setSystemOverview(overview);

  // Render an immediate atmospheric preview behind the dispatcher modal
  const previewSim = new ShiftSimulation(
    network,
    network.shifts[0]!,
    getPresetAssists('authentic')
  );
  activeSim = previewSim;
  renderer.attachSimulation(previewSim);

  // Keyboard Controls
  window.addEventListener('keydown', (e) => {
    if (document.activeElement?.tagName === 'INPUT') return;
    keysHeld.add(e.code);

    if (e.code === 'KeyM') {
      systemMap.setVisible(!systemMap.isVisible());
      return;
    }
    if (e.code === 'Escape') {
      if (systemMap.isVisible()) {
        systemMap.setVisible(false);
        return;
      }
      if (activeSim && !reportShown) {
        paused = !paused;
        hud.setPaused(paused);
      }
      return;
    }

    if (paused || !activeSim) return;
    sound.unlock();

    switch (e.code) {
      case 'KeyW':
      case 'ArrowUp':
        activeSim.stepNotch(1);
        break;
      case 'KeyS':
      case 'ArrowDown':
        activeSim.stepNotch(-1);
        break;
      case 'KeyZ':
        activeSim.performZebraCheck();
        break;
      case 'BracketLeft': {
        const res = activeSim.openDoors('left');
        if (res.wrongSide) sound.playBuzzer();
        break;
      }
      case 'BracketRight': {
        const res = activeSim.openDoors('right');
        if (res.wrongSide) sound.playBuzzer();
        break;
      }
      case 'KeyO': {
        const res = activeSim.openDoors('auto');
        if (res.wrongSide) sound.playBuzzer();
        break;
      }
      case 'KeyC':
        activeSim.closeDoors();
        break;
      case 'KeyE':
        activeSim.setNotch(-5);
        sound.playTripDump();
        break;
      case 'KeyL':
        activeSim.train.headlightsOn = !activeSim.train.headlightsOn;
        break;
      case 'KeyV':
        activeSim.train.wiperOn = !activeSim.train.wiperOn;
        break;
      case 'Digit1':
        renderer.setCameraMode('cab');
        hud.updateCameraActive('cab');
        break;
      case 'Digit2':
        renderer.setCameraMode('window');
        hud.updateCameraActive('window');
        break;
      case 'Digit3':
        renderer.setCameraMode('windshield');
        hud.updateCameraActive('windshield');
        break;
      case 'Digit4':
        renderer.setCameraMode('chase');
        hud.updateCameraActive('chase');
        break;
      case 'Digit5':
        renderer.setCameraMode('rear_peek');
        hud.updateCameraActive('rear_peek');
        break;
      case 'KeyT':
        triggerChangeEnds();
        break;
    }
  });

  window.addEventListener('keyup', (e) => {
    keysHeld.delete(e.code);
  });

  // Fixed 60 Hz Physics Accumulator + Animation Loop
  let lastTimeMs = performance.now();
  let accumSec = 0;
  let elapsedSec = 0;
  const fixedDt = 1 / 60;

  const tick = (nowMs: number) => {
    requestAnimationFrame(tick);
    const frameDt = Math.min(0.1, (nowMs - lastTimeMs) / 1000);
    lastTimeMs = nowMs;

    if (activeSim && !paused && !systemMap.isVisible()) {
      accumSec += frameDt;
      elapsedSec += frameDt;
      const deadmanHeld = keysHeld.has('Space') || controllerHover;
      const resetHeld = keysHeld.has('KeyR') || uiResetHeld;
      const hornHeld = keysHeld.has('KeyH') || uiHornHeld;

      while (accumSec >= fixedDt) {
        activeSim.step(fixedDt, {
          deadmanHeld,
          resetHeld,
          hornHeld,
        });
        accumSec -= fixedDt;
      }

      let nearestAiDistM = 999;
      let nearestAiSpeedMps = 0;
      for (const ai of activeSim.aiTrains) {
        const ap = samplePath(ai.path, ai.s);
        const d = Math.hypot(
          ap.x - activeSim.pose.x,
          ap.y - activeSim.pose.y,
          ap.z - activeSim.pose.z
        );
        if (d < nearestAiDistM) {
          nearestAiDistM = d;
          nearestAiSpeedMps = ai.speedMps;
        }
      }
      const curStop = activeSim.currentScheduledStop;
      const nearStation = curStop ? Math.abs(curStop.pathS - activeSim.train.s) < 95 : false;

      sound.update(
        activeSim.train,
        activeSim.pose,
        frameDt,
        elapsedSec,
        nearestAiDistM,
        nearestAiSpeedMps,
        nearStation
      );
      hud.update(activeSim);

      if (activeSim.progress.phase === 'COMPLETED' && !reportShown) {
        reportShown = true;
        hud.showReport(activeSim.buildReport(), (returnShift) => {
          launchShift(returnShift, lastTod, lastPreset);
        });
      }
    } else if (activeSim && systemMap.isVisible()) {
      const aiDots = activeSim.aiTrains.map((ai) => {
        const p = samplePath(ai.path, ai.s);
        return {
          pos: { x: p.x, y: p.y, z: p.z },
          color: ai.def.routeColor,
          routeId: ai.def.routeId,
        };
      });
      systemMap.updateLiveTrains(
        { x: activeSim.pose.x, y: activeSim.pose.y, z: activeSim.pose.z },
        aiDots
      );
    }

    renderer.renderFrame(frameDt, elapsedSec);
  };
  requestAnimationFrame(tick);

  // Expose debug API for inspection & automated tests
  window.__SUBWAY_DEBUG__ = {
    startShift: (shiftId = 'Q_SB', tod: TimeOfDay = 'day', startStopIndex = 0) => {
      const sh = network.shifts.find((s) => s.id === shiftId) ?? network.shifts[0]!;
      launchShift(sh, tod, 'authentic', startStopIndex);
    },
    warpToS: (s: number) => {
      if (!activeSim) return;
      activeSim.warpToPathS(s);
      hud.update(activeSim);
    },
    warpToBridge: () => {
      if (!activeSim) return;
      const mbSeg =
        activeSim.playerPath.edgeMap.get('MB_SOUTH_SB') ??
        activeSim.playerPath.edgeMap.get('MB_NORTH_SB') ??
        activeSim.playerPath.edgeMap.get('MB_SOUTH_NB') ??
        activeSim.playerPath.edgeMap.get('MB_NORTH_NB');
      const bridgeMidS = mbSeg ? (mbSeg.startS + mbSeg.endS) * 0.5 : 5450;
      activeSim.warpToPathS(bridgeMidS);
      activeSim.setNotch(0);
      activeSim.train.speedMps = 10.5;
      hud.update(activeSim);
    },
    getStopPathS: (stopIdx = 1) =>
      activeSim?.shift.scheduledStops[stopIdx]?.pathS ?? 1851,
    setCamera: (mode: CameraMode) => {
      renderer.setCameraMode(mode);
      hud.updateCameraActive(mode);
    },
    setTimeOfDay: (tod: TimeOfDay) => {
      lastTod = tod;
      renderer.setTimeOfDay(tod);
    },
    openDoors: (side: DoorSide | 'auto' = 'auto') => {
      activeSim?.openDoors(side);
    },
    closeDoors: () => {
      activeSim?.closeDoors();
    },
    setNotch: (n: number) => {
      activeSim?.setNotch(Math.max(-5, Math.min(4, n)) as -5 | -4 | -3 | -2 | -1 | 0 | 1 | 2 | 3 | 4);
    },
    openMap: (open = true) => {
      systemMap.setVisible(open);
    },
    changeEnds: () => triggerChangeEnds(),
    getState: () => ({
      shiftId: activeSim?.shift.id,
      edgeId: activeSim?.pose.edgeId,
      localS: activeSim?.pose.localS,
      startStopIndex: activeSim?.startStopIndex,
      currentStopName: activeSim?.currentScheduledStop?.stationName,
      s: activeSim?.train.s,
      y: activeSim?.pose.y,
      portalExposure: activeSim?.pose.portalExposure,
      speedMps: activeSim?.train.speedMps,
      doorState: activeSim?.train.doorState,
      doorProgress: activeSim?.train.doorProgress ?? 0,
      phase: activeSim?.progress.phase,
      boardingProgress: activeSim?.progress.boardingProgress ?? 0,
      canChangeEnds: activeSim?.canChangeEnds() ?? false,
      onTurnaroundSwitch: activeSim?.pose.edgeId.startsWith('ILK_TURN_') ?? false,
      score: activeSim?.progress.score,
      drawCalls: renderer.getDrawCallStats(),
      audioStatus: sound.getAudioStatus(),
    }),
  };
}

bootstrap().catch((err) => {
  console.error('NYC Subway Simulator failed to start:', err);
  const el = document.getElementById('ui-root');
  if (el) {
    el.innerHTML = `<div style="padding:32px;color:#fecaca;font-family:sans-serif;"><h2>Simulator Load Error</h2><pre>${String(err)}</pre></div>`;
  }
});
