import type { ShiftSimulation } from '../sim/shiftManager.ts';
import { computeStopMarkerNeedlePct } from '../sim/stationOps.ts';
import { samplePath } from '../sim/trackMath.ts';
import { formatNotch, mpsToMph } from '../sim/trainPhysics.ts';
import type {
  AssistSettings,
  CorridorNetwork,
  DoorSide,
  RealismPreset,
  ShiftDef,
  ShiftReport,
  SystemOverview,
  TimeOfDay,
} from '../sim/types.ts';
import type { CameraMode } from '../render/cabInterior.ts';
import { getFleetSpecForRoute } from '../render/fleetCatalog.ts';

const MANHATTAN_POLY_XZ: Array<[number, number]> = [
  [-2004, 719],
  [-2257, 398],
  [-1945, -1205],
  [-1582, -3858],
  [-848, -6124],
  [755, -8611],
  [2485, -12259],
  [3962, -16017],
  [5397, -18891],
  [6705, -18394],
  [5818, -16459],
  [4721, -14138],
  [4764, -11319],
  [5143, -9551],
  [4046, -7616],
  [2738, -5737],
  [1599, -4024],
  [1599, -2200],
  [1093, -486],
  [-511, -210],
  [-1354, 453],
];

const BK_QUEENS_POLY_XZ: Array<[number, number]> = [
  [1200, 800],
  [350, -400],
  [1800, -2400],
  [2400, -5200],
  [4200, -8200],
  [14000, -8000],
  [15000, 15000],
  [-2500, 15000],
];

const BRONX_POLY_XZ: Array<[number, number]> = [
  [4900, -11600],
  [5900, -16600],
  [7000, -19500],
  [14500, -19500],
  [14500, -9500],
  [5500, -9500],
];

const NJ_POLY_XZ: Array<[number, number]> = [
  [-3050, 2000],
  [-3200, -2000],
  [-2500, -5500],
  [-450, -9200],
  [2500, -16000],
  [-12000, -16000],
  [-12000, 6000],
];

export interface HudCallbacks {
  onStartShift: (
    shiftId: string,
    timeOfDay: TimeOfDay,
    preset: RealismPreset,
    startStopIndex?: number
  ) => void;
  onOpenSystemMap: () => void;
  onStepNotch: (delta: -1 | 1) => void;
  onZebraCheck: () => void;
  onOpenDoors: (side: DoorSide | 'auto') => void;
  onCloseDoors: () => void;
  onHornDown: () => void;
  onHornUp: () => void;
  onEmergency: () => void;
  onResetHold: (held: boolean) => void;
  onCameraMode: (mode: CameraMode) => void;
  onChangeEnds: () => void;
  onTimeOfDayChange: (tod: TimeOfDay) => void;
  onAssistsChange: (assists: AssistSettings) => void;
  onToggleMute: () => boolean;
  onVolumeChange: (vol01: number) => void;
  getVolume: () => number;
  getAudioStatus: () => { realTracksLoaded: number; titles: string[] };
  onTogglePause: () => void;
  onRestartShift: () => void;
  onReturnToDispatcher: () => void;
}

function formatClockSec(totalSec: number): string {
  const sign = totalSec < 0 ? '-' : '+';
  const abs = Math.abs(Math.round(totalSec));
  const m = Math.floor(abs / 60);
  const s = abs % 60;
  return `${sign}${m}:${String(s).padStart(2, '0')}`;
}

export class HudController {
  private root: HTMLElement;
  private network: CorridorNetwork;
  private cb: HudCallbacks;

  private selectedRouteId = 'Q';
  private selectedShiftId = 'Q_SB';
  private selectedStartStopIndex = 0;
  private selectedTimeOfDay: TimeOfDay = 'day';
  private selectedPreset: RealismPreset = 'authentic';
  private syncDispatcherUi: (() => void) | null = null;

  // DOM references
  private dispatcherModal: HTMLDivElement;
  private settingsModal: HTMLDivElement;
  private pauseModal: HTMLDivElement;
  private reportModal: HTMLDivElement;

  private hudWrapper: HTMLDivElement;
  private routeBulletEl: HTMLSpanElement;
  private headsignEl: HTMLDivElement;
  private nextStopEl: HTMLDivElement;
  private speedEl: HTMLDivElement;
  private limitEl: HTMLDivElement;
  private scheduleEl: HTMLDivElement;
  private scoreEl: HTMLDivElement;
  private signalDotEl: HTMLSpanElement;
  private signalTextEl: HTMLSpanElement;
  private bannerEl: HTMLDivElement;
  private stopGuideEl: HTMLDivElement;
  private stopGuideTitleEl: HTMLSpanElement;
  private stopGuideErrEl: HTMLSpanElement;
  private stopNeedleEl: HTMLDivElement;
  private notchEl: HTMLDivElement;
  private gradeTextEl: HTMLSpanElement;
  private sparkCanvas: HTMLCanvasElement;
  private sparkCtx: CanvasRenderingContext2D;
  private muteBtn: HTMLButtonElement;
  private changeEndsBtn: HTMLButtonElement;
  private camButtons = new Map<CameraMode, HTMLButtonElement>();
  private elevationProfile: number[] = [];

  // Live Route Strip & Geographic Manhattan/Subway Radar Minimap
  private overview: SystemOverview | null = null;
  private minimapEl: HTMLDivElement;
  private mmBulletEl: HTMLSpanElement;
  private mmTitleEl: HTMLDivElement;
  private mmRemEl: HTMLDivElement;
  private mmGeoCanvas: HTMLCanvasElement;
  private mmGeoCtx: CanvasRenderingContext2D;
  private mmGeoZoomIdx = 1; // 0 = Local (0.095 px/m), 1 = Manhattan/Corridor (0.036 px/m), 2 = Metro (0.014 px/m)
  private mmGeoScaleLabelEl: HTMLSpanElement;
  private mmScrollEl: HTMLDivElement;
  private mmListEl: HTMLDivElement;
  private mmSpineEl: HTMLDivElement;
  private mmTrainEl: HTMLDivElement;
  private minimapCollapsed = false;
  private minimapNodes: Array<{
    pathS: number;
    stopIdx: number | null;
    isSwitch?: boolean;
    rowEl: HTMLDivElement;
    dotEl: HTMLDivElement;
    metaEl: HTMLSpanElement;
    sideLabel: string;
  }> = [];
  private lastScrolledStopIdx = -2;

