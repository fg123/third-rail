import * as THREE from 'three';
import type { SignalStepResult } from '../sim/signaling.ts';
import { formatNotch, mpsToMph } from '../sim/trainPhysics.ts';
import type { ShiftProgress, TrackPose, TrainState } from '../sim/types.ts';
import { type FleetSpec, getFleetSpecForRoute } from './fleetCatalog.ts';
import {
  getCabBulkheadTexture,
  getCabControllerPlateTexture,
  getCabPanelTexture,
} from './textures.ts';

export type CameraMode = 'cab' | 'window' | 'windshield' | 'chase' | 'rear_peek';

export type CabControlAction =
  | 'controller'
  | 'openLeft'
  | 'openRight'
  | 'closeDoors'
  | 'zebra'
  | 'horn'
  | 'emergency'
  | 'reset'
  | 'headlight'
  | 'wiper';

export interface BuiltCabInterior {
  group: THREE.Group;
  interactables: THREE.Object3D[];
  headlightLeft: THREE.SpotLight;
  headlightRight: THREE.SpotLight;
  setFleet: (spec: FleetSpec) => void;
  update: (
    pose: TrackPose,
    train: TrainState,
    progress: ShiftProgress,
    signalStep: SignalStepResult,
    routeId: string,
    cameraMode: CameraMode,
    elapsedSec: number
  ) => void;
}

