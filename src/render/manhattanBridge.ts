import * as THREE from 'three';
import type { CorridorNetwork, TimeOfDay } from '../sim/types.ts';
import { getSkyscraperFacadeTexture } from './textures.ts';

export interface BridgeTrafficCar {
  mesh: THREE.Mesh;
  alongM: number;
  laneOffset: number;
  speedMps: number;
}

export interface BuiltManhattanBridge {
  group: THREE.Group;
  skyMesh: THREE.Mesh;
  waterMesh: THREE.Mesh;
  landMeshes: THREE.Mesh[];
  skylineDayMesh: THREE.Mesh;
  skylineNightMesh: THREE.Mesh;
  setTimeOfDay: (mode: TimeOfDay) => void;
  update: (dt: number, elapsedSec: number) => void;
}

export function buildManhattanBridgeWorld(network: CorridorNetwork): BuiltManhattanBridge {
  const group = new THREE.Group();
  group.name = 'manhattan-bridge-world';

  const spec = network.bridgeSpec;
  const mid = new THREE.Vector3(spec.midSpan.x, 0, spec.midSpan.z);
  const axis = new THREE.Vector3(spec.axisTangent.x, 0, spec.axisTangent.z).normalize();
  const right = new THREE.Vector3(spec.axisRight.x, 0, spec.axisRight.z).normalize();
  const up = new THREE.Vector3(0, 1, 0);

  const bridgeElevation = (alongM: number): number => {
    const absM = Math.abs(alongM);
    const crestHalf = 240;
    const slope = 0.033;
    if (absM <= crestHalf) {
      const c = slope / (2 * crestHalf);
      return 41.5 - c * absM * absM;
    }
    const yAtJoin = 41.5 - (slope * crestHalf) / 2;
    return yAtJoin - (absM - crestHalf) * slope;
  };

  const bridgePos = (alongM: number, latOffset: number, yVal: number): THREE.Vector3 => {
    return mid
      .clone()
      .addScaledVector(axis, alongM)
      .addScaledVector(right, latOffset)
      .add(new THREE.Vector3(0, yVal, 0));
  };

  // Materials
  const mbBlueMat = new THREE.MeshStandardMaterial({
    color: 0x3b6998, // Authentic Manhattan Bridge Blue
    metalness: 0.55,
    roughness: 0.48,
  });
  const deckSteelMat = new THREE.MeshStandardMaterial({
    color: 0x2a333f,
    metalness: 0.5,
    roughness: 0.65,
  });
  const roadMat = new THREE.MeshStandardMaterial({
    color: 0x2b2d31,
    roughness: 0.9,
  });
  const stoneMat = new THREE.MeshStandardMaterial({
    color: 0x9c9588,
    roughness: 0.9,
  });
  const cableMat = new THREE.MeshStandardMaterial({
    color: 0xc8cfd8,
    metalness: 0.72,
    roughness: 0.35,
  });

  // 1. Sky Dome
  const skyGeo = new THREE.SphereGeometry(3200, 24, 16);
  const skyMat = new THREE.MeshBasicMaterial({
    color: 0x7cb9e8,
    side: THREE.BackSide,
    fog: false,
  });
  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  group.add(skyMesh);

  // 2. East River Water (Y = 0) & Manhattan / Brooklyn / Queens Embankment Land Masses
  const waterGeo = new THREE.PlaneGeometry(5400, 9500, 1, 1);
  waterGeo.rotateX(-Math.PI / 2);
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x16425b,
    metalness: 0.65,
    roughness: 0.25,
  });
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.set(500, 0, -2500);
  group.add(waterMesh);

  // Shoreline ground slabs behind the East River channel (top at Y = +0.05m, clear below bridge portal emergence)
  const landMat = new THREE.MeshStandardMaterial({ color: 0x2d3136, roughness: 0.95 });
  const manhLand = new THREE.Mesh(new THREE.BoxGeometry(3600, 3.0, 2800), landMat);
  manhLand.position.copy(bridgePos(-1820, 0, -1.45));
  manhLand.lookAt(bridgePos(-1820, 0, -1.45).add(axis));
  group.add(manhLand);

  const bkLand = new THREE.Mesh(new THREE.BoxGeometry(3600, 3.0, 2800), landMat);
  bkLand.position.copy(bridgePos(1820, 0, -1.45));
  bkLand.lookAt(bridgePos(1820, 0, -1.45).add(axis));
  group.add(bkLand);

  // Extended Queens ground plain under the elevated 7 line (LIC -> Flushing)
  const queensLandGeo = new THREE.PlaneGeometry(15000, 11000, 1, 1);
  queensLandGeo.rotateX(-Math.PI / 2);
  const queensLand = new THREE.Mesh(queensLandGeo, landMat);
  queensLand.position.set(10100, -0.25, -4000);
  group.add(queensLand);
  const landMeshes = [manhLand, bkLand, queensLand];

  // 3. Bridge Lower Deck (Center 3-Lane Roadway + Track Stringers + Upper Deck Canopy)
  const segLen = 22;
  const deckRoadTransforms: THREE.Matrix4[] = [];
  const deckUpperTransforms: THREE.Matrix4[] = [];
  const trackBedTransforms: THREE.Matrix4[] = [];
  const trussPostTransforms: THREE.Matrix4[] = [];
  const trussDiagTransforms: THREE.Matrix4[] = [];

  for (let m = -880; m <= 940; m += segLen) {
    const y0 = bridgeElevation(m);
    const y1 = bridgeElevation(m + segLen);
    const yMid = (y0 + y1) * 0.5;
    const slopeAngle = Math.atan2(y1 - y0, segLen);
    const tanSlope = axis.clone().multiplyScalar(Math.cos(slopeAngle)).addScaledVector(up, Math.sin(slopeAngle)).normalize();
    const realUp = new THREE.Vector3().crossVectors(right, tanSlope).normalize();
    const basis = new THREE.Matrix4().makeBasis(right, realUp, tanSlope.clone().negate());

    // Central roadway slab (-7.0m .. +7.0m)
    const rMat = basis.clone().setPosition(bridgePos(m + segLen * 0.5, 0, yMid - 0.35));
    deckRoadTransforms.push(rMat);

    // Upper vehicular deck overhead (+7.2m above lower tracks)
    const uMat = basis.clone().setPosition(bridgePos(m + segLen * 0.5, 0, yMid + 7.2));
    deckUpperTransforms.push(uMat);

    // North (-12.5m) and South (+12.5m) subway track girders
    trackBedTransforms.push(basis.clone().setPosition(bridgePos(m + segLen * 0.5, -12.5, yMid - 0.35)));
    trackBedTransforms.push(basis.clone().setPosition(bridgePos(m + segLen * 0.5, 12.5, yMid - 0.35)));

    // 4 planes of Warren stiffening trusses flanking North & South subway lines
    for (const lat of [-17.4, -7.7, 7.7, 17.4]) {
      const pPos = bridgePos(m, lat, y0 + 3.4);
      const pMat = new THREE.Matrix4().makeBasis(right, up, axis.clone().negate()).setPosition(pPos);
      trussPostTransforms.push(pMat);

      // Diagonal truss member
      const dPos = bridgePos(m + segLen * 0.5, lat, yMid + 3.4);
      const dDir = bridgePos(m + segLen, lat, y1 + 6.8).sub(bridgePos(m, lat, y0)).normalize();
      const dSide = new THREE.Vector3().crossVectors(dDir, right).normalize();
      const dMat = new THREE.Matrix4().makeBasis(right, dSide, dDir).setPosition(dPos);
      trussDiagTransforms.push(dMat);
    }
  }

  const addInstanced = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    matrices: THREE.Matrix4[]
  ) => {
    if (matrices.length === 0) return;
    const inst = new THREE.InstancedMesh(geo, mat, matrices.length);
    for (let i = 0; i < matrices.length; i++) inst.setMatrixAt(i, matrices[i]!);
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.frustumCulled = false;
    group.add(inst);
  };

  addInstanced(new THREE.BoxGeometry(14.0, 0.55, segLen + 0.5), roadMat, deckRoadTransforms);
  addInstanced(new THREE.BoxGeometry(15.2, 0.65, segLen + 0.5), deckSteelMat, deckUpperTransforms);
  addInstanced(new THREE.BoxGeometry(9.2, 0.5, segLen + 0.5), deckSteelMat, trackBedTransforms);
  addInstanced(new THREE.BoxGeometry(0.42, 7.2, 0.42), mbBlueMat, trussPostTransforms);
  addInstanced(new THREE.BoxGeometry(0.28, 0.28, segLen * 1.15), mbBlueMat, trussDiagTransforms);

  // 4. Two 102m Iconic Suspension Towers at +/- 440m
  const buildSuspensionTower = (alongM: number) => {
    const tower = new THREE.Group();
    const deckY = bridgeElevation(alongM);
    const towerTop = 102.4;

    // Granite pier base in river
    const pier = new THREE.Mesh(new THREE.BoxGeometry(44, 14, 14), stoneMat);
    pier.position.set(0, 6, 0);
    tower.add(pier);

    // 4 heavy steel tower legs across bridge width (-17.4, -7.7, +7.7, +17.4)
    for (const lat of [-17.4, -7.7, 7.7, 17.4]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(2.6, towerTop, 4.2), mbBlueMat);
      leg.position.set(lat, towerTop * 0.5, 0);
      tower.add(leg);

      // Decorative crown finial
      const cap = new THREE.Mesh(new THREE.ConeGeometry(2.4, 7.5, 4), mbBlueMat);
      cap.rotation.y = Math.PI / 4;
      cap.position.set(lat, towerTop + 3.7, 0);
      tower.add(cap);
    }

    // Horizontal cross-portal beams & arched steel braces
    for (const h of [deckY - 1.5, deckY + 8.5, 62, 84, towerTop - 4]) {
      const cross = new THREE.Mesh(new THREE.BoxGeometry(38, 3.8, 3.6), mbBlueMat);
      cross.position.set(0, h, 0);
      tower.add(cross);
    }

    const pos = bridgePos(alongM, 0, 0);
    tower.position.copy(pos);
    tower.lookAt(pos.clone().add(axis));
    group.add(tower);
  };
  buildSuspensionTower(-440);
  buildSuspensionTower(440);

  // 5. Massive Masonry Cable Anchorages / Portals at +/- 880m
  const buildAnchorage = (alongM: number) => {
    const anch = new THREE.Group();
    const deckY = bridgeElevation(alongM);
    // Flanking stone buttresses + overhead portal arch leaving clear openings for all 4 tracks & roadway
    for (const lat of [-20.5, 0, 20.5]) {
      const w = lat === 0 ? 15 : 5;
      const pier = new THREE.Mesh(new THREE.BoxGeometry(w, deckY + 14, 28), stoneMat);
      pier.position.set(lat, (deckY + 14) * 0.5, 0);
      anch.add(pier);
    }
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(46, 8, 28), stoneMat);
    lintel.position.set(0, deckY + 11, 0);
    anch.add(lintel);

    const pos = bridgePos(alongM, 0, 0);
    anch.position.copy(pos);
    anch.lookAt(pos.clone().add(axis));
    group.add(anch);
  };
  buildAnchorage(-880);
  buildAnchorage(880);

  // 6. 4 Sweeping Main Catenary Cables + Vertical Suspender Ropes
  const cableYAt = (m: number): number => {
    const am = Math.abs(m);
    if (am <= 440) {
      // Main span catenary: 48.5m at mid-span (0m) -> 102.4m at tower (440m)
      const u = am / 440;
      return 48.5 + (102.4 - 48.5) * u * u;
    }
    // Side span catenary: 102.4m at tower (440m) -> 26m at anchorage (880m)
    const u = (am - 440) / 440;
    return 102.4 - (102.4 - 26) * Math.pow(u, 1.35);
  };

  const suspenderMatrices: THREE.Matrix4[] = [];
  for (const lat of [-17.4, -7.7, 7.7, 17.4]) {
    const curvePts: THREE.Vector3[] = [];
    for (let m = -880; m <= 880; m += 20) {
      curvePts.push(bridgePos(m, lat, cableYAt(m)));
    }
    const curve = new THREE.CatmullRomCurve3(curvePts);
    const tubeGeo = new THREE.TubeGeometry(curve, 64, 0.34, 6, false);
    group.add(new THREE.Mesh(tubeGeo, cableMat));

    for (let m = -860; m <= 860; m += 22) {
      if (Math.abs(Math.abs(m) - 440) < 12) continue;
      const topY = cableYAt(m);
      const botY = bridgeElevation(m) + 6.5;
      const h = Math.max(1, topY - botY);
      const sMat = new THREE.Matrix4().makeScale(1, h, 1);
      sMat.setPosition(bridgePos(m, lat, botY + h * 0.5));
      suspenderMatrices.push(sMat);
    }
  }
  addInstanced(new THREE.CylinderGeometry(0.06, 0.06, 1, 5), cableMat, suspenderMatrices);

  // 7. Animated Roadway Traffic (NYC Yellow Cabs & Cars on Lower Roadway)
  const trafficCars: BridgeTrafficCar[] = [];
  const cabGeo = new THREE.BoxGeometry(1.9, 1.45, 4.4);
  const cabMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.4 });
  const darkCarMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5 });
  for (let i = 0; i < 18; i++) {
    const dir = i % 2 === 0 ? 1 : -1;
    const laneOffset = dir > 0 ? 3.2 : -3.2;
    const alongM = -840 + i * 95;
    const mesh = new THREE.Mesh(cabGeo, i % 3 === 0 ? darkCarMat : cabMat);
    group.add(mesh);
    trafficCars.push({
      mesh,
      alongM,
      laneOffset,
      speedMps: dir * (14 + (i % 4) * 2.2),
    });
  }

  // 8. Brooklyn Bridge Silhouette Landmark (~750m southwest of Manhattan Bridge)
  const bbGroup = new THREE.Group();
  const bbN = new THREE.Vector3(spec.brooklynBridgeAnchorNorth.x, 0, spec.brooklynBridgeAnchorNorth.z);
  const bbS = new THREE.Vector3(spec.brooklynBridgeAnchorSouth.x, 0, spec.brooklynBridgeAnchorSouth.z);
  const bbCenter = bbN.clone().add(bbS).multiplyScalar(0.5);
  const bbDir = bbS.clone().sub(bbN).normalize();
  const bbSpanLen = bbN.distanceTo(bbS);

  const bbDeck = new THREE.Mesh(new THREE.BoxGeometry(26, 2.2, bbSpanLen * 1.45), stoneMat);
  bbDeck.position.set(0, 36, 0);
  bbGroup.add(bbDeck);

  for (const tOff of [-bbSpanLen * 0.34, bbSpanLen * 0.34]) {
    const tower = new THREE.Mesh(new THREE.BoxGeometry(34, 84, 9), stoneMat);
    tower.position.set(0, 42, tOff);
    bbGroup.add(tower);
  }
  bbGroup.position.copy(bbCenter);
  bbGroup.lookAt(bbCenter.clone().add(bbDir));
  group.add(bbGroup);

  // 9. Batched 750 Real OSM Skyline Buildings (Single Merged Draw Call!)
  const mergeBuildings = (nightMode: boolean): THREE.Mesh => {
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const tmpCol = new THREE.Color();

    for (const b of network.skylineBuildings) {
      const fp = b.footprint;
      if (fp.length < 3) continue;
      tmpCol.set(b.color);
      if (nightMode) {
        tmpCol.multiplyScalar(0.85);
      }
      const h = b.height;
      const baseY = 1.2;

      for (let i = 0; i < fp.length; i++) {
        const [x0, z0] = fp[i]!;
        const [x1, z1] = fp[(i + 1) % fp.length]!;
        const dx = x1 - x0;
        const dz = z1 - z0;
        const w = Math.hypot(dx, dz);
        if (w < 0.5) continue;
        const nx = dz / w;
        const nz = -dx / w;
        const vBase = pos.length / 3;
        pos.push(
          x0, baseY, z0,
          x1, baseY, z1,
          x1, baseY + h, z1,
          x0, baseY + h, z0
        );
        norm.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
        const uRepeat = Math.max(1, w / 14);
        const vRepeat = Math.max(1, h / 28);
        uv.push(0, 0, uRepeat, 0, uRepeat, vRepeat, 0, vRepeat);
        for (let k = 0; k < 4; k++) col.push(tmpCol.r, tmpCol.g, tmpCol.b);
        idx.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
      }

      // Simple flat roof cap (triangle fan)
      const roofBase = pos.length / 3;
      const [rx0, rz0] = fp[0]!;
      let cx = 0;
      let cz = 0;
      for (const [px, pz] of fp) {
        cx += px;
        cz += pz;
      }
      cx /= fp.length;
      cz /= fp.length;
      pos.push(cx, baseY + h, cz);
      norm.push(0, 1, 0);
      uv.push(0.5, 0.5);
      col.push(tmpCol.r * 0.75, tmpCol.g * 0.75, tmpCol.b * 0.75);
      for (let i = 0; i < fp.length; i++) {
        const [px, pz] = fp[i]!;
        pos.push(px, baseY + h, pz);
        norm.push(0, 1, 0);
        uv.push(0, 0);
        col.push(tmpCol.r * 0.75, tmpCol.g * 0.75, tmpCol.b * 0.75);
      }
      for (let i = 0; i < fp.length; i++) {
        const a = roofBase + 1 + i;
        const bIdx = roofBase + 1 + ((i + 1) % fp.length);
        idx.push(roofBase, a, bIdx);
      }
      void rx0;
      void rz0;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeBoundingSphere();

    const mat = new THREE.MeshStandardMaterial({
      map: getSkyscraperFacadeTexture(nightMode),
      vertexColors: true,
      roughness: nightMode ? 0.65 : 0.62,
      emissive: nightMode ? new THREE.Color(0x282112) : new THREE.Color(0x2a3542),
      emissiveMap: getSkyscraperFacadeTexture(nightMode),
      emissiveIntensity: nightMode ? 0.85 : 0.38,
    });
    return new THREE.Mesh(geo, mat);
  };

  const skylineDayMesh = mergeBuildings(false);
  const skylineNightMesh = mergeBuildings(true);
  skylineNightMesh.visible = false;
  group.add(skylineDayMesh, skylineNightMesh);

  const setTimeOfDay = (mode: TimeOfDay) => {
    const isNight = mode === 'night';
    skylineDayMesh.visible = !isNight;
    skylineNightMesh.visible = isNight;

    if (mode === 'am_rush') {
      skyMat.color.setHex(0x8ec5ea);
      waterMat.color.setHex(0x1b4b68);
    } else if (mode === 'day') {
      skyMat.color.setHex(0x7cb9e8);
      waterMat.color.setHex(0x16425b);
    } else if (mode === 'pm_rush') {
      skyMat.color.setHex(0xd97b48);
      waterMat.color.setHex(0x28344e);
    } else {
      skyMat.color.setHex(0x090e1c);
      waterMat.color.setHex(0x091624);
    }
  };

  const update = (dt: number, elapsedSec: number) => {
    for (const car of trafficCars) {
      car.alongM += car.speedMps * dt;
      if (car.alongM > 900) car.alongM = -880;
      if (car.alongM < -880) car.alongM = 900;
      const y = bridgeElevation(car.alongM) + 0.72;
      const p = bridgePos(car.alongM, car.laneOffset, y);
      car.mesh.position.copy(p);
      const fwd = car.speedMps >= 0 ? axis : axis.clone().negate();
      car.mesh.lookAt(p.clone().add(fwd));
    }
    // Subtle river shimmer
    waterMesh.position.y = Math.sin(elapsedSec * 0.8) * 0.08;
  };

  return {
    group,
    skyMesh,
    waterMesh,
    landMeshes,
    skylineDayMesh,
    skylineNightMesh,
    setTimeOfDay,
    update,
  };
}
