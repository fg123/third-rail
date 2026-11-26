import * as THREE from 'three';
import type { CarTransform, DoorSide } from '../sim/types.ts';
import { R160_SPEC } from '../sim/trainPhysics.ts';
import {
  getCarDoorTexture,
  getCarInteriorDoorwayTexture,
  getCarSideTexture,
  getStainlessBodyTexture,
} from './textures.ts';
import { getFleetSpecForRoute, type FleetClass } from './fleetCatalog.ts';

export interface ConsistMeshHandle {
  group: THREE.Group;
  carCount: number;
  bodyInst: THREE.InstancedMesh;
  roofInst: THREE.InstancedMesh;
  truckInst: THREE.InstancedMesh;
  wheelInst: THREE.InstancedMesh;
  doorsInst: THREE.InstancedMesh;
  doorwayBackingInst?: THREE.InstancedMesh;
  leadFrontGroup: THREE.Group;
  tailBackGroup: THREE.Group;
  carWidthM: number;
  scaleZ: number;
  isPlayer: boolean;
}

function mergeBufferGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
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
      norm.push(nAttr ? nAttr.getX(i) : 0, nAttr ? nAttr.getY(i) : 1, nAttr ? nAttr.getZ(i) : 0);
      uv.push(uAttr ? uAttr.getX(i) : 0, uAttr ? uAttr.getY(i) : 0);
    }
    if (gIdx) {
      for (let i = 0; i < gIdx.count; i++) {
        idx.push(gIdx.getX(i) + vOffset);
      }
    } else {
      for (let i = 0; i < pAttr.count; i++) {
        idx.push(vOffset + i);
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

function remapUVs(
  geo: THREE.BufferGeometry,
  u0: number,
  u1: number,
  v0: number,
  v1: number
): THREE.BufferGeometry {
  const uv = geo.getAttribute('uv');
  if (uv) {
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i);
      const v = uv.getY(i);
      uv.setXY(i, u0 + u * (u1 - u0), v0 + v * (v1 - v0));
    }
  }
  return geo;
}

/**
 * Builds an exterior car shell with 4 physical open doorway cutouts on both sides (+X and -X),
 * while preserving exact 1:1 UV coordinates onto getCarSideTexture(routeId) across all 5 window-bay piers
 * and the continuous upper header beam! When the sliding door leaves part, you look genuinely INSIDE
 * the hollow 3D car interior instead of hitting a flat exterior box face.
 */
function buildHollowCarBodyWithDoorCutouts(
  W: number,
  H: number,
  L: number,
  scaleZ: number
): THREE.BufferGeometry {
  const halfH = H * 0.5;
  const halfL = L * 0.5;
  const doorH = 1.94;
  const headerH = H - doorH; // 0.81m upper header above doorways
  const doorCutHalfW = 0.54; // 1.08m clear doorway cutout width
  const dzs = [-5.8 * scaleZ, -1.9 * scaleZ, 1.9 * scaleZ, 5.8 * scaleZ];

  const zBounds = [
    -halfL,
    dzs[0]! - doorCutHalfW,
    dzs[0]! + doorCutHalfW,
    dzs[1]! - doorCutHalfW,
    dzs[1]! + doorCutHalfW,
    dzs[2]! - doorCutHalfW,
    dzs[2]! + doorCutHalfW,
    dzs[3]! - doorCutHalfW,
    dzs[3]! + doorCutHalfW,
    halfL,
  ];

  const parts: THREE.BufferGeometry[] = [];
  const vSplit = doorH / H; // 1.94 / 2.75 = 0.70545

  // 1. Continuous upper header & roofline fascia spanning full length L above the 4 doorways
  const headerBox = new THREE.BoxGeometry(W, headerH, L).translate(0, halfH - headerH * 0.5, 0);
  const hNorm = headerBox.getAttribute('normal');
  const hUv = headerBox.getAttribute('uv');
  for (let i = 0; i < hUv.count; i++) {
    if (Math.abs(hNorm.getX(i)) > 0.5) {
      // Side faces (+X and -X): map V to top portion [vSplit .. 1.0] of getCarSideTexture
      const u = hUv.getX(i);
      const v = hUv.getY(i);
      hUv.setXY(i, u, vSplit + v * (1 - vSplit));
    }
  }
  parts.push(headerBox);

  // 2. 5 solid window-bay piers between and outside the 4 doorway cutouts (y = -halfH .. -halfH + doorH)
  const pierRanges: Array<[number, number]> = [
    [zBounds[0]!, zBounds[1]!],
    [zBounds[2]!, zBounds[3]!],
    [zBounds[4]!, zBounds[5]!],
    [zBounds[6]!, zBounds[7]!],
    [zBounds[8]!, zBounds[9]!],
  ];

  const wallThick = 0.085;
  for (const [z0, z1] of pierRanges) {
    const segLen = z1 - z0;
    const zMid = (z0 + z1) * 0.5;
    for (const xSign of [-1, 1]) {
      const pier = new THREE.BoxGeometry(wallThick, doorH, segLen).translate(
        xSign * (W * 0.5 - wallThick * 0.5),
        -halfH + doorH * 0.5,
        zMid
      );
      const pPos = pier.getAttribute('position');
      const pNorm = pier.getAttribute('normal');
      const pUv = pier.getAttribute('uv');
      for (let i = 0; i < pUv.count; i++) {
        const nx = pNorm.getX(i);
        if (Math.abs(nx) > 0.5 && nx * xSign > 0) {
          const z = pPos.getZ(i);
          const y = pPos.getY(i);
          const u = nx > 0 ? 1 - (z + halfL) / L : (z + halfL) / L;
          const v = (y + halfH) / H;
          pUv.setXY(i, u, v);
        } else {
          // Dark doorway jamb face / inner pocket face
          pUv.setXY(i, 0.5, 0.01);
        }
      }
      parts.push(pier);
    }
  }

  // Front & rear exterior car-end bulkhead walls (z = ±halfL)
  for (const zSign of [-1, 1]) {
    const endWall = new THREE.BoxGeometry(W, doorH, 0.14).translate(
      0,
      -halfH + doorH * 0.5,
      zSign * (halfL - 0.07)
    );
    remapUVs(endWall, 0.01, 0.04, 0.3, 0.7);
    parts.push(endWall);
  }

  // 3. Thin bottom threshold sill beam under all 4 doorways so car bottom is sealed
  const sillBox = new THREE.BoxGeometry(W, 0.08, L).translate(0, -halfH + 0.04, 0);
  remapUVs(sillBox, 0.45, 0.55, 0.005, 0.02);
  parts.push(sillBox);

  return mergeBufferGeometries(parts);
}

