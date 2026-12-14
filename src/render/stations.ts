import * as THREE from 'three';
import { computeStationDemand } from '../sim/stationOps.ts';
import type {
  CarTransform,
  CorridorNetwork,
  DoorSide,
  DoorState,
  TimeOfDay,
  Vec3,
} from '../sim/types.ts';
import {
  getAdaStripTexture,
  getCountdownClockTexture,
  getElevatorDoorTexture,
  getElevatorHeaderTexture,
  getExitSignTexture,
  getHelpPointTexture,
  getPlatformDeckTexture,
  getPlatformSkirtTexture,
  getRivetedSteelTexture,
  getStationPosterTexture,
  getStationSignTexture,
  getStopMarkerTexture,
  getTunnelCeilingTexture,
  getWallTileTexture,
  getZebraBoardTexture,
} from './textures.ts';

export interface StationTrainContext {
  activeStationId: string | null;
  activeStopEdgeId: string | null;
  doorState: DoorState;
  openSide: DoorSide | null;
  doorProgress: number;
  boardingProgress: number;
  boardingRequiredSec: number;
  timeOfDay: TimeOfDay;
  targetBoardingCount: number;
  targetAlightingCount: number;
  cars: CarTransform[];
  carLengthM: number;
  carWidthM: number;
}

type CommuterRole =
  | 'WAITING'
  | 'BOARDING_TO_DOOR'
  | 'BOARDING_STEP_IN'
  | 'INSIDE_TRAIN'
  | 'ALIGHTING_STEP_OUT'
  | 'DISPERSING'
  | 'CLIMBING_STAIRS'
  | 'RETURNING_WAIT';

interface CommuterAgent {
  index: number;
  stationId: string;
  platformId: string;
  platformWidth: number;
  basePos: THREE.Vector3;
  pos: THREE.Vector3;
  platRight: THREE.Vector3;
  platTan: THREE.Vector3;
  facingRad: number;
  heightScale: number;
  hasBag: boolean;
  isAlightPool: boolean;
  role: CommuterRole;
  thresholdPos: THREE.Vector3;
  insidePos: THREE.Vector3;
  targetPos: THREE.Vector3;
  stairExitPos: THREE.Vector3;
  hasStairExit: boolean;
  delaySec: number;
  walkPhase: number;
  speedMps: number;
  phaseOffset: number;
}

export interface BuiltStations {
  group: THREE.Group;
  update: (
    dt: number,
    elapsedSec: number,
    trainCtx: StationTrainContext
  ) => void;
}

function makeScaledMatrix(
  right: THREE.Vector3,
  up: THREE.Vector3,
  back: THREE.Vector3,
  sx: number,
  sy: number,
  sz: number,
  pos: THREE.Vector3
): THREE.Matrix4 {
  const m = new THREE.Matrix4().makeBasis(right, up, back);
  m.scale(new THREE.Vector3(sx, sy, sz));
  m.setPosition(pos);
  return m;
}

