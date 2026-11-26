import type {
  ShiftDef,
  SystemOverview,
  SystemStationOverview,
  Vec3,
} from '../sim/types.ts';

export class SystemMapModal {
  readonly backdrop: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private inspector: HTMLDivElement;
  private searchInput: HTMLInputElement;
  private overview: SystemOverview;
  private shifts: ShiftDef[];
  private onCloseCb: () => void;
  private onLaunchFromStation?: (shiftId: string, startStopIndex: number) => void;

  private panX = 0;
  private panZ = -2200; // Center initially around Lower/Midtown Manhattan & Downtown Brooklyn
  private zoom = 0.085; // pixels per meter
  private dragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private movedDist = 0;
  private selectedStation: SystemStationOverview | null = null;
  private searchFilter = '';

  private livePlayerPos: Vec3 | null = null;
  private liveAiPositions: Array<{ pos: Vec3; color: string; routeId: string }> = [];

  constructor(
    overview: SystemOverview,
    shifts: ShiftDef[],
    onClose: () => void,
    onLaunchFromStation?: (shiftId: string, startStopIndex: number) => void
  ) {
    this.overview = overview;
    this.shifts = shifts;
    this.onCloseCb = onClose;
    this.onLaunchFromStation = onLaunchFromStation;

    this.backdrop = document.createElement('div');
    this.backdrop.className = 'modal-backdrop sysmap-backdrop pointer-auto hidden';

    const card = document.createElement('div');
    card.className = 'modal-card sysmap-card';

    const header = document.createElement('div');
    header.className = 'modal-header';
    header.innerHTML = `
      <div>
        <div class="modal-title">NYC Subway 3D System Map (${overview.meta.stationCount} Live 3D Stations &bull; ${overview.meta.routeCount} Routes)</div>
        <div class="modal-sub">All 496 stations across Manhattan, Brooklyn, Queens, The Bronx &amp; Staten Island are live in 3D &bull; Click any station to launch</div>
      </div>
    `;

    const rightBar = document.createElement('div');
    rightBar.style.display = 'flex';
    rightBar.style.gap = '8px';
    rightBar.style.alignItems = 'center';

    this.searchInput = document.createElement('input');
    this.searchInput.type = 'text';
    this.searchInput.placeholder = 'Search station...';
    this.searchInput.style.cssText =
      'padding:7px 10px;border-radius:7px;border:1px solid rgba(148,163,184,0.3);background:#161d29;color:#f8fafc;font-size:12px;width:170px;';
    this.searchInput.addEventListener('input', () => {
      this.searchFilter = this.searchInput.value.trim().toLowerCase();
      if (this.searchFilter) {
        const hit = this.overview.stations.find((s) =>
          s.name.toLowerCase().includes(this.searchFilter)
        );
        if (hit) {
          this.selectedStation = hit;
          this.panX = hit.x;
          this.panZ = hit.z;
          this.renderInspector();
        }
      }
      this.draw();
    });

    const zoomCorridorBtn = document.createElement('button');
    zoomCorridorBtn.className = 'btn';
    zoomCorridorBtn.textContent = 'Focus Bridge Corridor';
    zoomCorridorBtn.addEventListener('click', () => {
      this.panX = 0;
      this.panZ = -1200;
      this.zoom = 0.11;
      this.draw();
    });

    const zoomAllBtn = document.createElement('button');
    zoomAllBtn.className = 'btn';
    zoomAllBtn.textContent = 'Full City';
    zoomAllBtn.addEventListener('click', () => {
      this.panX = 1200;
      this.panZ = -3200;
      this.zoom = 0.024;
      this.draw();
    });

    const closeBtn = document.createElement('button');
    closeBtn.className = 'btn btn-primary';
    closeBtn.textContent = 'Close (M)';
    closeBtn.addEventListener('click', onClose);

    rightBar.append(this.searchInput, zoomCorridorBtn, zoomAllBtn, closeBtn);
    header.appendChild(rightBar);

    const body = document.createElement('div');
    body.className = 'sysmap-body';

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'sysmap-canvas';
    this.ctx = this.canvas.getContext('2d')!;

    this.inspector = document.createElement('div');
    this.inspector.className = 'sysmap-inspector';
    this.renderInspector();

    body.append(this.canvas, this.inspector);
    card.append(header, body);
    this.backdrop.appendChild(card);

    this.bindCanvasEvents();
  }