/**
 * Builds the full 3D walk-in interior cabin of a subway car (1 instanced mesh per car):
 * - 3D recessed speckled floor + yellow doorway safety thresholds across full car width
 * - 3D illuminated overhead ceiling & advertising coves
 * - 3D inner opposite-side cabin walls (`X = ±(W * 0.5 - 0.14)`) with windows & door pockets
 * - 3D MTA Blue contoured fiberglass longitudinal bench seats (`L-shaped` cushion + backrest + dark pedestal)
 *   placed along all 5 window bays on both sides of the car
 * - 3D brushed stainless windscreen partitions flanking every doorway
 * - 3D vertical stainless-steel grab stanchion poles and overhead straphanger handrails down the center aisle!
 */
function buildFullCarInteriorGeometry(
  W: number,
  H: number,
  L: number,
  scaleZ: number
): THREE.BufferGeometry {
  const halfH = H * 0.5;
  const halfL = L * 0.5;
  const doorH = 1.94;
  const doorCutHalfW = 0.54;
  const dzs = [-5.8 * scaleZ, -1.9 * scaleZ, 1.9 * scaleZ, 5.8 * scaleZ];

  const zBounds = [
    -halfL + 0.15,
    dzs[0]! - doorCutHalfW,
    dzs[0]! + doorCutHalfW,
    dzs[1]! - doorCutHalfW,
    dzs[1]! + doorCutHalfW,
    dzs[2]! - doorCutHalfW,
    dzs[2]! + doorCutHalfW,
    dzs[3]! - doorCutHalfW,
    dzs[3]! + doorCutHalfW,
    halfL - 0.15,
  ];
  const bayRanges: Array<[number, number]> = [
    [zBounds[0]!, zBounds[1]!],
    [zBounds[2]!, zBounds[3]!],
    [zBounds[4]!, zBounds[5]!],
    [zBounds[6]!, zBounds[7]!],
    [zBounds[8]!, zBounds[9]!],
  ];

  // UV Atlas Quadrants in getCarInteriorDoorwayTexture() (512x512):
  // - Wall/Windows (TL): u [0.02..0.48], v [0.52..0.98]
  // - MTA Blue Bench Seats (TR top): u [0.52..0.98], v [0.76..0.98]
  // - Brushed Stainless Steel Poles/Windscreens (TR bottom): u [0.52..0.98], v [0.52..0.72]
  // - Charcoal Speckled Floor (BL): u [0.02..0.48], v [0.08..0.48]
  // - Yellow Threshold Strip (BL bottom): u [0.02..0.48], v [0.01..0.05]
  // - Lit Warm Ceiling Diffuser (BR): u [0.52..0.98], v [0.04..0.48]
  const parts: THREE.BufferGeometry[] = [];

  // 1. 3D Interior Floor Slab (charcoal speckled rubber floor)
  parts.push(
    remapUVs(
      new THREE.BoxGeometry(W - 0.1, 0.08, L - 0.2).translate(0, -halfH + 0.06, 0),
      0.04,
      0.46,
      0.1,
      0.46
    )
  );

  // 2. 3D Yellow Tactile Threshold Sill Plates right at all 8 doorway openings
  for (const xSign of [-1, 1]) {
    for (const dz of dzs) {
      parts.push(
        remapUVs(
          new THREE.BoxGeometry(0.16, 0.03, doorCutHalfW * 1.95).translate(
            xSign * (W * 0.5 - 0.09),
            -halfH + 0.105,
            dz
          ),
          0.05,
          0.45,
          0.01,
          0.045
        )
      );
    }
  }

  // 3. 3D Illuminated Interior Ceiling Vault & Twin Fluorescent Light Diffusers
  parts.push(
    remapUVs(
      new THREE.BoxGeometry(W - 0.16, 0.08, L - 0.24).translate(
        0,
        -halfH + doorH + 0.18,
        0
      ),
      0.54,
      0.96,
      0.06,
      0.46
    )
  );

  // 4. 3D Inner Cabin End Bulkheads (front & rear car bulkheads with storm doors)
  for (const zEnd of [-halfL + 0.14, halfL - 0.14]) {
    parts.push(
      remapUVs(
        new THREE.BoxGeometry(W - 0.18, doorH + 0.18, 0.12).translate(
          0,
          -halfH + (doorH + 0.18) * 0.5,
          zEnd
        ),
        0.04,
        0.46,
        0.54,
        0.96
      )
    );
  }

  // 5. 3D Longitudinal MTA Blue Fiberglass Bench Seats, Inner Wall Panels & Stainless Windscreen Partitions
  for (const [z0, z1] of bayRanges) {
    const bayLen = Math.max(0.4, z1 - z0 - 0.12);
    const zMid = (z0 + z1) * 0.5;

    for (const xSign of [-1, 1]) {
      // Inner cabin wall liner behind bench (visible across the car through open doorways!)
      parts.push(
        remapUVs(
          new THREE.BoxGeometry(0.05, doorH + 0.15, bayLen + 0.1).translate(
            xSign * (W * 0.5 - 0.16),
            -halfH + (doorH + 0.15) * 0.5,
            zMid
          ),
          0.02,
          0.48,
          0.52,
          0.98
        )
      );

      // MTA Blue Bench Seat Cushion (depth 0.46m into cabin, height 0.45m above floor)
      parts.push(
        remapUVs(
          new THREE.BoxGeometry(0.46, 0.1, bayLen).translate(
            xSign * (W * 0.5 - 0.39),
            -halfH + 0.48,
            zMid
          ),
          0.54,
          0.96,
          0.78,
          0.96
        )
      );

      // MTA Blue Contoured Seat Backrest (height 0.52m above cushion)
      parts.push(
        remapUVs(
          new THREE.BoxGeometry(0.11, 0.52, bayLen).translate(
            xSign * (W * 0.5 - 0.22),
            -halfH + 0.76,
            zMid
          ),
          0.54,
          0.96,
          0.78,
          0.96
        )
      );

      // Recessed Dark Seat Pedestal Support
      parts.push(
        remapUVs(
          new THREE.BoxGeometry(0.32, 0.34, bayLen * 0.88).translate(
            xSign * (W * 0.5 - 0.32),
            -halfH + 0.26,
            zMid
          ),
          0.06,
          0.44,
          0.12,
          0.42
        )
      );
    }
  }

  // 6. 3D Brushed Stainless Windscreen Partitions & Vertical Grab Poles Flanking Every Doorway
  for (const dz of dzs) {
    for (const zOff of [-doorCutHalfW - 0.03, doorCutHalfW + 0.03]) {
      for (const xSign of [-1, 1]) {
        // Lower windscreen partition wall beside the bench end
        parts.push(
          remapUVs(
            new THREE.BoxGeometry(0.48, 1.18, 0.045).translate(
              xSign * (W * 0.5 - 0.33),
              -halfH + 0.68,
              dz + zOff
            ),
            0.54,
            0.96,
            0.54,
            0.7
          )
        );
        // Vertical windscreen stainless handrail post rising to ceiling
        parts.push(
          remapUVs(
            new THREE.BoxGeometry(0.035, doorH, 0.035).translate(
              xSign * (W * 0.5 - 0.56),
              -halfH + doorH * 0.5 + 0.06,
              dz + zOff * 0.92
            ),
            0.54,
            0.96,
            0.54,
            0.7
          )
        );
      }
    }

    // Central 3D Vertical Stainless Stanchion Pole in the Vestibule Center Aisle (with dual grab ring bars)
    parts.push(
      remapUVs(
        new THREE.CylinderGeometry(0.024, 0.024, doorH + 0.1, 8).translate(
          0,
          -halfH + (doorH + 0.1) * 0.5 + 0.06,
          dz
        ),
        0.54,
        0.96,
        0.54,
        0.7
      )
    );
    // Twin offset doorway entry grab poles (0.42m inside each doorway threshold so commuters walk past them in 3D!)
    for (const xSign of [-1, 1]) {
      parts.push(
        remapUVs(
          new THREE.CylinderGeometry(0.02, 0.02, doorH + 0.06, 8).translate(
            xSign * (W * 0.5 - 0.38),
            -halfH + (doorH + 0.06) * 0.5 + 0.06,
            dz
          ),
          0.54,
          0.96,
          0.54,
          0.7
        )
      );
    }
  }

  // 7. Twin Full-Length Overhead Stainless Straphanger Handrails running down the car ceiling
  for (const xSign of [-1, 1]) {
    parts.push(
      remapUVs(
        new THREE.BoxGeometry(0.028, 0.028, L - 0.8).translate(
          xSign * 0.52,
          -halfH + doorH - 0.12,
          0
        ),
        0.54,
        0.96,
        0.54,
        0.7
      )
    );
  }

  return mergeBufferGeometries(parts);
}