  constructor(root: HTMLElement, network: CorridorNetwork, cb: HudCallbacks) {
    this.root = root;
    this.network = network;
    this.cb = cb;

    this.hudWrapper = document.createElement('div');
    this.hudWrapper.className = 'hidden';

    // Top HUD
    const top = document.createElement('div');
    top.className = 'hud-top pointer-auto';

    const routeGrp = document.createElement('div');
    routeGrp.className = 'hud-route-group';
    this.routeBulletEl = document.createElement('span');
    this.routeBulletEl.className = 'mta-bullet';
    this.routeBulletEl.style.cssText = 'width:40px;height:40px;font-size:22px;';
    const stopBox = document.createElement('div');
    stopBox.className = 'hud-next-stop';
    this.headsignEl = document.createElement('div');
    this.headsignEl.className = 'hud-next-label';
    this.nextStopEl = document.createElement('div');
    this.nextStopEl.className = 'hud-next-value';
    stopBox.append(this.headsignEl, this.nextStopEl);
    routeGrp.append(this.routeBulletEl, stopBox);

    const metrics = document.createElement('div');
    metrics.className = 'hud-metrics';

    const makeMetric = (label: string, init: string) => {
      const box = document.createElement('div');
      box.className = 'hud-metric';
      const l = document.createElement('div');
      l.className = 'label';
      l.textContent = label;
      const v = document.createElement('div');
      v.className = 'val';
      v.textContent = init;
      box.append(l, v);
      metrics.appendChild(box);
      return v;
    };
    this.speedEl = makeMetric('SPEED', '0 MPH');
    this.limitEl = makeMetric('LIMIT', '45 MPH');
    this.scheduleEl = makeMetric('SCHEDULE', '+0:00');
    this.scoreEl = makeMetric('SCORE', '100');

    const sigPill = document.createElement('div');
    sigPill.className = 'signal-pill';
    this.signalDotEl = document.createElement('span');
    this.signalDotEl.className = 'signal-dot';
    this.signalTextEl = document.createElement('span');
    sigPill.append(this.signalDotEl, this.signalTextEl);
    metrics.appendChild(sigPill);

    const actions = document.createElement('div');
    actions.className = 'hud-actions-top';
    const mapBtn = document.createElement('button');
    mapBtn.className = 'btn btn-primary';
    mapBtn.textContent = 'NYC Map (M)';
    mapBtn.addEventListener('click', cb.onOpenSystemMap);

    const setBtn = document.createElement('button');
    setBtn.className = 'btn';
    setBtn.textContent = 'Assists';
    setBtn.addEventListener('click', () => this.openSettings());

    this.muteBtn = document.createElement('button');
    this.muteBtn.className = 'btn';
    this.muteBtn.textContent = 'Sound: ON';
    this.muteBtn.addEventListener('click', () => {
      const m = cb.onToggleMute();
      this.muteBtn.textContent = m ? 'Sound: OFF' : 'Sound: ON';
    });

    const pauseBtn = document.createElement('button');
    pauseBtn.className = 'btn';
    pauseBtn.textContent = 'Menu (Esc)';
    pauseBtn.addEventListener('click', cb.onTogglePause);

    actions.append(mapBtn, setBtn, this.muteBtn, pauseBtn);
    top.append(routeGrp, metrics, actions);

    // Banner & Stop Alignment Guide
    this.bannerEl = document.createElement('div');
    this.bannerEl.className = 'hud-banner info';

    this.stopGuideEl = document.createElement('div');
    this.stopGuideEl.className = 'stop-guide-card hidden';
    const sgHead = document.createElement('div');
    sgHead.className = 'stop-guide-header';
    this.stopGuideTitleEl = document.createElement('span');
    this.stopGuideErrEl = document.createElement('span');
    sgHead.append(this.stopGuideTitleEl, this.stopGuideErrEl);
    const sgBar = document.createElement('div');
    sgBar.className = 'stop-track-bar';
    const sgAccZone = document.createElement('div');
    sgAccZone.className = 'stop-acceptable-zone';
    const sgGoodZone = document.createElement('div');
    sgGoodZone.className = 'stop-good-zone';
    const sgZone = document.createElement('div');
    sgZone.className = 'stop-sweet-zone';
    const sgCenterTick = document.createElement('div');
    sgCenterTick.className = 'stop-center-tick';
    this.stopNeedleEl = document.createElement('div');
    this.stopNeedleEl.className = 'stop-needle';
    sgBar.append(sgAccZone, sgGoodZone, sgZone, sgCenterTick, this.stopNeedleEl);

    const sgTicks = document.createElement('div');
    sgTicks.className = 'stop-scale-ticks';
    for (const [mVal, lbl] of [
      [-100, '-100m'],
      [-25, '-25m'],
      [-4.5, '-4.5'],
      [0, '0m'],
      [4.5, '+4.5'],
      [10, '+10'],
    ] as Array<[number, string]>) {
      const sp = document.createElement('span');
      sp.textContent = lbl;
      sp.style.left = `${computeStopMarkerNeedlePct(mVal).toFixed(1)}%`;
      sgTicks.appendChild(sp);
    }
    this.stopGuideEl.append(sgHead, sgBar, sgTicks);

    // Live Route Strip Minimap (Right Side)
    this.minimapEl = document.createElement('div');
    this.minimapEl.className = 'route-minimap pointer-auto';
    const mmHead = document.createElement('div');
    mmHead.className = 'mm-header';
    const mmLeft = document.createElement('div');
    mmLeft.className = 'mm-header-left';
    this.mmBulletEl = document.createElement('span');
    this.mmBulletEl.className = 'mta-bullet';
    this.mmBulletEl.style.cssText = 'width:20px;height:20px;font-size:12px;';
    const mmTitles = document.createElement('div');
    mmTitles.style.minWidth = '0';
    this.mmTitleEl = document.createElement('div');
    this.mmTitleEl.className = 'mm-title';
    this.mmRemEl = document.createElement('div');
    this.mmRemEl.className = 'mm-sub';
    mmTitles.append(this.mmTitleEl, this.mmRemEl);
    mmLeft.append(this.mmBulletEl, mmTitles);

    const mmToggle = document.createElement('button');
    mmToggle.className = 'mm-toggle-btn';
    mmToggle.textContent = '▾';
    mmToggle.title = 'Collapse / Expand Route Minimap';
    mmToggle.addEventListener('click', () => {
      this.minimapCollapsed = !this.minimapCollapsed;
      this.minimapEl.classList.toggle('collapsed', this.minimapCollapsed);
      mmToggle.textContent = this.minimapCollapsed ? '▸' : '▾';
    });
    mmHead.append(mmLeft, mmToggle);

    this.mmScrollEl = document.createElement('div');
    this.mmScrollEl.className = 'mm-scroll';
    this.mmListEl = document.createElement('div');
    this.mmListEl.className = 'mm-list';
    this.mmSpineEl = document.createElement('div');
    this.mmSpineEl.className = 'mm-spine';
    this.mmTrainEl = document.createElement('div');
    this.mmTrainEl.className = 'mm-train-marker';
    this.mmScrollEl.append(this.mmListEl);

    // 2D Geographic Manhattan & Subway Lines Radar Panel
    const mmGeoWrap = document.createElement('div');
    mmGeoWrap.className = 'mm-geo-wrap';
    this.mmGeoCanvas = document.createElement('canvas');
    this.mmGeoCanvas.className = 'mm-geo-canvas';
    this.mmGeoCanvas.width = 480;
    this.mmGeoCanvas.height = 308;
    this.mmGeoCanvas.title = 'Click to open full 5-Borough NYC Subway Map (M)';
    this.mmGeoCanvas.addEventListener('click', () => this.cb.onOpenSystemMap());
    this.mmGeoCtx = this.mmGeoCanvas.getContext('2d')!;

    const mmGeoControls = document.createElement('div');
    mmGeoControls.className = 'mm-geo-controls';
    this.mmGeoScaleLabelEl = document.createElement('span');
    this.mmGeoScaleLabelEl.className = 'mm-geo-scale';
    this.mmGeoScaleLabelEl.textContent = 'MANHATTAN';

    const zoomOutBtn = document.createElement('button');
    zoomOutBtn.className = 'mm-geo-btn';
    zoomOutBtn.textContent = '−';
    zoomOutBtn.title = 'Zoom Out Geographic Minimap';
    zoomOutBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.mmGeoZoomIdx = Math.min(2, this.mmGeoZoomIdx + 1);
    });

    const zoomInBtn = document.createElement('button');
    zoomInBtn.className = 'mm-geo-btn';
    zoomInBtn.textContent = '+';
    zoomInBtn.title = 'Zoom In Geographic Minimap';
    zoomInBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.mmGeoZoomIdx = Math.max(0, this.mmGeoZoomIdx - 1);
    });

    mmGeoControls.append(this.mmGeoScaleLabelEl, zoomOutBtn, zoomInBtn);
    mmGeoWrap.append(this.mmGeoCanvas, mmGeoControls);

    this.minimapEl.append(mmHead, mmGeoWrap, this.mmScrollEl);

    // Bottom Controls Dock & Grade Sparkline
    const bottom = document.createElement('div');
    bottom.className = 'hud-bottom';

    const dock = document.createElement('div');
    dock.className = 'hud-controls-dock pointer-auto';

    const decBtn = document.createElement('button');
    decBtn.className = 'btn';
    decBtn.textContent = 'Brk (S)';
    decBtn.title = 'Apply Brake / Reduce Power (S)';
    decBtn.addEventListener('click', () => cb.onStepNotch(-1));

    this.notchEl = document.createElement('div');
    this.notchEl.className = 'notch-badge';
    this.notchEl.textContent = 'B2';

    const incBtn = document.createElement('button');
    incBtn.className = 'btn';
    incBtn.textContent = 'Pwr (W)';
    incBtn.title = 'Increase Power / Release Brake (W)';
    incBtn.addEventListener('click', () => cb.onStepNotch(1));

    const zebraBtn = document.createElement('button');
    zebraBtn.className = 'btn btn-warn';
    zebraBtn.textContent = 'Zebra (Z)';
    zebraBtn.addEventListener('click', cb.onZebraCheck);

    const lDoorBtn = document.createElement('button');
    lDoorBtn.className = 'btn btn-primary';
    lDoorBtn.textContent = 'L ([)';
    lDoorBtn.title = 'Open Left Doors ([)';
    lDoorBtn.addEventListener('click', () => cb.onOpenDoors('left'));

    const rDoorBtn = document.createElement('button');
    rDoorBtn.className = 'btn btn-primary';
    rDoorBtn.textContent = 'R (])';
    rDoorBtn.title = 'Open Right Doors (])';
    rDoorBtn.addEventListener('click', () => cb.onOpenDoors('right'));

    const clsBtn = document.createElement('button');
    clsBtn.className = 'btn btn-good';
    clsBtn.textContent = 'Cls (C)';
    clsBtn.title = 'Close Doors (C)';
    clsBtn.addEventListener('click', cb.onCloseDoors);

    const hornBtn = document.createElement('button');
    hornBtn.className = 'btn';
    hornBtn.textContent = 'Horn (H)';
    hornBtn.addEventListener('pointerdown', cb.onHornDown);
    hornBtn.addEventListener('pointerup', cb.onHornUp);
    hornBtn.addEventListener('pointerleave', cb.onHornUp);

    const resetBtn = document.createElement('button');
    resetBtn.className = 'btn';
    resetBtn.textContent = 'Rst (R)';
    resetBtn.title = 'Hold R to Reset Emergency Trip';
    resetBtn.addEventListener('pointerdown', () => cb.onResetHold(true));
    resetBtn.addEventListener('pointerup', () => cb.onResetHold(false));
    resetBtn.addEventListener('pointerleave', () => cb.onResetHold(false));

    const emerBtn = document.createElement('button');
    emerBtn.className = 'btn btn-danger';
    emerBtn.textContent = 'EMER (E)';
    emerBtn.addEventListener('click', cb.onEmergency);

    this.changeEndsBtn = document.createElement('button');
    this.changeEndsBtn.className = 'btn btn-warn hidden';
    this.changeEndsBtn.textContent = '⇄ Turn (T)';
    this.changeEndsBtn.title = 'Change Ends & Drive Switch (T)';
    this.changeEndsBtn.addEventListener('click', cb.onChangeEnds);

    dock.append(
      decBtn,
      this.notchEl,
      incBtn,
      zebraBtn,
      lDoorBtn,
      rDoorBtn,
      clsBtn,
      hornBtn,
      resetBtn,
      emerBtn,
      this.changeEndsBtn
    );

    const camModes: Array<[CameraMode, string]> = [
      ['cab', '1:Cab'],
      ['window', '2:Peek'],
      ['windshield', '3:Glass'],
      ['chase', '4:Train'],
      ['rear_peek', '5:Back'],
    ];
    for (const [m, label] of camModes) {
      const b = document.createElement('button');
      b.className = 'btn';
      b.textContent = label;
      b.addEventListener('click', () => cb.onCameraMode(m));
      this.camButtons.set(m, b);
      dock.appendChild(b);
    }

    const elevCard = document.createElement('div');
    elevCard.className = 'elevation-card pointer-auto';
    const elevTitle = document.createElement('div');
    elevTitle.className = 'elevation-title';
    elevTitle.innerHTML = '<span>PROFILE &amp; GRADE</span>';
    this.gradeTextEl = document.createElement('span');
    elevTitle.appendChild(this.gradeTextEl);
    this.sparkCanvas = document.createElement('canvas');
    this.sparkCanvas.width = 202;
    this.sparkCanvas.height = 46;
    this.sparkCtx = this.sparkCanvas.getContext('2d')!;
    elevCard.append(elevTitle, this.sparkCanvas);

    bottom.append(dock, elevCard);
    this.hudWrapper.append(top, this.bannerEl, this.stopGuideEl, this.minimapEl, bottom);

    // Modals
    this.dispatcherModal = this.buildDispatcherModal();
    this.settingsModal = document.createElement('div');
    this.settingsModal.className = 'modal-backdrop pointer-auto hidden';
    this.pauseModal = this.buildPauseModal();
    this.reportModal = document.createElement('div');
    this.reportModal.className = 'modal-backdrop pointer-auto hidden';

    this.root.append(
      this.hudWrapper,
      this.dispatcherModal,
      this.settingsModal,
      this.pauseModal,
      this.reportModal
    );
  }

  private buildDispatcherModal(): HTMLDivElement {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop pointer-auto';
    const card = document.createElement('div');
    card.className = 'modal-card';

    card.innerHTML = `
      <div class="modal-header">
        <div>
          <div class="modal-title">Third Rail — NYC Subway 3D Simulator (${this.network.meta.stationCount} 3D Stations)</div>
          <div class="modal-sub">All 25 NYC Subway &amp; SIR lines &bull; ${(this.network.meta.totalTrackMeters / 1000).toFixed(0)} km of 3D track &bull; ${this.network.shifts.length} playable shifts &bull; ${this.network.meta.buildingCount} real OSM buildings</div>
        </div>
        <button class="btn btn-primary" id="disp-map-btn">Full NYC Map (496 Stations)</button>
      </div>
      <div style="font-size:12px;font-weight:800;letter-spacing:0.06em;color:#94a3b8;text-transform:uppercase;">1. Select Line &amp; Direction</div>
      <div class="route-picker" id="disp-routes"></div>
      <div class="option-row" id="disp-dirs" style="margin-bottom:10px;"></div>
      <div class="disp-summary-box" id="disp-summary"></div>
      <div style="margin-bottom:14px;">
        <div style="font-size:12px;font-weight:800;letter-spacing:0.06em;color:#94a3b8;text-transform:uppercase;">2. Starting Station (Spawn Directly At Any Stop)</div>
        <select id="disp-start-station" class="disp-select"></select>
      </div>
      <div class="grid-2" style="margin-bottom:16px;">
        <div>
          <div style="font-size:12px;font-weight:800;letter-spacing:0.06em;color:#94a3b8;text-transform:uppercase;">3. Time of Day &amp; Ridership (Crowds &amp; Dwell)</div>
          <div class="option-row" id="disp-tod"></div>
        </div>
        <div>
          <div style="font-size:12px;font-weight:800;letter-spacing:0.06em;color:#94a3b8;text-transform:uppercase;">4. Simulation Realism</div>
          <div class="option-row" id="disp-preset"></div>
        </div>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:16px;padding-top:14px;border-top:1px solid rgba(148,163,184,0.2);">
        <div style="font-size:12px;color:#94a3b8;">
          <strong>Controls:</strong> W/S Throttle &amp; Brake (or drag 3D handle) &bull; Z Zebra Board &bull; [/] Open L/R Doors &bull; C Close Doors &bull; T Turn Back at Terminal &bull; 1-5 Views &bull; M NYC Map
        </div>
        <button class="btn btn-good" id="disp-start-btn" style="padding:11px 26px;font-size:15px;">Start Shift in Cab</button>
      </div>
    `;

    backdrop.appendChild(card);

    card.querySelector('#disp-map-btn')!.addEventListener('click', () => {
      this.cb.onOpenSystemMap();
    });

    const routesRow = card.querySelector('#disp-routes')!;
    const dirsRow = card.querySelector('#disp-dirs')!;
    const summaryEl = card.querySelector('#disp-summary')!;
    const stationSelect = card.querySelector('#disp-start-station') as HTMLSelectElement;

    const uniqueRoutes: Array<{ routeId: string; color: string; textColor: string; label: string }> = [];
    const seenRoutes = new Set<string>();
    const routeLineLabels: Record<string, string> = {
      '1': 'Bway–7th Ave Local',
      '2': '7th Ave Express',
      '3': '7th Ave Express',
      '4': 'Lexington Ave Exp',
      '5': 'Lexington Ave Exp',
      '6': 'Lexington Ave Loc',
      '7': 'Flushing Line',
      A: '8th Ave Express',
      C: '8th Ave Local',
      E: '8th Ave / Queens',
      B: '6th Ave / Brighton',
      D: '6th Ave / West End',
      F: '6th Ave / Culver',
      M: '6th Ave / Myrtle',
      G: 'Bklyn–Qns Crosstown',
      J: 'Nassau / Jamaica Loc',
      Z: 'Nassau / Jamaica Exp',
      L: '14th St–Canarsie',
      N: 'Broadway / Sea Beach',
      Q: '2nd Ave / Brighton',
      R: 'Broadway / 4th Ave',
      W: 'Astoria / Broadway',
      S: 'Shuttle (42 / FK / RK)',
      SIR: 'Staten Island Rwy',
    };
    for (const sh of this.network.shifts) {
      if (seenRoutes.has(sh.routeId)) continue;
      seenRoutes.add(sh.routeId);
      uniqueRoutes.push({
        routeId: sh.routeId,
        color: sh.routeColor,
        textColor: sh.routeTextColor,
        label: routeLineLabels[sh.routeId] ?? sh.routeId,
      });
    }

    const populateStations = (sh: ShiftDef) => {
      stationSelect.innerHTML = '';
      sh.scheduledStops.forEach((st, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        const tag =
          idx === 0
            ? ' (Origin Terminal)'
            : st.isTerminal
              ? ' (Final Terminal)'
              : '';
        opt.textContent = `${idx + 1}. ${st.stationName}${tag} — ${st.platformSide.toUpperCase()} doors`;
        stationSelect.appendChild(opt);
      });
      if (this.selectedStartStopIndex >= sh.scheduledStops.length) {
        this.selectedStartStopIndex = 0;
      }
      stationSelect.value = String(this.selectedStartStopIndex);
    };

    const routeBtns: HTMLButtonElement[] = [];
    const renderRouteSelection = () => {
      const sh =
        this.network.shifts.find((s) => s.id === this.selectedShiftId) ??
        this.network.shifts[0]!;
      this.selectedRouteId = sh.routeId;
      this.selectedShiftId = sh.id;

      routeBtns.forEach((b) => {
        b.classList.toggle('active', b.dataset.routeId === this.selectedRouteId);
      });

      const dirShifts = this.network.shifts.filter((s) => s.routeId === this.selectedRouteId);
      dirsRow.innerHTML = '';
      for (const ds of dirShifts) {
        const dBtn = document.createElement('button');
        dBtn.className = `pill-btn ${ds.id === this.selectedShiftId ? 'active' : ''}`;
        dBtn.textContent = ds.directionLabel;
        dBtn.addEventListener('click', () => {
          this.selectedShiftId = ds.id;
          this.selectedStartStopIndex = 0;
          renderRouteSelection();
        });
        dirsRow.appendChild(dBtn);
      }

      const fleet = getFleetSpecForRoute(sh.routeId, sh.id);
      const cabTag =
        fleet.fleetClass === 'smee'
          ? 'Dual-Handle Analog Cab'
          : fleet.fleetClass === 'r211'
            ? 'CBTC Glass Cockpit'
            : 'Single-Handle TOD Cab';
      summaryEl.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:4px;">
          <strong style="color:#f8fafc;">${sh.routeId} Train &bull; ${sh.directionLabel} &bull; To ${sh.headsign}</strong>
          <span style="color:#94a3b8;font-size:11px;">${sh.carCount}-Car ${fleet.modelCode} (${cabTag}) &bull; ${sh.scheduledStops.length} stops &bull; ${(sh.totalLength / 1000).toFixed(1)} km</span>
        </div>
        <div style="color:#94a3b8;">${sh.description}</div>
      `;

      populateStations(sh);
    };

    for (const rt of uniqueRoutes) {
      const btn = document.createElement('button');
      btn.className = 'route-pill';
      btn.dataset.routeId = rt.routeId;
      btn.innerHTML = `<span class="mta-bullet" style="width:24px;height:24px;font-size:14px;background:${rt.color};color:${rt.textColor};">${rt.routeId}</span><span>${rt.label}</span>`;
      btn.addEventListener('click', () => {
        const firstForRoute = this.network.shifts.find((s) => s.routeId === rt.routeId);
        if (firstForRoute) {
          this.selectedShiftId = firstForRoute.id;
          this.selectedStartStopIndex = 0;
          renderRouteSelection();
        }
      });
      routeBtns.push(btn);
      routesRow.appendChild(btn);
    }

    stationSelect.addEventListener('change', () => {
      this.selectedStartStopIndex = Math.max(0, Number(stationSelect.value) || 0);
    });

    this.syncDispatcherUi = renderRouteSelection;
    renderRouteSelection();

    // Time of Day & Ridership pills (drives sky lighting, platform NPC crowds & dynamic dwell times)
    const todRow = card.querySelector('#disp-tod')!;
    const tods: Array<[TimeOfDay, string]> = [
      ['am_rush', 'AM Rush (8:15 AM)'],
      ['day', 'Midday (1:30 PM)'],
      ['pm_rush', 'PM Rush (5:45 PM)'],
      ['night', 'Late Night (1:15 AM)'],
    ];
    const todBtns: HTMLButtonElement[] = [];
    for (const [val, lbl] of tods) {
      const b = document.createElement('button');
      b.className = `pill-btn ${val === this.selectedTimeOfDay ? 'active' : ''}`;
      b.textContent = lbl;
      b.addEventListener('click', () => {
        this.selectedTimeOfDay = val;
        todBtns.forEach((x) => x.classList.toggle('active', x === b));
      });
      todBtns.push(b);
      todRow.appendChild(b);
    }

    // Realism preset pills
    const presetRow = card.querySelector('#disp-preset')!;
    const presets: Array<[RealismPreset, string]> = [
      ['authentic', 'Authentic + Assists'],
      ['hardcore', 'Hardcore (Deadman)'],
      ['relaxed', 'Relaxed Explore'],
    ];
    const presetBtns: HTMLButtonElement[] = [];
    for (const [val, lbl] of presets) {
      const b = document.createElement('button');
      b.className = `pill-btn ${val === this.selectedPreset ? 'active' : ''}`;
      b.textContent = lbl;
      b.addEventListener('click', () => {
        this.selectedPreset = val;
        presetBtns.forEach((x) => x.classList.toggle('active', x === b));
      });
      presetBtns.push(b);
      presetRow.appendChild(b);
    }

    card.querySelector('#disp-start-btn')!.addEventListener('click', () => {
      this.dispatcherModal.classList.add('hidden');
      this.hudWrapper.classList.remove('hidden');
      this.cb.onStartShift(
        this.selectedShiftId,
        this.selectedTimeOfDay,
        this.selectedPreset,
        this.selectedStartStopIndex
      );
    });

    return backdrop;
  }

  private buildPauseModal(): HTMLDivElement {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop pointer-auto hidden';
    const card = document.createElement('div');
    card.className = 'modal-card';
    card.style.maxWidth = '460px';
    card.innerHTML = `
      <div class="modal-title" style="margin-bottom:6px;">Simulation Paused</div>
      <div class="modal-sub" style="margin-bottom:18px;">Third Rail — NYC Subway 3D Simulator</div>
      <div style="display:flex;flex-direction:column;gap:10px;">
        <button class="btn btn-primary" id="pause-resume" style="padding:10px;">Resume Driving (Esc)</button>
        <button class="btn" id="pause-map" style="padding:10px;">Open Full NYC System Map (M)</button>
        <button class="btn" id="pause-restart" style="padding:10px;">Restart Current Shift</button>
        <button class="btn btn-warn" id="pause-dispatch" style="padding:10px;">Change Line / Shift Dispatcher</button>
      </div>
    `;
    card.querySelector('#pause-resume')!.addEventListener('click', this.cb.onTogglePause);
    card.querySelector('#pause-map')!.addEventListener('click', this.cb.onOpenSystemMap);
    card.querySelector('#pause-restart')!.addEventListener('click', () => {
      this.setPaused(false);
      this.cb.onRestartShift();
    });
    card.querySelector('#pause-dispatch')!.addEventListener('click', () => {
      this.setPaused(false);
      this.showDispatcher();
      this.cb.onReturnToDispatcher();
    });
    backdrop.appendChild(card);
    return backdrop;
  }

  private currentAssistsRef: AssistSettings | null = null;
  setAssistsRef(assists: AssistSettings): void {
    this.currentAssistsRef = assists;
  }

  setSystemOverview(overview: SystemOverview): void {
    this.overview = overview;
  }

  private openSettings(): void {
    const a = this.currentAssistsRef;
    if (!a) return;
    this.settingsModal.innerHTML = '';
    const audioStatus = this.cb.getAudioStatus();
    const volPct = Math.round(this.cb.getVolume() * 100);
    const card = document.createElement('div');
    card.className = 'modal-card';
    card.style.maxWidth = '540px';
    card.innerHTML = `
      <div class="modal-header">
        <div>
          <div class="modal-title">Driver Assists, Audio &amp; Environment</div>
          <div class="modal-sub">Tune realism, hybrid real/DSP sound engine, and Manhattan/Queens lighting</div>
        </div>
        <button class="btn btn-primary" id="set-close">Done</button>
      </div>
      <div id="set-toggles" style="display:flex;flex-direction:column;gap:10px;margin-bottom:14px;"></div>
      <div style="background:#161d29;padding:10px 12px;border-radius:8px;margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;margin-bottom:6px;">
          <span>Master Volume (Hybrid Audio + Tunnel Reverb)</span>
          <span id="set-vol-pct">${volPct}%</span>
        </div>
        <input id="set-vol-range" type="range" min="0" max="100" step="2" value="${volPct}" style="width:100%;cursor:pointer;" />
        <div style="font-size:11px;color:#94a3b8;margin-top:6px;">
          Real field audio stems loaded: <strong style="color:#4ade80;">${audioStatus.realTracksLoaded}</strong>${audioStatus.titles.length > 0 ? ` (${audioStatus.titles.join(', ')})` : ' (Click cab or Start Shift to unlock)'}
        </div>
      </div>
      <div style="font-size:12px;font-weight:800;color:#94a3b8;text-transform:uppercase;">Time of Day &amp; Ridership</div>
      <div class="option-row" id="set-tod"></div>
    `;

    const volRange = card.querySelector('#set-vol-range') as HTMLInputElement;
    const volLabel = card.querySelector('#set-vol-pct')!;
    volRange.addEventListener('input', () => {
      const pct = Number(volRange.value);
      volLabel.textContent = `${pct}%`;
      this.cb.onVolumeChange(pct / 100);
    });
    const togglesDiv = card.querySelector('#set-toggles')!;
    const items: Array<[keyof AssistSettings, string]> = [
      ['deadmanBypass', 'Bypass Deadman Hold (Spacebar / Mouse)'],
      ['stopMarkerGuide', 'Show Car-Stop Alignment Bar'],
      ['signalHudOverlay', 'Show HUD Signal & Speed Overlay'],
      ['forgivingTimers', 'Forgiving Grade & Station Timers (GT / ST)'],
      ['paAnnouncements', 'Spoken PA Station Announcements'],
    ];
    for (const [key, label] of items) {
      const row = document.createElement('label');
      row.style.cssText =
        'display:flex;justify-content:space-between;align-items:center;padding:8px 12px;background:#161d29;border-radius:8px;cursor:pointer;font-size:13px;';
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = a[key];
      chk.addEventListener('change', () => {
        a[key] = chk.checked;
        this.cb.onAssistsChange({ ...a });
      });
      row.append(document.createTextNode(label), chk);
      togglesDiv.appendChild(row);
    }

    const todDiv = card.querySelector('#set-tod')!;
    for (const [val, lbl] of [
      ['am_rush', 'AM Rush (8:15 AM)'],
      ['day', 'Midday (1:30 PM)'],
      ['pm_rush', 'PM Rush (5:45 PM)'],
      ['night', 'Late Night (1:15 AM)'],
    ] as Array<[TimeOfDay, string]>) {
      const b = document.createElement('button');
      b.className = `pill-btn ${val === this.selectedTimeOfDay ? 'active' : ''}`;
      b.textContent = lbl;
      b.addEventListener('click', () => {
        this.selectedTimeOfDay = val;
        this.cb.onTimeOfDayChange(val);
        this.openSettings();
      });
      todDiv.appendChild(b);
    }

    card.querySelector('#set-close')!.addEventListener('click', () => {
      this.settingsModal.classList.add('hidden');
    });
    this.settingsModal.appendChild(card);
    this.settingsModal.classList.remove('hidden');
  }

  prepareShift(sim: ShiftSimulation, camMode: CameraMode): void {
    this.selectedShiftId = sim.shift.id;
    this.selectedStartStopIndex = sim.startStopIndex;
    this.syncDispatcherUi?.();
    this.setAssistsRef(sim.assists);
    this.hideDispatcher();
    this.reportModal.classList.add('hidden');
    this.hudWrapper.classList.remove('hidden');

    // Pre-sample elevation sparkline along the whole shift path
    this.elevationProfile = [];
    const samples = 110;
    for (let i = 0; i <= samples; i++) {
      const s = (i / samples) * sim.playerPath.totalLength;
      this.elevationProfile.push(samplePath(sim.playerPath, s).y);
    }

    this.routeBulletEl.textContent = sim.shift.routeId;
    this.routeBulletEl.style.background = sim.shift.routeColor;
    this.routeBulletEl.style.color = sim.shift.routeTextColor;
    this.headsignEl.textContent = `${sim.shift.routeId} TO ${sim.shift.headsign}`;
    this.updateCameraActive(camMode);
    this.buildMinimap(sim);
    this.update(sim);
  }

  private buildMinimap(sim: ShiftSimulation): void {
    this.mmBulletEl.textContent = sim.shift.routeId;
    this.mmBulletEl.style.background = sim.shift.routeColor;
    this.mmBulletEl.style.color = sim.shift.routeTextColor;
    this.mmTitleEl.textContent = sim.shift.headsign;
    this.mmRemEl.textContent = `${sim.shift.scheduledStops.length} stops`;

    this.mmListEl.innerHTML = '';
    this.mmSpineEl.style.background = sim.shift.routeColor;
    this.mmListEl.append(this.mmSpineEl, this.mmTrainEl);
    this.minimapNodes = [];
    this.lastScrolledStopIdx = -2;

    const addNode = (
      pathS: number,
      stopIdx: number | null,
      label: string,
      sideLabel: string,
      isTerminal: boolean,
      isSwitch: boolean
    ) => {
      const rowEl = document.createElement('div');
      rowEl.className = 'mm-row';
      const dotEl = document.createElement('div');
      dotEl.className = 'mm-dot';
      if (isTerminal) dotEl.classList.add('terminal');
      if (isSwitch) dotEl.classList.add('switch-node');
      const nameEl = document.createElement('span');
      nameEl.className = 'mm-name';
      nameEl.textContent = label;
      const metaEl = document.createElement('span');
      metaEl.className = 'mm-meta';
      metaEl.textContent = sideLabel;
      rowEl.append(dotEl, nameEl, metaEl);
      this.mmListEl.appendChild(rowEl);
      this.minimapNodes.push({
        pathS,
        stopIdx,
        isSwitch,
        rowEl,
        dotEl,
        metaEl,
        sideLabel,
      });
    };

    if (sim.activeTurnaroundSwitchSpan) {
      addNode(
        (sim.activeTurnaroundSwitchSpan.startS + sim.activeTurnaroundSwitchSpan.endS) * 0.5,
        null,
        'Terminal X-Over Switch',
        '15m',
        false,
        true
      );
    }

    const totalStops = sim.shift.scheduledStops.length;
    for (let i = 0; i < totalStops; i++) {
      const st = sim.shift.scheduledStops[i]!;
      addNode(
        st.pathS,
        i,
        st.stationName,
        st.platformSide === 'left' ? 'L' : 'R',
        i === totalStops - 1,
        false
      );
    }
  }

  private updateMinimap(sim: ShiftSimulation): void {
    const nodes = this.minimapNodes;
    if (nodes.length === 0) return;

    const stops = sim.shift.scheduledStops;
    const termStop = stops[stops.length - 1];
    const remM = termStop ? Math.max(0, termStop.pathS - sim.train.s) : 0;
    const activeStopNum = Math.min(stops.length, Math.max(1, sim.progress.currentStopIndex + 1));
    this.mmRemEl.textContent = `${activeStopNum}/${stops.length} • ${(remM / 1000).toFixed(2)} km`;

    for (const node of nodes) {
      let stateClass: 'passed' | 'active' | 'upcoming' = 'upcoming';
      let metaText = node.sideLabel;

      if (node.isSwitch) {
        const swEnd = sim.activeTurnaroundSwitchSpan?.endS ?? node.pathS;
        if (sim.train.s > swEnd + 4) {
          stateClass = 'passed';
          metaText = 'CLR';
        } else {
          stateClass = 'active';
          metaText = `${Math.max(0, Math.round(node.pathS - sim.train.s))}m`;
        }
      } else if (node.stopIdx !== null) {
        if (node.stopIdx < sim.progress.currentStopIndex) {
          stateClass = 'passed';
          metaText = '✓';
        } else if (node.stopIdx === sim.progress.currentStopIndex) {
          stateClass = 'active';
          const d = Math.max(0, Math.round(node.pathS - sim.train.s));
          metaText = d <= 10 ? `${node.sideLabel} NOW` : `${d}m ${node.sideLabel}`;
        } else {
          const d = Math.max(0, Math.round(node.pathS - sim.train.s));
          metaText = d < 1000 ? `${d}m` : `${(d / 1000).toFixed(1)}k`;
        }
      }

      node.rowEl.classList.toggle('passed', stateClass === 'passed');
      node.rowEl.classList.toggle('active', stateClass === 'active');
      node.dotEl.classList.toggle('passed', stateClass === 'passed');
      node.dotEl.classList.toggle('active', stateClass === 'active');
      node.metaEl.textContent = metaText;
    }

    // Center spine and train indicator continuously between adjacent stop rows
    const getCenterY = (i: number) => {
      const r = nodes[i]!.rowEl;
      return r.offsetHeight > 0 ? r.offsetTop + r.offsetHeight * 0.5 : (i + 0.5) * 24;
    };
    const firstY = getCenterY(0);
    const lastY = getCenterY(nodes.length - 1);
    this.mmSpineEl.style.top = `${firstY}px`;
    this.mmSpineEl.style.height = `${Math.max(8, lastY - firstY)}px`;

    let trainY = firstY;
    if (sim.train.s <= nodes[0]!.pathS) {
      trainY = firstY;
    } else if (sim.train.s >= nodes[nodes.length - 1]!.pathS) {
      trainY = lastY;
    } else {
      for (let i = 0; i < nodes.length - 1; i++) {
        const a = nodes[i]!;
        const b = nodes[i + 1]!;
        if (sim.train.s >= a.pathS && sim.train.s <= b.pathS) {
          const span = Math.max(1e-3, b.pathS - a.pathS);
          const f = (sim.train.s - a.pathS) / span;
          trainY = getCenterY(i) * (1 - f) + getCenterY(i + 1) * f;
          break;
        }
      }
    }
    this.mmTrainEl.style.transform = `translateY(${trainY.toFixed(1)}px)`;

    // Gently keep active stop visible when currentStopIndex changes
    if (sim.progress.currentStopIndex !== this.lastScrolledStopIdx && !this.minimapCollapsed) {
      this.lastScrolledStopIdx = sim.progress.currentStopIndex;
      const activeNode = nodes.find((n) => n.stopIdx === sim.progress.currentStopIndex);
      if (activeNode) {
        const viewTop = this.mmScrollEl.scrollTop;
        const viewH = this.mmScrollEl.clientHeight;
        const rowTop = activeNode.rowEl.offsetTop;
        if (viewH > 0 && (rowTop < viewTop + 16 || rowTop > viewTop + viewH - 38)) {
          this.mmScrollEl.scrollTop = Math.max(0, rowTop - viewH * 0.35);
        }
      }
    }

    if (!this.minimapCollapsed) {
      this.drawGeoMinimap(sim);
    }
  }

  private drawGeoMinimap(sim: ShiftSimulation): void {
    const ctx = this.mmGeoCtx;
    const w = this.mmGeoCanvas.width;
    const h = this.mmGeoCanvas.height;

    const zoomScales = [0.095, 0.036, 0.014]; // px per world meter (at 2x retina canvas)
    const zoomLabels = ['LOCAL 2.5KM', 'MANHATTAN', '5-BORO NYC'];
    const scale = zoomScales[this.mmGeoZoomIdx] ?? 0.036;
    this.mmGeoScaleLabelEl.textContent = zoomLabels[this.mmGeoZoomIdx] ?? 'MANHATTAN';

    const cx = sim.pose.x;
    const cz = sim.pose.z;
    const toScreenX = (wx: number) => w * 0.5 + (wx - cx) * scale;
    const toScreenY = (wz: number) => h * 0.52 + (wz - cz) * scale;

    // 1. Deep river/harbor background
    ctx.fillStyle = '#060c16';
    ctx.fillRect(0, 0, w, h);

    // Subtle radar grid lines every 2000m
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.07)';
    ctx.lineWidth = 1;
    const gridStep = 2000;
    const minWx = cx - (w * 0.6) / scale;
    const maxWx = cx + (w * 0.6) / scale;
    const minWz = cz - (h * 0.6) / scale;
    const maxWz = cz + (h * 0.6) / scale;
    ctx.beginPath();
    for (let gx = Math.floor(minWx / gridStep) * gridStep; gx <= maxWx; gx += gridStep) {
      const sx = toScreenX(gx);
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h);
    }
    for (let gz = Math.floor(minWz / gridStep) * gridStep; gz <= maxWz; gz += gridStep) {
      const sy = toScreenY(gz);
      ctx.moveTo(0, sy);
      ctx.lineTo(w, sy);
    }
    ctx.stroke();

    // 2. Manhattan, Brooklyn/Queens, Bronx, and NJ shoreline polygons
    const drawLandPoly = (poly: Array<[number, number]>, isManhattan: boolean) => {
      ctx.beginPath();
      for (let i = 0; i < poly.length; i++) {
        const pt = poly[i]!;
        const sx = toScreenX(pt[0]);
        const sy = toScreenY(pt[1]);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.closePath();
      ctx.fillStyle = isManhattan ? '#131e30' : '#0e1726';
      ctx.fill();
      ctx.strokeStyle = isManhattan ? '#2b4263' : '#1e2f47';
      ctx.lineWidth = isManhattan ? 1.8 : 1.2;
      ctx.stroke();
    };
    drawLandPoly(NJ_POLY_XZ, false);
    drawLandPoly(BK_QUEENS_POLY_XZ, false);
    drawLandPoly(BRONX_POLY_XZ, false);
    drawLandPoly(MANHATTAN_POLY_XZ, true);

    // Subtle borough watermark labels
    ctx.font = '800 13px Inter, system-ui, sans-serif';
    ctx.fillStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.textAlign = 'center';
    ctx.fillText('MANHATTAN', toScreenX(200), toScreenY(-4600));
    ctx.fillText('BROOKLYN', toScreenX(2100), toScreenY(2700));
    ctx.fillText('QUEENS', toScreenX(5400), toScreenY(-4200));
    ctx.fillText('BRONX', toScreenX(6400), toScreenY(-14200));

    // 3. All NYC Subway lines in official MTA route colors
    if (this.overview) {
      for (const rt of this.overview.routes) {
        const isCurrentRoute = rt.id === sim.shift.routeId || rt.shortName === sim.shift.routeId;
        ctx.strokeStyle = rt.color;
        ctx.globalAlpha = isCurrentRoute ? 0.75 : 0.42;
        ctx.lineWidth = isCurrentRoute ? 3.2 : 1.8;
        ctx.beginPath();
        for (const poly of rt.shapes) {
          for (let i = 0; i < poly.length; i++) {
            const pt = poly[i]!;
            const sx = toScreenX(pt[0]);
            const sy = toScreenY(pt[1]);
            if (i === 0) ctx.moveTo(sx, sy);
            else ctx.lineTo(sx, sy);
          }
        }
        ctx.stroke();
      }
    } else {
      ctx.strokeStyle = '#475569';
      ctx.globalAlpha = 0.4;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (const edge of this.network.edges) {
        for (let i = 0; i < edge.points.length; i++) {
          const pt = edge.points[i]!;
          const sx = toScreenX(pt.x);
          const sy = toScreenY(pt.z);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
      }
      ctx.stroke();
    }

    // 4. Active Shift Path highlighted crisp & bright
    ctx.globalAlpha = 1.0;
    ctx.strokeStyle = sim.shift.routeColor;
    ctx.lineWidth = 4.2;
    ctx.beginPath();
    let startedShiftLine = false;
    for (const seg of sim.playerPath.segments) {
      for (const pt of seg.compiled.edge.points) {
        const sx = toScreenX(pt.x);
        const sy = toScreenY(pt.z);
        if (!startedShiftLine) {
          ctx.moveTo(sx, sy);
          startedShiftLine = true;
        } else {
          ctx.lineTo(sx, sy);
        }
      }
    }
    ctx.stroke();

    // 5. Scheduled Station Stops along active shift
    const nextStop = sim.currentScheduledStop;
    for (let i = 0; i < sim.shift.scheduledStops.length; i++) {
      const st = sim.shift.scheduledStops[i]!;
      const stData = this.network.stations.find((s) => s.id === st.stationId);
      if (!stData) continue;
      const sx = toScreenX(stData.center.x);
      const sy = toScreenY(stData.center.z);
      if (sx < -20 || sx > w + 20 || sy < -20 || sy > h + 20) continue;

      const isNext = nextStop?.stationId === st.stationId;
      const isPassed = i < sim.progress.currentStopIndex;
      ctx.beginPath();
      ctx.arc(sx, sy, isNext ? 5.2 : 3.4, 0, Math.PI * 2);
      ctx.fillStyle = isNext ? '#facc15' : isPassed ? '#475569' : '#0f172a';
      ctx.fill();
      ctx.lineWidth = isNext ? 2.2 : 1.6;
      ctx.strokeStyle = isNext ? '#ffffff' : isPassed ? '#94a3b8' : '#f8fafc';
      ctx.stroke();

      if (isNext) {
        ctx.font = '800 17px Inter, system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillStyle = '#fef08a';
        ctx.strokeStyle = 'rgba(6, 12, 22, 0.92)';
        ctx.lineWidth = 4;
        ctx.strokeText(st.stationName, sx + 8, sy + 5);
        ctx.fillText(st.stationName, sx + 8, sy + 5);
      }
    }

    // 6. Live AI Trains moving across the network
    for (const ai of sim.aiTrains) {
      const aiPose = samplePath(ai.path, ai.s);
      const sx = toScreenX(aiPose.x);
      const sy = toScreenY(aiPose.z);
      if (sx < -12 || sx > w + 12 || sy < -12 || sy > h + 12) continue;
      ctx.beginPath();
      ctx.arc(sx, sy, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = ai.def.routeColor;
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }

    // 7. Player Train Centered with Directional Heading Cone & Pulse Ring
    const px = w * 0.5;
    const py = h * 0.52;
    const tx = sim.pose.tangent.x;
    const tz = sim.pose.tangent.z;
    const headingAngle = Math.atan2(tz, tx);

    // Headlight/vision radar cone
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(headingAngle);
    const coneGrad = ctx.createRadialGradient(0, 0, 2, 0, 0, 44);
    coneGrad.addColorStop(0, 'rgba(34, 197, 94, 0.48)');
    coneGrad.addColorStop(1, 'rgba(34, 197, 94, 0.0)');
    ctx.fillStyle = coneGrad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 44, -0.45, 0.45);
    ctx.closePath();
    ctx.fill();

    // Directional train chevron
    ctx.beginPath();
    ctx.moveTo(11, 0);
    ctx.lineTo(-7, 6.5);
    ctx.lineTo(-4, 0);
    ctx.lineTo(-7, -6.5);
    ctx.closePath();
    ctx.fillStyle = '#22c55e';
    ctx.fill();
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();

    // North Compass Badge (Top-Left)
    ctx.font = '800 15px Inter, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('▲ N', 12, 22);
  }

  updateCameraActive(camMode: CameraMode): void {
    for (const [m, btn] of this.camButtons) {
      btn.classList.toggle('btn-primary', m === camMode);
    }
  }

  setPaused(paused: boolean): void {
    this.pauseModal.classList.toggle('hidden', !paused);
  }

  hideDispatcher(): void {
    this.dispatcherModal.classList.add('hidden');
  }

  showDispatcher(): void {
    this.reportModal.classList.add('hidden');
    this.pauseModal.classList.add('hidden');
    this.hudWrapper.classList.add('hidden');
    this.dispatcherModal.classList.remove('hidden');
  }

  showReport(report: ShiftReport, onTurnaround: (shift: ShiftDef) => void): void {
    const oppDir =
      report.shift.direction === 'SB'
        ? 'NB'
        : report.shift.direction === 'NB'
          ? 'SB'
          : report.shift.direction === 'EB'
            ? 'WB'
            : 'EB';
    const oppShift =
      this.network.shifts.find(
        (s) => s.routeId === report.shift.routeId && s.direction === oppDir
      ) ?? report.shift;

    const rowsHtml = report.stops
      .map(
        (s) => `
        <tr>
          <td><strong>${s.stationName}</strong></td>
          <td>${s.stopErrorM >= 0 ? '+' : ''}${s.stopErrorM.toFixed(1)} m</td>
          <td>+${s.stopPoints}${s.zebraBonus > 0 ? ` (+${s.zebraBonus} Zebra)` : ''}</td>
          <td>${formatClockSec(s.scheduleDeltaSec)}</td>
          <td>${s.passengersServed}</td>
        </tr>
      `
      )
      .join('');

    this.reportModal.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'modal-card';
    card.innerHTML = `
      <div class="modal-header">
        <div>
          <div class="modal-title">Shift Complete — ${report.shift.routeId} ${report.shift.directionLabel}</div>
          <div class="modal-sub">Terminal: ${report.shift.headsign} &bull; Elapsed ${Math.floor(report.totalElapsedSec / 60)}m ${report.totalElapsedSec % 60}s</div>
        </div>
        <div class="score-grade">${report.grade}</div>
      </div>
      <div class="grid-2" style="margin-bottom:14px;">
        <div style="background:#161d29;padding:12px;border-radius:10px;">
          <div style="font-size:11px;color:#94a3b8;">TOTAL SCORE</div>
          <div style="font-size:28px;font-weight:900;color:#4ade80;">${report.totalScore}</div>
        </div>
        <div style="background:#161d29;padding:12px;border-radius:10px;font-size:13px;line-height:1.6;">
          <div>Passengers Carried: <strong>${report.passengersMoved}</strong></div>
          <div>Avg Stop Error: <strong>${report.avgStopErrorM} m</strong> &bull; Signal Violations: <strong>${report.signalViolations}</strong></div>
        </div>
      </div>
      <table class="stops-table">
        <thead><tr><th>Station</th><th>Stop Accuracy</th><th>Points</th><th>Schedule</th><th>Pax</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:18px;">
        <button class="btn" id="rep-dispatch">Shift Dispatcher</button>
        <button class="btn btn-primary" id="rep-turnaround">⇄ Change Ends &amp; Cross Switch (${oppShift.routeId} ${oppShift.directionLabel})</button>
      </div>
    `;
    card.querySelector('#rep-dispatch')!.addEventListener('click', () => {
      this.showDispatcher();
      this.cb.onReturnToDispatcher();
    });
    card.querySelector('#rep-turnaround')!.addEventListener('click', () => {
      this.reportModal.classList.add('hidden');
      const hasTurnaround = this.network.turnarounds?.some(
        (t) => t.fromShiftId === report.shift.id
      );
      if (hasTurnaround) {
        this.cb.onChangeEnds();
      } else {
        onTurnaround(oppShift);
      }
    });
    this.reportModal.appendChild(card);
    this.reportModal.classList.remove('hidden');
  }

  update(sim: ShiftSimulation): void {
    const train = sim.train;
    const stop = sim.currentScheduledStop;
    const mph = Math.round(mpsToMph(train.speedMps));
    const limMph = Math.round(mpsToMph(train.speedLimitMps));

    this.speedEl.textContent = `${mph} MPH`;
    this.speedEl.style.color = mph > limMph + 2 ? '#ef4444' : '#f8fafc';
    this.limitEl.textContent = `${limMph} MPH`;

    const lastDelta =
      sim.progress.stopHistory.length > 0
        ? sim.progress.stopHistory[sim.progress.stopHistory.length - 1]!.scheduleDeltaSec
        : 0;
    const liveDelta = stop
      ? Math.max(
          lastDelta,
          Math.round(sim.progress.elapsedSec - (stop.scheduledArrivalSec - sim.scheduleOriginSec))
        )
      : lastDelta;
    this.scheduleEl.textContent = formatClockSec(liveDelta);
    this.scheduleEl.style.color = liveDelta > 45 ? '#facc15' : '#4ade80';
    this.scoreEl.textContent = String(sim.progress.score);

    if (stop) {
      const dist = Math.max(0, Math.round(stop.pathS - train.s));
      this.nextStopEl.textContent = `${stop.stationName} (${dist} m • ${stop.platformSide.toUpperCase()})`;
    } else {
      this.nextStopEl.textContent = 'Terminal Reached';
    }

    // Signal Pill
    const sig = sim.lastSignalStep.nextSignal;
    const aspect = sig?.runtime.aspect ?? 'GREEN';
    this.signalDotEl.style.background =
      aspect === 'RED'
        ? '#ef4444'
        : aspect === 'YELLOW' || aspect === 'DIVERGING'
          ? '#facc15'
          : '#22c55e';
    this.signalTextEl.textContent = sig
      ? `${aspect} (${Math.round(sig.distanceM)}m)`
      : 'CLEAR';

    // Banner
    this.bannerEl.textContent = sim.progress.statusBanner;
    this.bannerEl.className = `hud-banner ${sim.progress.bannerTone}`;

    // Car-Stop Alignment Bar within 150m of stop (continuous monotonic scaling)
    const distSigned = stop ? stop.pathS - train.s : 999;
    const showGuide =
      sim.assists.stopMarkerGuide &&
      stop !== undefined &&
      distSigned < 150 &&
      distSigned > -20 &&
      !sim.progress.doorsOpenedThisStop;
    this.stopGuideEl.classList.toggle('hidden', !showGuide);
    if (showGuide && stop) {
      this.stopGuideTitleEl.textContent = `${sim.shift.carCount}-Car Stop Marker — ${stop.stationName} (${stop.platformSide.toUpperCase()})`;
      const err = train.s - stop.pathS;
      this.stopGuideErrEl.textContent = `${err >= 0 ? '+' : ''}${err.toFixed(1)} m`;
      const pct = computeStopMarkerNeedlePct(err);
      this.stopNeedleEl.style.left = `${pct.toFixed(2)}%`;
      const absErr = Math.abs(err);
      const needleCol =
        absErr <= 4.5
          ? '#22c55e'
          : absErr <= 10.0
            ? '#facc15'
            : err > 10.0
              ? '#ef4444'
              : '#38bdf8';
      this.stopNeedleEl.style.background = needleCol;
      this.stopNeedleEl.style.boxShadow = `0 0 8px ${needleCol}`;
    }

    // Contextual terminal Change-Ends button & live route minimap
    this.changeEndsBtn.classList.toggle('hidden', !sim.canChangeEnds());
    this.updateMinimap(sim);

    // Notch & Grade Sparkline
    this.notchEl.textContent = formatNotch(train.notch);
    this.notchEl.style.background =
      train.notch > 0 ? '#14532d' : train.notch < 0 ? '#7f1d1d' : '#1e293b';
    this.gradeTextEl.textContent = `${(sim.pose.grade * 100).toFixed(1)}% • ${Math.round(sim.pose.y)}m`;

    this.drawSparkline(sim.train.s / Math.max(1, sim.playerPath.totalLength));
  }

  private drawSparkline(frac: number): void {
    const ctx = this.sparkCtx;
    const w = this.sparkCanvas.width;
    const h = this.sparkCanvas.height;
    ctx.clearRect(0, 0, w, h);

    if (this.elevationProfile.length < 2) return;
    let profMin = -8;
    let profMax = 20;
    for (const yVal of this.elevationProfile) {
      if (yVal < profMin) profMin = yVal;
      if (yVal > profMax) profMax = yVal;
    }
    const pad = Math.max(4, (profMax - profMin) * 0.12);
    const minY = profMin - pad;
    const maxY = profMax + pad;

    // Waterline Y=0 dashed
    const waterY = h - ((0 - minY) / (maxY - minY)) * (h - 8) - 4;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, waterY);
    ctx.lineTo(w, waterY);
    ctx.stroke();

    // Track elevation curve
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < this.elevationProfile.length; i++) {
      const px = (i / (this.elevationProfile.length - 1)) * w;
      const py = h - ((this.elevationProfile[i]! - minY) / (maxY - minY)) * (h - 8) - 4;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // Player train dot
    const idx = Math.min(
      this.elevationProfile.length - 1,
      Math.max(0, Math.round(frac * (this.elevationProfile.length - 1)))
    );
    const dotX = frac * w;
    const dotY = h - ((this.elevationProfile[idx]! - minY) / (maxY - minY)) * (h - 8) - 4;
    ctx.beginPath();
    ctx.arc(dotX, dotY, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#22c55e';
    ctx.fill();
  }
}
