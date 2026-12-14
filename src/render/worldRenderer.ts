import * as THREE from 'three';
import type { ShiftSimulation } from '../sim/shiftManager.ts';
import { computeStationDemand } from '../sim/stationOps.ts';
import { sampleConsistCars, samplePath } from '../sim/trackMath.ts';
import type { CorridorNetwork, TimeOfDay } from '../sim/types.ts';
import {
  buildCabInterior,
  type BuiltCabInterior,
  type CabControlAction,
  type CameraMode,
} from './cabInterior.ts';
import { getFleetSpecForRoute } from './fleetCatalog.ts';
import { buildManhattanBridgeWorld, type BuiltManhattanBridge } from './manhattanBridge.ts';
import { buildStations, type BuiltStations } from './stations.ts';
import { buildTrackWorld, type BuiltTrackWorld } from './trackGeometry.ts';
import {
  createConsistMesh,
  updateConsistMesh,
  type ConsistMeshHandle,
} from './trainMesh.ts';

export interface RendererCallbacks {
  onCabButton?: (action: CabControlAction) => void;
  onControllerDragStep?: (delta: -1 | 1) => void;
  onControllerHover?: (hovering: boolean) => void;
}

export class WorldRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly network: CorridorNetwork;

  private trackWorld: BuiltTrackWorld;
  private bridgeWorld: BuiltManhattanBridge;
  private stationsWorld: BuiltStations;
  private cab: BuiltCabInterior;
  private playerConsist: ConsistMeshHandle | null = null;
  private aiConsists: ConsistMeshHandle[] = [];

  private hemiLight: THREE.HemisphereLight;
  private sunLight: THREE.DirectionalLight;
  private leapLights: THREE.PointLight[] = [];
  private fog: THREE.FogExp2;

  private timeOfDay: TimeOfDay = 'day';
  private cameraMode: CameraMode = 'cab';
  private lookYaw = 0;
  private lookPitch = -0.11;
  private chaseYaw = 0.38;
  private chasePitch = 0.22;
  private chaseDist = 34;

  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private draggingController = false;
  private dragAccumY = 0;
  private lookingCamera = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  // Dynamic 3-regime suspension & rail-joint bump state
  private lastBumpBuck = -1;
  private bumpImpulseY = 0;
  private bumpImpulseX = 0;
  private bumpRollVel = 0;
  private bodyRollRad = 0;
  private bodySwayX = 0;
  private bodySwayY = 0;

  private callbacks: RendererCallbacks;
  private sim: ShiftSimulation | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    network: CorridorNetwork,
    callbacks: RendererCallbacks = {}
  ) {
    this.network = network;
    this.callbacks = callbacks;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      logarithmicDepthBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.0));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2(0x06080c, 0.008);
    this.scene.fog = this.fog;
    this.scene.background = new THREE.Color(0x06080c);

    this.camera = new THREE.PerspectiveCamera(
      68,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.12,
      3600
    );

    // Lighting (strictly <= 8 dynamic lights: 1 hemi + 1 sun + 2 cab spots + 4 leapfrogging points)
    this.hemiLight = new THREE.HemisphereLight(0xbbe1fa, 0x26292e, 0.72);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff4e0, 1.85);
    this.sunLight.position.set(380, 620, -280);
    this.scene.add(this.sunLight);

    for (let i = 0; i < 4; i++) {
      const pt = new THREE.PointLight(0xf5ebd6, 14, 72, 1.65);
      this.scene.add(pt);
      this.leapLights.push(pt);
    }

    // Build static geometry worlds once
    this.trackWorld = buildTrackWorld(network);
    this.bridgeWorld = buildManhattanBridgeWorld(network);
    this.stationsWorld = buildStations(network);
    this.cab = buildCabInterior();

    this.scene.add(
      this.bridgeWorld.group,
      this.trackWorld.group,
      this.stationsWorld.group,
      this.cab.group
    );

    this.bindInputEvents(canvas);
    window.addEventListener('resize', this.handleResize);
  }

  attachSimulation(sim: ShiftSimulation): void {
    this.sim = sim;

    if (this.playerConsist) {
      this.scene.remove(this.playerConsist.group);
    }
    for (const c of this.aiConsists) {
      this.scene.remove(c.group);
    }
    this.aiConsists = [];

    this.cab.setFleet(getFleetSpecForRoute(sim.shift.routeId, sim.shift.id));

    this.playerConsist = createConsistMesh(
      sim.shift.routeId,
      sim.shift.routeColor,
      sim.shift.routeTextColor,
      sim.shift.headsign,
      sim.shift.carCount,
      true,
      sim.shift.carLengthM,
      sim.shift.carWidthM,
      sim.shift.id
    );
    this.scene.add(this.playerConsist.group);

    for (const ai of sim.aiTrains) {
      const isIrtAi = ['1', '2', '3', '4', '5', '6', '6X', '7', '7X'].includes(ai.def.routeId);
      const mesh = createConsistMesh(
        ai.def.routeId,
        ai.def.routeColor,
        ai.def.routeTextColor,
        'NYC SUBWAY',
        ai.def.carCount,
        false,
        isIrtAi ? 15.65 : undefined,
        isIrtAi ? 2.72 : undefined
      );
      this.aiConsists.push(mesh);
      this.scene.add(mesh.group);
    }
  }

  setTimeOfDay(mode: TimeOfDay): void {
    this.timeOfDay = mode;
    this.bridgeWorld.setTimeOfDay(mode);
    if (mode === 'am_rush') {
      this.sunLight.color.setHex(0xffe6c2);
      this.sunLight.position.set(520, 260, -240);
    } else if (mode === 'day') {
      this.sunLight.color.setHex(0xfff5e4);
      this.sunLight.position.set(380, 620, -280);
    } else if (mode === 'pm_rush') {
      this.sunLight.color.setHex(0xff9a5a);
      this.sunLight.position.set(-550, 140, 260);
    } else {
      this.sunLight.color.setHex(0x6488ea);
      this.sunLight.position.set(220, 420, 180);
    }
  }

  setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
    if (mode === 'window') {
      this.lookYaw = -0.18; // Glance slightly along right platform / Zebra Board
      this.lookPitch = -0.04;
    } else if (mode === 'windshield') {
      this.lookYaw = 0;
      this.lookPitch = -0.03;
    } else if (mode === 'rear_peek') {
      this.lookYaw = 0;
      this.lookPitch = 0;
    } else {
      this.lookYaw = 0;
      this.lookPitch = -0.11;
    }
  }

  getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  getDrawCallStats(): { calls: number; triangles: number } {
    return {
      calls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
    };
  }

  private handleResize = (): void => {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  };

  private bindInputEvents(canvas: HTMLCanvasElement): void {
    const setPointerNDC = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };

    canvas.addEventListener('pointerdown', (e) => {
      setPointerNDC(e);
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;

      if (e.button === 0 && (this.cameraMode === 'cab' || this.cameraMode === 'window')) {
        this.raycaster.setFromCamera(this.pointer, this.camera);
        const hits = this.raycaster.intersectObjects(this.cab.interactables, false);
        if (hits.length > 0) {
          const action = hits[0]!.object.userData.controlId as CabControlAction;
          if (action === 'controller') {
            this.draggingController = true;
            this.dragAccumY = 0;
            canvas.setPointerCapture(e.pointerId);
            return;
          }
          if (action) {
            this.callbacks.onCabButton?.(action);
            return;
          }
        }
      }

      if (e.button === 0 || e.button === 2) {
        this.lookingCamera = true;
        canvas.setPointerCapture(e.pointerId);
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      setPointerNDC(e);
      if (this.draggingController) {
        const dy = e.clientY - this.lastPointerY;
        this.lastPointerY = e.clientY;
        this.dragAccumY += dy;
        if (this.dragAccumY <= -22) {
          this.dragAccumY += 22;
          this.callbacks.onControllerDragStep?.(1); // Push forward = Power
        } else if (this.dragAccumY >= 22) {
          this.dragAccumY -= 22;
          this.callbacks.onControllerDragStep?.(-1); // Pull back = Brake
        }
        return;
      }

      if (this.lookingCamera) {
        const dx = e.clientX - this.lastPointerX;
        const dy = e.clientY - this.lastPointerY;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
        if (this.cameraMode === 'chase') {
          this.chaseYaw += dx * 0.006;
          this.chasePitch = Math.max(0.04, Math.min(1.15, this.chasePitch - dy * 0.005));
        } else {
          this.lookYaw = Math.max(-0.95, Math.min(0.95, this.lookYaw + dx * 0.004));
          this.lookPitch = Math.max(-0.45, Math.min(0.45, this.lookPitch + dy * 0.004));
        }
      } else if (this.cameraMode === 'cab') {
        this.raycaster.setFromCamera(this.pointer, this.camera);
        const hits = this.raycaster.intersectObjects(this.cab.interactables, false);
        canvas.style.cursor = hits.length > 0 ? 'pointer' : 'default';
        this.callbacks.onControllerHover?.(
          hits.some((h) => h.object.userData.controlId === 'controller')
        );
      }
    });

    const endDrag = (e: PointerEvent) => {
      this.draggingController = false;
      this.lookingCamera = false;
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    canvas.addEventListener(
      'wheel',
      (e) => {
        if (this.cameraMode === 'chase') {
          this.chaseDist = Math.max(12, Math.min(95, this.chaseDist + e.deltaY * 0.04));
        }
      },
      { passive: true }
    );
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  renderFrame(dt: number, elapsedSec: number): void {
    const sim = this.sim;
    if (!sim) return;

    const pose = sim.pose;
    const train = sim.train;
    const exp = pose.portalExposure;

    // 1. Update sky/water/roadway cars
    this.bridgeWorld.update(dt, elapsedSec);

    // 2. Update wayside signal lenses & trip arms
    this.trackWorld.updateSignals(sim.signals.states);

    // 3. Update animated station commuters (waiting, alighting, boarding)
    const activeStop = sim.currentScheduledStop;
    const nearStationId =
      activeStop && Math.abs(activeStop.pathS - train.s) < 260
        ? activeStop.stationId
        : null;
    const activeStationDef = nearStationId ? sim.stationById.get(nearStationId) : undefined;
    const activeDemand = activeStationDef
      ? computeStationDemand(
          activeStationDef,
          this.timeOfDay,
          sim.progress.currentStopIndex,
          Boolean(activeStop?.isTerminal)
        )
      : null;
    this.stationsWorld.update(dt, elapsedSec, {
      activeStationId: nearStationId,
      activeStopEdgeId: activeStop?.edgeId ?? null,
      doorState: train.doorState,
      openSide: train.openSide,
      doorProgress: train.doorProgress,
      boardingProgress: sim.progress.boardingProgress,
      boardingRequiredSec: sim.progress.boardingRequiredSec,
      timeOfDay: this.timeOfDay,
      targetBoardingCount: sim.progress.doorsOpenedThisStop
        ? sim.progress.boardingCount
        : (activeDemand?.boardingCount ?? 18),
      targetAlightingCount: sim.progress.doorsOpenedThisStop
        ? sim.progress.alightingCount
        : (activeDemand?.alightingCount ?? 18),
      cars: sim.cars,
      carLengthM: sim.shift.carLengthM ?? 18.35,
      carWidthM: sim.shift.carWidthM ?? 2.98,
    });

    // 4. Update player & AI 10-car consists (cull AI trains beyond 550m and behind camera in underground tunnels)
    const camTanX = pose.tangent.x;
    const camTanZ = pose.tangent.z;
    if (this.playerConsist) {
      updateConsistMesh(
        this.playerConsist,
        sim.cars,
        train.openSide,
        train.doorProgress,
        this.cameraMode === 'cab' || this.cameraMode === 'window'
      );
    }
    for (let i = 0; i < sim.aiTrains.length && i < this.aiConsists.length; i++) {
      const ai = sim.aiTrains[i]!;
      const aiPose = samplePath(ai.path, ai.s);
      const dx = aiPose.x - pose.x;
      const dz = aiPose.z - pose.z;
      const dist = Math.hypot(dx, dz);
      const fwdDot = dx * camTanX + dz * camTanZ;
      const maxVisibleDist = exp > 0.1 ? 650 : 420;
      const visibleInView =
        dist < maxVisibleDist &&
        (this.cameraMode === 'chase' ||
          this.cameraMode === 'rear_peek' ||
          dist < 190 ||
          fwdDot > -160);
      const mesh = this.aiConsists[i]!;
      mesh.group.visible = visibleInView;
      if (!mesh.group.visible) continue;
      const isIrtAi = ['1', '2', '3', '4', '5', '6', '6X', '7', '7X'].includes(ai.def.routeId);
      const cars = sampleConsistCars(ai.path, ai.s, ai.def.carCount, isIrtAi ? 15.65 : 18.35);
      updateConsistMesh(mesh, cars, null, 0, false);
    }

    // 5. Update 3D R160 Cab Interior & ADU Canvas
    this.cab.update(
      pose,
      train,
      sim.progress,
      sim.lastSignalStep,
      sim.shift.routeId,
      this.cameraMode,
      elapsedSec
    );

    // 6. Leapfrog 4 underground PointLights strictly inside underground stations (tunnels stay genuinely dark)
    let stationLightFactor = 0;
    for (const st of this.network.stations) {
      if (st.isElevated) continue;
      const dx = pose.x - st.center.x;
      const dz = pose.z - st.center.z;
      const d = Math.hypot(dx, dz);
      if (d >= 165) continue;
      const matchesLevel = st.platforms.some(
        (pl) => Math.abs(pose.y - (pl.centerPoints[0]?.y ?? st.center.y)) < 4.5
      );
      if (!matchesLevel) continue;
      const factor = d <= 118 ? 1 : Math.max(0, 1 - (d - 118) / 47);
      if (factor > stationLightFactor) stationLightFactor = factor;
    }

    const undergroundFactor = Math.max(0, 1 - exp);
    for (let i = 0; i < this.leapLights.length; i++) {
      const pt = this.leapLights[i]!;
      const sampleS =
        this.cameraMode === 'rear_peek'
          ? Math.max(5, train.s - i * 44 - 8)
          : Math.min(sim.playerPath.totalLength - 5, train.s + i * 42 + 8);
      const lp = samplePath(sim.playerPath, sampleS);
      pt.position.set(lp.x, lp.y + 3.85, lp.z);
      pt.intensity = undergroundFactor * stationLightFactor * 22;
    }

    // Soften train headlights inside brightly lit underground stations so platforms & commuters don't blow out
    if (stationLightFactor > 0.01 && train.headlightsOn) {
      const stDim = 1 - stationLightFactor * 0.55;
      this.cab.headlightLeft.intensity *= stDim;
      this.cab.headlightRight.intensity *= stDim;
    }

    // 7. Dynamic Tunnel-to-Daylight Atmosphere & Lighting (cull entire outdoor bridge/skyline group when underground!)
    this.bridgeWorld.group.visible = exp > 0.03;
    this.bridgeWorld.skyMesh.visible = exp > 0.03;
    this.bridgeWorld.waterMesh.visible = exp > 0.03;
    for (const lm of this.bridgeWorld.landMeshes) {
      lm.visible = exp > 0.03;
    }
    const openSkyCol =
      this.timeOfDay === 'am_rush'
        ? new THREE.Color(0x8ec5ea)
        : this.timeOfDay === 'day'
          ? new THREE.Color(0x7cb9e8)
          : this.timeOfDay === 'pm_rush'
            ? new THREE.Color(0xd97b48)
            : new THREE.Color(0x090e1c);
    const tunnelCol = new THREE.Color(0x06080c);
    const blendedBg = tunnelCol.clone().lerp(openSkyCol, exp);
    (this.scene.background as THREE.Color).copy(blendedBg);
    this.fog.color.copy(blendedBg);
    this.fog.density =
      (0.0085 - stationLightFactor * 0.0036) * (1 - exp) + 0.00028 * exp;

    const skyMult =
      this.timeOfDay === 'am_rush'
        ? 0.9
        : this.timeOfDay === 'day'
          ? 1.0
          : this.timeOfDay === 'pm_rush'
            ? 0.72
            : 0.25;
    // Blend hemisphere color from warm underground fluorescent ambient to daylight sky so stations never look cold/washed-out
    const subwayHemiSky = new THREE.Color(0xe6dfd0);
    const openHemiSky = new THREE.Color(0xbbe1fa);
    this.hemiLight.color.copy(subwayHemiSky).lerp(openHemiSky, exp);
    this.hemiLight.intensity = 0.055 + stationLightFactor * 0.46 + exp * 0.78 * skyMult;
    this.sunLight.intensity = exp * 1.95 * skyMult;

    // 8. Position Camera cleanly in local track coordinates + 3-regime stochastic suspension shake
    const tan = new THREE.Vector3(pose.tangent.x, pose.tangent.y, pose.tangent.z);
    const right = new THREE.Vector3(pose.right.x, pose.right.y, pose.right.z);
    const up = new THREE.Vector3(pose.up.x, pose.up.y, pose.up.z);
    const basePos = new THREE.Vector3(pose.x, pose.y, pose.z);

    // 3-regime stochastic suspension model:
    //  (a) Smooth welded-rail stretches vs active track roughness envelope along s
    //  (b) Discrete irregular rail-joint / frog / switch-point jolts that ring down via spring damping
    //  (c) Smoother, larger low-frequency air-spring body sway & roll
    const s = train.s;
    const speedFrac = Math.min(1.35, train.speedMps / 16.0);
    const stepDt = Math.max(0, Math.min(0.08, dt));

    // (a) Multi-scale roughness envelope: drops to ~0.08 on smooth welded stretches, peaks on rough sections
    const envRaw =
      0.5 +
      0.32 * Math.sin(s * 0.0095) +
      0.22 * Math.cos(s * 0.023 + 1.4) +
      0.16 * Math.sin(s * 0.051 - 0.8);
    const smoothZoneEnv = Math.pow(Math.max(0.08, Math.min(1.15, envRaw)), 1.75);

    // (b) Irregular rail-joint / frog bump triggers every ~19m where track hash exceeds threshold (or on switches)
    const bumpBucket = Math.floor(s / 19.0);
    if (bumpBucket !== this.lastBumpBuck && train.speedMps > 1.2) {
      this.lastBumpBuck = bumpBucket;
      const h1 = Math.abs(Math.sin(bumpBucket * 127.1 + 311.7) * 43758.5453) % 1;
      const h2 = Math.abs(Math.sin(bumpBucket * 269.5 + 183.3) * 19341.7319) % 1;
      const onSwitch = pose.edgeId.startsWith('ILK_');
      if (onSwitch || h1 > 0.62) {
        const joltStrength = (onSwitch ? 1.35 : 0.45 + Math.pow((h1 - 0.62) / 0.38, 1.4)) * speedFrac;
        this.bumpImpulseY += (h2 > 0.4 ? -1 : 0.8) * 0.024 * joltStrength;
        this.bumpImpulseX += (h2 - 0.5) * 0.036 * joltStrength;
        this.bumpRollVel += (h2 - 0.5) * 0.034 * joltStrength;
      }
    }

    // Spring-damper integration for discrete bump transients + larger air-spring body roll
    const decay = Math.exp(-stepDt * 8.5);
    this.bumpImpulseY *= decay;
    this.bumpImpulseX *= decay;
    const bumpOsc = Math.cos(elapsedSec * 24.0);

    // (c) Low-frequency air-spring body hunting & curve sway (smoother larger wobbles)
    const swayEnv = Math.max(0.15, 0.55 + 0.45 * Math.sin(s * 0.0062 + 0.7));
    const curveForce = Math.min(1.0, (pose.curvature ?? 0) * 140) * speedFrac;
    const targetSwayX =
      (Math.sin(elapsedSec * 2.15 + s * 0.015) * 0.015 +
        Math.sin(elapsedSec * 0.95) * 0.012) *
      speedFrac *
      (swayEnv + curveForce * 0.8);
    const targetSwayY =
      (Math.cos(elapsedSec * 1.85 + s * 0.012) * 0.009 +
        Math.sin(elapsedSec * 1.1) * 0.006) *
      speedFrac *
      swayEnv;
    this.bodySwayX += (targetSwayX - this.bodySwayX) * Math.min(1, stepDt * 6.5);
    this.bodySwayY += (targetSwayY - this.bodySwayY) * Math.min(1, stepDt * 6.5);

    const targetRoll =
      (Math.sin(elapsedSec * 1.65 + s * 0.011) * 0.0065 * swayEnv +
        this.bumpRollVel * bumpOsc) *
      speedFrac;
    this.bumpRollVel *= Math.exp(-stepDt * 6.0);
    this.bodyRollRad += (targetRoll - this.bodyRollRad) * Math.min(1, stepDt * 10.0);

    // High-frequency rail chatter (quiet on smooth stretches, sharper on rough stretches)
    const chatterAmp = 0.0055 * speedFrac * smoothZoneEnv;
    const chatterX = Math.sin(elapsedSec * 28.0 + s * 0.4) * chatterAmp;
    const chatterY = Math.cos(elapsedSec * 36.0 + s * 0.55) * chatterAmp * 0.85;

    const vibX = this.bodySwayX + chatterX + this.bumpImpulseX * bumpOsc;
    const vibY = this.bodySwayY + chatterY + this.bumpImpulseY * bumpOsc;

    if (this.cameraMode === 'chase') {
      this.camera.up.set(0, 1, 0);
      const rearCenter = basePos.clone().addScaledVector(tan, -32);
      const angle = Math.atan2(tan.x, tan.z) + Math.PI + this.chaseYaw;
      const hDist = Math.cos(this.chasePitch) * this.chaseDist;
      const vDist = Math.sin(this.chasePitch) * this.chaseDist + 4.5;
      this.camera.position.set(
        rearCenter.x + Math.sin(angle) * hDist,
        rearCenter.y + vDist,
        rearCenter.z + Math.cos(angle) * hDist
      );
      this.camera.lookAt(basePos.clone().addScaledVector(tan, 15).add(new THREE.Vector3(0, 2.2, 0)));
    } else if (this.cameraMode === 'rear_peek') {
      const rolledUp = up.clone().addScaledVector(right, this.bodyRollRad).normalize();
      this.camera.up.copy(rolledUp);
      const peekSide = train.openSide ?? activeStop?.platformSide ?? 'right';
      const sideSign = peekSide === 'left' ? -1 : 1;
      const carHalfW = (sim.shift.carWidthM ?? 2.98) * 0.5;
      const eyePos = basePos
        .clone()
        .addScaledVector(right, sideSign * (carHalfW + 1.28) + vibX)
        .addScaledVector(up, 2.52 + vibY)
        .addScaledVector(tan, -0.55);
      this.camera.position.copy(eyePos);

      const lookDir = tan
        .clone()
        .negate()
        .addScaledVector(right, -sideSign * 0.14 + Math.sin(this.lookYaw))
        .addScaledVector(up, -0.055 + this.lookPitch)
        .normalize();
      this.camera.lookAt(eyePos.clone().addScaledVector(lookDir, 45));
    } else {
      let localX = 0.78;
      let localY = 2.46;
      let localBack = 1.24;
      if (this.cameraMode === 'window') {
        localX = 1.54;
        localY = 2.42;
        localBack = 1.15;
      } else if (this.cameraMode === 'windshield') {
        localX = 0.3;
        localY = 2.48;
        localBack = -0.15;
      }

      // In windshield view, apply full suspension displacement + roll; in cab view, keep camera aligned with 3D cab shell + subtle head inertia
      const inCabShell = this.cameraMode === 'cab' || this.cameraMode === 'window';
      const camVibX = inCabShell ? vibX * 0.42 : vibX;
      const camVibY = inCabShell ? vibY * 0.42 : vibY;
      const rolledUp = up
        .clone()
        .addScaledVector(right, inCabShell ? this.bodyRollRad * 0.55 : this.bodyRollRad)
        .normalize();
      this.camera.up.copy(rolledUp);

      const eyePos = basePos
        .clone()
        .addScaledVector(right, localX + camVibX)
        .addScaledVector(up, localY + camVibY)
        .addScaledVector(tan, -localBack);
      this.camera.position.copy(eyePos);

      const lookDir = tan
        .clone()
        .addScaledVector(right, -0.05 + Math.sin(this.lookYaw))
        .addScaledVector(up, this.lookPitch + this.bumpImpulseY * 0.18 * bumpOsc)
        .normalize();
      this.camera.lookAt(eyePos.clone().addScaledVector(lookDir, 40));
    }

    // Keep sky dome centered around camera so 14km Flushing elevated segments stay under full dome
    this.bridgeWorld.skyMesh.position.set(this.camera.position.x, 0, this.camera.position.z);

    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    window.removeEventListener('resize', this.handleResize);
    this.renderer.dispose();
  }
}