let _cachedBogieFrameGeo: THREE.BufferGeometry | null = null;
function getBogieFrameGeometry(): THREE.BufferGeometry {
  if (_cachedBogieFrameGeo) return _cachedBogieFrameGeo;

  const parts: THREE.BufferGeometry[] = [
    // Left & right cast-steel equalizing side frames (outside the 1.435m gauge wheels)
    new THREE.BoxGeometry(0.14, 0.24, 2.55).translate(-0.92, 0.45, 0),
    new THREE.BoxGeometry(0.14, 0.24, 2.55).translate(0.92, 0.45, 0),
    // Lower equalizer bars connecting journal pedestals
    new THREE.BoxGeometry(0.11, 0.1, 2.15).translate(-0.92, 0.28, 0),
    new THREE.BoxGeometry(0.11, 0.1, 2.15).translate(0.92, 0.28, 0),
    // Central bolster beam, secondary air-spring seats & dual AC traction motor housings
    new THREE.BoxGeometry(1.94, 0.3, 0.56).translate(0, 0.52, 0),
    new THREE.BoxGeometry(1.25, 0.34, 1.55).translate(0, 0.44, 0),
    // 4 primary coil-spring / journal bearing housings over the 4 axle ends
    new THREE.BoxGeometry(0.24, 0.34, 0.34).translate(-0.95, 0.44, -0.92),
    new THREE.BoxGeometry(0.24, 0.34, 0.34).translate(0.95, 0.44, -0.92),
    new THREE.BoxGeometry(0.24, 0.34, 0.34).translate(-0.95, 0.44, 0.92),
    new THREE.BoxGeometry(0.24, 0.34, 0.34).translate(0.95, 0.44, 0.92),
    // 2 solid transverse steel axles (at wheel center Y = 0.42m, Z = ±0.92m)
    new THREE.CylinderGeometry(0.075, 0.075, 1.98, 8)
      .rotateZ(Math.PI * 0.5)
      .translate(0, 0.42, -0.92),
    new THREE.CylinderGeometry(0.075, 0.075, 1.98, 8)
      .rotateZ(Math.PI * 0.5)
      .translate(0, 0.42, 0.92),
    // Third-rail collector shoe beam & contact paddles on both sides (X = ±1.06m, Y = 0.22m)
    new THREE.BoxGeometry(0.18, 0.12, 1.48).translate(-1.05, 0.26, 0),
    new THREE.BoxGeometry(0.18, 0.12, 1.48).translate(1.05, 0.26, 0),
    new THREE.BoxGeometry(0.24, 0.05, 0.42).translate(-1.12, 0.15, 0),
    new THREE.BoxGeometry(0.24, 0.05, 0.42).translate(1.12, 0.15, 0),
  ];

  _cachedBogieFrameGeo = mergeBufferGeometries(parts);
  return _cachedBogieFrameGeo;
}