export function buildCabInterior(): BuiltCabInterior {
  const group = new THREE.Group();
  group.name = 'r160-cab-interior';

  const cabShellGroup = new THREE.Group();
  cabShellGroup.name = 'r160-cab-shell';
  group.add(cabShellGroup);

  const interactables: THREE.Object3D[] = [];

  const cabTex = getCabPanelTexture();
  const cabBulkheadTex = getCabBulkheadTexture();
  const frameMat = new THREE.MeshStandardMaterial({
    map: cabBulkheadTex,
    emissiveMap: cabBulkheadTex,
    emissive: new THREE.Color(0x454d5a),
    emissiveIntensity: 0.44,
    metalness: 0.52,
    roughness: 0.48,
  });
  const consoleMat = new THREE.MeshStandardMaterial({
    map: cabTex,
    emissiveMap: cabTex,
    emissive: new THREE.Color(0x4c5464),
    emissiveIntensity: 0.5,
    metalness: 0.35,
    roughness: 0.46,
  });
  const rubberMat = new THREE.MeshStandardMaterial({
    color: 0x16191f,
    emissive: new THREE.Color(0x151820),
    emissiveIntensity: 0.4,
    roughness: 0.88,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0xaab4c2,
    emissive: new THREE.Color(0x222832),
    emissiveIntensity: 0.35,
    metalness: 0.82,
    roughness: 0.28,
  });
  const glassMat = new THREE.MeshBasicMaterial({
    color: 0x9ec5e8,
    transparent: true,
    opacity: 0.08,
    depthWrite: false,
  });

  // Floor (0.94m above rail) & Roof (3.60m)
  const floor = new THREE.Mesh(new THREE.BoxGeometry(2.94, 0.06, 2.3), frameMat);
  floor.position.set(0, 0.94, 1.1);
  cabShellGroup.add(floor);

  const roof = new THREE.Mesh(new THREE.BoxGeometry(2.94, 0.12, 2.35), frameMat);
  roof.position.set(0, 3.6, 1.1);
  cabShellGroup.add(roof);

  // Lower front nose apron below windshield (0.94m .. 1.72m)
  const frontLower = new THREE.Mesh(new THREE.BoxGeometry(2.94, 0.78, 0.16), frameMat);
  frontLower.position.set(0, 1.33, 0.08);
  cabShellGroup.add(frontLower);

  // Top brow above windshield (3.08m .. 3.60m)
  const frontTop = new THREE.Mesh(new THREE.BoxGeometry(2.94, 0.52, 0.18), frameMat);
  frontTop.position.set(0, 3.34, 0.08);
  cabShellGroup.add(frontTop);

  // Dynamic Fleet-Specific Overhead Brow Placard (768x128 = 6:1 exact match to 1.26x0.21m plane — zero stretch!)
  const browCanvas = document.createElement('canvas');
  browCanvas.width = 768;
  browCanvas.height = 128;
  const browCtx = browCanvas.getContext('2d')!;
  const browTex = new THREE.CanvasTexture(browCanvas);
  browTex.colorSpace = THREE.SRGBColorSpace;
  const browPlacard = new THREE.Mesh(
    new THREE.PlaneGeometry(1.26, 0.21),
    new THREE.MeshBasicMaterial({ map: browTex })
  );
  browPlacard.position.set(0.62, 3.24, 0.175);
  cabShellGroup.add(browPlacard);

  const redrawBrowPlacard = (spec: FleetSpec) => {
    const w = 768;
    const h = 128;
    if (spec.fleetClass === 'smee') {
      // Vintage NYCTA brushed-brass & charcoal metal builder's plate
      browCtx.fillStyle = '#18211D';
      browCtx.fillRect(0, 0, w, h);
      browCtx.strokeStyle = '#C49A45';
      browCtx.lineWidth = 6;
      browCtx.strokeRect(5, 5, w - 10, h - 10);
      browCtx.strokeStyle = '#6B7A72';
      browCtx.lineWidth = 2;
      browCtx.strokeRect(14, 14, w - 28, h - 28);
      for (const [rx, ry] of [
        [24, 24],
        [w - 24, 24],
        [24, h - 24],
        [w - 24, h - 24],
      ]) {
        browCtx.fillStyle = '#C49A45';
        browCtx.beginPath();
        browCtx.arc(rx, ry, 5, 0, Math.PI * 2);
        browCtx.fill();
      }
      browCtx.fillStyle = '#FEF3C7';
      browCtx.font = 'bold 28px "Helvetica Neue", Helvetica, Arial, sans-serif';
      browCtx.textAlign = 'center';
      browCtx.fillText(`NEW YORK CITY TRANSIT AUTHORITY • ${spec.modelCode} SMEE`, w / 2, 56);
      browCtx.fillStyle = '#D4A348';
      browCtx.font = 'bold 20px monospace';
      browCtx.fillText('DUAL-HANDLE PNEUMATIC BRAKE • ANALOG SPEEDOMETER CAB', w / 2, 94);
    } else if (spec.fleetClass === 'r211') {
      // Sleek R211 dark-glass & MTA Blue/Cyan CBTC overhead header
      browCtx.fillStyle = '#060B16';
      browCtx.fillRect(0, 0, w, h);
      browCtx.fillStyle = '#0039A6';
      browCtx.fillRect(6, 6, 18, h - 12);
      browCtx.fillRect(w - 24, 6, 18, h - 12);
      browCtx.strokeStyle = '#38BDF8';
      browCtx.lineWidth = 4;
      browCtx.strokeRect(4, 4, w - 8, h - 8);
      browCtx.fillStyle = '#F8FAFC';
      browCtx.font = 'bold 28px "Helvetica Neue", Helvetica, Arial, sans-serif';
      browCtx.textAlign = 'center';
      browCtx.fillText(`MTA ${spec.modelCode} NEXT-GEN • CBTC GLASS COCKPIT`, w / 2, 54);
      browCtx.fillStyle = '#38BDF8';
      browCtx.font = 'bold 20px monospace';
      browCtx.fillText('ATO / CBTC ACTIVE  •  WIDE-DOOR OPEN GANGWAY CONSIST', w / 2, 94);
    } else {
      // Standard MTA NTT yellow-and-black caution placard
      browCtx.fillStyle = '#11161F';
      browCtx.fillRect(0, 0, w, h);
      browCtx.strokeStyle = '#64748B';
      browCtx.lineWidth = 5;
      browCtx.strokeRect(4, 4, w - 8, h - 8);
      for (const endX of [12, w - 46]) {
        browCtx.fillStyle = '#EAB308';
        browCtx.fillRect(endX, 14, 34, h - 28);
        browCtx.fillStyle = '#111827';
        for (let y = 14; y < h - 28; y += 22) {
          browCtx.fillRect(endX, y, 34, 10);
        }
      }
      browCtx.fillStyle = '#F8FAFC';
      browCtx.font = 'bold 27px "Helvetica Neue", Helvetica, Arial, sans-serif';
      browCtx.textAlign = 'center';
      browCtx.fillText(`MTA NEW YORK CITY TRANSIT • ${spec.modelCode} NTT CAB`, w / 2, 54);
      browCtx.fillStyle = '#FACC15';
      browCtx.font = 'bold 20px monospace';
      browCtx.fillText('MAX SPEED 55 MPH • OBSERVE TIMERS & ZEBRA BOARDS', w / 2, 94);
    }
    browTex.needsUpdate = true;
  };

  // === FLEET-SPECIFIC 3D ARCHITECTURAL TRIM GROUPS (Visible in default cab FOV!) ===
  // 1. Classic SMEE Shell Details (R62A / R46 / R68): vintage sun visor, brass conduit & whistle pull
  const smeeShellGroup = new THREE.Group();
  smeeShellGroup.visible = false;
  cabShellGroup.add(smeeShellGroup);

  const brassMat = new THREE.MeshStandardMaterial({
    color: 0xd4a348,
    emissive: new THREE.Color(0x3a2b0d),
    emissiveIntensity: 0.35,
    metalness: 0.82,
    roughness: 0.25,
  });
  const smeeVisorMat = new THREE.MeshStandardMaterial({
    color: 0x2a4035,
    emissive: new THREE.Color(0x122019),
    emissiveIntensity: 0.35,
    roughness: 0.55,
    metalness: 0.35,
  });
  // Vintage drop-down metal sun visor above operator windshield
  const smeeVisor = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.12, 0.025), smeeVisorMat);
  smeeVisor.position.set(0.82, 3.01, 0.22);
  smeeVisor.rotation.x = 0.22;
  smeeShellGroup.add(smeeVisor);
  const smeeVisorBar = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 1.02, 8), brassMat);
  smeeVisorBar.rotation.z = Math.PI / 2;
  smeeVisorBar.position.set(0.82, 3.07, 0.19);
  smeeShellGroup.add(smeeVisorBar);
  // Vintage vertical brass conduit & whistle pull rod on right pillar
  const smeeConduit = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 1.32, 8), brassMat);
  smeeConduit.position.set(1.29, 2.4, 0.2);
  smeeShellGroup.add(smeeConduit);
  // Vintage horizontal seafoam-green lower windshield sill trim bar
  const smeeSillTrim = new THREE.Mesh(new THREE.BoxGeometry(2.84, 0.045, 0.06), brassMat);
  smeeSillTrim.position.set(0, 1.72, 0.18);
  smeeShellGroup.add(smeeSillTrim);

  // 2. NTT Shell Details (R142 / R160 / R179 / R188): overhead amber LED run-number box
  const nttShellGroup = new THREE.Group();
  cabShellGroup.add(nttShellGroup);
  const nttRunBox = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.12, 0.08), rubberMat);
  nttRunBox.position.set(1.22, 3.01, 0.18);
  nttShellGroup.add(nttRunBox);
  const nttRunFace = new THREE.Mesh(
    new THREE.PlaneGeometry(0.22, 0.07),
    new THREE.MeshBasicMaterial({ color: 0xf59e0b })
  );
  nttRunFace.position.set(1.22, 3.01, 0.222);
  nttShellGroup.add(nttRunFace);

  // 3. Next-Gen R211 Shell Details (R211A / R211S): MTA Blue & Cyan LED brow trim + overhead platform camera monitor
  const r211ShellGroup = new THREE.Group();
  r211ShellGroup.visible = false;
  cabShellGroup.add(r211ShellGroup);

  const r211BlueTrimMat = new THREE.MeshStandardMaterial({
    color: 0x0039a6,
    emissive: new THREE.Color(0x002670),
    emissiveIntensity: 0.55,
    roughness: 0.3,
    metalness: 0.25,
  });
  const r211CyanGlowMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  // Bold MTA blue top windshield header accent + glowing cyan LED strip right across the brow
  const r211BlueBrow = new THREE.Mesh(new THREE.BoxGeometry(2.88, 0.065, 0.04), r211BlueTrimMat);
  r211BlueBrow.position.set(0, 3.1, 0.18);
  r211ShellGroup.add(r211BlueBrow);
  const r211CyanBrow = new THREE.Mesh(new THREE.BoxGeometry(2.84, 0.016, 0.03), r211CyanGlowMat);
  r211CyanBrow.position.set(0, 3.062, 0.19);
  r211ShellGroup.add(r211CyanBrow);
  // Sleek overhead digital rearview platform-camera monitor mounted top-right of windshield (256x128 = 2:1 exact match to 0.32x0.16m)
  const r211CamBezel = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.19, 0.05), rubberMat);
  r211CamBezel.position.set(1.16, 2.94, 0.22);
  r211CamBezel.rotation.y = -0.22;
  r211ShellGroup.add(r211CamBezel);
  const camCanvas = document.createElement('canvas');
  camCanvas.width = 256;
  camCanvas.height = 128;
  const camCtx = camCanvas.getContext('2d')!;
  camCtx.fillStyle = '#071120';
  camCtx.fillRect(0, 0, 256, 128);
  camCtx.strokeStyle = '#38BDF8';
  camCtx.lineWidth = 4;
  camCtx.strokeRect(3, 3, 250, 122);
  camCtx.fillStyle = '#0F2544';
  camCtx.fillRect(10, 30, 236, 86);
  camCtx.fillStyle = '#38BDF8';
  camCtx.font = 'bold 16px monospace';
  camCtx.fillText('● CAM R  PLATFORM LIVE', 14, 22);
  camCtx.fillStyle = '#94A3B8';
  camCtx.font = '14px monospace';
  camCtx.fillText('CCTV REARVIEW ACTIVE', 34, 78);
  const camTex = new THREE.CanvasTexture(camCanvas);
  camTex.colorSpace = THREE.SRGBColorSpace;
  const r211CamScreen = new THREE.Mesh(
    new THREE.PlaneGeometry(0.32, 0.16),
    new THREE.MeshBasicMaterial({ map: camTex })
  );
  r211CamScreen.position.set(0, 0, 0.027);
  r211CamBezel.add(r211CamScreen);
  // Subtle MTA blue accent strip along lower windshield sill
  const r211SillBar = new THREE.Mesh(new THREE.BoxGeometry(2.86, 0.032, 0.035), r211BlueTrimMat);
  r211SillBar.position.set(0, 1.72, 0.175);
  r211ShellGroup.add(r211SillBar);

  // Windshield corner & center storm-door mullions + EPDM rubber gaskets
  for (const px of [-1.43, -0.22, 0.22, 1.43]) {
    const w = Math.abs(px) > 1 ? 0.11 : 0.08;
    const pillar = new THREE.Mesh(new THREE.BoxGeometry(w, 1.4, 0.14), frameMat);
    pillar.position.set(px, 2.4, 0.08);
    cabShellGroup.add(pillar);

    const gasket = new THREE.Mesh(new THREE.BoxGeometry(w + 0.03, 1.38, 0.025), rubberMat);
    gasket.position.set(px, 2.4, 0.155);
    cabShellGroup.add(gasket);
  }
  for (const sy of [1.715, 3.085]) {
    const sillGasket = new THREE.Mesh(new THREE.BoxGeometry(2.88, 0.04, 0.04), rubberMat);
    sillGasket.position.set(0, sy, 0.15);
    cabShellGroup.add(sillGasket);
  }

  // Brushed stainless vertical operator grab-handle along right windshield mullion
  const grabBar = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.72, 10), steelMat);
  grabBar.position.set(1.34, 2.35, 0.26);
  cabShellGroup.add(grabBar);
  for (const gy of [2.03, 2.67]) {
    const standoff = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.028, 0.028), steelMat);
    standoff.position.set(1.38, gy, 0.22);
    cabShellGroup.add(standoff);
  }

  // Subtle windshield tint
  const windshield = new THREE.Mesh(new THREE.PlaneGeometry(2.74, 1.32), glassMat);
  windshield.position.set(0, 2.4, 0.08);
  cabShellGroup.add(windshield);

  // Side cab walls with open side window cutouts
  for (const sx of [-1.44, 1.44]) {
    const sideLower = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.1, 2.2), frameMat);
    sideLower.position.set(sx, 1.48, 1.1);
    cabShellGroup.add(sideLower);

    const sideRear = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.7, 0.85), frameMat);
    sideRear.position.set(sx, 2.75, 1.78);
    cabShellGroup.add(sideRear);
  }

  // Rear bulkhead wall behind operator
  const backWall = new THREE.Mesh(new THREE.BoxGeometry(2.94, 2.66, 0.08), frameMat);
  backWall.position.set(0, 2.28, 2.22);
  cabShellGroup.add(backWall);

  // Sloped Right-Side R160 Operator Console Desk (positioned clearly in foreground of operator FOV)
  const deskGroup = new THREE.Group();
  deskGroup.position.set(0.76, 1.78, 0.56);
  cabShellGroup.add(deskGroup);

  const deskBase = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.42, 0.66), consoleMat);
  deskBase.position.set(0, -0.14, 0.05);
  deskGroup.add(deskBase);

  const slopedTop = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.06, 0.34), consoleMat);
  slopedTop.position.set(0, 0.075, 0.11);
  slopedTop.rotation.x = 0.24;
  deskGroup.add(slopedTop);

  // Etched brushed-aluminum Master Controller quadrant plate (256x512 = 1:2 exact match to 0.135x0.27m — zero stretch!)
  const ctrlPlate = new THREE.Mesh(
    new THREE.PlaneGeometry(0.135, 0.27),
    new THREE.MeshStandardMaterial({
      map: getCabControllerPlateTexture(),
      emissiveMap: getCabControllerPlateTexture(),
      emissive: new THREE.Color(0x525b68),
      emissiveIntensity: 0.48,
      metalness: 0.6,
      roughness: 0.38,
    })
  );
  ctrlPlate.position.set(-0.36, 0.11, 0.1);
  ctrlPlate.rotation.x = -Math.PI / 2 + 0.24;
  deskGroup.add(ctrlPlate);

  // Interactive Master Controller T-Bar Handle on left side of operator desk
  const ctrlPivot = new THREE.Group();
  ctrlPivot.position.set(-0.36, 0.112, 0.09);
  deskGroup.add(ctrlPivot);

  const ctrlBase = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.04, 0.18), frameMat);
  ctrlPivot.add(ctrlBase);
  const ctrlCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.038, 0.022, 12), steelMat);
  ctrlCollar.position.set(0, 0.028, 0);
  ctrlPivot.add(ctrlCollar);

  const leverArm = new THREE.Group();
  ctrlPivot.add(leverArm);

  const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.19, 8), steelMat);
  stalk.position.set(0, 0.095, 0);
  leverArm.add(stalk);

  const tBar = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.18, 10), rubberMat);
  tBar.rotation.z = Math.PI / 2;
  tBar.position.set(0, 0.19, 0);
  tBar.userData.controlId = 'controller';
  leverArm.add(tBar);
  interactables.push(tBar);

  const deadmanCap = new THREE.Mesh(
    new THREE.CylinderGeometry(0.015, 0.013, 0.018, 10),
    new THREE.MeshStandardMaterial({ color: 0xb91c1c, emissive: new THREE.Color(0x3a0808), roughness: 0.45 })
  );
  deadmanCap.rotation.z = Math.PI / 2;
  deadmanCap.position.set(-0.1, 0.19, 0);
  leverArm.add(deadmanCap);

  // SMEE Dual-Handle Secondary Pneumatic Brake Valve Pedestal (raised into default FOV right beside binnacle!)
  const smeeBrakePivot = new THREE.Group();
  smeeBrakePivot.position.set(0.56, 0.16, -0.04);
  smeeBrakePivot.visible = false;
  deskGroup.add(smeeBrakePivot);

  const smeePedestal = new THREE.Mesh(
    new THREE.CylinderGeometry(0.055, 0.068, 0.15, 12),
    new THREE.MeshStandardMaterial({ color: 0x2f3b35, emissive: new THREE.Color(0x131a16), metalness: 0.68, roughness: 0.4 })
  );
  smeePedestal.position.set(0, 0.05, 0);
  smeeBrakePivot.add(smeePedestal);

  const smeeValveBody = new THREE.Mesh(
    new THREE.CylinderGeometry(0.058, 0.058, 0.045, 12),
    brassMat
  );
  smeeValveBody.position.set(0, 0.14, 0);
  smeeBrakePivot.add(smeeValveBody);

  const smeeBrakeArm = new THREE.Group();
  smeeBrakeArm.position.set(0, 0.165, 0);
  smeeBrakePivot.add(smeeBrakeArm);

  const smeeBrassBar = new THREE.Mesh(
    new THREE.BoxGeometry(0.024, 0.02, 0.2),
    brassMat
  );
  smeeBrassBar.position.set(0, 0.015, 0.085);
  smeeBrakeArm.add(smeeBrassBar);

  const smeeRedGrip = new THREE.Mesh(
    new THREE.CylinderGeometry(0.026, 0.022, 0.085, 10),
    new THREE.MeshStandardMaterial({ color: 0xdc2626, emissive: new THREE.Color(0x450a0a), roughness: 0.38 })
  );
  smeeRedGrip.position.set(0, 0.052, 0.175);
  smeeRedGrip.userData.controlId = 'controller';
  smeeBrakeArm.add(smeeRedGrip);
  interactables.push(smeeRedGrip);

  // R211 Cyan LED Ambient Cockpit Trim Strip (along binnacle brow + desk lip, clearly visible in cab FOV!)
  const r211AccentStrip = new THREE.Group();
  r211AccentStrip.visible = false;
  const r211DeskLed = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.014, 0.016), r211CyanGlowMat);
  r211DeskLed.position.set(0, 0.125, -0.055);
  r211AccentStrip.add(r211DeskLed);
  const r211HoodLed = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.014, 0.016), r211CyanGlowMat);
  r211HoodLed.position.set(0.18, 0.432, -0.145);
  r211AccentStrip.add(r211HoodLed);
  deskGroup.add(r211AccentStrip);

  // Angled 3D Instrument Binnacle & Glare-Shield Hood (sits completely clear above slopedTop!)
  const binnacleGroup = new THREE.Group();
  binnacleGroup.position.set(0.18, 0.295, -0.18);
  binnacleGroup.rotation.x = -0.32;
  deskGroup.add(binnacleGroup);

  const binnacleHousing = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.27, 0.1), consoleMat);
  binnacleGroup.add(binnacleHousing);

  const binnacleHood = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.024, 0.14), rubberMat);
  binnacleHood.position.set(0, 0.145, 0.025);
  binnacleGroup.add(binnacleHood);

  const binnacleBottomLip = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.022, 0.11), rubberMat);
  binnacleBottomLip.position.set(0, -0.144, 0.01);
  binnacleGroup.add(binnacleBottomLip);

  for (const cx of [-0.43, 0.43]) {
    const cheek = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.27, 0.12), rubberMat);
    cheek.position.set(cx, 0, 0.015);
    binnacleGroup.add(cheek);
  }

  // Live 60fps Canvas-Textured ADU & Digital Speedometer Display
  const aduCanvas = document.createElement('canvas');
  aduCanvas.width = 512;
  aduCanvas.height = 256;
  const aduCtx = aduCanvas.getContext('2d')!;
  const aduTex = new THREE.CanvasTexture(aduCanvas);
  aduTex.colorSpace = THREE.SRGBColorSpace;
  const aduScreen = new THREE.Mesh(
    new THREE.PlaneGeometry(0.46, 0.23),
    new THREE.MeshBasicMaterial({ map: aduTex })
  );
  aduScreen.position.set(-0.15, 0, 0.053);
  binnacleGroup.add(aduScreen);

  // Live Duplex Circular Air Pressure Gauges / R211 Digital MFD (320x256 = 1.25:1 exact match to 0.2875x0.23m — zero stretch!)
  const airCanvas = document.createElement('canvas');
  airCanvas.width = 320;
  airCanvas.height = 256;
  const airCtx = airCanvas.getContext('2d')!;
  const airTex = new THREE.CanvasTexture(airCanvas);
  airTex.colorSpace = THREE.SRGBColorSpace;
  const airPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(0.2875, 0.23),
    new THREE.MeshBasicMaterial({ map: airTex })
  );
  airPanel.position.set(0.23, 0, 0.053);
  binnacleGroup.add(airPanel);

  // Clickable Illuminated Console Pushbuttons
  const buttonMats = new Map<CabControlAction, THREE.MeshBasicMaterial>();
  const addConsoleButton = (
    action: CabControlAction,
    label: string,
    x: number,
    z: number,
    colorHex: number
  ) => {
    const btnGroup = new THREE.Group();
    btnGroup.position.set(x, 0.115 - (z - 0.11) * Math.tan(0.24), z);
    btnGroup.rotation.x = 0.24;

    const mat = new THREE.MeshBasicMaterial({ color: colorHex });
    buttonMats.set(action, mat);
    const cap = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.024, 0.042), mat);
    cap.userData.controlId = action;
    btnGroup.add(cap);
    interactables.push(cap);

    // Tiny crisp label canvas underneath button
    const lc = document.createElement('canvas');
    lc.width = 128;
    lc.height = 48;
    const lctx = lc.getContext('2d')!;
    lctx.fillStyle = '#181C22';
    lctx.fillRect(0, 0, 128, 48);
    lctx.fillStyle = '#E5E7EB';
    lctx.font = 'bold 26px sans-serif';
    lctx.textAlign = 'center';
    lctx.textBaseline = 'middle';
    lctx.fillText(label, 64, 24);
    const lTex = new THREE.CanvasTexture(lc);
    lTex.colorSpace = THREE.SRGBColorSpace;
    const lPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(0.068, 0.026),
      new THREE.MeshBasicMaterial({ map: lTex })
    );
    lPlane.position.set(0, 0.015, 0.038);
    lPlane.rotation.x = -Math.PI / 2;
    btnGroup.add(lPlane);

    deskGroup.add(btnGroup);
  };

  addConsoleButton('openLeft', 'L DR', -0.14, 0.02, 0x2563eb);
  addConsoleButton('closeDoors', 'CLS', -0.035, 0.02, 0x16a34a);
  addConsoleButton('openRight', 'R DR', 0.07, 0.02, 0x2563eb);
  addConsoleButton('zebra', 'ZEBRA', 0.175, 0.02, 0xfacc15);
  addConsoleButton('horn', 'HORN', 0.28, 0.02, 0xf59e0b);
  addConsoleButton('reset', 'RESET', 0.385, 0.02, 0x10b981);
  addConsoleButton('emergency', 'EMER', 0.49, 0.02, 0xef4444);
  addConsoleButton('headlight', 'HDLT', -0.14, 0.13, 0xfef08a);
  addConsoleButton('wiper', 'WIPER', -0.035, 0.13, 0x94a3b8);

  // Windshield Wiper Pivot (right side windshield)
  const wiperPivot = new THREE.Group();
  wiperPivot.position.set(0.84, 1.78, 0.01);
  const wiperBlade = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.72, 0.02), frameMat);
  wiperBlade.position.set(0, 0.36, 0);
  wiperPivot.add(wiperBlade);
  cabShellGroup.add(wiperPivot);

  // Twin Dynamic Headlight SpotLights mounted on train nose (kept active in ALL camera modes!)
  const makeHeadlight = (xPos: number) => {
    const spot = new THREE.SpotLight(0xfff6e0, 145, 175, Math.PI / 4.8, 0.55, 1.15);
    spot.position.set(xPos, 1.44, -0.05);
    const target = new THREE.Object3D();
    target.position.set(xPos * 0.35, 1.15, -55);
    group.add(target);
    spot.target = target;
    group.add(spot);
    return spot;
  };
  const headlightLeft = makeHeadlight(-0.92);
  const headlightRight = makeHeadlight(0.92);

  let currentFleet: FleetSpec = getFleetSpecForRoute('Q');
  const setFleet = (spec: FleetSpec) => {
    currentFleet = spec;
    if (spec.fleetClass === 'smee') {
      // Authentic NYC Subway vintage seafoam / industrial sage-green painted steel cab
      frameMat.color.setHex(0x639179);
      frameMat.emissive.setHex(0x284034);
      consoleMat.color.setHex(0x434f48);
      consoleMat.emissive.setHex(0x1f2822);
    } else if (spec.fleetClass === 'r211') {
      // Sleek matte-black / carbon-graphite R211 glass cockpit shell
      frameMat.color.setHex(0x232b3a);
      frameMat.emissive.setHex(0x0d1524);
      consoleMat.color.setHex(0x1a2232);
      consoleMat.emissive.setHex(0x0b1220);
    } else {
      // Modern NTT cool brushed grey-silver fiberglass & stainless cab
      frameMat.color.setHex(0x9ca6b5);
      frameMat.emissive.setHex(0x3a4250);
      consoleMat.color.setHex(0x687282);
      consoleMat.emissive.setHex(0x2e3644);
    }
    headlightLeft.color.setHex(spec.headlightColorHex);
    headlightRight.color.setHex(spec.headlightColorHex);
    smeeShellGroup.visible = spec.fleetClass === 'smee';
    nttShellGroup.visible = spec.fleetClass === 'ntt';
    r211ShellGroup.visible = spec.fleetClass === 'r211';
    smeeBrakePivot.visible = spec.fleetClass === 'smee';
    r211AccentStrip.visible = spec.fleetClass === 'r211';
    // T-bar is horizontal on NTT/R211, classic vertical knob grip on SMEE
    tBar.scale.set(1, spec.fleetClass === 'smee' ? 0.52 : 1, 1);
    redrawBrowPlacard(spec);
    lastCanvasUpdate = -1;
  };
  let lastCanvasUpdate = -1;
  setFleet(currentFleet);
  const _mat = new THREE.Matrix4();
  const _right = new THREE.Vector3();
  const _up = new THREE.Vector3();
  const _back = new THREE.Vector3();

  const update = (
    pose: TrackPose,
    train: TrainState,
    progress: ShiftProgress,
    signalStep: SignalStepResult,
    routeId: string,
    cameraMode: CameraMode,
    elapsedSec: number
  ) => {
    // Only hide interior cab shell when outside cab / window views — keep headlights illuminated everywhere!
    cabShellGroup.visible = cameraMode === 'cab' || cameraMode === 'window';

    _right.set(pose.right.x, pose.right.y, pose.right.z);
    _up.set(pose.up.x, pose.up.y, pose.up.z);
    _back.set(-pose.tangent.x, -pose.tangent.y, -pose.tangent.z);
    _mat.makeBasis(_right, _up, _back);
    _mat.setPosition(pose.x, pose.y, pose.z);
    group.matrixAutoUpdate = false;
    group.matrix.copy(_mat);

    // Master Controller & SMEE Brake Valve tilt
    if (currentFleet.fleetClass === 'smee') {
      // Classic SMEE dual-handle: left controller handles power (0..P4), right brass brake valve handles B1..EMER!
      const pwrNotch = Math.max(0, train.notch);
      const brkNotch = Math.max(0, -train.notch);
      const targetPwrTilt = -pwrNotch * 0.16;
      leverArm.rotation.x += (targetPwrTilt - leverArm.rotation.x) * 0.35;
      const targetBrkYaw = -0.55 + brkNotch * 0.32;
      smeeBrakeArm.rotation.y += (targetBrkYaw - smeeBrakeArm.rotation.y) * 0.35;
    } else {
      const targetTilt = -train.notch * 0.145;
      leverArm.rotation.x += (targetTilt - leverArm.rotation.x) * 0.35;
    }

    // Wiper oscillation
    if (train.wiperOn) {
      wiperPivot.rotation.z = Math.sin(elapsedSec * 4.5) * 0.65;
    } else {
      wiperPivot.rotation.z += (-0.75 - wiperPivot.rotation.z) * 0.15;
    }

    // Headlight intensity
    const hlIntensity = train.headlightsOn ? (1 - pose.portalExposure * 0.75) * 145 : 0;
    headlightLeft.intensity = hlIntensity;
    headlightRight.intensity = hlIntensity;

    // Button highlight states
    const closeMat = buttonMats.get('closeDoors');
    if (closeMat) {
      closeMat.color.setHex(train.doorState === 'CLOSED' ? 0x22c55e : 0x4b5563);
    }
    const resetMat = buttonMats.get('reset');
    if (resetMat) {
      resetMat.color.setHex(
        train.tripped && Math.floor(elapsedSec * 4) % 2 === 0 ? 0xfacc15 : 0x10b981
      );
    }

    // Throttle live Canvas redraws to ~12 Hz (plenty smooth & saves 40% of WebGL texImage2D uploads)
    if (elapsedSec - lastCanvasUpdate >= 0.08) {
      lastCanvasUpdate = elapsedSec;
      const mph = Math.round(mpsToMph(train.speedMps));
      const limitMph = Math.round(mpsToMph(train.speedLimitMps));

      const sigRt = signalStep.nextSignal?.runtime;
      const aspect = sigRt?.aspect ?? 'GREEN';
      const aspectHex =
        aspect === 'RED'
          ? '#EF4444'
          : aspect === 'YELLOW' || aspect === 'DIVERGING'
            ? '#FACC15'
            : '#22C55E';
      const distStr = signalStep.nextSignal
        ? `${Math.round(signalStep.nextSignal.distanceM)}m`
        : '--';

      if (currentFleet.fleetClass === 'smee') {
        // ===== CLASSIC SMEE ANALOG DIAL SPEEDOMETER & LAMP PANEL (R62A / R46 / R68) =====
        aduCtx.fillStyle = '#141816';
        aduCtx.fillRect(0, 0, 512, 256);
        aduCtx.strokeStyle = '#4B5752';
        aduCtx.lineWidth = 5;
        aduCtx.strokeRect(3, 3, 506, 250);

        // Classic circular analog speedometer (0..60 MPH) on left
        const scx = 124;
        const scy = 132;
        const sr = 98;
        aduCtx.fillStyle = '#0B0D0B';
        aduCtx.beginPath();
        aduCtx.arc(scx, scy, sr, 0, Math.PI * 2);
        aduCtx.fill();
        aduCtx.strokeStyle = '#8C9991';
        aduCtx.lineWidth = 4;
        aduCtx.stroke();

        const a0 = Math.PI * 0.78;
        const aSpan = Math.PI * 1.44;
        for (let v = 0; v <= 60; v += 5) {
          const ang = a0 + (v / 60) * aSpan;
          const major = v % 10 === 0;
          aduCtx.strokeStyle = v > limitMph ? '#EF4444' : '#FDE68A';
          aduCtx.lineWidth = major ? 3 : 1.5;
          aduCtx.beginPath();
          aduCtx.moveTo(scx + Math.cos(ang) * (sr - (major ? 18 : 10)), scy + Math.sin(ang) * (sr - (major ? 18 : 10)));
          aduCtx.lineTo(scx + Math.cos(ang) * (sr - 4), scy + Math.sin(ang) * (sr - 4));
          aduCtx.stroke();
          if (major) {
            aduCtx.fillStyle = '#FEF3C7';
            aduCtx.font = 'bold 16px sans-serif';
            aduCtx.textAlign = 'center';
            aduCtx.fillText(String(v), scx + Math.cos(ang) * (sr - 31), scy + Math.sin(ang) * (sr - 31) + 5);
          }
        }
        aduCtx.fillStyle = '#D97706';
        aduCtx.font = 'bold 13px monospace';
        aduCtx.textAlign = 'center';
        aduCtx.fillText(`${currentFleet.modelCode} MPH`, scx, scy + 52);

        // Sweeping analog speedometer needle
        const needleAng = a0 + Math.min(1, mph / 60) * aSpan;
        aduCtx.strokeStyle = '#F97316';
        aduCtx.lineWidth = 4.5;
        aduCtx.beginPath();
        aduCtx.moveTo(scx, scy);
        aduCtx.lineTo(scx + Math.cos(needleAng) * (sr - 18), scy + Math.sin(needleAng) * (sr - 18));
        aduCtx.stroke();
        aduCtx.fillStyle = '#CBD5E1';
        aduCtx.beginPath();
        aduCtx.arc(scx, scy, 7, 0, Math.PI * 2);
        aduCtx.fill();

        // Right-side vintage brass nameplate, incandescent aspect lamp & notch indicator
        aduCtx.fillStyle = '#1E2623';
        aduCtx.fillRect(242, 16, 252, 34);
        aduCtx.fillStyle = '#FDE68A';
        aduCtx.font = 'bold 15px monospace';
        aduCtx.textAlign = 'left';
        aduCtx.fillText(`NYC TA • ${currentFleet.modelCode} SMEE`, 252, 38);
        aduCtx.textAlign = 'right';
        aduCtx.fillText(`RT ${routeId}`, 484, 38);

        // Vintage indicator lamps
        aduCtx.fillStyle = '#0B0F0D';
        aduCtx.fillRect(242, 62, 252, 92);
        aduCtx.strokeStyle = '#47544F';
        aduCtx.lineWidth = 2;
        aduCtx.strokeRect(242, 62, 252, 92);

        aduCtx.beginPath();
        aduCtx.arc(280, 108, 22, 0, Math.PI * 2);
        aduCtx.fillStyle = aspectHex;
        aduCtx.fill();
        aduCtx.textAlign = 'left';
        aduCtx.fillStyle = '#FEF3C7';
        aduCtx.font = 'bold 22px monospace';
        aduCtx.fillText(aspect, 314, 102);
        aduCtx.fillStyle = '#A7B5AF';
        aduCtx.font = '17px monospace';
        aduCtx.fillText(`LIM ${limitMph} • ${distStr}`, 314, 130);

        // Mechanical Controller + Door / Trip Lamps
        aduCtx.fillStyle = train.notch > 0 ? '#14532D' : train.notch < 0 ? '#7F1D1D' : '#1F2925';
        aduCtx.fillRect(242, 168, 118, 66);
        aduCtx.fillStyle = '#FEF3C7';
        aduCtx.font = 'bold 28px monospace';
        aduCtx.fillText(formatNotch(train.notch), 258, 211);

        aduCtx.fillStyle = train.tripped
          ? '#DC2626'
          : train.doorState === 'CLOSED'
            ? '#15803D'
            : '#D97706';
        aduCtx.fillRect(372, 168, 122, 66);
        aduCtx.fillStyle = '#FFFFFF';
        aduCtx.font = 'bold 18px sans-serif';
        aduCtx.fillText(
          train.tripped ? 'TRIPPED' : train.doorState === 'CLOSED' ? 'DRS CLSD' : 'DRS OPEN',
          384,
          208
        );
      } else if (currentFleet.fleetClass === 'r211') {
        // ===== NEXT-GEN R211A / R211S CBTC GLASS COCKPIT =====
        aduCtx.fillStyle = '#040812';
        aduCtx.fillRect(0, 0, 512, 256);
        aduCtx.strokeStyle = '#0EA5E9';
        aduCtx.lineWidth = 3;
        aduCtx.strokeRect(2, 2, 508, 252);

        // Sleek R211 top telemetry bar
        aduCtx.fillStyle = '#0B172A';
        aduCtx.fillRect(8, 8, 496, 30);
        aduCtx.fillStyle = '#38BDF8';
        aduCtx.font = 'bold 14px monospace';
        aduCtx.textAlign = 'left';
        aduCtx.fillText(`MTA ${currentFleet.modelCode} • CBTC GLASS COCKPIT`, 18, 28);
        aduCtx.textAlign = 'right';
        aduCtx.fillStyle = '#FACC15';
        aduCtx.fillText(`LINE ${routeId}`, 494, 28);

        // Radial Arc Speedometer with CBTC Target Speed Ring
        const rcx = 112;
        const rcy = 144;
        const rr = 78;
        const a0 = Math.PI * 0.78;
        const aSpan = Math.PI * 1.44;
        aduCtx.strokeStyle = '#1E293B';
        aduCtx.lineWidth = 14;
        aduCtx.beginPath();
        aduCtx.arc(rcx, rcy, rr, a0, a0 + aSpan);
        aduCtx.stroke();

        // Speed arc fill
        const spdFrac = Math.min(1, mph / 60);
        aduCtx.strokeStyle = mph > limitMph + 2 ? '#EF4444' : '#22D3EE';
        aduCtx.lineWidth = 14;
        aduCtx.beginPath();
        aduCtx.arc(rcx, rcy, rr, a0, a0 + aSpan * spdFrac);
        aduCtx.stroke();

        // CBTC Limit Marker tick on radial ring
        const limAng = a0 + Math.min(1, limitMph / 60) * aSpan;
        aduCtx.strokeStyle = '#FACC15';
        aduCtx.lineWidth = 4;
        aduCtx.beginPath();
        aduCtx.moveTo(rcx + Math.cos(limAng) * (rr - 12), rcy + Math.sin(limAng) * (rr - 12));
        aduCtx.lineTo(rcx + Math.cos(limAng) * (rr + 12), rcy + Math.sin(limAng) * (rr + 12));
        aduCtx.stroke();

        aduCtx.textAlign = 'center';
        aduCtx.fillStyle = mph > limitMph + 2 ? '#EF4444' : '#F8FAFC';
        aduCtx.font = 'bold 54px monospace';
        aduCtx.fillText(String(mph).padStart(2, '0'), rcx, rcy + 14);
        aduCtx.fillStyle = '#38BDF8';
        aduCtx.font = 'bold 14px sans-serif';
        aduCtx.fillText(`MPH • MAX ${limitMph}`, rcx, rcy + 38);

        // Right-side CBTC Signal & Notch Cards
        aduCtx.textAlign = 'left';
        aduCtx.fillStyle = '#0B1324';
        aduCtx.fillRect(216, 48, 282, 114);
        aduCtx.strokeStyle = '#1E3A5F';
        aduCtx.lineWidth = 2;
        aduCtx.strokeRect(216, 48, 282, 114);

        aduCtx.beginPath();
        aduCtx.arc(256, 94, 22, 0, Math.PI * 2);
        aduCtx.fillStyle = aspectHex;
        aduCtx.fill();
        aduCtx.fillStyle = '#F8FAFC';
        aduCtx.font = 'bold 24px sans-serif';
        aduCtx.fillText(aspect, 292, 90);
        aduCtx.fillStyle = '#7DD3FC';
        aduCtx.font = '18px monospace';
        aduCtx.fillText(`CBTC ${sigRt?.def.label ?? ''} (${distStr})`, 292, 118);
        aduCtx.fillStyle = '#94A3B8';
        aduCtx.font = '16px monospace';
        aduCtx.fillText(
          signalStep.activeTimer
            ? `${signalStep.activeTimer.def.timerType} ${signalStep.activeTimer.timerRemainingSec.toFixed(1)}s @ ${signalStep.activeTimer.def.timerSpeedMph}`
            : `OPEN-GANGWAY • SCORE ${progress.score}`,
          228,
          150
        );

        // Bottom Telemetry Pills
        aduCtx.fillStyle = train.notch > 0 ? '#065F46' : train.notch < 0 ? '#7F1D1D' : '#0F172A';
        aduCtx.fillRect(216, 174, 88, 60);
        aduCtx.fillStyle = '#F8FAFC';
        aduCtx.font = 'bold 26px monospace';
        aduCtx.fillText(formatNotch(train.notch), 232, 212);

        aduCtx.fillStyle = train.doorState === 'CLOSED' ? '#047857' : '#EA580C';
        aduCtx.fillRect(312, 174, 92, 60);
        aduCtx.fillStyle = '#FFFFFF';
        aduCtx.font = 'bold 17px sans-serif';
        aduCtx.fillText(train.doorState === 'CLOSED' ? 'CLOSED' : 'OPEN', 324, 210);

        aduCtx.fillStyle = train.tripped ? '#DC2626' : '#0F172A';
        aduCtx.fillRect(412, 174, 86, 60);
        aduCtx.fillStyle = train.tripped ? '#FFFFFF' : '#38BDF8';
        aduCtx.font = 'bold 17px sans-serif';
        aduCtx.fillText(train.tripped ? 'TRIP!' : 'CBTC', 426, 210);
      } else {
        // ===== MODERN NTT TOD DISPLAY (R142 / R160 / R179 / R188) =====
        aduCtx.fillStyle = '#080C12';
        aduCtx.fillRect(0, 0, 512, 256);
        const sheen = aduCtx.createLinearGradient(0, 0, 512, 256);
        sheen.addColorStop(0, 'rgba(56, 189, 248, 0.06)');
        sheen.addColorStop(0.5, 'rgba(15, 23, 42, 0)');
        sheen.addColorStop(1, 'rgba(255, 255, 255, 0.04)');
        aduCtx.fillStyle = sheen;
        aduCtx.fillRect(0, 0, 512, 256);

        aduCtx.strokeStyle = '#475569';
        aduCtx.lineWidth = 4;
        aduCtx.strokeRect(2, 2, 508, 252);

        aduCtx.fillStyle = '#141B26';
        aduCtx.fillRect(10, 10, 492, 28);
        aduCtx.fillStyle = '#94A3B8';
        aduCtx.font = 'bold 14px monospace';
        aduCtx.textAlign = 'left';
        aduCtx.fillText(`MTA TOD • ${currentFleet.modelCode} TRAIN OPERATOR DISPLAY`, 18, 29);
        aduCtx.textAlign = 'right';
        aduCtx.fillStyle = '#38BDF8';
        aduCtx.fillText(`LINE ${routeId}`, 494, 29);

        aduCtx.textAlign = 'left';
        aduCtx.fillStyle = mph > limitMph + 2 ? '#EF4444' : '#38BDF8';
        aduCtx.font = 'bold 82px monospace';
        aduCtx.fillText(String(mph).padStart(2, '0'), 22, 114);
        aduCtx.fillStyle = '#CBD5E1';
        aduCtx.font = 'bold 20px sans-serif';
        aduCtx.fillText(`MPH  / LIM ${limitMph}`, 24, 142);

        aduCtx.fillStyle = '#1E293B';
        aduCtx.fillRect(24, 152, 174, 10);
        aduCtx.fillStyle = mph > limitMph + 2 ? '#EF4444' : '#22C55E';
        aduCtx.fillRect(24, 152, Math.min(174, (mph / Math.max(10, limitMph)) * 140), 10);

        aduCtx.fillStyle = train.notch > 0 ? '#14532D' : train.notch < 0 ? '#7F1D1D' : '#1E293B';
        aduCtx.fillRect(22, 176, 176, 56);
        aduCtx.strokeStyle = '#334155';
        aduCtx.lineWidth = 2;
        aduCtx.strokeRect(22, 176, 176, 56);
        aduCtx.fillStyle = '#F8FAFC';
        aduCtx.font = 'bold 30px monospace';
        aduCtx.fillText(formatNotch(train.notch), 42, 214);

        aduCtx.fillStyle = '#0F172A';
        aduCtx.fillRect(214, 46, 282, 118);
        aduCtx.strokeStyle = '#334155';
        aduCtx.strokeRect(214, 46, 282, 118);

        aduCtx.beginPath();
        aduCtx.arc(256, 92, 25, 0, Math.PI * 2);
        aduCtx.fillStyle = '#020617';
        aduCtx.fill();
        aduCtx.beginPath();
        aduCtx.arc(256, 92, 20, 0, Math.PI * 2);
        aduCtx.fillStyle = aspectHex;
        aduCtx.fill();

        aduCtx.fillStyle = '#F8FAFC';
        aduCtx.font = 'bold 24px sans-serif';
        aduCtx.fillText(aspect, 294, 88);
        aduCtx.fillStyle = '#94A3B8';
        aduCtx.font = '20px monospace';
        aduCtx.fillText(`SIG ${sigRt?.def.label ?? ''} (${distStr})`, 294, 116);

        if (signalStep.activeTimer) {
          aduCtx.fillStyle = '#FACC15';
          aduCtx.font = 'bold 21px monospace';
          aduCtx.fillText(
            `${signalStep.activeTimer.def.timerType} ${signalStep.activeTimer.timerRemainingSec.toFixed(1)}s @ ${signalStep.activeTimer.def.timerSpeedMph}`,
            228,
            150
          );
        } else {
          aduCtx.fillStyle = '#94A3B8';
          aduCtx.font = '18px monospace';
          aduCtx.fillText(`HEADLIGHT ${train.headlightsOn ? 'ON' : 'OFF'}  •  SCORE ${progress.score}`, 228, 150);
        }

        aduCtx.fillStyle = train.doorState === 'CLOSED' ? '#15803D' : '#EA580C';
        aduCtx.fillRect(214, 176, 136, 56);
        aduCtx.fillStyle = '#FFFFFF';
        aduCtx.font = 'bold 20px sans-serif';
        aduCtx.fillText(
          train.doorState === 'CLOSED' ? 'DRS CLSD' : `DR ${train.openSide?.toUpperCase() ?? ''}`,
          226,
          211
        );

        aduCtx.fillStyle = train.tripped
          ? '#DC2626'
          : train.deadmanWarning
            ? '#D97706'
            : '#1E293B';
        aduCtx.fillRect(360, 176, 136, 56);
        aduCtx.fillStyle = '#FFFFFF';
        aduCtx.fillText(
          train.tripped ? 'TRIPPED!' : train.deadmanWarning ? 'DEADMAN!' : 'CAB OK',
          372,
          211
        );
      }
      aduTex.needsUpdate = true;

      // Draw Fleet-Specific Right-Hand Air / Diagnostics Panel (320x256 exact 1.25:1 aspect)
      if (currentFleet.fleetClass === 'r211') {
        // R211 Full Digital Glass-Cockpit Air & Braking MFD (zero analog dials!)
        airCtx.fillStyle = '#040812';
        airCtx.fillRect(0, 0, 320, 256);
        airCtx.strokeStyle = '#0EA5E9';
        airCtx.lineWidth = 3;
        airCtx.strokeRect(2, 2, 316, 252);

        airCtx.fillStyle = '#0B172A';
        airCtx.fillRect(8, 8, 304, 28);
        airCtx.fillStyle = '#38BDF8';
        airCtx.font = 'bold 14px monospace';
        airCtx.textAlign = 'left';
        airCtx.fillText('R211 PNEUMATIC & BRAKE MFD', 16, 27);

        const drawBar = (y: number, label: string, val: number, max: number, color: string) => {
          airCtx.fillStyle = '#94A3B8';
          airCtx.font = 'bold 15px monospace';
          airCtx.textAlign = 'left';
          airCtx.fillText(label, 16, y);
          airCtx.fillStyle = color;
          airCtx.textAlign = 'right';
          airCtx.fillText(`${Math.round(val)} PSI`, 304, y);
          airCtx.fillStyle = '#1E293B';
          airCtx.fillRect(16, y + 8, 288, 22);
          airCtx.fillStyle = color;
          airCtx.fillRect(16, y + 8, Math.max(4, Math.min(288, (val / max) * 288)), 22);
        };

        drawBar(64, 'MAIN RESERVOIR', train.mainReservoirPsi, 160, '#38BDF8');
        drawBar(128, 'BRAKE PIPE', train.brakePipePsi, 160, train.brakePipePsi < 80 ? '#EF4444' : '#22C55E');
        drawBar(192, 'BRAKE CYLINDER', train.brakeCylinderPsi, 100, '#F59E0B');

        airCtx.fillStyle = '#64748B';
        airCtx.font = 'bold 13px monospace';
        airCtx.textAlign = 'left';
        airCtx.fillText(train.notch < 0 ? 'REGEN + FRICTION BLEND' : 'AIR SYSTEM NOMINAL', 16, 242);
      } else {
        const isSmee = currentFleet.fleetClass === 'smee';
        airCtx.fillStyle = isSmee ? '#141A17' : '#0D1117';
        airCtx.fillRect(0, 0, 320, 256);
        airCtx.strokeStyle = isSmee ? '#8C7343' : '#334155';
        airCtx.lineWidth = 4;
        airCtx.strokeRect(2, 2, 316, 252);

        const drawDialFace = (cx: number, cy: number, r: number, redLowFrac: number) => {
          airCtx.fillStyle = isSmee ? '#0B0E0C' : '#06080D';
          airCtx.beginPath();
          airCtx.arc(cx, cy, r, 0, Math.PI * 2);
          airCtx.fill();
          airCtx.strokeStyle = isSmee ? '#C49A45' : '#64748B';
          airCtx.lineWidth = isSmee ? 4 : 3;
          airCtx.stroke();

          const a0 = Math.PI * 0.75;
          const aSpan = Math.PI * 1.5;
          if (redLowFrac > 0) {
            airCtx.strokeStyle = '#EF4444';
            airCtx.lineWidth = 5;
            airCtx.beginPath();
            airCtx.arc(cx, cy, r - 8, a0, a0 + aSpan * redLowFrac);
            airCtx.stroke();
          }
          for (let t = 0; t <= 8; t++) {
            const ang = a0 + (t / 8) * aSpan;
            const x0 = cx + Math.cos(ang) * (r - 12);
            const y0 = cy + Math.sin(ang) * (r - 12);
            const x1 = cx + Math.cos(ang) * (r - 4);
            const y1 = cy + Math.sin(ang) * (r - 4);
            airCtx.strokeStyle = isSmee ? '#FDE68A' : '#CBD5E1';
            airCtx.lineWidth = t % 2 === 0 ? 2.5 : 1.5;
            airCtx.beginPath();
            airCtx.moveTo(x0, y0);
            airCtx.lineTo(x1, y1);
            airCtx.stroke();
          }
        };

        const drawNeedle = (cx: number, cy: number, r: number, frac: number, color: string) => {
          const clamped = Math.max(0, Math.min(1, frac));
          const ang = Math.PI * 0.75 + clamped * Math.PI * 1.5;
          airCtx.strokeStyle = color;
          airCtx.lineWidth = 3.2;
          airCtx.beginPath();
          airCtx.moveTo(cx, cy);
          airCtx.lineTo(cx + Math.cos(ang) * (r - 10), cy + Math.sin(ang) * (r - 10));
          airCtx.stroke();
          airCtx.fillStyle = isSmee ? '#D4A348' : '#E2E8F0';
          airCtx.beginPath();
          airCtx.arc(cx, cy, 4.5, 0, Math.PI * 2);
          airCtx.fill();
        };

        // Top Duplex Dial: Main Reservoir + Brake Pipe
        drawDialFace(76, 68, 52, 0.45);
        drawNeedle(76, 68, 50, train.mainReservoirPsi / 160, isSmee ? '#FDE68A' : '#38BDF8');
        drawNeedle(76, 68, 44, train.brakePipePsi / 160, train.brakePipePsi < 80 ? '#EF4444' : '#22C55E');

        // Bottom Dial: Brake Cylinder
        drawDialFace(76, 188, 52, 0);
        drawNeedle(76, 188, 48, train.brakeCylinderPsi / 100, '#F59E0B');

        // Right Readouts (spaced cleanly across 320px width)
        airCtx.textAlign = 'left';
        airCtx.fillStyle = isSmee ? '#FEF3C7' : '#38BDF8';
        airCtx.font = 'bold 22px monospace';
        airCtx.fillText(`MR ${Math.round(train.mainReservoirPsi)}`, 154, 52);
        airCtx.fillStyle = train.brakePipePsi < 80 ? '#EF4444' : '#22C55E';
        airCtx.fillText(`BP ${Math.round(train.brakePipePsi)}`, 154, 88);
        airCtx.fillStyle = '#94A3B8';
        airCtx.font = 'bold 14px sans-serif';
        airCtx.fillText(isSmee ? 'SMEE AIR PSI' : 'DUPLEX PSI', 154, 112);

        airCtx.fillStyle = '#F59E0B';
        airCtx.font = 'bold 24px monospace';
        airCtx.fillText(`BC ${Math.round(train.brakeCylinderPsi)}`, 154, 186);
        airCtx.fillStyle = '#94A3B8';
        airCtx.font = 'bold 14px sans-serif';
        airCtx.fillText('BRAKE CYL PSI', 154, 210);
      }

      airTex.needsUpdate = true;
    }
  };

  return {
    group,
    interactables,
    headlightLeft,
    headlightRight,
    setFleet,
    update,
  };
}