  private bindCanvasEvents(): void {
    this.canvas.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.movedDist = 0;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.canvas.style.cursor = 'grabbing';
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      this.movedDist += Math.hypot(dx, dy);
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.panX -= dx / this.zoom;
      this.panZ -= dy / this.zoom;
      this.draw();
    });

    this.canvas.addEventListener('pointerup', (e) => {
      this.dragging = false;
      this.canvas.style.cursor = 'grab';
      if (this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }
      if (this.movedDist < 5) {
        this.pickStationAt(e.clientX, e.clientY);
      }
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.15 : 0.87;
        this.zoom = Math.max(0.012, Math.min(0.65, this.zoom * factor));
        this.draw();
      },
      { passive: false }
    );
  }

  private worldToScreen(wx: number, wz: number): [number, number] {
    const w = this.canvas.width;
    const h = this.canvas.height;
    return [(wx - this.panX) * this.zoom + w * 0.5, (wz - this.panZ) * this.zoom + h * 0.5];
  }

  private pickStationAt(clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = this.canvas.width / Math.max(1, rect.width);
    const sx = (clientX - rect.left) * dpr;
    const sy = (clientY - rect.top) * dpr;

    let best: SystemStationOverview | null = null;
    let bestD = 18 * dpr;
    for (const st of this.overview.stations) {
      const [px, py] = this.worldToScreen(st.x, st.z);
      const d = Math.hypot(px - sx, py - sy);
      if (d < bestD) {
        bestD = d;
        best = st;
      }
    }
    this.selectedStation = best;
    this.renderInspector();
    this.draw();
  }

  private renderInspector(): void {
    const st = this.selectedStation;
    if (!st) {
      this.inspector.innerHTML = `
        <div style="font-weight:800;margin-bottom:4px;">Click any station on the NYC map</div>
        <div style="color:#94a3b8;">Scroll to zoom &bull; Drag to pan &bull; Click any white Live 3D station to start driving from that platform</div>
      `;
      return;
    }
    const isLive = st.corridorId === 'manhattan-bridge';
    const statusBadge = isLive
      ? `<span style="color:#4ade80;font-weight:800;">LIVE 3D CORRIDOR</span>`
      : `<span style="color:#94a3b8;font-weight:700;">SYSTEM SCHEMATIC</span>`;
    this.inspector.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
        <strong style="font-size:14px;">${st.name}</strong>
        ${statusBadge}
      </div>
      <div style="color:#cbd5e1;margin-bottom:4px;">${st.line} &bull; Div ${st.division} &bull; ${st.structure}</div>
      <div style="color:#94a3b8;">Routes: <strong>${st.routes.join(' ')}</strong> &bull; GTFS: ${st.gtfsStopId}</div>
      <div style="color:#64748b;margin-top:3px;">GPS: ${st.lat.toFixed(5)}, ${st.lon.toFixed(5)}</div>
    `;

    if (isLive && this.onLaunchFromStation) {
      const matches: Array<{ shift: ShiftDef; stopIndex: number }> = [];
      for (const sh of this.shifts) {
        const idx = sh.scheduledStops.findIndex((s) => s.stationId === st.gtfsStopId);
        if (idx >= 0) {
          matches.push({ shift: sh, stopIndex: idx });
        }
      }
      if (matches.length > 0) {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;';
        for (const m of matches) {
          const b = document.createElement('button');
          b.className = 'btn btn-good';
          b.style.cssText = 'padding:5px 10px;font-size:11px;display:inline-flex;align-items:center;gap:6px;';
          b.innerHTML = `<span class="mta-bullet" style="width:18px;height:18px;font-size:11px;background:${m.shift.routeColor};color:${m.shift.routeTextColor};">${m.shift.routeId}</span> Start ${m.shift.directionLabel}`;
          b.addEventListener('click', () => {
            this.onCloseCb();
            this.onLaunchFromStation?.(m.shift.id, m.stopIndex);
          });
          row.appendChild(b);
        }
        this.inspector.appendChild(row);
      }
    }
  }

  setVisible(visible: boolean): void {
    this.backdrop.classList.toggle('hidden', !visible);
    if (visible) {
      this.resizeCanvas();
      this.draw();
    }
  }

  isVisible(): boolean {
    return !this.backdrop.classList.contains('hidden');
  }

  updateLiveTrains(
    playerPos: Vec3,
    aiTrains: Array<{ pos: Vec3; color: string; routeId: string }>
  ): void {
    this.livePlayerPos = playerPos;
    this.liveAiPositions = aiTrains;
    if (this.isVisible()) {
      this.draw();
    }
  }

  private resizeCanvas(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(300, Math.floor(rect.width * dpr));
    this.canvas.height = Math.max(200, Math.floor(rect.height * dpr));
  }

  draw(): void {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.fillStyle = '#070b12';
    ctx.fillRect(0, 0, w, h);

    // Subtle coordinate grid
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.06)';
    ctx.lineWidth = 1;
    const gridStepM = 1000;
    for (let gx = -12000; gx <= 16000; gx += gridStepM) {
      const [sx] = this.worldToScreen(gx, 0);
      if (sx < 0 || sx > w) continue;
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h);
      ctx.stroke();
    }
    for (let gz = -16000; gz <= 16000; gz += gridStepM) {
      const [, sy] = this.worldToScreen(0, gz);
      if (sy < 0 || sy > h) continue;
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(w, sy);
      ctx.stroke();
    }

    // Draw ALL 29 MTA Routes from real GTFS shapes
    for (const rt of this.overview.routes) {
      const isCorridorRoute = ['B', 'D', 'N', 'Q', '4', '5', '6', '7'].includes(rt.shortName);
      ctx.strokeStyle = rt.color;
      ctx.globalAlpha = isCorridorRoute ? 0.92 : 0.42;
      ctx.lineWidth = isCorridorRoute ? Math.max(2.5, this.zoom * 38) : Math.max(1.2, this.zoom * 20);
      for (const poly of rt.shapes) {
        if (poly.length < 2) continue;
        ctx.beginPath();
        for (let i = 0; i < poly.length; i++) {
          const [px, py] = this.worldToScreen(poly[i]![0], poly[i]![1]);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    // Draw ALL 496 Real MTA Stations
    for (const st of this.overview.stations) {
      const [sx, sy] = this.worldToScreen(st.x, st.z);
      if (sx < -20 || sx > w + 20 || sy < -20 || sy > h + 20) continue;

      const isActive = st.corridorId === 'manhattan-bridge';
      const matchesFilter =
        this.searchFilter.length > 0 && st.name.toLowerCase().includes(this.searchFilter);
      const isSelected = this.selectedStation?.gtfsStopId === st.gtfsStopId;

      const r = isSelected ? 7 : matchesFilter ? 6.5 : isActive ? 4.5 : Math.max(1.8, this.zoom * 24);
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = isSelected
        ? '#38bdf8'
        : matchesFilter
          ? '#facc15'
          : isActive
            ? '#ffffff'
            : '#64748b';
      ctx.fill();
      if (isActive || isSelected) {
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#0a0d12';
        ctx.stroke();
      }

      if ((isActive && this.zoom >= 0.055) || isSelected || matchesFilter) {
        ctx.fillStyle = '#e2e8f0';
        ctx.font = isSelected ? 'bold 13px sans-serif' : '11px sans-serif';
        ctx.fillText(st.name, sx + r + 5, sy + 4);
      }
    }

    // Draw live AI trains & Player train!
    for (const ai of this.liveAiPositions) {
      const [ax, ay] = this.worldToScreen(ai.pos.x, ai.pos.z);
      ctx.beginPath();
      ctx.arc(ax, ay, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = ai.color;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    if (this.livePlayerPos) {
      const [px, py] = this.worldToScreen(this.livePlayerPos.x, this.livePlayerPos.z);
      ctx.beginPath();
      ctx.arc(px, py, 8, 0, Math.PI * 2);
      ctx.fillStyle = '#22c55e';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.fillStyle = '#4ade80';
      ctx.font = 'bold 12px sans-serif';
      ctx.fillText('YOU', px + 11, py + 4);
    }
  }
}