function createUnitIBeamGeometry(): THREE.BufferGeometry {
  const parts = [
    new THREE.BoxGeometry(0.28, 1, 0.78),
    new THREE.BoxGeometry(1, 1, 0.22).translate(0, 0, 0.39),
    new THREE.BoxGeometry(1, 1, 0.22).translate(0, 0, -0.39),
  ];
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  let vOffset = 0;
  for (const g of parts) {
    const pAttr = g.getAttribute('position');
    const nAttr = g.getAttribute('normal');
    const uAttr = g.getAttribute('uv');
    const gIdx = g.getIndex();
    for (let i = 0; i < pAttr.count; i++) {
      pos.push(pAttr.getX(i), pAttr.getY(i), pAttr.getZ(i));
      norm.push(nAttr.getX(i), nAttr.getY(i), nAttr.getZ(i));
      uv.push(uAttr.getX(i), uAttr.getY(i));
    }
    if (gIdx) {
      for (let i = 0; i < gIdx.count; i++) {
        idx.push(gIdx.getX(i) + vOffset);
      }
    }
    vOffset += pAttr.count;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}

function makeInstanced(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  transforms: THREE.Matrix4[],
  colors?: THREE.Color[]
): THREE.InstancedMesh | null {
  if (transforms.length === 0) return null;
  const inst = new THREE.InstancedMesh(geo, mat, transforms.length);
  for (let i = 0; i < transforms.length; i++) {
    inst.setMatrixAt(i, transforms[i]!);
    if (colors && colors[i]) {
      inst.setColorAt(i, colors[i]!);
    }
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  inst.computeBoundingSphere();
  inst.frustumCulled = true;
  return inst;
}

function addChunkedInstanced(
  group: THREE.Group,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  transforms: THREE.Matrix4[],
  colors?: THREE.Color[],
  chunkSizeM = 6000
): void {
  if (transforms.length === 0) return;
  if (transforms.length <= 2500) {
    const inst = makeInstanced(geo, mat, transforms, colors);
    if (inst) group.add(inst);
    return;
  }
  const buckets = new Map<string, { mats: THREE.Matrix4[]; cols?: THREE.Color[] }>();
  for (let i = 0; i < transforms.length; i++) {
    const m = transforms[i]!;
    const x = m.elements[12]!;
    const z = m.elements[14]!;
    const key = `${Math.floor(x / chunkSizeM)},${Math.floor(z / chunkSizeM)}`;
    let b = buckets.get(key);
    if (!b) {
      b = { mats: [], ...(colors ? { cols: [] } : {}) };
      buckets.set(key, b);
    }
    b.mats.push(m);
    if (colors && b.cols && colors[i]) b.cols.push(colors[i]!);
  }
  for (const b of buckets.values()) {
    const inst = makeInstanced(geo, mat, b.mats, b.cols);
    if (inst) group.add(inst);
  }
}

export function buildStations(network: CorridorNetwork): BuiltStations {
  const group = new THREE.Group();
  group.name = 'stations-world';

  const stop10Mat = new THREE.MeshBasicMaterial({ map: getStopMarkerTexture('10'), side: THREE.DoubleSide });
  const stop11Mat = new THREE.MeshBasicMaterial({ map: getStopMarkerTexture('11'), side: THREE.DoubleSide });
  const zebraMat = new THREE.MeshBasicMaterial({ map: getZebraBoardTexture(), side: THREE.DoubleSide });
  const posterMat = new THREE.MeshBasicMaterial({
    map: getStationPosterTexture(),
    color: 0xcbd2dc,
    side: THREE.DoubleSide,
  });
  const adaMat = new THREE.MeshStandardMaterial({
    map: getAdaStripTexture(1, 14),
    emissive: new THREE.Color(0x3a2e05),
    emissiveIntensity: 0.12,
    roughness: 0.86,
  });
  const platDeckMat = new THREE.MeshStandardMaterial({
    map: getPlatformDeckTexture(1, 2),
    emissive: new THREE.Color(0x1f2329),
    emissiveIntensity: 0.1,
    roughness: 0.9,
  });
  const platSideMat = new THREE.MeshStandardMaterial({ map: getPlatformSkirtTexture(1, 2), roughness: 0.94 });
  const colSharedMat = new THREE.MeshStandardMaterial({
    map: getRivetedSteelTexture(1, 2),
    color: 0xffffff,
    metalness: 0.45,
    roughness: 0.55,
  });
  const benchMat = new THREE.MeshStandardMaterial({ color: 0x4b5563, metalness: 0.3, roughness: 0.6 });
  const lightBarMat = new THREE.MeshBasicMaterial({ color: 0xf0e7d0 });
  const railMat = new THREE.MeshStandardMaterial({
    map: getRivetedSteelTexture(2, 1),
    color: 0x64748b,
    metalness: 0.55,
    roughness: 0.48,
  });
  const ceilMat = new THREE.MeshLambertMaterial({
    map: getTunnelCeilingTexture(2, 2),
    color: 0x3b4048,
  });
  const bulkheadMat = new THREE.MeshLambertMaterial({
    map: getTunnelCeilingTexture(2, 2),
    color: 0x3b4048,
  });
  const stationFloorMat = new THREE.MeshStandardMaterial({
    color: 0x2b3038,
    roughness: 0.95,
    side: THREE.DoubleSide,
  });
  const bracketMat = new THREE.MeshStandardMaterial({
    map: getRivetedSteelTexture(1, 2),
    color: 0x262d36,
    metalness: 0.65,
    roughness: 0.45,
  });
  const endRailYellowMat = new THREE.MeshStandardMaterial({
    color: 0xeab308,
    roughness: 0.45,
    metalness: 0.2,
  });
  const stairTreadMat = new THREE.MeshStandardMaterial({
    map: getPlatformDeckTexture(1, 1),
    color: 0x6b7280,
    roughness: 0.88,
  });
  const stairWallMat = new THREE.MeshStandardMaterial({
    map: getPlatformSkirtTexture(1, 1),
    color: 0x4b5563,
    roughness: 0.82,
  });
  const stainlessMat = new THREE.MeshStandardMaterial({
    color: 0xb8c2ce,
    metalness: 0.78,
    roughness: 0.28,
  });
  const exitSignMat = new THREE.MeshBasicMaterial({
    map: getExitSignTexture(),
    side: THREE.DoubleSide,
  });
  const elevGlassMat = new THREE.MeshStandardMaterial({
    color: 0x93c5fd,
    transparent: true,
    opacity: 0.32,
    metalness: 0.35,
    roughness: 0.14,
    side: THREE.DoubleSide,
  });
  const elevDoorMat = new THREE.MeshStandardMaterial({
    map: getElevatorDoorTexture(),
    metalness: 0.65,
    roughness: 0.35,
  });
  const elevHeaderMat = new THREE.MeshBasicMaterial({
    map: getElevatorHeaderTexture(),
    side: THREE.DoubleSide,
  });
  const clockMat = new THREE.MeshBasicMaterial({
    map: getCountdownClockTexture(),
    side: THREE.DoubleSide,
  });
  const trashMat = new THREE.MeshStandardMaterial({
    color: 0x1f2937,
    metalness: 0.45,
    roughness: 0.65,
  });
  const helpPointMat = new THREE.MeshStandardMaterial({
    map: getHelpPointTexture(),
    metalness: 0.55,
    roughness: 0.35,
  });
  const helpBeaconMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });

  const deckTransforms: THREE.Matrix4[] = [];
  const skirtTransforms: THREE.Matrix4[] = [];
  const adaTransforms: THREE.Matrix4[] = [];
  const roofTransforms: THREE.Matrix4[] = [];
  const bulkheadTransforms: THREE.Matrix4[] = [];
  const stationFloorTransforms: THREE.Matrix4[] = [];
  const bracketTransforms: THREE.Matrix4[] = [];
  const endRailYellowTransforms: THREE.Matrix4[] = [];
  const stairTreadTransforms: THREE.Matrix4[] = [];
  const stairWallTransforms: THREE.Matrix4[] = [];
  const stainlessTransforms: THREE.Matrix4[] = [];
  const exitSignTransforms: THREE.Matrix4[] = [];
  const elevGlassTransforms: THREE.Matrix4[] = [];
  const elevDoorTransforms: THREE.Matrix4[] = [];
  const elevHeaderTransforms: THREE.Matrix4[] = [];
  const clockTransforms: THREE.Matrix4[] = [];
  const trashTransforms: THREE.Matrix4[] = [];
  const helpPointTransforms: THREE.Matrix4[] = [];
  const helpBeaconTransforms: THREE.Matrix4[] = [];
  const railTransforms: THREE.Matrix4[] = [];
  const colTransforms: THREE.Matrix4[] = [];
  const colColors: THREE.Color[] = [];
  const lightTransforms: THREE.Matrix4[] = [];
  const benchTransforms: THREE.Matrix4[] = [];
  const posterTransforms: THREE.Matrix4[] = [];
  const stop10Transforms: THREE.Matrix4[] = [];
  const stop11Transforms: THREE.Matrix4[] = [];
  const zebraTransforms: THREE.Matrix4[] = [];

  const commuters: CommuterAgent[] = [];
  const platformStairs = new Map<string, Array<{ footPos: THREE.Vector3; exitPos: THREE.Vector3 }>>();
  const recordPlatformStair = (platId: string, footPos: THREE.Vector3, exitPos: THREE.Vector3) => {
    const arr = platformStairs.get(platId) ?? [];
    arr.push({ footPos, exitPos });
    platformStairs.set(platId, arr);
  };
  const commuterLeftLegTransforms: THREE.Matrix4[] = [];
  const commuterRightLegTransforms: THREE.Matrix4[] = [];
  const commuterTorsoTransforms: THREE.Matrix4[] = [];
  const commuterHeadTransforms: THREE.Matrix4[] = [];
  const commuterBagTransforms: THREE.Matrix4[] = [];
  const commuterCoatColors: THREE.Color[] = [];
  const commuterPantColors: THREE.Color[] = [];
  const commuterSkinColors: THREE.Color[] = [];
  const commuterBagColors: THREE.Color[] = [];
  const coatPalette = [
    0x2563eb, 0xb45309, 0x64748b, 0x991b1b, 0x0f766e, 0xcbd5e1, 0x7c2d12, 0x1e3a8a, 0x3f6212, 0x4c1d95,
  ].map((c) => new THREE.Color(c));
  const pantPalette = [0x111827, 0x1e293b, 0x1e3a5f, 0x374151, 0x3f3f46].map(
    (c) => new THREE.Color(c)
  );
  const skinPalette = [0xe8be9e, 0xd1a384, 0xae7b5b, 0x7c503a, 0xf2ccb0].map(
    (c) => new THREE.Color(c)
  );
  const bagPalette = [0x111827, 0x1f2937, 0x422006, 0x1e3a8a, 0x374151].map(
    (c) => new THREE.Color(c)
  );

  const registerCommuter = (agent: Omit<CommuterAgent, 'index'>) => {
    const idx = commuters.length;
    const c: CommuterAgent = { ...agent, index: idx };
    commuters.push(c);
    commuterCoatColors.push(coatPalette[idx % coatPalette.length]!);
    commuterPantColors.push(pantPalette[(idx * 3) % pantPalette.length]!);
    commuterSkinColors.push(skinPalette[(idx * 7) % skinPalette.length]!);
    commuterBagColors.push(bagPalette[(idx * 5) % bagPalette.length]!);

    const hiddenMat = new THREE.Matrix4().makeScale(0, 0, 0);
    if (c.isAlightPool) {
      commuterLeftLegTransforms.push(hiddenMat.clone());
      commuterRightLegTransforms.push(hiddenMat.clone());
      commuterTorsoTransforms.push(hiddenMat.clone());
      commuterHeadTransforms.push(hiddenMat.clone());
      commuterBagTransforms.push(hiddenMat.clone());
    } else {
      const p = c.basePos;
      const hs = c.heightScale;
      commuterLeftLegTransforms.push(
        new THREE.Matrix4().makeTranslation(p.x - 0.09, p.y + 0.36 * hs, p.z)
      );
      commuterRightLegTransforms.push(
        new THREE.Matrix4().makeTranslation(p.x + 0.09, p.y + 0.36 * hs, p.z)
      );
      commuterTorsoTransforms.push(
        new THREE.Matrix4().makeTranslation(p.x, p.y + 1.08 * hs, p.z)
      );
      commuterHeadTransforms.push(
        new THREE.Matrix4().makeTranslation(p.x, p.y + 1.63 * hs, p.z)
      );
      commuterBagTransforms.push(
        c.hasBag
          ? new THREE.Matrix4().makeTranslation(p.x, p.y + 1.1 * hs, p.z + 0.14)
          : hiddenMat.clone()
      );
    }
  };

  const up = new THREE.Vector3(0, 1, 0);
  const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  const wallBatches = new Map<string, { mat: THREE.Material; transforms: THREE.Matrix4[] }>();

  for (const st of network.stations) {
    const stColColor = new THREE.Color(st.columnColor);
    const wallKey = `${st.tileTrimColor}_${st.style}`;
    let wallBatch = wallBatches.get(wallKey);
    if (!wallBatch) {
      const wallTileTex = getWallTileTexture(st.tileTrimColor, st.style, 3);
      const wallMat = new THREE.MeshStandardMaterial({
        map: wallTileTex,
        emissiveMap: wallTileTex,
        emissive:
          st.style === 'herald_gold' ? new THREE.Color(0x705818) : new THREE.Color(0x4a4f57),
        emissiveIntensity: st.style === 'herald_gold' ? 0.16 : 0.12,
        roughness: 0.78,
      });
      wallBatch = { mat: wallMat, transforms: [] };
      wallBatches.set(wallKey, wallBatch);
    }
    const signMat = new THREE.MeshBasicMaterial({
      map: getStationSignTexture(st.name, st.routes),
      color: 0xd8dee6,
    });

    const stWallTransforms = wallBatch.transforms;
    const stSignTransforms: THREE.Matrix4[] = [];

    for (const plat of st.platforms) {
      const pts = plat.centerPoints;
      if (pts.length < 2) continue;

      const isLowerDoubleDeck = plat.id === '718_P_LO';
      const isLexLowerExp = plat.id.includes('_EXP_');
      const roofY = isLexLowerExp ? 4.1 : isLowerDoubleDeck ? 4.22 : st.isElevated ? 4.55 : 5.1;
      const roofH = isLexLowerExp ? 0.18 : isLowerDoubleDeck ? 0.16 : st.isElevated ? 0.22 : 0.45;
      const colH = isLexLowerExp ? 2.9 : isLowerDoubleDeck ? 3.05 : st.isElevated ? 3.35 : 3.6;
      const wallSign = plat.type === 'side' ? (plat.wallSide === 'left' ? -1 : 1) : 1;

      const segCount = pts.length - 1;
      const hasElevator = plat.width >= 3.8 && (plat.type === 'island' || st.busyness >= 0.78);
      const elevSeg = hasElevator && segCount >= 5 ? Math.floor(segCount * 0.5) : -1;
      const stairSegs = new Set<number>();
      if (segCount >= 4) {
        const sA = Math.max(1, Math.floor(segCount * 0.22));
        const sB = Math.min(segCount - 2, Math.floor(segCount * 0.78));
        if (sA !== elevSeg) stairSegs.add(sA);
        if (sB !== elevSeg) stairSegs.add(sB);
      }
      const clockSegs = new Set<number>();
      if (segCount >= 4) {
        clockSegs.add(Math.max(1, Math.floor(segCount * 0.35)));
        clockSegs.add(Math.min(segCount - 2, Math.floor(segCount * 0.65)));
      }
      const helpSegs = new Set<number>();
      if (segCount >= 4) {
        helpSegs.add(Math.max(1, Math.floor(segCount * 0.38)));
        helpSegs.add(Math.min(segCount - 2, Math.floor(segCount * 0.62)));
      }
      const colLats =
        plat.type === 'island'
          ? plat.width >= 5.2
            ? [-plat.width * 0.33, plat.width * 0.33]
            : [0]
          : [wallSign * (plat.width * 0.14)];
      const coreLat = plat.type === 'side' ? wallSign * (plat.width * 0.16) : 0;
      let waitingSpawnedOnPlat = 0;

      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]!;
        const b = pts[i + 1]!;
        const pA = new THREE.Vector3(a.x, a.y, a.z);
        const pB = new THREE.Vector3(b.x, b.y, b.z);
        const segLen = pA.distanceTo(pB);
        if (segLen < 0.2) continue;
        const mid = pA.clone().add(pB).multiplyScalar(0.5);
        const tan = pB.clone().sub(pA).normalize();
        const right = new THREE.Vector3().crossVectors(tan, up).normalize();
        const back = tan.clone().negate();

        deckTransforms.push(
          makeScaledMatrix(
            right,
            up,
            back,
            plat.width,
            plat.height,
            segLen + 0.08,
            mid.clone().add(new THREE.Vector3(0, plat.height * 0.5 - (i % 2 === 0 ? 0 : 0.002), 0))
          )
        );
        skirtTransforms.push(
          makeScaledMatrix(
            right,
            up,
            back,
            plat.width - 0.12,
            0.24,
            segLen + 0.08,
            mid.clone().add(new THREE.Vector3(0, plat.height - 0.2, 0))
          )
        );

        const stripW = 0.52;
        const adaY = plat.height + 0.015 + (i % 2 === 0 ? 0 : 0.001);
        if (plat.type === 'island') {
          for (const sideSign of [-1, 1]) {
            const edgeLat = sideSign * (plat.width * 0.5 - stripW * 0.5 - 0.06);
            adaTransforms.push(
              makeScaledMatrix(
                right,
                up,
                back,
                stripW,
                0.03,
                segLen + 0.04,
                mid
                  .clone()
                  .addScaledVector(right, edgeLat)
                  .add(new THREE.Vector3(0, adaY, 0))
              )
            );
          }
        } else {
          const adaLat = -wallSign * (plat.width * 0.5 - stripW * 0.5 - 0.06);
          adaTransforms.push(
            makeScaledMatrix(
              right,
              up,
              back,
              stripW,
              0.03,
              segLen + 0.04,
              mid
                .clone()
                .addScaledVector(right, adaLat)
                .add(new THREE.Vector3(0, adaY, 0))
            )
          );
          if (st.isElevated) {
            if (st.structureKind === 'open_cut') {
              // Sunken open-cut concrete retaining wall behind platform (open sky above, no viaduct piers below)
              const wallStagger = (i % 2 === 0 ? 0 : 0.003) * wallSign;
              stWallTransforms.push(
                makeScaledMatrix(
                  right,
                  up,
                  back,
                  0.45,
                  4.8,
                  segLen + 0.04,
                  mid
                    .clone()
                    .addScaledVector(right, wallSign * (plat.width * 0.5 + 0.22) + wallStagger)
                    .add(new THREE.Vector3(0, 2.25, 0))
                )
              );
            } else {
              // Open-air elevated or at-grade windbreak railing along outer edge (keeps sky visible)
              railTransforms.push(
                makeScaledMatrix(
                  right,
                  up,
                  back,
                  0.14,
                  1.28,
                  segLen + 0.15,
                  mid
                    .clone()
                    .addScaledVector(right, wallSign * (plat.width * 0.5 + 0.08))
                    .add(new THREE.Vector3(0, plat.height + 0.64, 0))
                )
              );
            }
          } else {
            const wallH = isLexLowerExp ? 4.4 : 5.6;
            const wallMidY = isLexLowerExp ? 2.0 : 2.55;
            const wallStagger = (i % 2 === 0 ? 0 : 0.003) * wallSign;
            stWallTransforms.push(
              makeScaledMatrix(
                right,
                up,
                back,
                0.4,
                wallH,
                segLen + 0.04,
                mid
                  .clone()
                  .addScaledVector(right, wallSign * (plat.width * 0.5 + 0.2) + wallStagger)
                  .add(new THREE.Vector3(0, wallMidY, 0))
              )
            );
            if (i % 2 === 1) {
              posterTransforms.push(
                makeScaledMatrix(
                  right,
                  up,
                  back,
                  0.06,
                  1.38,
                  4.8,
                  mid
                    .clone()
                    .addScaledVector(right, wallSign * (plat.width * 0.5 - 0.04))
                    .add(new THREE.Vector3(0, 2.65, 0))
                )
              );
            }
          }
        }

        const isUndergroundSide = !st.isElevated && plat.type === 'side';
        const roofW = st.isElevated
          ? plat.width + 0.9
          : isUndergroundSide
            ? plat.width + 11.4
            : plat.type === 'island'
              ? st.style === 'dekalb_6track'
                ? 40
                : 34
              : plat.width + 8.0;
        const roofLat = isUndergroundSide ? -wallSign * 1.45 : 0;
        const roofSegY =
          roofY +
          (isUndergroundSide && wallSign < 0 ? 0.025 : 0) +
          (i % 2 === 0 ? 0 : 0.004);
        roofTransforms.push(
          makeScaledMatrix(
            right,
            up,
            back,
            roofW,
            roofH,
            segLen + 0.2,
            mid
              .clone()
              .addScaledVector(right, roofLat)
              .add(new THREE.Vector3(0, roofSegY, 0))
          )
        );
        if (!st.isElevated) {
          stationFloorTransforms.push(
            makeScaledMatrix(
              right,
              up,
              back,
              roofW,
              0.2,
              segLen + 0.2,
              mid
                .clone()
                .addScaledVector(right, roofLat)
                .add(new THREE.Vector3(0, -0.42 + (i % 2 === 0 ? 0 : -0.002), 0))
            )
          );
        }

        // Dense ~5m NYC Subway Flanged Steel I-Beam Bents + Plinth Bases + Overhead Ceiling Girders
        const isStairOrElevSeg = stairSegs.has(i) || i === elevSeg;
        for (const tBent of [0.24, 0.76]) {
          const bentPos = pA.clone().lerp(pB, tBent);
          const girderSpan = st.isElevated ? plat.width + 0.4 : Math.min(roofW, plat.width + 2.6);
          const girderLat = plat.type === 'side' && !st.isElevated ? -wallSign * 0.6 : 0;
          bracketTransforms.push(
            makeScaledMatrix(
              right,
              up,
              back,
              girderSpan,
              0.24,
              0.24,
              bentPos
                .clone()
                .addScaledVector(right, girderLat)
                .add(new THREE.Vector3(0, roofY - roofH * 0.5 - 0.12, 0))
            )
          );

          if (isStairOrElevSeg && colLats.length === 1) {
            continue;
          }
          for (const cLat of colLats) {
            const cPos = bentPos.clone().addScaledVector(right, cLat);
            colTransforms.push(
              makeScaledMatrix(
                right,
                up,
                back,
                0.32,
                colH,
                0.32,
                cPos.clone().add(new THREE.Vector3(0, plat.height + colH * 0.5, 0))
              )
            );
            colColors.push(stColColor);
            bracketTransforms.push(
              makeScaledMatrix(
                right,
                up,
                back,
                0.42,
                0.3,
                0.42,
                cPos.clone().add(new THREE.Vector3(0, plat.height + 0.15, 0))
              )
            );
          }
        }

        const signY = isLexLowerExp ? 3.38 : isLowerDoubleDeck ? 3.55 : 3.85;
        const lightY = isLexLowerExp
          ? 3.92
          : isLowerDoubleDeck
            ? 4.02
            : st.isElevated
              ? 4.3
              : 4.72;
        const lightLats =
          plat.type === 'island' && plat.width >= 5.2
            ? [-plat.width * 0.22, plat.width * 0.22]
            : [0];
        for (const lLat of lightLats) {
          lightTransforms.push(
            makeScaledMatrix(
              right,
              up,
              back,
              0.42,
              0.09,
              4.6,
              mid
                .clone()
                .addScaledVector(right, lLat)
                .add(new THREE.Vector3(0, lightY, 0))
            )
          );
        }
        if (i % 2 === 0) {
          const rodH = roofY - (signY + 0.37);
          const signBase = mid.clone().add(new THREE.Vector3(0, signY, 0));
          stSignTransforms.push(makeScaledMatrix(right, up, back, 3.4, 0.78, 0.08, signBase));
          if (rodH > 0.06) {
            const rodY = signY + 0.37 + rodH * 0.5;
            for (const latOff of [-1.25, 1.25]) {
              bracketTransforms.push(
                makeScaledMatrix(
                  right,
                  up,
                  back,
                  0.045,
                  rodH,
                  0.045,
                  mid.clone().addScaledVector(right, latOff).add(new THREE.Vector3(0, rodY, 0))
                )
              );
            }
          }
        }

        // Authentic Mezzanine / Overpass Staircases with "Exit ↗" Overhead Signs
        if (stairSegs.has(i)) {
          const stairW = plat.type === 'island' && plat.width < 5.0 ? 1.4 : 1.75;
          const coreMid = mid.clone().addScaledVector(right, coreLat);
          if (!st.isElevated || isLowerDoubleDeck) {
            const ceilBotY = roofY - roofH * 0.5;
            const totalRise = Math.max(2.2, ceilBotY - plat.height - 0.05);
            const runLen = 6.4;
            recordPlatformStair(
              plat.id,
              coreMid.clone().addScaledVector(tan, -runLen * 0.5 - 0.5).add(new THREE.Vector3(0, plat.height, 0)),
              coreMid.clone().addScaledVector(tan, runLen * 0.5 + 0.2).add(new THREE.Vector3(0, plat.height + totalRise, 0))
            );
            const steps = 12;
            const stepRun = runLen / steps;
            const stepRise = totalRise / steps;
            for (let sIdx = 0; sIdx < steps; sIdx++) {
              const alongTan = -runLen * 0.5 + (sIdx + 0.5) * stepRun;
              const treadH = (sIdx + 1) * stepRise;
              stairTreadTransforms.push(
                makeScaledMatrix(
                  right,
                  up,
                  back,
                  stairW,
                  treadH,
                  stepRun + 0.04,
                  coreMid
                    .clone()
                    .addScaledVector(tan, alongTan)
                    .add(new THREE.Vector3(0, plat.height + treadH * 0.5, 0))
                )
              );
            }
            const dirUp = tan.clone().multiplyScalar(runLen).addScaledVector(up, totalRise).normalize();
            const slopeUp = new THREE.Vector3().crossVectors(right, dirUp).normalize();
            const diagLen = Math.hypot(runLen, totalRise);
            const slopeCenter = coreMid
              .clone()
              .add(new THREE.Vector3(0, plat.height + totalRise * 0.5, 0));
            for (const sSign of [-1, 1]) {
              const sideOff = sSign * (stairW * 0.5 + 0.08);
              stairWallTransforms.push(
                makeScaledMatrix(
                  right,
                  slopeUp,
                  dirUp.clone().negate(),
                  0.14,
                  0.98,
                  diagLen,
                  slopeCenter.clone().addScaledVector(right, sideOff).add(new THREE.Vector3(0, 0.45, 0))
                )
              );
              stainlessTransforms.push(
                makeScaledMatrix(
                  right,
                  slopeUp,
                  dirUp.clone().negate(),
                  0.055,
                  0.055,
                  diagLen,
                  slopeCenter
                    .clone()
                    .addScaledVector(right, sSign * (stairW * 0.5 - 0.05))
                    .add(new THREE.Vector3(0, 0.94, 0))
                )
              );
            }
            // Stairwell soffit headframe + illuminated "Exit ↗" sign at foot of stairs
            bracketTransforms.push(
              makeScaledMatrix(
                right,
                up,
                back,
                stairW + 0.45,
                0.24,
                1.8,
                coreMid
                  .clone()
                  .addScaledVector(tan, runLen * 0.5 - 0.6)
                  .add(new THREE.Vector3(0, ceilBotY - 0.12, 0))
              )
            );
            const exitSignPos = coreMid
              .clone()
              .addScaledVector(tan, -runLen * 0.5 - 0.65)
              .add(new THREE.Vector3(0, signY - 0.25, 0));
            exitSignTransforms.push(
              makeScaledMatrix(right, up, back, 1.55, 0.38, 1, exitSignPos)
            );
            exitSignTransforms.push(
              makeScaledMatrix(
                right.clone().negate(),
                up,
                tan,
                1.55,
                0.38,
                1,
                exitSignPos.clone().addScaledVector(back, -0.075)
              )
            );
            bracketTransforms.push(
              makeScaledMatrix(right, up, back, 1.62, 0.42, 0.06, exitSignPos.clone().addScaledVector(back, -0.04))
            );
            const exRodH = Math.max(0.18, roofY - (signY - 0.25 + 0.19));
            for (const exOff of [-0.55, 0.55]) {
              bracketTransforms.push(
                makeScaledMatrix(
                  right,
                  up,
                  back,
                  0.045,
                  exRodH,
                  0.045,
                  exitSignPos
                    .clone()
                    .addScaledVector(right, exOff)
                    .add(new THREE.Vector3(0, 0.19 + exRodH * 0.5, 0))
                )
              );
            }
          } else {
            // Elevated station: enclosed stairwell descending below viaduct deck + "Exit ↗" gantry sign
            const runLen = 5.6;
            const totalDrop = 2.6;
            const steps = 10;
            const stepRun = runLen / steps;
            const stepDrop = totalDrop / steps;
            for (let sIdx = 0; sIdx < steps; sIdx++) {
              const alongTan = -runLen * 0.5 + (sIdx + 0.5) * stepRun;
              const yTread = plat.height - (sIdx + 1) * stepDrop;
              stairTreadTransforms.push(
                makeScaledMatrix(
                  right,
                  up,
                  back,
                  stairW,
                  0.18,
                  stepRun + 0.08,
                  coreMid
                    .clone()
                    .addScaledVector(tan, alongTan)
                    .add(new THREE.Vector3(0, yTread, 0))
                )
              );
            }
            for (const sSign of [-1, 1]) {
              stairWallTransforms.push(
                makeScaledMatrix(
                  right,
                  up,
                  back,
                  0.1,
                  0.4,
                  runLen,
                  coreMid
                    .clone()
                    .addScaledVector(right, sSign * (stairW * 0.5 + 0.06))
                    .add(new THREE.Vector3(0, plat.height + 0.2, 0))
                )
              );
              stainlessTransforms.push(
                makeScaledMatrix(
                  right,
                  up,
                  back,
                  0.06,
                  1.06,
                  runLen,
                  coreMid
                    .clone()
                    .addScaledVector(right, sSign * (stairW * 0.5 + 0.06))
                    .add(new THREE.Vector3(0, plat.height + 0.53, 0))
                )
              );
            }
            stainlessTransforms.push(
              makeScaledMatrix(
                right,
                up,
                back,
                stairW + 0.24,
                1.06,
                0.08,
                coreMid
                  .clone()
                  .addScaledVector(tan, runLen * 0.5 + 0.04)
                  .add(new THREE.Vector3(0, plat.height + 0.53, 0))
              )
            );
            const exitSignPos = coreMid
              .clone()
              .addScaledVector(tan, -runLen * 0.5)
              .add(new THREE.Vector3(0, plat.height + 2.7, 0));
            recordPlatformStair(
              plat.id,
              coreMid.clone().addScaledVector(tan, -runLen * 0.5 - 0.4).add(new THREE.Vector3(0, plat.height, 0)),
              coreMid.clone().addScaledVector(tan, runLen * 0.5).add(new THREE.Vector3(0, plat.height - 2.6, 0))
            );
            exitSignTransforms.push(makeScaledMatrix(right, up, back, 1.55, 0.38, 1, exitSignPos));
            for (const pSign of [-0.72, 0.72]) {
              stainlessTransforms.push(
                makeScaledMatrix(
                  right,
                  up,
                  back,
                  0.06,
                  2.85,
                  0.06,
                  coreMid
                    .clone()
                    .addScaledVector(tan, -runLen * 0.5)
                    .addScaledVector(right, pSign)
                    .add(new THREE.Vector3(0, plat.height + 1.425, 0))
                )
              );
            }
          }
        }

        // Authentic ADA Glass & Brushed Stainless Steel Elevator Shaft
        if (i === elevSeg) {
          const elevW = plat.type === 'island' && plat.width < 5.0 ? 1.48 : 1.85;
          const elevD = 2.25;
          const shaftH = Math.max(2.6, roofY - plat.height - 0.05);
          const coreMid = mid.clone().addScaledVector(right, coreLat);
          const shaftMidY = plat.height + shaftH * 0.5;

          // 4 Stainless Corner Structural Posts + Roof Cap
          for (const ex of [-1, 1]) {
            for (const ez of [-1, 1]) {
              stainlessTransforms.push(
                makeScaledMatrix(
                  right,
                  up,
                  back,
                  0.12,
                  shaftH,
                  0.12,
                  coreMid
                    .clone()
                    .addScaledVector(right, ex * (elevW * 0.5))
                    .addScaledVector(tan, ez * (elevD * 0.5))
                    .add(new THREE.Vector3(0, shaftMidY, 0))
                )
              );
            }
          }
          for (const hFrac of [0.55, 0.96]) {
            const hY = plat.height + shaftH * hFrac;
            for (const ex of [-1, 1]) {
              stainlessTransforms.push(
                makeScaledMatrix(
                  right,
                  up,
                  back,
                  0.08,
                  0.08,
                  elevD,
                  coreMid
                    .clone()
                    .addScaledVector(right, ex * (elevW * 0.5))
                    .add(new THREE.Vector3(0, hY, 0))
                )
              );
            }
          }
          bracketTransforms.push(
            makeScaledMatrix(
              right,
              up,
              back,
              elevW + 0.16,
              0.14,
              elevD + 0.16,
              coreMid.clone().add(new THREE.Vector3(0, plat.height + shaftH - 0.05, 0))
            )
          );

          // Translucent Blue Glass Shaft Panels along left/right sides
          for (const ex of [-1, 1]) {
            elevGlassTransforms.push(
              makeScaledMatrix(
                right,
                up,
                back,
                0.03,
                shaftH - 0.16,
                elevD - 0.14,
                coreMid
                  .clone()
                  .addScaledVector(right, ex * (elevW * 0.5))
                  .add(new THREE.Vector3(0, shaftMidY, 0))
              )
            );
          }

          // Split Stainless Sliding Doors & Blue ADA "ELEVATOR" Sign Headers (both approaching directions!)
          const doorDirs =
            plat.type === 'island' ? [-1, 1] : [-1];
          if (plat.type === 'side') {
            elevGlassTransforms.push(
              makeScaledMatrix(
                right,
                up,
                back,
                elevW - 0.14,
                shaftH - 0.16,
                0.03,
                coreMid
                  .clone()
                  .addScaledVector(tan, elevD * 0.5)
                  .add(new THREE.Vector3(0, shaftMidY, 0))
              )
            );
          }
          for (const dirSign of doorDirs) {
            const faceFwd = dirSign < 0 ? back : tan;
            const faceRight = dirSign < 0 ? right : right.clone().negate();
            const facePos = coreMid.clone().addScaledVector(tan, dirSign * (elevD * 0.5 + 0.02));
            elevDoorTransforms.push(
              makeScaledMatrix(
                faceRight,
                up,
                faceFwd,
                1.38,
                2.25,
                1,
                facePos.clone().add(new THREE.Vector3(0, plat.height + 1.125, 0))
              )
            );
            bracketTransforms.push(
              makeScaledMatrix(
                faceRight,
                up,
                faceFwd,
                elevW - 0.12,
                2.32,
                0.05,
                facePos.clone().addScaledVector(faceFwd, -0.035).add(new THREE.Vector3(0, plat.height + 1.16, 0))
              )
            );
            elevHeaderTransforms.push(
              makeScaledMatrix(
                faceRight,
                up,
                faceFwd,
                1.52,
                0.38,
                1,
                facePos.clone().add(new THREE.Vector3(0, plat.height + 2.5, 0))
              )
            );
          }
        }

        // Digital MTA Countdown Arrival Clocks
        if (clockSegs.has(i)) {
          const clkPos = mid
            .clone()
            .addScaledVector(right, coreLat)
            .addScaledVector(tan, 3.5)
            .add(new THREE.Vector3(0, signY - 0.18, 0));
          bracketTransforms.push(makeScaledMatrix(right, up, back, 1.42, 0.48, 0.12, clkPos));
          clockTransforms.push(
            makeScaledMatrix(right, up, back, 1.35, 0.42, 1, clkPos.clone().addScaledVector(back, 0.065))
          );
          clockTransforms.push(
            makeScaledMatrix(right.clone().negate(), up, tan, 1.35, 0.42, 1, clkPos.clone().addScaledVector(back, -0.065))
          );
          const clkRodH = Math.max(0.14, roofY - (signY - 0.18 + 0.24));
          for (const cOff of [-0.45, 0.45]) {
            bracketTransforms.push(
              makeScaledMatrix(
                right,
                up,
                back,
                0.04,
                clkRodH,
                0.04,
                clkPos
                  .clone()
                  .addScaledVector(right, cOff)
                  .add(new THREE.Vector3(0, 0.24 + clkRodH * 0.5, 0))
              )
            );
          }
        }

        // MTA Textured Help Point Intercom Pylon + Cyan Strobe Beacon
        if (helpSegs.has(i)) {
          const hpPos = mid
            .clone()
            .addScaledVector(right, colLats[0] ?? coreLat)
            .addScaledVector(tan, -2.6);
          helpPointTransforms.push(
            makeScaledMatrix(
              right,
              up,
              back,
              0.34,
              1.85,
              0.24,
              hpPos.clone().add(new THREE.Vector3(0, plat.height + 0.925, 0))
            )
          );
          helpBeaconTransforms.push(
            makeScaledMatrix(
              right,
              up,
              back,
              0.18,
              0.12,
              0.18,
              hpPos.clone().add(new THREE.Vector3(0, plat.height + 1.91, 0))
            )
          );
        }

        // Trackside Dark Steel Platform Trash Bins (guarded clear of stairs/elevators)
        if (i % 2 === 0 && !isStairOrElevSeg) {
          const binPos = pA
            .clone()
            .lerp(pB, 0.16)
            .addScaledVector(right, colLats[0] ?? coreLat)
            .addScaledVector(tan, 0.55)
            .add(new THREE.Vector3(0, plat.height + 0.41, 0));
          trashTransforms.push(makeScaledMatrix(right, up, back, 1, 1, 1, binPos));
        }

        if (i % 3 === 1 && !isStairOrElevSeg) {
          benchTransforms.push(
            makeScaledMatrix(
              right,
              up,
              back,
              0.55,
              0.45,
              2.4,
              mid.clone().add(new THREE.Vector3(0, plat.height + 0.24, 0))
            )
          );
        }

        if (!isStairOrElevSeg && waitingSpawnedOnPlat < 8 && (i % 3 === 1 || i === segCount - 2)) {
          const paxCount =
            st.busyness > 0.85 && waitingSpawnedOnPlat + 2 <= 8 ? 2 : 1;
          for (let p = 0; p < paxCount; p++) {
            waitingSpawnedOnPlat += 1;
            const latSpread =
              plat.type === 'island'
                ? (p === 0 ? -1 : 1) * Math.max(0.55, plat.width * 0.22)
                : wallSign * (p === 0 ? 0.14 : -0.06) * plat.width;
            const cPos = mid
              .clone()
              .addScaledVector(right, latSpread)
              .addScaledVector(tan, (p - 0.5) * 3.0)
              .add(new THREE.Vector3(0, plat.height, 0));

            const defaultFacing =
              plat.type === 'island'
                ? Math.atan2(
                    -right.x * Math.sign(latSpread || 1),
                    -right.z * Math.sign(latSpread || 1)
                  )
                : Math.atan2(-right.x * wallSign, -right.z * wallSign);

            const hs = 0.91 + ((commuters.length * 17) % 19) * 0.009;
            registerCommuter({
              stationId: st.id,
              platformId: plat.id,
              platformWidth: plat.width,
              basePos: cPos,
              pos: cPos.clone(),
              platRight: right.clone(),
              platTan: tan.clone(),
              facingRad: defaultFacing,
              heightScale: hs,
              hasBag: commuters.length % 3 !== 0,
              isAlightPool: false,
              role: 'WAITING',
              thresholdPos: cPos.clone(),
              insidePos: cPos.clone(),
              targetPos: cPos.clone(),
              stairExitPos: cPos.clone(),
              hasStairExit: false,
              delaySec: 0,
              walkPhase: (commuters.length * 1.17) % (Math.PI * 2),
              speedMps: 1.28 + ((commuters.length * 7) % 9) * 0.04,
              phaseOffset: commuters.length * 1.17,
            });
          }
        }
      }

      // Alighting commuter pool per platform (initially hidden in arriving trains; steps OUT onto platform when doors open)
      const alightCount = st.busyness >= 0.85 ? 4 : 2;
      for (let aIdx = 0; aIdx < alightCount; aIdx++) {
        const ptIdx = Math.max(
          1,
          Math.min(pts.length - 2, Math.floor(((aIdx + 1) / (alightCount + 1)) * (pts.length - 1)))
        );
        const pA = new THREE.Vector3(pts[ptIdx - 1]!.x, pts[ptIdx - 1]!.y, pts[ptIdx - 1]!.z);
        const pB = new THREE.Vector3(pts[ptIdx + 1]!.x, pts[ptIdx + 1]!.y, pts[ptIdx + 1]!.z);
        const tan = pB.clone().sub(pA).normalize();
        const right = new THREE.Vector3().crossVectors(tan, up).normalize();
        const anchor = new THREE.Vector3(pts[ptIdx]!.x, pts[ptIdx]!.y + plat.height, pts[ptIdx]!.z)
          .addScaledVector(right, plat.type === 'side' ? wallSign * (plat.width * 0.12) : 0);
        const hs = 0.92 + ((commuters.length * 13) % 17) * 0.009;
        registerCommuter({
          stationId: st.id,
          platformId: plat.id,
          platformWidth: plat.width,
          basePos: anchor.clone(),
          pos: anchor.clone(),
          platRight: right.clone(),
          platTan: tan.clone(),
          facingRad: Math.atan2(tan.x, tan.z),
          heightScale: hs,
          hasBag: commuters.length % 2 === 0,
          isAlightPool: true,
          role: 'INSIDE_TRAIN',
          thresholdPos: anchor.clone(),
          insidePos: anchor.clone(),
          targetPos: anchor.clone(),
          stairExitPos: anchor.clone(),
          hasStairExit: false,
          delaySec: 0,
          walkPhase: 0,
          speedMps: 1.35 + ((commuters.length * 5) % 8) * 0.04,
          phaseOffset: commuters.length * 1.31,
        });
      }

      // Platform End Safety Barriers (steel stanchion posts + mid crossbar + yellow safety top rail at BOTH ends)
      for (const endIdx of [0, pts.length - 1]) {
        const pEnd = new THREE.Vector3(pts[endIdx]!.x, pts[endIdx]!.y, pts[endIdx]!.z);
        const pAdj =
          endIdx === 0
            ? new THREE.Vector3(pts[1]!.x, pts[1]!.y, pts[1]!.z)
            : new THREE.Vector3(pts[pts.length - 2]!.x, pts[pts.length - 2]!.y, pts[pts.length - 2]!.z);
        const endTan =
          endIdx === 0
            ? pAdj.clone().sub(pEnd).normalize()
            : pEnd.clone().sub(pAdj).normalize();
        const endRight = new THREE.Vector3().crossVectors(endTan, up).normalize();
        const endBack = endTan.clone().negate();

        for (const latFrac of [-0.42, 0, 0.42]) {
          bracketTransforms.push(
            makeScaledMatrix(
              endRight,
              up,
              endBack,
              0.07,
              1.12,
              0.07,
              pEnd
                .clone()
                .addScaledVector(endRight, plat.width * latFrac)
                .add(new THREE.Vector3(0, plat.height + 0.56, 0))
            )
          );
        }
        bracketTransforms.push(
          makeScaledMatrix(
            endRight,
            up,
            endBack,
            plat.width * 0.9,
            0.06,
            0.06,
            pEnd.clone().add(new THREE.Vector3(0, plat.height + 0.56, 0))
          )
        );
        endRailYellowTransforms.push(
          makeScaledMatrix(
            endRight,
            up,
            endBack,
            plat.width * 0.92,
            0.08,
            0.07,
            pEnd.clone().add(new THREE.Vector3(0, plat.height + 1.1, 0))
          )
        );

        // Underground Station End-Bulkhead Wing Walls & Headwall Apron sealing cavern mouth cleanly into tunnel
        if (!st.isElevated) {
          const fwdTan =
            endIdx === 0
              ? pAdj.clone().sub(pEnd).normalize()
              : pEnd.clone().sub(pAdj).normalize();
          const fwdRight = new THREE.Vector3().crossVectors(fwdTan, up).normalize();
          const outTan = endIdx === 0 ? fwdTan.clone().negate() : fwdTan.clone();
          const bhCenter = pEnd.clone().addScaledVector(outTan, 0.25);

          if (plat.type === 'side') {
            const bhWallH = isLexLowerExp ? 4.4 : 5.6;
            const bhWallMidY = isLexLowerExp ? 2.0 : 2.55;
            const wingW = plat.width + 0.4;
            const wingLat = wallSign * 0.22;
            bulkheadTransforms.push(
              makeScaledMatrix(
                fwdRight,
                up,
                fwdTan.clone().negate(),
                wingW,
                bhWallH,
                0.45,
                bhCenter
                  .clone()
                  .addScaledVector(fwdRight, wingLat)
                  .add(new THREE.Vector3(0, bhWallMidY, 0))
              )
            );
          }

          const endRoofW =
            plat.type === 'side'
              ? plat.width + 11.4
              : st.style === 'dekalb_6track'
                ? 40
                : 34;
          const endRoofLat = plat.type === 'side' ? -wallSign * 1.45 : 0;
          const apronH = isLexLowerExp || isLowerDoubleDeck ? 0.42 : 0.85;
          const apronY = roofY - apronH * 0.5;
          bulkheadTransforms.push(
            makeScaledMatrix(
              fwdRight,
              up,
              fwdTan.clone().negate(),
              endRoofW,
              apronH,
              0.65,
              bhCenter
                .clone()
                .addScaledVector(fwdRight, endRoofLat)
                .add(new THREE.Vector3(0, apronY, 0))
            )
          );
        }
      }
    }

    // Outer tiled walls & backlit MTA posters flanking underground Island Stations
    if (!st.isElevated && st.platforms.length >= 1 && st.platforms[0]?.type === 'island') {
      const p0 = st.platforms[0]!;
      const pLast = st.platforms[st.platforms.length - 1]!;
      const addOuterExpressWalls = (pts: Vec3[], outOffset: number) => {
        for (let i = 0; i < pts.length - 1; i++) {
          const a = new THREE.Vector3(pts[i]!.x, pts[i]!.y, pts[i]!.z);
          const b = new THREE.Vector3(pts[i + 1]!.x, pts[i + 1]!.y, pts[i + 1]!.z);
          const segLen = a.distanceTo(b);
          if (segLen < 0.2) continue;
          const mid = a.clone().add(b).multiplyScalar(0.5);
          const tan = b.clone().sub(a).normalize();
          const right = new THREE.Vector3().crossVectors(tan, up).normalize();
          const back = tan.clone().negate();
          stWallTransforms.push(
            makeScaledMatrix(
              right,
              up,
              back,
              0.45,
              5.8,
              segLen + 0.04,
              mid
                .clone()
                .addScaledVector(right, outOffset + (i % 2 === 0 ? 0 : 0.003) * Math.sign(outOffset))
                .add(new THREE.Vector3(0, 2.55, 0))
            )
          );
          if (i % 2 === 1) {
            posterTransforms.push(
              makeScaledMatrix(
                right,
                up,
                back,
                0.06,
                1.38,
                4.8,
                mid
                  .clone()
                  .addScaledVector(right, outOffset - Math.sign(outOffset) * 0.26)
                  .add(new THREE.Vector3(0, 2.65, 0))
              )
            );
          }
        }
      };
      const outW =
        st.platforms.length === 1
          ? p0.width * 0.5 + 3.9
          : st.style === 'dekalb_6track'
            ? 7.6
            : 7.3;
      addOuterExpressWalls(p0.centerPoints, outW);
      addOuterExpressWalls(pLast.centerPoints, -outW);
    }

    const signInst = makeInstanced(unitBoxGeo, signMat, stSignTransforms);
    if (signInst) {
      signInst.frustumCulled = true;
      group.add(signInst);
    }

    // Canal St Lower west bellmouth alcove (recessed outside outer wall — never blocks tracks!)
    if (st.hasWestBellmouthStubs && st.platforms[0]?.centerPoints[0]) {
      const p0 = st.platforms[0].centerPoints[0];
      const p1 = st.platforms[0].centerPoints[1] ?? p0;
      const tan = new THREE.Vector3(p1.x - p0.x, 0, p1.z - p0.z).normalize();
      const right = new THREE.Vector3().crossVectors(tan, up).normalize();
      const alcovePos = new THREE.Vector3(p0.x, p0.y + 2.4, p0.z)
        .addScaledVector(right, 4.8)
        .addScaledVector(tan, -6.0);
      const alcove = new THREE.Mesh(
        new THREE.BoxGeometry(3.2, 4.4, 14),
        new THREE.MeshStandardMaterial({ color: 0x101318, roughness: 0.95 })
      );
      alcove.position.copy(alcovePos);
      alcove.lookAt(alcovePos.clone().add(tan));
      group.add(alcove);
    }

    // Grand St 2nd Ave Subway false-wall recess panels flush behind outer platform wall
    if (st.hasSecondAveFalseWalls && st.platforms[0]?.centerPoints.length) {
      const pts = st.platforms[0].centerPoints;
      const midIdx = Math.floor(pts.length / 2);
      const pA = pts[Math.max(0, midIdx - 1)]!;
      const pB = pts[Math.min(pts.length - 1, midIdx + 1)]!;
      const tan = new THREE.Vector3(pB.x - pA.x, 0, pB.z - pA.z).normalize();
      const right = new THREE.Vector3().crossVectors(tan, up).normalize();
      const bayPos = new THREE.Vector3(pA.x, pA.y + 2.6, pA.z).addScaledVector(right, 2.65);
      const bay = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, 3.4, 28),
        new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.85 })
      );
      bay.position.copy(bayPos);
      bay.lookAt(bayPos.clone().add(tan));
      group.add(bay);
    }

    // Stop markers (10-car / 11-car) & Zebra Boards with physical steel brackets/hanger rods/stanchions
    const closestPlatMetrics = (yVal: number) => {
      let baseY = st.center.y;
      let roofY = st.isElevated ? 4.55 : 5.1;
      let bestDy = Infinity;
      for (const pl of st.platforms) {
        const py = pl.centerPoints[0]?.y ?? st.center.y;
        const dy = Math.abs(py - yVal);
        if (dy < bestDy) {
          bestDy = dy;
          baseY = py;
          if (pl.id.includes('_EXP_')) roofY = 4.1;
          else if (pl.id === '718_P_LO') roofY = 4.22;
          else roofY = st.isElevated ? 4.55 : 5.1;
        }
      }
      return { baseY, roofY };
    };

    const mountBoardHardware = (
      obj: THREE.Object3D,
      pos: THREE.Vector3,
      w: number,
      h: number,
      twinHangers: boolean
    ) => {
      const bRight = new THREE.Vector3();
      const bUp = new THREE.Vector3();
      const bFwd = new THREE.Vector3();
      obj.matrix.extractBasis(bRight, bUp, bFwd);
      const bBack = bFwd.clone().negate();

      // Solid riveted steel housing backing plate right behind face
      bracketTransforms.push(
        makeScaledMatrix(
          bRight,
          bUp,
          bBack,
          w + 0.05,
          h + 0.04,
          0.04,
          pos.clone().addScaledVector(bFwd, -0.025)
        )
      );

      const { baseY, roofY } = closestPlatMetrics(pos.y);
      const useCeilingHanger = !st.isElevated || roofY <= 4.3;
      if (useCeilingHanger) {
        const ceilY = baseY + roofY;
        const boardTopY = pos.y + h * 0.5 - 0.02;
        const hangH = Math.max(0.22, Math.min(3.4, ceilY - boardTopY));
        const offsets = twinHangers ? [-w * 0.34, w * 0.34] : [0];
        for (const ox of offsets) {
          bracketTransforms.push(
            makeScaledMatrix(
              bRight,
              up,
              bBack,
              0.048,
              hangH,
              0.048,
              pos
                .clone()
                .addScaledVector(bRight, ox)
                .addScaledVector(bFwd, -0.02)
                .add(new THREE.Vector3(0, h * 0.5 - 0.02 + hangH * 0.5, 0))
            )
          );
        }
      } else {
        // Elevated open-air mounting post from trackside stanchion base up to board back
        const boardBotY = pos.y - h * 0.5 + 0.02;
        const postH = Math.max(0.45, boardBotY - (baseY - 0.1));
        bracketTransforms.push(
          makeScaledMatrix(
            bRight,
            up,
            bBack,
            0.08,
            postH,
            0.08,
            new THREE.Vector3(pos.x, boardBotY - postH * 0.5, pos.z).addScaledVector(bFwd, -0.04)
          )
        );
      }
    };

    const is11Car = st.routes.includes('7') || st.routes.includes('<7>');
    for (const bind of st.stops) {
      const mPos = new THREE.Vector3(bind.markerPos.x, bind.markerPos.y, bind.markerPos.z);
      const mTan = new THREE.Vector3(bind.markerTangent.x, 0, bind.markerTangent.z).normalize();
      const mObj = new THREE.Object3D();
      mObj.position.copy(mPos);
      mObj.lookAt(mPos.clone().sub(mTan));
      mObj.updateMatrix();
      if (is11Car) stop11Transforms.push(mObj.matrix.clone());
      else stop10Transforms.push(mObj.matrix.clone());
      mountBoardHardware(mObj, mPos, 0.55, 0.55, false);

      const zPos = new THREE.Vector3(
        bind.zebraBoardPos.x,
        bind.zebraBoardPos.y,
        bind.zebraBoardPos.z
      );
      const zNorm = new THREE.Vector3(
        bind.zebraBoardNormal.x,
        0,
        bind.zebraBoardNormal.z
      ).normalize();
      const zObj = new THREE.Object3D();
      zObj.position.copy(zPos);
      zObj.lookAt(zPos.clone().add(zNorm));
      zObj.updateMatrix();
      zebraTransforms.push(zObj.matrix.clone());
      mountBoardHardware(zObj, zPos, 0.85, 0.42, true);
    }
  }

  for (const batch of wallBatches.values()) {
    addChunkedInstanced(group, unitBoxGeo, batch.mat, batch.transforms);
  }
  // Add all shared instanced meshes (chunked into 6km cells for automatic CPU frustum culling!)
  const unitIBeamGeo = createUnitIBeamGeometry();
  addChunkedInstanced(group, unitBoxGeo, platDeckMat, deckTransforms);
  addChunkedInstanced(group, unitBoxGeo, platSideMat, skirtTransforms);
  addChunkedInstanced(group, unitBoxGeo, adaMat, adaTransforms);
  addChunkedInstanced(group, unitBoxGeo, ceilMat, roofTransforms);
  addChunkedInstanced(group, unitBoxGeo, bulkheadMat, bulkheadTransforms);
  addChunkedInstanced(group, unitBoxGeo, stationFloorMat, stationFloorTransforms);
  addChunkedInstanced(group, unitBoxGeo, bracketMat, bracketTransforms);
  addChunkedInstanced(group, unitBoxGeo, endRailYellowMat, endRailYellowTransforms);
  addChunkedInstanced(group, unitIBeamGeo, colSharedMat, colTransforms, colColors);
  addChunkedInstanced(group, unitBoxGeo, stairTreadMat, stairTreadTransforms);
  addChunkedInstanced(group, unitBoxGeo, stairWallMat, stairWallTransforms);
  addChunkedInstanced(group, unitBoxGeo, stainlessMat, stainlessTransforms);
  addChunkedInstanced(group, new THREE.PlaneGeometry(1, 1), exitSignMat, exitSignTransforms);
  addChunkedInstanced(group, unitBoxGeo, elevGlassMat, elevGlassTransforms);
  addChunkedInstanced(group, new THREE.PlaneGeometry(1, 1), elevDoorMat, elevDoorTransforms);
  addChunkedInstanced(group, new THREE.PlaneGeometry(1, 1), elevHeaderMat, elevHeaderTransforms);
  addChunkedInstanced(group, new THREE.PlaneGeometry(1, 1), clockMat, clockTransforms);
  addChunkedInstanced(group, new THREE.CylinderGeometry(0.24, 0.21, 0.82, 8), trashMat, trashTransforms);
  addChunkedInstanced(group, unitBoxGeo, helpPointMat, helpPointTransforms);
  addChunkedInstanced(group, unitBoxGeo, helpBeaconMat, helpBeaconTransforms);
  addChunkedInstanced(group, unitBoxGeo, lightBarMat, lightTransforms);
  addChunkedInstanced(group, unitBoxGeo, benchMat, benchTransforms);
  addChunkedInstanced(group, unitBoxGeo, railMat, railTransforms);
  addChunkedInstanced(group, unitBoxGeo, posterMat, posterTransforms);
  addChunkedInstanced(group, new THREE.PlaneGeometry(0.55, 0.55), stop10Mat, stop10Transforms);
  addChunkedInstanced(group, new THREE.PlaneGeometry(0.55, 0.55), stop11Mat, stop11Transforms);
  addChunkedInstanced(group, new THREE.PlaneGeometry(0.85, 0.42), zebraMat, zebraTransforms);

  const commuterLeftLegInst = makeInstanced(
    new THREE.BoxGeometry(0.13, 0.72, 0.18),
    new THREE.MeshLambertMaterial({ color: 0xffffff }),
    commuterLeftLegTransforms,
    commuterPantColors
  );
  const commuterRightLegInst = makeInstanced(
    new THREE.BoxGeometry(0.13, 0.72, 0.18),
    new THREE.MeshLambertMaterial({ color: 0xffffff }),
    commuterRightLegTransforms,
    commuterPantColors
  );
  const commuterTorsoInst = makeInstanced(
    new THREE.BoxGeometry(0.38, 0.78, 0.24),
    new THREE.MeshLambertMaterial({ color: 0xffffff }),
    commuterTorsoTransforms,
    commuterCoatColors
  );
  const commuterHeadInst = makeInstanced(
    new THREE.SphereGeometry(0.155, 6, 4),
    new THREE.MeshLambertMaterial({ color: 0xffffff }),
    commuterHeadTransforms,
    commuterSkinColors
  );
  const commuterBagInst = makeInstanced(
    new THREE.BoxGeometry(0.24, 0.36, 0.14),
    new THREE.MeshLambertMaterial({ color: 0xffffff }),
    commuterBagTransforms,
    commuterBagColors
  );
  if (commuterLeftLegInst) group.add(commuterLeftLegInst);
  if (commuterRightLegInst) group.add(commuterRightLegInst);
  if (commuterTorsoInst) group.add(commuterTorsoInst);
  if (commuterHeadInst) group.add(commuterHeadInst);
  if (commuterBagInst) group.add(commuterBagInst);

  // Dedicated 240-agent Dynamic Active-Station Crowd Pool (up to 120 boarding + 120 alighting live 3D NPCs
  // matching the exact rush-hour/midday/late-night passenger counts at the station you're approaching — only 5 draw calls!)
  const DYN_MAX_BOARD = 120;
  const DYN_MAX_ALIGHT = 120;
  const DYN_POOL_SIZE = DYN_MAX_BOARD + DYN_MAX_ALIGHT;
  const dynCoatPalette = [
    0x1e293b, 0x334155, 0x0f172a, 0x1d4ed8, 0x7c2d12, 0x3f6212, 0x4c1d95,
    0x991b1b, 0x0f766e, 0x713f12, 0x374151, 0x6b21a8, 0xb45309, 0x1e3a8a,
  ];
  const dynPantPalette = [0x111827, 0x1f2937, 0x1e3a5f, 0x292524, 0x334155];
  const dynSkinPalette = [0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524, 0xffdbac];
  const dynBagPalette = [0x111827, 0x78350f, 0x1e3a8a, 0x3f3f46, 0x991b1b];

  const makeDynInst = (geo: THREE.BufferGeometry, palette: number[]) => {
    const inst = new THREE.InstancedMesh(
      geo,
      new THREE.MeshLambertMaterial({ color: 0xffffff }),
      DYN_POOL_SIZE
    );
    inst.frustumCulled = false;
    const zMat = new THREE.Matrix4().makeScale(0, 0, 0);
    const col = new THREE.Color();
    for (let i = 0; i < DYN_POOL_SIZE; i++) {
      inst.setMatrixAt(i, zMat);
      col.setHex(palette[(i * 7 + 3) % palette.length]!);
      inst.setColorAt(i, col);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    group.add(inst);
    return inst;
  };
  const dynLeftLegInst = makeDynInst(new THREE.BoxGeometry(0.13, 0.72, 0.18), dynPantPalette);
  const dynRightLegInst = makeDynInst(new THREE.BoxGeometry(0.13, 0.72, 0.18), dynPantPalette);
  const dynTorsoInst = makeDynInst(new THREE.BoxGeometry(0.38, 0.78, 0.24), dynCoatPalette);
  const dynHeadInst = makeDynInst(new THREE.SphereGeometry(0.155, 6, 4), dynSkinPalette);
  const dynBagInst = makeDynInst(new THREE.BoxGeometry(0.24, 0.36, 0.14), dynBagPalette);

  const dynAgents: CommuterAgent[] = [];
  for (let i = 0; i < DYN_POOL_SIZE; i++) {
    const isAlight = i >= DYN_MAX_BOARD;
    dynAgents.push({
      index: i,
      stationId: '',
      platformId: '',
      platformWidth: 4.5,
      basePos: new THREE.Vector3(),
      pos: new THREE.Vector3(),
      platRight: new THREE.Vector3(1, 0, 0),
      platTan: new THREE.Vector3(0, 0, 1),
      facingRad: 0,
      heightScale: 0.9 + ((i * 19) % 21) * 0.009,
      hasBag: i % 3 !== 0,
      isAlightPool: isAlight,
      role: 'INSIDE_TRAIN',
      thresholdPos: new THREE.Vector3(),
      insidePos: new THREE.Vector3(),
      targetPos: new THREE.Vector3(),
      stairExitPos: new THREE.Vector3(),
      hasStairExit: false,
      delaySec: 0,
      walkPhase: (i * 1.17) % (Math.PI * 2),
      speedMps: 1.25 + ((i * 11) % 11) * 0.04,
      phaseOffset: i * 1.37,
    });
  }
  const dynActiveFlags = new Uint8Array(DYN_POOL_SIZE);

  const commutersByStation = new Map<string, CommuterAgent[]>();
  const stationDefById = new Map(network.stations.map((st) => [st.id, st]));
  for (const c of commuters) {
    const arr = commutersByStation.get(c.stationId) ?? [];
    arr.push(c);
    commutersByStation.set(c.stationId, arr);
  }

  const _dummy = new THREE.Object3D();
  const _zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
  const _tmpCarCenter = new THREE.Vector3();
  const _tmpCarRight = new THREE.Vector3();
  const _tmpCarTan = new THREE.Vector3();
  const _tmpVec = new THREE.Vector3();

  interface DoorwaySlot {
    doorPos: THREE.Vector3;
    thresholdPos: THREE.Vector3;
    insidePos: THREE.Vector3;
    carCenter: THREE.Vector3;
    sideNormalX: number;
    sideNormalZ: number;
    carTanX: number;
    carTanZ: number;
    platY: number;
  }

  const writeAgentToInsts = (
    c: CommuterAgent,
    lLeg: THREE.InstancedMesh,
    rLeg: THREE.InstancedMesh,
    torso: THREE.InstancedMesh,
    head: THREE.InstancedMesh,
    bag: THREE.InstancedMesh
  ) => {
    if (c.role === 'INSIDE_TRAIN') {
      lLeg.setMatrixAt(c.index, _zeroMat);
      rLeg.setMatrixAt(c.index, _zeroMat);
      torso.setMatrixAt(c.index, _zeroMat);
      head.setMatrixAt(c.index, _zeroMat);
      bag.setMatrixAt(c.index, _zeroMat);
      return;
    }

    const walking = c.role !== 'WAITING' && c.delaySec <= 0;
    const hs = c.heightScale;
    const bob = walking ? Math.abs(Math.sin(c.walkPhase * 2)) * 0.032 : 0;
    const swing = walking ? Math.sin(c.walkPhase) * 0.44 : 0;
    const cosY = Math.cos(c.facingRad);
    const sinY = Math.sin(c.facingRad);
    const halfLeg = 0.36 * hs;
    const hipY = c.pos.y + 0.72 * hs + bob;

    const latX = cosY * 0.088;
    const latZ = -sinY * 0.088;

    _dummy.rotation.order = 'YXZ';
    _dummy.scale.set(1, hs, 1);

    const lFore = Math.sin(swing) * halfLeg;
    const lUp = hipY - Math.cos(swing) * halfLeg;
    _dummy.position.set(
      c.pos.x + latX + sinY * lFore,
      lUp,
      c.pos.z + latZ + cosY * lFore
    );
    _dummy.rotation.set(-swing, c.facingRad, 0);
    _dummy.updateMatrix();
    lLeg.setMatrixAt(c.index, _dummy.matrix);

    const rFore = Math.sin(-swing) * halfLeg;
    const rUp = hipY - Math.cos(-swing) * halfLeg;
    _dummy.position.set(
      c.pos.x - latX + sinY * rFore,
      rUp,
      c.pos.z - latZ + cosY * rFore
    );
    _dummy.rotation.set(swing, c.facingRad, 0);
    _dummy.updateMatrix();
    rLeg.setMatrixAt(c.index, _dummy.matrix);

    _dummy.position.set(c.pos.x, c.pos.y + 1.08 * hs + bob, c.pos.z);
    _dummy.rotation.set(0, c.facingRad, 0);
    _dummy.updateMatrix();
    torso.setMatrixAt(c.index, _dummy.matrix);

    _dummy.scale.set(1, 1, 1);
    _dummy.position.set(c.pos.x, c.pos.y + 1.62 * hs + bob, c.pos.z);
    _dummy.rotation.set(0, c.facingRad, 0);
    _dummy.updateMatrix();
    head.setMatrixAt(c.index, _dummy.matrix);

    if (c.hasBag) {
      _dummy.position.set(
        c.pos.x - sinY * 0.15,
        c.pos.y + 1.1 * hs + bob,
        c.pos.z - cosY * 0.15
      );
      _dummy.rotation.set(0, c.facingRad, 0);
      _dummy.updateMatrix();
      bag.setMatrixAt(c.index, _dummy.matrix);
    } else {
      bag.setMatrixAt(c.index, _zeroMat);
    }
  };

  const writeAgentMatrices = (c: CommuterAgent, _elapsedSec: number) => {
    if (
      !commuterLeftLegInst ||
      !commuterRightLegInst ||
      !commuterTorsoInst ||
      !commuterHeadInst ||
      !commuterBagInst
    ) {
      return;
    }
    writeAgentToInsts(
      c,
      commuterLeftLegInst,
      commuterRightLegInst,
      commuterTorsoInst,
      commuterHeadInst,
      commuterBagInst
    );
  };

  const writeDynMatrices = (c: CommuterAgent) => {
    writeAgentToInsts(
      c,
      dynLeftLegInst,
      dynRightLegInst,
      dynTorsoInst,
      dynHeadInst,
      dynBagInst
    );
  };

  const hideDynCrowd = () => {
    dynActiveFlags.fill(0);
    for (const c of dynAgents) {
      c.role = 'INSIDE_TRAIN';
      writeDynMatrices(c);
    }
  };

  const populateDynStationCrowd = (
    stationId: string,
    stopEdgeId: string | null,
    targetBoard: number,
    targetAlight: number,
    cars: CarTransform[]
  ) => {
    hideDynCrowd();
    const st = stationDefById.get(stationId);
    if (!st || st.platforms.length === 0) return;

    const matchingStop = stopEdgeId
      ? st.stops.find((sb) => sb.edgeId === stopEdgeId)
      : undefined;

    // Pick the exact platform serving the player's track using stopBinding.markerPos (100% accurate even 260m away on curves!)
    let plat = st.platforms[0]!;
    if (matchingStop) {
      let bestD = Infinity;
      for (const pl of st.platforms) {
        for (const pt of pl.centerPoints) {
          const d = Math.hypot(
            pt.x - matchingStop.markerPos.x,
            (pt.y - matchingStop.markerPos.y) * 4,
            pt.z - matchingStop.markerPos.z
          );
          if (d < bestD) {
            bestD = d;
            plat = pl;
          }
        }
      }
    } else if (cars.length > 0 && st.platforms.length > 1) {
      const lead = cars[0]!;
      let bestD = Infinity;
      for (const pl of st.platforms) {
        const midPt = pl.centerPoints[Math.floor(pl.centerPoints.length / 2)];
        if (!midPt) continue;
        const d = Math.hypot(
          midPt.x - lead.center.x,
          (midPt.y - lead.center.y) * 4,
          midPt.z - lead.center.z
        );
        if (d < bestD) {
          bestD = d;
          plat = pl;
        }
      }
    }

    const numWait = Math.min(DYN_MAX_BOARD, Math.max(2, Math.round(targetBoard)));
    const numAlight = Math.min(DYN_MAX_ALIGHT, Math.max(2, Math.round(targetAlight)));
    const pts = plat.centerPoints;
    if (pts.length < 2) return;

    const wallSign = plat.wallSide === 'right' ? 1 : -1;
    const samplePlatAtFrac = (frac: number) => {
      const clamped = Math.max(0.03, Math.min(0.97, frac));
      const fIdx = clamped * (pts.length - 1);
      const i0 = Math.min(pts.length - 2, Math.floor(fIdx));
      const t = fIdx - i0;
      const a = pts[i0]!;
      const b = pts[i0 + 1]!;
      const px = a.x + (b.x - a.x) * t;
      const py = a.y + (b.y - a.y) * t + plat.height;
      const pz = a.z + (b.z - a.z) * t;
      const tan = new THREE.Vector3(b.x - a.x, 0, b.z - a.z).normalize();
      const right = new THREE.Vector3().crossVectors(tan, up).normalize();
      return { pos: new THREE.Vector3(px, py, pz), tan, right };
    };

    // Spawn exact `numWait` commuters packed along the platform!
    for (let i = 0; i < numWait; i++) {
      const c = dynAgents[i]!;
      const h1 = ((i * 2654435761) >>> 0) % 1000 / 1000;
      const h2 = (((i + 37) * 1597334677) >>> 0) % 1000 / 1000;
      const frac = 0.04 + ((i + h1 * 0.65) / numWait) * 0.92;
      const smp = samplePlatAtFrac(frac);
      const latMax = Math.max(0.45, plat.width * 0.32);
      const latOffset =
        plat.type === 'island'
          ? (h2 - 0.5) * 2 * latMax
          : wallSign * (0.08 + (h2 - 0.35) * 0.45) * plat.width;

      c.stationId = stationId;
      c.platformId = plat.id;
      c.platformWidth = plat.width;
      c.basePos.copy(smp.pos).addScaledVector(smp.right, latOffset);
      c.pos.copy(c.basePos);
      c.targetPos.copy(c.basePos);
      c.platRight.copy(smp.right);
      c.platTan.copy(smp.tan);
      c.facingRad =
        plat.type === 'island'
          ? Math.atan2(-smp.right.x * Math.sign(latOffset || 1), -smp.right.z * Math.sign(latOffset || 1))
          : Math.atan2(-smp.right.x * wallSign, -smp.right.z * wallSign);
      c.delaySec = 0;
      c.walkPhase = (i * 1.17) % (Math.PI * 2);
      c.role = 'WAITING';
      dynActiveFlags[i] = 1;
      writeDynMatrices(c);
    }

    // Pre-stage exact `numAlight` commuters inside the arriving train!
    for (let i = 0; i < numAlight; i++) {
      const idx = DYN_MAX_BOARD + i;
      const c = dynAgents[idx]!;
      const frac = 0.06 + (i / Math.max(1, numAlight)) * 0.88;
      const smp = samplePlatAtFrac(frac);
      const latOffset =
        plat.type === 'island'
          ? (((i % 5) - 2) / 2.5) * Math.max(0.4, plat.width * 0.25)
          : wallSign * (0.12 + (i % 3) * 0.08) * plat.width;
      c.stationId = stationId;
      c.platformId = plat.id;
      c.platformWidth = plat.width;
      c.basePos.copy(smp.pos).addScaledVector(smp.right, latOffset);
      c.pos.copy(c.basePos);
      c.targetPos.copy(c.basePos);
      c.platRight.copy(smp.right);
      c.platTan.copy(smp.tan);
      c.delaySec = 0;
      c.role = 'INSIDE_TRAIN';
      dynActiveFlags[idx] = 1;
      writeDynMatrices(c);
    }
  };

  let prevStationId: string | null = null;
  let lastDoorsReady = false;
  let needsInitialPose = true;
  let lastAppliedTod: TimeOfDay | null = null;
  const activeAgentFlags = new Uint8Array(commuters.length);
  activeAgentFlags.fill(1);

  const applyTimeOfDayCrowds = (tod: TimeOfDay, elapsedSec: number) => {
    for (const [stId, list] of commutersByStation) {
      const st = stationDefById.get(stId);
      const demand = computeStationDemand(st, tod);
      const waitList = list.filter((c) => !c.isAlightPool);
      const alightList = list.filter((c) => c.isAlightPool);
      const keepWait = Math.max(1, Math.round(waitList.length * demand.crowdRatio));
      const keepAlight = Math.max(1, Math.round(alightList.length * demand.crowdRatio));
      for (let i = 0; i < waitList.length; i++) {
        const c = waitList[i]!;
        const on = i < keepWait;
        activeAgentFlags[c.index] = on ? 1 : 0;
        c.role = on ? 'WAITING' : 'INSIDE_TRAIN';
        c.pos.copy(c.basePos);
        writeAgentMatrices(c, elapsedSec);
      }
      for (let i = 0; i < alightList.length; i++) {
        const c = alightList[i]!;
        activeAgentFlags[c.index] = i < keepAlight ? 1 : 0;
        c.role = 'INSIDE_TRAIN';
        c.pos.copy(c.basePos);
        writeAgentMatrices(c, elapsedSec);
      }
    }
  };

  const resetStationAgents = (stationId: string, elapsedSec: number) => {
    const list = commutersByStation.get(stationId);
    if (!list) return false;
    for (const c of list) {
      c.pos.copy(c.basePos);
      c.targetPos.copy(c.basePos);
      c.delaySec = 0;
      c.walkPhase = (c.index * 1.17) % (Math.PI * 2);
      const isActive = activeAgentFlags[c.index] === 1;
      c.role = !isActive || c.isAlightPool ? 'INSIDE_TRAIN' : 'WAITING';
      writeAgentMatrices(c, elapsedSec);
    }
    return list.length > 0;
  };

  const stepToward3D = (c: CommuterAgent, dst: THREE.Vector3, dt: number): boolean => {
    const dx = dst.x - c.pos.x;
    const dy = dst.y - c.pos.y;
    const dz = dst.z - c.pos.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist <= 0.14) {
      c.pos.copy(dst);
      return true;
    }
    const step = Math.min(dist, c.speedMps * 0.85 * dt);
    c.pos.x += (dx / dist) * step;
    c.pos.y += (dy / dist) * step;
    c.pos.z += (dz / dist) * step;
    const horiz = Math.hypot(dx, dz);
    if (horiz > 1e-4) {
      c.facingRad = Math.atan2(dx, dz);
    }
    c.walkPhase += step * 5.8;
    return dist - step <= 0.14;
  };

  const stepToward = (c: CommuterAgent, dst: THREE.Vector3, dt: number): boolean => {
    const dx = dst.x - c.pos.x;
    const dz = dst.z - c.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= 0.12) {
      c.pos.set(dst.x, c.basePos.y, dst.z);
      return true;
    }
    const step = Math.min(dist, c.speedMps * dt);
    c.pos.x += (dx / dist) * step;
    c.pos.z += (dz / dist) * step;
    c.pos.y = c.basePos.y;
    c.facingRad = Math.atan2(dx, dz);
    c.walkPhase += step * 5.2;
    return dist - step <= 0.12;
  };

  const update = (
    dt: number,
    elapsedSec: number,
    ctx: StationTrainContext
  ) => {
    if (
      !commuterLeftLegInst ||
      !commuterRightLegInst ||
      !commuterTorsoInst ||
      !commuterHeadInst ||
      !commuterBagInst
    ) {
      return;
    }

    let dirty = false;
    let dynDirty = false;
    const todChanged = lastAppliedTod !== ctx.timeOfDay;
    if (needsInitialPose || todChanged) {
      needsInitialPose = false;
      lastAppliedTod = ctx.timeOfDay;
      applyTimeOfDayCrowds(ctx.timeOfDay, elapsedSec);
      dirty = commuters.length > 0;
    }

    if (ctx.activeStationId !== prevStationId || (todChanged && ctx.activeStationId !== null)) {
      if (prevStationId !== null) {
        dirty = resetStationAgents(prevStationId, elapsedSec) || dirty;
      }
      if (ctx.activeStationId !== null) {
        // Hide lightweight static commuters at the active station and spawn the full 1:1 dynamic crowd!
        const stStatic = commutersByStation.get(ctx.activeStationId);
        if (stStatic) {
          for (const c of stStatic) {
            c.role = 'INSIDE_TRAIN';
            writeAgentMatrices(c, elapsedSec);
          }
          dirty = true;
        }
        populateDynStationCrowd(
          ctx.activeStationId,
          ctx.activeStopEdgeId,
          ctx.targetBoardingCount,
          ctx.targetAlightingCount,
          ctx.cars
        );
        dynDirty = true;
      } else {
        hideDynCrowd();
        dynDirty = true;
      }
      prevStationId = ctx.activeStationId;
      lastDoorsReady = false;
    }

    if (ctx.activeStationId === null) {
      if (dirty) {
        commuterLeftLegInst.instanceMatrix.needsUpdate = true;
        commuterRightLegInst.instanceMatrix.needsUpdate = true;
        commuterTorsoInst.instanceMatrix.needsUpdate = true;
        commuterHeadInst.instanceMatrix.needsUpdate = true;
        commuterBagInst.instanceMatrix.needsUpdate = true;
      }
      if (dynDirty) {
        dynLeftLegInst.instanceMatrix.needsUpdate = true;
        dynRightLegInst.instanceMatrix.needsUpdate = true;
        dynTorsoInst.instanceMatrix.needsUpdate = true;
        dynHeadInst.instanceMatrix.needsUpdate = true;
        dynBagInst.instanceMatrix.needsUpdate = true;
      }
      return;
    }

    const doorsReady =
      (ctx.doorState === 'OPENING' || ctx.doorState === 'OPEN') &&
      ctx.doorProgress > 0.35 &&
      ctx.openSide !== null &&
      ctx.cars.length > 0;

    if (doorsReady && !lastDoorsReady && ctx.openSide) {
      const sideSign = ctx.openSide === 'left' ? -1 : 1;
      const scaleZ = (ctx.carLengthM - 0.55) / (18.35 - 0.55);
      const carDoorOffsets = [-5.8 * scaleZ, -1.9 * scaleZ, 1.9 * scaleZ, 5.8 * scaleZ];
      const doorways: DoorwaySlot[] = [];

      for (const car of ctx.cars) {
        _tmpCarCenter.set(car.center.x, car.center.y, car.center.z);
        _tmpCarRight.set(car.right.x, 0, car.right.z).normalize();
        _tmpCarTan.set(car.tangent.x, 0, car.tangent.z).normalize();
        const sideOutX = _tmpCarRight.x * sideSign;
        const sideOutZ = _tmpCarRight.z * sideSign;

        for (const dz of carDoorOffsets) {
          const doorPos = _tmpCarCenter
            .clone()
            .addScaledVector(_tmpCarRight, sideSign * (ctx.carWidthM * 0.5 + 0.04))
            .addScaledVector(_tmpCarTan, -dz);
          const thresholdPos = doorPos
            .clone()
            .addScaledVector(_tmpCarRight, sideSign * 0.72);
          const insidePos = doorPos
            .clone()
            .addScaledVector(_tmpCarRight, -sideSign * 1.12);
          doorways.push({
            doorPos,
            thresholdPos,
            insidePos,
            carCenter: _tmpCarCenter.clone(),
            sideNormalX: sideOutX,
            sideNormalZ: sideOutZ,
            carTanX: _tmpCarTan.x,
            carTanZ: _tmpCarTan.z,
            platY: car.center.y + 1.12,
          });
        }
      }

      const findNearestDoorwayFor = (c: CommuterAgent): DoorwaySlot | null => {
        let best: DoorwaySlot | null = null;
        let bestDist = Infinity;
        for (const dw of doorways) {
          const d = Math.hypot(c.basePos.x - dw.thresholdPos.x, c.basePos.z - dw.thresholdPos.z);
          if (d < bestDist) {
            bestDist = d;
            best = dw;
          }
        }
        return best;
      };

      const waveSpanSec = Math.max(2.5, (ctx.boardingRequiredSec || 12) - 4.0);
      let activeBoardTotal = 0;
      let activeAlightTotal = 0;
      for (let i = 0; i < DYN_POOL_SIZE; i++) {
        if (dynActiveFlags[i] !== 1) continue;
        if (i < DYN_MAX_BOARD) activeBoardTotal++;
        else activeAlightTotal++;
      }
      activeBoardTotal = Math.max(1, activeBoardTotal);
      activeAlightTotal = Math.max(1, activeAlightTotal);

      let boardSlotIdx = 0;
      let alightSlotIdx = 0;
      for (let i = 0; i < DYN_POOL_SIZE; i++) {
        if (dynActiveFlags[i] !== 1) continue;
        const c = dynAgents[i]!;
        if (c.isAlightPool) {
          if (doorways.length === 0) continue;
          const slot = alightSlotIdx++;
          // Evenly pour alighting commuters out of EVERY doorway across all 10 cars!
          const dw = doorways[slot % doorways.length]!;
          const platY = c.basePos.y;
          c.thresholdPos.set(dw.thresholdPos.x, platY, dw.thresholdPos.z);
          c.insidePos.set(dw.insidePos.x, platY, dw.insidePos.z);

          // Route departing commuters directly to the nearest platform staircase foot, then UP/DOWN the stairs to exit!
          const stairs = platformStairs.get(c.platformId);
          let nearestStair: { footPos: THREE.Vector3; exitPos: THREE.Vector3 } | null = null;
          if (stairs && stairs.length > 0) {
            let bestSd = Infinity;
            for (const stItem of stairs) {
              const sd = Math.hypot(
                stItem.footPos.x - dw.thresholdPos.x,
                stItem.footPos.z - dw.thresholdPos.z
              );
              if (sd < bestSd) {
                bestSd = sd;
                nearestStair = stItem;
              }
            }
          }
          if (nearestStair) {
            const laneJitter = ((slot % 3) - 1) * 0.34;
            c.targetPos
              .copy(nearestStair.footPos)
              .addScaledVector(c.platRight, laneJitter);
            c.targetPos.y = platY;
            c.stairExitPos
              .copy(nearestStair.exitPos)
              .addScaledVector(c.platRight, laneJitter);
            c.hasStairExit = true;
          } else {
            const disperseLat = 1.4 + (slot % 4) * 0.45;
            const disperseTan = ((slot % 5) - 2) * 2.4;
            c.targetPos
              .set(dw.thresholdPos.x, platY, dw.thresholdPos.z)
              .addScaledVector(new THREE.Vector3(dw.sideNormalX, 0, dw.sideNormalZ), disperseLat)
              .addScaledVector(c.platTan, disperseTan);
            c.hasStairExit = false;
          }
          c.pos.copy(c.insidePos);
          c.facingRad = Math.atan2(dw.sideNormalX, dw.sideNormalZ);
          c.delaySec = (slot / activeAlightTotal) * (waveSpanSec * 0.55);
          c.role = 'ALIGHTING_STEP_OUT';
        } else if (c.role === 'WAITING') {
          const dw = findNearestDoorwayFor(c);
          if (!dw) continue;
          const slot = boardSlotIdx++;
          c.thresholdPos.set(dw.thresholdPos.x, c.basePos.y, dw.thresholdPos.z);
          c.insidePos.set(dw.insidePos.x, c.basePos.y, dw.insidePos.z);
          c.delaySec = 0.6 + (slot / activeBoardTotal) * (waveSpanSec * 0.85);
          c.role = 'BOARDING_TO_DOOR';
        }
      }
    } else if (!doorsReady && lastDoorsReady) {
      for (let i = 0; i < DYN_POOL_SIZE; i++) {
        if (dynActiveFlags[i] !== 1) continue;
        const c = dynAgents[i]!;
        if (c.role === 'BOARDING_TO_DOOR') {
          c.delaySec = 0;
          c.role = 'RETURNING_WAIT';
        }
      }
    }
    lastDoorsReady = doorsReady;

    const stepDt = Math.max(0, Math.min(0.1, dt));
    for (let i = 0; i < DYN_POOL_SIZE; i++) {
      if (dynActiveFlags[i] !== 1) continue;
      const c = dynAgents[i]!;
      if (c.role === 'INSIDE_TRAIN') {
        continue;
      }
      if (c.role === 'WAITING') {
        const anchor = c.isAlightPool ? c.targetPos : c.basePos;
        const sway = Math.sin(elapsedSec * 1.1 + c.phaseOffset) * 0.025;
        _tmpVec.copy(anchor).addScaledVector(c.platTan, sway);
        c.pos.copy(_tmpVec);
        writeDynMatrices(c);
        dynDirty = true;
        continue;
      }

      if (c.delaySec > 0) {
        c.delaySec = Math.max(0, c.delaySec - stepDt);
        writeDynMatrices(c);
        dynDirty = true;
        continue;
      }

      if (c.role === 'BOARDING_TO_DOOR') {
        if (stepToward(c, c.thresholdPos, stepDt)) {
          c.role = 'BOARDING_STEP_IN';
        }
      } else if (c.role === 'BOARDING_STEP_IN') {
        if (stepToward(c, c.insidePos, stepDt)) {
          c.role = 'INSIDE_TRAIN';
        }
      } else if (c.role === 'ALIGHTING_STEP_OUT') {
        if (stepToward(c, c.thresholdPos, stepDt)) {
          c.role = 'DISPERSING';
        }
      } else if (c.role === 'DISPERSING') {
        if (stepToward(c, c.targetPos, stepDt)) {
          if (c.hasStairExit) {
            c.role = 'CLIMBING_STAIRS';
          } else {
            c.role = 'WAITING';
          }
        }
      } else if (c.role === 'CLIMBING_STAIRS') {
        if (stepToward3D(c, c.stairExitPos, stepDt)) {
          // Exited cleanly up/down the stairs into the mezzanine!
          c.role = 'INSIDE_TRAIN';
        }
      } else if (c.role === 'RETURNING_WAIT') {
        if (stepToward(c, c.basePos, stepDt)) {
          c.role = 'WAITING';
        }
      }

      writeDynMatrices(c);
      dynDirty = true;
    }

    if (dirty) {
      commuterLeftLegInst.instanceMatrix.needsUpdate = true;
      commuterRightLegInst.instanceMatrix.needsUpdate = true;
      commuterTorsoInst.instanceMatrix.needsUpdate = true;
      commuterHeadInst.instanceMatrix.needsUpdate = true;
      commuterBagInst.instanceMatrix.needsUpdate = true;
    }
    if (dynDirty) {
      dynLeftLegInst.instanceMatrix.needsUpdate = true;
      dynRightLegInst.instanceMatrix.needsUpdate = true;
      dynTorsoInst.instanceMatrix.needsUpdate = true;
      dynHeadInst.instanceMatrix.needsUpdate = true;
      dynBagInst.instanceMatrix.needsUpdate = true;
    }
  };

  return { group, update };
}