let _cachedWheelsetGeo: THREE.BufferGeometry | null = null;
function getWheelsetGeometry(): THREE.BufferGeometry {
  if (_cachedWheelsetGeo) return _cachedWheelsetGeo;

  const parts: THREE.BufferGeometry[] = [];
  // 4 flanged steel subway wheels per bogie at standard gauge (X = ±0.7175m, Y = 0.42m radius touching Y=0 rail top, Z = ±0.92m)
  for (const xSign of [-1, 1]) {
    const wx = xSign * 0.72;
    const flangeX = xSign * 0.645; // Inner gauge flange
    const hubX = xSign * 0.81; // Outer machined axle cap
    for (const wz of [-0.92, 0.92]) {
      parts.push(
        new THREE.CylinderGeometry(0.42, 0.42, 0.135, 12)
          .rotateZ(Math.PI * 0.5)
          .translate(wx, 0.42, wz)
      );
      parts.push(
        new THREE.CylinderGeometry(0.46, 0.46, 0.032, 12)
          .rotateZ(Math.PI * 0.5)
          .translate(flangeX, 0.42, wz)
      );
      parts.push(
        new THREE.CylinderGeometry(0.15, 0.15, 0.06, 8)
          .rotateZ(Math.PI * 0.5)
          .translate(hubX, 0.42, wz)
      );
    }
  }

  _cachedWheelsetGeo = mergeBufferGeometries(parts);
  return _cachedWheelsetGeo;
}

function makeFrontRouteTexture(
  routeId: string,
  routeColor: string,
  routeTextColor: string,
  headsign: string,
  fleetClass: FleetClass = 'ntt'
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = fleetClass === 'r211' ? '#070B14' : '#0D0E11';
  ctx.fillRect(0, 0, 512, 128);

  ctx.beginPath();
  ctx.arc(64, 64, 46, 0, Math.PI * 2);
  ctx.fillStyle = routeColor;
  ctx.fill();

  ctx.fillStyle = routeTextColor;
  ctx.font = 'bold 58px "Helvetica Neue", Helvetica, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(routeId, 64, 68);

  if (fleetClass === 'smee') {
    // Classic MTA illuminated rollsign cloth (crisp white Helvetica on dark charcoal)
    ctx.fillStyle = '#0e1114';
    ctx.fillRect(130, 22, 360, 84);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 3;
    ctx.strokeRect(130, 22, 360, 84);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 30px "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(headsign.slice(0, 20).toUpperCase(), 146, 66);
  } else if (fleetClass === 'r211') {
    // R211 high-contrast bright white/cyan LED display
    ctx.fillStyle = '#070d19';
    ctx.fillRect(132, 24, 356, 80);
    ctx.fillStyle = '#e0f7fa';
    ctx.font = 'bold 28px "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(headsign.slice(0, 22), 146, 66);
  } else {
    // NTT amber dot-matrix LED display
    ctx.fillStyle = '#18140C';
    ctx.fillRect(132, 24, 356, 80);
    ctx.fillStyle = '#F59E0B';
    ctx.font = 'bold 28px monospace';
    ctx.textAlign = 'left';
    ctx.fillText(headsign.slice(0, 22), 146, 66);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createConsistMesh(
  routeId: string,
  routeColor: string,
  routeTextColor: string,
  headsign: string,
  carCount: number,
  isPlayer: boolean,
  carLengthM: number = R160_SPEC.carLengthM,
  carWidthM: number = R160_SPEC.carWidthM,
  shiftId?: string
): ConsistMeshHandle {
  const group = new THREE.Group();
  group.name = isPlayer ? 'player-consist' : `ai-consist-${routeId}`;

  const fleet = getFleetSpecForRoute(routeId, shiftId);
  const isIrt = fleet.isIrt;
  const sideTex = getCarSideTexture(routeId, routeColor, routeTextColor, isIrt);
  const stainlessTex = getStainlessBodyTexture();
  const doorTex = getCarDoorTexture();

  // Calibrated low-metalness stainless steel PBR + subtle emissiveMap so car sides never crush to black in dark tunnels
  const sideMat = new THREE.MeshStandardMaterial({
    map: sideTex,
    emissiveMap: sideTex,
    emissive: new THREE.Color(0x525b68),
    emissiveIntensity: 0.28,
    metalness: 0.28,
    roughness: 0.44,
  });
  const endMat = new THREE.MeshStandardMaterial({
    map: stainlessTex,
    color: 0x9aa4b0,
    emissive: new THREE.Color(0x282e38),
    emissiveIntensity: 0.2,
    metalness: 0.3,
    roughness: 0.48,
  });
  const roofMat = new THREE.MeshStandardMaterial({
    color: 0x454d58,
    emissive: new THREE.Color(0x161a22),
    emissiveIntensity: 0.18,
    metalness: 0.3,
    roughness: 0.58,
  });
  const maskMat = new THREE.MeshStandardMaterial({
    color: fleet.frontMaskHex,
    roughness: fleet.fleetClass === 'r211' ? 0.35 : 0.55,
    metalness: fleet.fleetClass === 'r211' ? 0.25 : 0.1,
  });
  const doorFaceMat = new THREE.MeshStandardMaterial({
    map: doorTex,
    emissiveMap: doorTex,
    emissive: new THREE.Color(0x4b5360),
    emissiveIntensity: 0.24,
    metalness: 0.26,
    roughness: 0.42,
  });
  const doorEdgeMat = new THREE.MeshStandardMaterial({
    color: 0x20252d,
    metalness: 0.25,
    roughness: 0.55,
  });
  const headlightMat = new THREE.MeshBasicMaterial({ color: fleet.headlightColorHex });
  const tailMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  const signMat = new THREE.MeshBasicMaterial({
    map: makeFrontRouteTexture(routeId, routeColor, routeTextColor, headsign, fleet.fleetClass),
  });
  const truckMat = new THREE.MeshStandardMaterial({
    color: 0x242a33,
    emissive: new THREE.Color(0x0c0f14),
    emissiveIntensity: 0.2,
    metalness: 0.42,
    roughness: 0.72,
  });
  const wheelMat = new THREE.MeshStandardMaterial({
    color: 0xc2ccd8,
    emissive: new THREE.Color(0x2c333d),
    emissiveIntensity: 0.24,
    metalness: 0.58,
    roughness: 0.3,
  });

  const L = carLengthM - 0.55;
  const W = carWidthM;
  const H = 2.75;
  const floorY = 0.92;
  const scaleZ = L / (R160_SPEC.carLengthM - 0.55);

  // Player consist uses hollow car body with physical open doorway cutouts so opening doors reveals true 3D interior depth
  const bodyGeo = isPlayer
    ? buildHollowCarBodyWithDoorCutouts(W, H, L, scaleZ)
    : new THREE.BoxGeometry(W, H, L);
  const roofGeo = new THREE.BoxGeometry(W * 0.88, 0.26, L * 0.96);
  const truckGeo = getBogieFrameGeometry();
  const wheelGeo = getWheelsetGeometry();
  // Single sliding door leaf (0.62m wide; 2 opposing leaves per doorway = 16 leaves per car)
  const doorLeafGeo = new THREE.BoxGeometry(0.036, 1.94, 0.62);

  const bodyInst = new THREE.InstancedMesh(
    bodyGeo,
    isPlayer ? sideMat : [sideMat, sideMat, roofMat, truckMat, endMat, endMat],
    carCount
  );
  bodyInst.frustumCulled = false;
  group.add(bodyInst);

  const roofInst = new THREE.InstancedMesh(roofGeo, roofMat, carCount);
  roofInst.frustumCulled = false;
  group.add(roofInst);

  const truckInst = new THREE.InstancedMesh(truckGeo, truckMat, carCount * 2);
  truckInst.frustumCulled = false;
  group.add(truckInst);

  const wheelInst = new THREE.InstancedMesh(wheelGeo, wheelMat, carCount * 2);
  wheelInst.frustumCulled = false;
  group.add(wheelInst);

  const doorsInst = new THREE.InstancedMesh(
    doorLeafGeo,
    [doorFaceMat, doorFaceMat, doorEdgeMat, doorEdgeMat, doorEdgeMat, doorEdgeMat],
    carCount * 16
  );
  doorsInst.frustumCulled = false;
  group.add(doorsInst);

  let doorwayBackingInst: THREE.InstancedMesh | undefined;
  if (isPlayer) {
    const interiorAtlasTex = getCarInteriorDoorwayTexture();
    const interiorGeo = buildFullCarInteriorGeometry(W, H, L, scaleZ);
    const interiorMat = new THREE.MeshStandardMaterial({
      map: interiorAtlasTex,
      emissiveMap: interiorAtlasTex,
      emissive: new THREE.Color(fleet.interiorEmissiveHex),
      emissiveIntensity: 0.55,
      roughness: 0.55,
      metalness: 0.12,
    });
    doorwayBackingInst = new THREE.InstancedMesh(interiorGeo, interiorMat, carCount);
    doorwayBackingInst.frustumCulled = false;
    group.add(doorwayBackingInst);
  }

  // Lead car front mask, LED/rollsign route headsign & twin headlights (-Z is forward)
  const leadFrontGroup = new THREE.Group();
  leadFrontGroup.matrixAutoUpdate = false;
  const mask = new THREE.Mesh(new THREE.BoxGeometry(W + 0.02, H + 0.02, 0.25), maskMat);
  mask.position.set(0, floorY + H * 0.5, -L * 0.5);
  leadFrontGroup.add(mask);

  const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 0.55), signMat);
  sign.position.set(0, floorY + H - 0.35, -L * 0.5 - 0.14);
  sign.rotation.y = Math.PI;
  leadFrontGroup.add(sign);

  if (fleet.hasR211FrontBand) {
    // Signature R211 MTA blue lower nose band + bright yellow safety stripe
    const r211BlueMat = new THREE.MeshStandardMaterial({
      color: 0x0039a6,
      emissive: new THREE.Color(0x001a52),
      emissiveIntensity: 0.3,
      roughness: 0.35,
      metalness: 0.2,
    });
    const r211YellowMat = new THREE.MeshStandardMaterial({
      color: 0xfccc0a,
      emissive: new THREE.Color(0x5c4800),
      emissiveIntensity: 0.25,
      roughness: 0.35,
      metalness: 0.1,
    });
    const blueNose = new THREE.Mesh(new THREE.BoxGeometry(W + 0.04, 0.78, 0.27), r211BlueMat);
    blueNose.position.set(0, floorY + 0.39, -L * 0.5 - 0.005);
    leadFrontGroup.add(blueNose);

    const yellowStripe = new THREE.Mesh(new THREE.BoxGeometry(W + 0.05, 0.1, 0.28), r211YellowMat);
    yellowStripe.position.set(0, floorY + 0.81, -L * 0.5 - 0.008);
    leadFrontGroup.add(yellowStripe);

    const haloMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    for (const hx of [-0.95, 0.95]) {
      const halo = new THREE.Mesh(new THREE.RingGeometry(0.145, 0.185, 16), haloMat);
      halo.position.set(hx, floorY + 0.52, -L * 0.5 - 0.142);
      halo.rotation.y = Math.PI;
      leadFrontGroup.add(halo);
    }
  }

  for (const hx of [-0.95, 0.95]) {
    const hl = new THREE.Mesh(new THREE.CircleGeometry(0.14, 10), headlightMat);
    hl.position.set(hx, floorY + 0.52, -L * 0.5 - 0.146);
    hl.rotation.y = Math.PI;
    leadFrontGroup.add(hl);
  }
  group.add(leadFrontGroup);

  // Tail car red marker lights (+Z is backward)
  const tailBackGroup = new THREE.Group();
  tailBackGroup.matrixAutoUpdate = false;
  if (fleet.hasR211FrontBand) {
    const r211BlueRearMat = new THREE.MeshStandardMaterial({
      color: 0x0039a6,
      emissive: new THREE.Color(0x001a52),
      emissiveIntensity: 0.3,
      roughness: 0.35,
      metalness: 0.2,
    });
    const r211YellowRearMat = new THREE.MeshStandardMaterial({
      color: 0xfccc0a,
      emissive: new THREE.Color(0x5c4800),
      emissiveIntensity: 0.25,
      roughness: 0.35,
      metalness: 0.1,
    });
    const rearBlue = new THREE.Mesh(new THREE.BoxGeometry(W + 0.04, 0.78, 0.04), r211BlueRearMat);
    rearBlue.position.set(0, floorY + 0.39, L * 0.5 + 0.005);
    tailBackGroup.add(rearBlue);
    const rearYellow = new THREE.Mesh(new THREE.BoxGeometry(W + 0.05, 0.1, 0.045), r211YellowRearMat);
    rearYellow.position.set(0, floorY + 0.81, L * 0.5 + 0.008);
    tailBackGroup.add(rearYellow);
  }
  for (const hx of [-1.05, 1.05]) {
    const tl = new THREE.Mesh(new THREE.CircleGeometry(0.11, 8), tailMat);
    tl.position.set(hx, floorY + 0.55, L * 0.5 + 0.032);
    tailBackGroup.add(tl);
  }
  group.add(tailBackGroup);

  return {
    group,
    carCount,
    bodyInst,
    roofInst,
    truckInst,
    wheelInst,
    doorsInst,
    ...(doorwayBackingInst ? { doorwayBackingInst } : {}),
    leadFrontGroup,
    tailBackGroup,
    carWidthM: W,
    scaleZ,
    isPlayer,
  };
}

const _m4 = new THREE.Matrix4();
const _vRight = new THREE.Vector3();
const _vUp = new THREE.Vector3();
const _vBack = new THREE.Vector3();
const _partLocal = new THREE.Matrix4();
const _partWorld = new THREE.Matrix4();
const _zeroScale = new THREE.Matrix4().makeScale(0, 0, 0);

export function updateConsistMesh(
  consist: ConsistMeshHandle,
  transforms: CarTransform[],
  openSide: DoorSide | null,
  doorProgress: number,
  hideLeadCarExterior = false
): void {
  const floorY = 0.92;
  const H = 2.75;
  const doorCenterY = floorY + 0.97;
  // Pocket sliding door leaves sit inside the 0.085m wall pocket (carWidthM * 0.5 - 0.11) on player cars!
  const doorPanelLat = consist.isPlayer
    ? consist.carWidthM * 0.5 - 0.11
    : consist.carWidthM * 0.5 + 0.02;
  const doorOffsetsZ = [
    -5.8 * consist.scaleZ,
    -1.9 * consist.scaleZ,
    1.9 * consist.scaleZ,
    5.8 * consist.scaleZ,
  ];
  // Each twin doorway splits into 2 opposing 0.62m leaves that slide apart by ±0.54m into the hollow wall pockets
  const slideL = consist.isPlayer && openSide === 'left' ? doorProgress * 0.54 : 0;
  const slideR = consist.isPlayer && openSide === 'right' ? doorProgress * 0.54 : 0;

  const count = Math.min(consist.carCount, transforms.length);
  for (let i = 0; i < count; i++) {
    const tr = transforms[i]!;
    const carHidden = hideLeadCarExterior && i === 0;

    _vRight.set(tr.right.x, tr.right.y, tr.right.z);
    _vUp.set(tr.up.x, tr.up.y, tr.up.z);
    _vBack.set(-tr.tangent.x, -tr.tangent.y, -tr.tangent.z);

    _m4.makeBasis(_vRight, _vUp, _vBack);
    _m4.setPosition(tr.center.x, tr.center.y, tr.center.z);

    if (i === 0) {
      consist.leadFrontGroup.visible = !carHidden;
      consist.leadFrontGroup.matrix.copy(_m4);
    }
    if (i === count - 1) {
      consist.tailBackGroup.matrix.copy(_m4);
    }

    if (carHidden) {
      consist.bodyInst.setMatrixAt(i, _zeroScale);
      consist.roofInst.setMatrixAt(i, _zeroScale);
      consist.doorwayBackingInst?.setMatrixAt(i, _zeroScale);
      consist.truckInst.setMatrixAt(i * 2, _zeroScale);
      consist.truckInst.setMatrixAt(i * 2 + 1, _zeroScale);
      consist.wheelInst.setMatrixAt(i * 2, _zeroScale);
      consist.wheelInst.setMatrixAt(i * 2 + 1, _zeroScale);
      for (let lIdx = 0; lIdx < 16; lIdx++) {
        consist.doorsInst.setMatrixAt(i * 16 + lIdx, _zeroScale);
      }
      continue;
    }

    _partLocal.makeTranslation(0, floorY + H * 0.5, 0);
    _partWorld.multiplyMatrices(_m4, _partLocal);
    consist.bodyInst.setMatrixAt(i, _partWorld);
    consist.doorwayBackingInst?.setMatrixAt(i, _partWorld);

    _partLocal.makeTranslation(0, floorY + H + 0.12, 0);
    _partWorld.multiplyMatrices(_m4, _partLocal);
    consist.roofInst.setMatrixAt(i, _partWorld);

    // Front & rear bogie trucks + 3D flanged steel wheelsets (origin at Y = 0 rail top)
    _partLocal.makeTranslation(0, 0, -6.4 * consist.scaleZ);
    _partWorld.multiplyMatrices(_m4, _partLocal);
    consist.truckInst.setMatrixAt(i * 2, _partWorld);
    consist.wheelInst.setMatrixAt(i * 2, _partWorld);

    _partLocal.makeTranslation(0, 0, 6.4 * consist.scaleZ);
    _partWorld.multiplyMatrices(_m4, _partLocal);
    consist.truckInst.setMatrixAt(i * 2 + 1, _partWorld);
    consist.wheelInst.setMatrixAt(i * 2 + 1, _partWorld);

    for (let dIdx = 0; dIdx < 4; dIdx++) {
      const dz = doorOffsetsZ[dIdx]!;
      const leafBase = i * 16 + dIdx * 4;

      // Left side: forward leaf (-Z) and rearward leaf (+Z) split in opposite directions inside the hollow pocket
      _partLocal.makeTranslation(-doorPanelLat, doorCenterY, dz - 0.31 - slideL);
      _partWorld.multiplyMatrices(_m4, _partLocal);
      consist.doorsInst.setMatrixAt(leafBase, _partWorld);

      _partLocal.makeTranslation(-doorPanelLat, doorCenterY, dz + 0.31 + slideL);
      _partWorld.multiplyMatrices(_m4, _partLocal);
      consist.doorsInst.setMatrixAt(leafBase + 1, _partWorld);

      // Right side: forward leaf (-Z) and rearward leaf (+Z) split in opposite directions inside the hollow pocket
      _partLocal.makeTranslation(doorPanelLat, doorCenterY, dz - 0.31 - slideR);
      _partWorld.multiplyMatrices(_m4, _partLocal);
      consist.doorsInst.setMatrixAt(leafBase + 2, _partWorld);

      _partLocal.makeTranslation(doorPanelLat, doorCenterY, dz + 0.31 + slideR);
      _partWorld.multiplyMatrices(_m4, _partLocal);
      consist.doorsInst.setMatrixAt(leafBase + 3, _partWorld);
    }
  }

  consist.bodyInst.instanceMatrix.needsUpdate = true;
  consist.roofInst.instanceMatrix.needsUpdate = true;
  consist.truckInst.instanceMatrix.needsUpdate = true;
  consist.wheelInst.instanceMatrix.needsUpdate = true;
  consist.doorsInst.instanceMatrix.needsUpdate = true;
  if (consist.doorwayBackingInst) {
    consist.doorwayBackingInst.instanceMatrix.needsUpdate = true;
  }
}
