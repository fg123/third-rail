import * as THREE from 'three';

const textureCache = new Map<string, THREE.CanvasTexture>();

export const ROUTE_COLORS: Record<string, { bg: string; fg: string }> = {
  N: { bg: '#FCCC0A', fg: '#111111' },
  Q: { bg: '#FCCC0A', fg: '#111111' },
  R: { bg: '#FCCC0A', fg: '#111111' },
  W: { bg: '#FCCC0A', fg: '#111111' },
  B: { bg: '#FF6319', fg: '#FFFFFF' },
  D: { bg: '#FF6319', fg: '#FFFFFF' },
  F: { bg: '#FF6319', fg: '#FFFFFF' },
  M: { bg: '#FF6319', fg: '#FFFFFF' },
  A: { bg: '#2850AD', fg: '#FFFFFF' },
  C: { bg: '#2850AD', fg: '#FFFFFF' },
  E: { bg: '#2850AD', fg: '#FFFFFF' },
  G: { bg: '#6CBE45', fg: '#FFFFFF' },
  L: { bg: '#A7A9AC', fg: '#FFFFFF' },
  J: { bg: '#996633', fg: '#FFFFFF' },
  Z: { bg: '#996633', fg: '#FFFFFF' },
  '4': { bg: '#00933C', fg: '#FFFFFF' },
  '5': { bg: '#00933C', fg: '#FFFFFF' },
  '6': { bg: '#00933C', fg: '#FFFFFF' },
  '7': { bg: '#B933AD', fg: '#FFFFFF' },
  '<7>': { bg: '#B933AD', fg: '#FFFFFF' },
  '1': { bg: '#EE352E', fg: '#FFFFFF' },
  '2': { bg: '#EE352E', fg: '#FFFFFF' },
  '3': { bg: '#EE352E', fg: '#FFFFFF' },
  '6X': { bg: '#00933C', fg: '#FFFFFF' },
  FX: { bg: '#FF6319', fg: '#FFFFFF' },
  S: { bg: '#808183', fg: '#FFFFFF' },
  SIR: { bg: '#0039A6', fg: '#FFFFFF' },
};

function makeTex(
  key: string,
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  repeatX = 1,
  repeatY = 1,
  tileWrap = false
): THREE.CanvasTexture {
  const fullKey = `${key}:${repeatX}:${repeatY}:${tileWrap ? 1 : 0}`;
  const cached = textureCache.get(fullKey);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  draw(ctx, width, height);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const wrap = tileWrap || repeatX > 1 || repeatY > 1;
  tex.wrapS = wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  textureCache.set(fullKey, tex);
  return tex;
}

function hash2d(a: number, b: number): number {
  const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

export function getWallTileTexture(
  trimColor: string,
  style: string,
  repeatX = 3
): THREE.CanvasTexture {
  return makeTex(
    `tile_v3_${trimColor}_${style}`,
    512,
    512,
    (ctx, w, h) => {
      // Authentic NYC subway glossy/matte glazed ceramic brick (2:1 horizontal aspect per brick)
      const baseR = style === 'herald_gold' ? 228 : 222;
      const baseG = style === 'herald_gold' ? 221 : 222;
      const baseB = style === 'herald_gold' ? 204 : 216;

      const rows = 24;
      const cols = 12;
      const rh = h / rows;
      const cw = w / cols;

      // Clean mortar/grout bed
      ctx.fillStyle = '#4B4E4A';
      ctx.fillRect(0, 0, w, h);

      for (let r = 0; r < rows; r++) {
        const offset = (r % 2) * (cw * 0.5);
        for (let c = -1; c <= cols; c++) {
          const j = (hash2d(c + 11, r + 3) - 0.5) * 14;
          const cr = Math.max(0, Math.min(255, Math.round(baseR + j)));
          const cg = Math.max(0, Math.min(255, Math.round(baseG + j - 1)));
          const cb = Math.max(0, Math.min(255, Math.round(baseB + j - 3)));
          const tx = c * cw + offset + 1.5;
          const ty = r * rh + 1.2;
          const tw = cw - 3.0;
          const th = rh - 2.4;

          ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
          ctx.fillRect(tx, ty, tw, th);

          // Crisp subway tile bevel
          ctx.fillStyle = 'rgba(255,255,255,0.22)';
          ctx.fillRect(tx, ty, tw, 1.5);
          ctx.fillStyle = 'rgba(0,0,0,0.14)';
          ctx.fillRect(tx, ty + th - 1.5, tw, 1.5);
        }
      }

      // Dark glazed slate wainscoting along bottom 16%
      ctx.fillStyle = '#2A2E34';
      ctx.fillRect(0, h * 0.84, w, h * 0.16);
      ctx.fillStyle = '#181A1F';
      ctx.fillRect(0, h * 0.84, w, 5);

      // Iconic MTA color trim frieze band near upper cornice
      ctx.fillStyle = '#181A1E';
      ctx.fillRect(0, h * 0.08, w, h * 0.13);
      ctx.fillStyle = trimColor;
      ctx.fillRect(0, h * 0.095, w, h * 0.10);

      for (let x = 4; x < w; x += 21.3) {
        ctx.fillStyle = 'rgba(255,255,255,0.32)';
        ctx.fillRect(x, h * 0.11, 10, h * 0.032);
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.fillRect(x + 11, h * 0.15, 8, h * 0.032);
      }

      // Subtle cornice & lower platform grime
      const topGrad = ctx.createLinearGradient(0, 0, 0, h * 0.14);
      topGrad.addColorStop(0, 'rgba(10,12,15,0.45)');
      topGrad.addColorStop(1, 'rgba(10,12,15,0)');
      ctx.fillStyle = topGrad;
      ctx.fillRect(0, 0, w, h * 0.14);

      const botGrad = ctx.createLinearGradient(0, h * 0.7, 0, h);
      botGrad.addColorStop(0, 'rgba(0,0,0,0)');
      botGrad.addColorStop(1, 'rgba(14,12,10,0.38)');
      ctx.fillStyle = botGrad;
      ctx.fillRect(0, h * 0.7, w, h * 0.3);
    },
    repeatX,
    1,
    true
  );
}

export function getStationSignTexture(
  stationName: string,
  routes: string[]
): THREE.CanvasTexture {
  return makeTex(`sign_v2_${stationName}_${routes.join('')}`, 512, 128, (ctx) => {
    const w = 1024;
    const h = 256;
    ctx.scale(0.5, 0.5);
    ctx.fillStyle = '#090B0E';
    ctx.fillRect(0, 0, w, h);

    // Subtle brushed steel frame & corner rivets
    ctx.strokeStyle = '#5B626D';
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, w - 8, h - 8);
    ctx.fillStyle = '#8C94A0';
    for (const [rx, ry] of [
      [18, 18],
      [w - 18, 18],
      [18, h - 18],
      [w - 18, h - 18],
    ]) {
      ctx.beginPath();
      ctx.arc(rx, ry, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Iconic Vignelli white horizontal hairline stripe
    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(36, 38, w - 72, 6);

    // Station Name in Helvetica Neue
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 62px "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(stationName, 40, 110, w - 80);

    // Route bullets / express diamonds along bottom row
    let bx = 66;
    const by = 192;
    for (const rt of routes.slice(0, 6)) {
      const style = ROUTE_COLORS[rt] ?? { bg: '#6E737B', fg: '#FFFFFF' };
      const isDiamond = rt.startsWith('<') && rt.endsWith('>');
      const cleanRt = isDiamond ? rt.slice(1, -1) : rt;

      ctx.fillStyle = style.bg;
      if (isDiamond) {
        ctx.save();
        ctx.translate(bx, by);
        ctx.rotate(Math.PI / 4);
        ctx.fillRect(-23, -23, 46, 46);
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(bx, by, 28, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle = style.fg;
      ctx.font = 'bold 34px "Helvetica Neue", Helvetica, Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(cleanRt, bx, by + 2);
      bx += 68;
    }
    ctx.textAlign = 'left';
  });
}

export function getStopMarkerTexture(cars = '10'): THREE.CanvasTexture {
  return makeTex(`stop_marker_v2_${cars}`, 128, 128, (ctx, w, h) => {
    ctx.fillStyle = '#F2C124';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, w - 8, h - 8);
    // Subtle weathering dots
    for (let i = 0; i < 24; i++) {
      ctx.fillStyle = 'rgba(0,0,0,0.12)';
      ctx.fillRect(hash2d(i, 1) * w, hash2d(i, 2) * h, 4, 4);
    }
    ctx.fillStyle = '#111111';
    ctx.font = 'bold 72px "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(cars, w / 2, h / 2 + 4);
  });
}

export function getZebraBoardTexture(): THREE.CanvasTexture {
  return makeTex('zebra_board', 256, 128, (ctx, w, h) => {
    ctx.fillStyle = '#EAECEF';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#111215';
    for (let x = -h; x < w + h; x += 38) {
      ctx.beginPath();
      ctx.moveTo(x, h);
      ctx.lineTo(x + h * 0.85, 0);
      ctx.lineTo(x + h * 0.85 + 20, 0);
      ctx.lineTo(x + 20, h);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, w - 6, h - 6);
  });
}

export function getTunnelConcreteTexture(repeatX = 1, repeatY = 1): THREE.CanvasTexture {
  return makeTex(
    'tunnel_concrete_v2',
    512,
    256,
    (ctx, w, h) => {
      ctx.fillStyle = '#25282D';
      ctx.fillRect(0, 0, w, h);

      // Vertical formwork concrete pour seams
      for (let x = 0; x < w; x += 64) {
        ctx.fillStyle = 'rgba(0,0,0,0.34)';
        ctx.fillRect(x, 0, 3, h);
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
        ctx.fillRect(x + 3, 0, 2, h);
      }

      // Mottled aggregate & dampness patches
      for (let i = 0; i < 1200; i++) {
        const shade = 26 + Math.floor(hash2d(i, 9) * 30);
        ctx.fillStyle = `rgb(${shade}, ${shade + 1}, ${shade + 3})`;
        ctx.fillRect(hash2d(i, 3) * w, hash2d(i, 7) * h, 4 + hash2d(i, 12) * 5, 3);
      }

      // Mineral lime & rust water streaks
      for (let i = 0; i < 14; i++) {
        const sx = hash2d(i, 41) * w;
        const sy = hash2d(i, 53) * (h * 0.4);
        const len = h * (0.35 + hash2d(i, 61) * 0.5);
        const isRust = i % 3 === 0;
        const grad = ctx.createLinearGradient(0, sy, 0, sy + len);
        grad.addColorStop(0, isRust ? 'rgba(92,55,32,0.42)' : 'rgba(135,138,130,0.28)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(sx, sy, 3 + hash2d(i, 29) * 7, len);
      }

      // Horizontal steel cable/conduit pipes mounted along tunnel wall
      for (const cy of [h * 0.34, h * 0.44, h * 0.54]) {
        ctx.fillStyle = '#14161A';
        ctx.fillRect(0, cy, w, 5);
        ctx.fillStyle = '#40454F';
        ctx.fillRect(0, cy + 1, w, 2);
      }

      // Soot & brake dust gradient
      const darkBot = ctx.createLinearGradient(0, h * 0.68, 0, h);
      darkBot.addColorStop(0, 'rgba(0,0,0,0)');
      darkBot.addColorStop(1, 'rgba(8,8,10,0.65)');
      ctx.fillStyle = darkBot;
      ctx.fillRect(0, h * 0.68, w, h * 0.32);
    },
    repeatX,
    repeatY,
    true
  );
}

export function getBoredTubeTexture(repeatX = 1, repeatY = 1): THREE.CanvasTexture {
  return makeTex(
    'bored_tube_cast_iron',
    512,
    256,
    (ctx, w, h) => {
      ctx.fillStyle = '#22262E';
      ctx.fillRect(0, 0, w, h);

      // Cast-iron bolted liner rings (longitudinal strips & circumferential seams)
      const cols = 8;
      const rows = 4;
      const cw = w / cols;
      const rh = h / rows;

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const x = c * cw;
          const y = r * rh;
          const shade = 32 + Math.floor(hash2d(c + 5, r + 13) * 14);
          ctx.fillStyle = `rgb(${shade}, ${shade + 3}, ${shade + 8})`;
          ctx.fillRect(x + 2, y + 2, cw - 4, rh - 4);

          // Cast-iron flange ridges
          ctx.fillStyle = 'rgba(0,0,0,0.48)';
          ctx.fillRect(x, y, cw, 3);
          ctx.fillRect(x, y, 3, rh);
          ctx.fillStyle = 'rgba(130,145,165,0.16)';
          ctx.fillRect(x + 3, y + 3, cw - 4, 2);

          // Bolt heads along flanges
          ctx.fillStyle = '#4B5563';
          for (let bx = x + 10; bx < x + cw - 4; bx += 14) {
            ctx.fillRect(bx, y + 6, 3, 3);
          }
        }
      }

      // Damp river seepage streaks
      for (let i = 0; i < 12; i++) {
        const sx = hash2d(i, 81) * w;
        const grad = ctx.createLinearGradient(0, 0, 0, h);
        grad.addColorStop(0, 'rgba(72, 48, 28, 0.32)');
        grad.addColorStop(0.5, 'rgba(30, 35, 42, 0.15)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(sx, 0, 6, h);
      }
    },
    repeatX,
    repeatY,
    true
  );
}

export function getPlatformDeckTexture(repeatX = 1, repeatY = 24): THREE.CanvasTexture {
  return makeTex(
    'plat_deck_concrete',
    256,
    256,
    (ctx, w, h) => {
      ctx.fillStyle = '#565C64';
      ctx.fillRect(0, 0, w, h);

      // Poured terrazzo/concrete expansion slabs & subtle shade variation
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          const j = Math.floor((hash2d(c, r) - 0.5) * 14);
          ctx.fillStyle = `rgb(${86 + j}, ${91 + j}, ${98 + j})`;
          ctx.fillRect(c * 64 + 1, r * 64 + 1, 62, 62);
        }
      }
      ctx.strokeStyle = 'rgba(20, 24, 28, 0.45)';
      ctx.lineWidth = 2;
      for (let p = 0; p <= 256; p += 64) {
        ctx.beginPath();
        ctx.moveTo(p, 0);
        ctx.lineTo(p, h);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, p);
        ctx.lineTo(w, p);
        ctx.stroke();
      }

      // Grit, aggregate noise, gum spots, & foot traffic scuffing
      for (let i = 0; i < 950; i++) {
        const dark = i % 3 === 0;
        ctx.fillStyle = dark ? 'rgba(18,20,24,0.28)' : 'rgba(180,185,190,0.16)';
        ctx.fillRect(hash2d(i, 13) * w, hash2d(i, 27) * h, 2.5, 2.5);
      }
      for (let i = 0; i < 18; i++) {
        ctx.fillStyle = 'rgba(15,17,20,0.42)';
        ctx.beginPath();
        ctx.arc(hash2d(i, 44) * w, hash2d(i, 88) * h, 2 + hash2d(i, 5) * 3, 0, Math.PI * 2);
        ctx.fill();
      }
    },
    repeatX,
    repeatY
  );
}

export function getPlatformSkirtTexture(repeatX = 1, repeatY = 20): THREE.CanvasTexture {
  return makeTex(
    'plat_skirt_grime',
    256,
    128,
    (ctx, w, h) => {
      ctx.fillStyle = '#31363E';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 450; i++) {
        const v = 35 + Math.floor(hash2d(i, 5) * 28);
        ctx.fillStyle = `rgb(${v}, ${v + 2}, ${v + 4})`;
        ctx.fillRect(hash2d(i, 17) * w, hash2d(i, 31) * h, 4, 3);
      }
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, 'rgba(0,0,0,0.45)');
      grad.addColorStop(1, 'rgba(20,16,14,0.3)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    },
    repeatX,
    repeatY
  );
}

export function getAdaStripTexture(repeatX = 1, repeatY = 48): THREE.CanvasTexture {
  return makeTex(
    'ada_tactile_yellow',
    128,
    256,
    (ctx, w, h) => {
      ctx.fillStyle = '#D9AA1E';
      ctx.fillRect(0, 0, w, h);

      // Truncated tactile warning domes with shadow + highlight
      const cols = 4;
      const rows = 8;
      const dx = w / cols;
      const dy = h / rows;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const cx = (c + 0.5) * dx;
          const cy = (r + 0.5) * dy;
          ctx.fillStyle = 'rgba(40, 28, 4, 0.42)';
          ctx.beginPath();
          ctx.arc(cx + 1.5, cy + 2, 7.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#F5CC36';
          ctx.beginPath();
          ctx.arc(cx, cy, 7, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      // Foot dirt along edges
      for (let i = 0; i < 240; i++) {
        ctx.fillStyle = 'rgba(25, 22, 16, 0.22)';
        ctx.fillRect(hash2d(i, 7) * w, hash2d(i, 11) * h, 3, 2);
      }
    },
    repeatX,
    repeatY
  );
}

export function getRivetedSteelTexture(repeatX = 1, repeatY = 4): THREE.CanvasTexture {
  return makeTex(
    'riveted_steel_v1',
    256,
    256,
    (ctx, w, h) => {
      ctx.fillStyle = '#4B5563';
      ctx.fillRect(0, 0, w, h);

      // Paint flake & metal grain streaks
      for (let i = 0; i < 500; i++) {
        const shade = 55 + Math.floor(hash2d(i, 15) * 35);
        ctx.fillStyle = `rgb(${shade}, ${shade + 4}, ${shade + 10})`;
        ctx.fillRect(hash2d(i, 3) * w, hash2d(i, 8) * h, 3, 8);
      }

      // Plate seam lines & rivet studs
      for (let y = 0; y < h; y += 64) {
        ctx.fillStyle = 'rgba(15, 20, 26, 0.5)';
        ctx.fillRect(0, y, w, 4);
        ctx.fillStyle = '#6B7280';
        for (let x = 12; x < w; x += 24) {
          ctx.beginPath();
          ctx.arc(x, y + 12, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      // Subtle rust bleed near plate joints
      for (let i = 0; i < 24; i++) {
        ctx.fillStyle = 'rgba(110, 58, 28, 0.22)';
        ctx.fillRect(hash2d(i, 91) * w, ((i * 64) % h), 14, 18);
      }
    },
    repeatX,
    repeatY
  );
}

export function getWoodTieTexture(): THREE.CanvasTexture {
  return makeTex('wood_tie_creosote', 256, 64, (ctx, w, h) => {
    ctx.fillStyle = '#382B20';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 160; i++) {
      const v = 34 + Math.floor(hash2d(i, 4) * 24);
      ctx.fillStyle = `rgb(${v + 12}, ${v + 4}, ${v})`;
      ctx.fillRect(hash2d(i, 9) * w, hash2d(i, 17) * h, 26, 2);
    }
    // Rusted steel tie plates & rail spikes at standard gauge positions
    for (const px of [w * 0.21, w * 0.79]) {
      ctx.fillStyle = '#4B3629';
      ctx.fillRect(px - 14, 8, 28, h - 16);
      ctx.fillStyle = '#251D17';
      ctx.fillRect(px - 9, 14, 5, 5);
      ctx.fillRect(px + 4, h - 19, 5, 5);
    }
  });
}

export function getAsphaltStreetTexture(repeatX = 1, repeatY = 24): THREE.CanvasTexture {
  return makeTex(
    'queens_avenue_asphalt',
    256,
    256,
    (ctx, w, h) => {
      ctx.fillStyle = '#24272C';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 800; i++) {
        const g = 28 + Math.floor(hash2d(i, 21) * 24);
        ctx.fillStyle = `rgb(${g}, ${g + 1}, ${g + 3})`;
        ctx.fillRect(hash2d(i, 5) * w, hash2d(i, 14) * h, 3, 3);
      }
      // Double yellow center lines
      ctx.fillStyle = '#C99B2A';
      ctx.fillRect(w * 0.482, 0, 3, h);
      ctx.fillRect(w * 0.506, 0, 3, h);
      // Dashed lane dividers
      ctx.fillStyle = 'rgba(220, 224, 230, 0.55)';
      ctx.fillRect(w * 0.24, 16, 3, 88);
      ctx.fillRect(w * 0.24, 144, 3, 88);
      ctx.fillRect(w * 0.75, 16, 3, 88);
      ctx.fillRect(w * 0.75, 144, 3, 88);
    },
    repeatX,
    repeatY
  );
}

export function getStationPosterTexture(): THREE.CanvasTexture {
  return makeTex('station_posters_atlas', 1024, 256, (ctx, w, h) => {
    ctx.fillStyle = '#0F1319';
    ctx.fillRect(0, 0, w, h);
    const panels = 4;
    const pw = w / panels;

    const specs = [
      { bg: '#0039A6', title: 'OMNY', sub: 'Tap & Go With Any Card', badge: '#22C55E', foot: 'MTA.INFO/OMNY' },
      { bg: '#FCCC0A', title: 'SUBWAY MAP', sub: 'B • D • N • Q • 4 • 5 • 6 • 7 LIVE', badge: '#111111', foot: 'SERVICE GUIDE', darkText: true },
      { bg: '#1F2937', title: 'SEE SOMETHING?', sub: 'Tell an MTA Employee or Police', badge: '#EF4444', foot: '1-888-NYC-SAFE' },
      { bg: '#7C2D12', title: 'STAND CLEAR', sub: 'Hold Handrails While Moving', badge: '#F59E0B', foot: 'NYC TRANSIT SAFETY' },
    ];

    for (let i = 0; i < panels; i++) {
      const sp = specs[i]!;
      const x0 = i * pw + 10;
      const y0 = 12;
      const bw = pw - 20;
      const bh = h - 24;

      // Dark metal ad frame
      ctx.fillStyle = '#334155';
      ctx.fillRect(x0 - 4, y0 - 4, bw + 8, bh + 8);
      ctx.fillStyle = sp.bg;
      ctx.fillRect(x0, y0, bw, bh);

      ctx.fillStyle = sp.badge;
      ctx.fillRect(x0 + 14, y0 + 18, bw - 28, 12);

      ctx.fillStyle = sp.darkText ? '#111111' : '#FFFFFF';
      ctx.font = 'bold 30px "Helvetica Neue", Helvetica, Arial, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(sp.title, x0 + 16, y0 + 82, bw - 32);

      ctx.fillStyle = sp.darkText ? '#333333' : '#E2E8F0';
      ctx.font = '18px "Helvetica Neue", Helvetica, Arial, sans-serif';
      ctx.fillText(sp.sub, x0 + 16, y0 + 128, bw - 32);

      ctx.fillStyle = sp.darkText ? '#111111' : '#94A3B8';
      ctx.font = 'bold 14px monospace';
      ctx.fillText(sp.foot, x0 + 16, y0 + bh - 22, bw - 32);
    }
  });
}

export function getCabPanelTexture(): THREE.CanvasTexture {
  return makeTex('cab_industrial_metal_v2', 512, 512, (ctx, w, h) => {
    ctx.fillStyle = '#2C333E';
    ctx.fillRect(0, 0, w, h);

    // Powder-coat hammer-tone speckle + brushed horizontal console grain
    for (let i = 0; i < 2400; i++) {
      const v = 36 + Math.floor(hash2d(i, 3) * 26);
      ctx.fillStyle = `rgb(${v}, ${v + 4}, ${v + 10})`;
      ctx.fillRect(hash2d(i, 7) * w, hash2d(i, 19) * h, 6, 2);
    }

    // Subtle operator palm-wear sheen near lower lip
    const wearGrad = ctx.createLinearGradient(0, h * 0.65, 0, h);
    wearGrad.addColorStop(0, 'rgba(148, 163, 184, 0)');
    wearGrad.addColorStop(0.55, 'rgba(148, 163, 184, 0.14)');
    wearGrad.addColorStop(1, 'rgba(15, 20, 28, 0.28)');
    ctx.fillStyle = wearGrad;
    ctx.fillRect(0, h * 0.65, w, h * 0.35);

    // Beveled recessed seam border
    ctx.strokeStyle = 'rgba(10, 14, 20, 0.65)';
    ctx.lineWidth = 4;
    ctx.strokeRect(10, 10, w - 20, h - 20);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 2;
    ctx.strokeRect(14, 14, w - 28, h - 28);

    // Micro hazard edge stripe along lower lip
    const stripeY = h - 18;
    for (let x = 16; x < w - 16; x += 24) {
      ctx.fillStyle = Math.floor(x / 24) % 2 === 0 ? '#D97706' : '#111827';
      ctx.fillRect(x, stripeY, 16, 6);
    }

    // 4 Corner hex socket screws with drop shadow & metallic highlight
    for (const [sx, sy] of [
      [26, 26],
      [w - 26, 26],
      [26, h - 30],
      [w - 26, h - 30],
    ]) {
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.beginPath();
      ctx.arc(sx + 1.5, sy + 2, 7.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#94A3B8';
      ctx.beginPath();
      ctx.arc(sx, sy, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#1E293B';
      ctx.fillRect(sx - 2.5, sy - 2.5, 5, 5);
    }
  });
}

export function getCabBulkheadTexture(): THREE.CanvasTexture {
  return makeTex('cab_bulkhead_cladding_v2', 512, 512, (ctx, w, h) => {
    const baseGrad = ctx.createLinearGradient(0, 0, w, 0);
    baseGrad.addColorStop(0, '#3C434E');
    baseGrad.addColorStop(0.5, '#4A5260');
    baseGrad.addColorStop(1, '#363D48');
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, w, h);

    // Vertical brushed stainless steel / painted cladding streaks
    for (let i = 0; i < 1600; i++) {
      const s = 54 + Math.floor(hash2d(i, 11) * 32);
      ctx.fillStyle = `rgba(${s}, ${s + 4}, ${s + 10}, 0.25)`;
      ctx.fillRect(hash2d(i, 17) * w, hash2d(i, 29) * h, 2, 18);
    }

    // Subtle panel rivet joints & dark EPDM rubber seam trims (no baked text — prevents stretching across non-square cab boxes!)
    for (const px of [128, 384]) {
      ctx.fillStyle = '#181C22';
      ctx.fillRect(px - 2, 0, 4, h);
      ctx.fillStyle = '#9CA3AF';
      for (let py = 24; py < h; py += 48) {
        ctx.beginPath();
        ctx.arc(px - 10, py, 2.8, 0, Math.PI * 2);
        ctx.arc(px + 10, py, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Boot scuff wear near lower bulkhead
    const scuff = ctx.createLinearGradient(0, h * 0.78, 0, h);
    scuff.addColorStop(0, 'rgba(12, 14, 18, 0)');
    scuff.addColorStop(1, 'rgba(12, 14, 18, 0.55)');
    ctx.fillStyle = scuff;
    ctx.fillRect(0, h * 0.78, w, h * 0.22);
  });
}

export function getCabControllerPlateTexture(): THREE.CanvasTexture {
  return makeTex('cab_controller_plate_v1', 256, 512, (ctx, w, h) => {
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, '#9CA3AF');
    grad.addColorStop(0.5, '#D1D5DB');
    grad.addColorStop(1, '#8B95A5');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Brushed metal horizontal texture + outer bezel
    for (let i = 0; i < 650; i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.09)';
      ctx.fillRect(hash2d(i, 4) * w, hash2d(i, 9) * h, 18, 1.5);
    }
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 6;
    ctx.strokeRect(6, 6, w - 12, h - 12);

    // Central lever slot channel
    ctx.fillStyle = '#0F131A';
    ctx.fillRect(w * 0.43, 38, w * 0.14, h - 76);

    const notches = [
      { label: 'P4', color: '#15803D' },
      { label: 'P3', color: '#166534' },
      { label: 'P2', color: '#166534' },
      { label: 'P1', color: '#166534' },
      { label: 'COAST', color: '#1E293B' },
      { label: 'B1', color: '#9A3412' },
      { label: 'B2', color: '#9A3412' },
      { label: 'B3', color: '#991B1B' },
      { label: 'B4', color: '#991B1B' },
      { label: 'EMER', color: '#DC2626', isEmer: true },
    ];
    const stepY = (h - 96) / (notches.length - 1);
    for (let i = 0; i < notches.length; i++) {
      const n = notches[i]!;
      const y = 48 + i * stepY;
      ctx.fillStyle = '#334155';
      ctx.fillRect(w * 0.36, y - 3, w * 0.28, 6);
      if (n.isEmer) {
        ctx.fillStyle = '#DC2626';
        ctx.fillRect(16, y - 15, 78, 30);
        ctx.fillStyle = '#FFFFFF';
      } else {
        ctx.fillStyle = n.color;
      }
      ctx.font = 'bold 21px monospace';
      ctx.textAlign = 'left';
      ctx.fillText(n.label, 22, y + 7);
    }

    // 4 Corner mounting screws
    for (const [sx, sy] of [
      [22, 22],
      [w - 22, 22],
      [22, h - 22],
      [w - 22, h - 22],
    ]) {
      ctx.fillStyle = '#475569';
      ctx.beginPath();
      ctx.arc(sx, sy, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  });
}

export function getCabPlacardTexture(): THREE.CanvasTexture {
  return makeTex('cab_brow_placard_v1', 512, 128, (ctx, w, h) => {
    ctx.fillStyle = '#11161F';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#64748B';
    ctx.lineWidth = 4;
    ctx.strokeRect(4, 4, w - 8, h - 8);

    // Yellow/black caution endcaps
    for (const endX of [10, w - 42]) {
      ctx.fillStyle = '#EAB308';
      ctx.fillRect(endX, 12, 32, h - 24);
      ctx.fillStyle = '#111827';
      for (let y = 12; y < h - 24; y += 22) {
        ctx.fillRect(endX, y, 32, 10);
      }
    }

    ctx.fillStyle = '#F8FAFC';
    ctx.font = 'bold 21px "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('MTA NEW YORK CITY TRANSIT • R160 / R142 CAB', w / 2, 50);
    ctx.fillStyle = '#FACC15';
    ctx.font = 'bold 17px monospace';
    ctx.fillText('MAX SPEED 55 MPH • OBSERVE TIMERS & ZEBRA BOARDS', w / 2, 88);
  });
}

export function getTrackbedTexture(repeatX = 1, repeatY = 80): THREE.CanvasTexture {
  return makeTex(
    'trackbed_ballast_v2',
    256,
    256,
    (ctx, w, h) => {
      ctx.fillStyle = '#191A1C';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 1200; i++) {
        const g = 24 + Math.floor(hash2d(i, 53) * 34);
        const rust = i % 5 === 0 ? 10 : 0;
        ctx.fillStyle = `rgb(${g + rust}, ${g}, ${Math.max(16, g - 3)})`;
        ctx.fillRect(hash2d(i, 97) * w, hash2d(i, 61) * h, 3, 3);
      }
      // Subtle center rail-grease & water sump shadow
      ctx.fillStyle = 'rgba(6, 8, 12, 0.55)';
      ctx.fillRect(w * 0.36, 0, w * 0.28, h);
    },
    repeatX,
    repeatY
  );
}

export function getTunnelCeilingTexture(repeatX = 1, repeatY = 1): THREE.CanvasTexture {
  return makeTex(
    'tunnel_ceiling_matte_v1',
    512,
    256,
    (ctx, w, h) => {
      // Matte dark soot-gray subterranean jack-arch ceiling (zero conduit pipes!)
      ctx.fillStyle = '#202328';
      ctx.fillRect(0, 0, w, h);

      // Transverse poured concrete jack-arch panel ribs
      for (let x = 0; x < w; x += 64) {
        ctx.fillStyle = 'rgba(0,0,0,0.36)';
        ctx.fillRect(x, 0, 4, h);
        ctx.fillStyle = 'rgba(255,255,255,0.04)';
        ctx.fillRect(x + 4, 0, 2, h);
      }
      for (let y = 0; y < h; y += 64) {
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.fillRect(0, y, w, 2);
      }

      // Subtle concrete aggregate noise & exhaust soot variation
      for (let i = 0; i < 1100; i++) {
        const shade = 22 + Math.floor(hash2d(i, 19) * 24);
        ctx.fillStyle = `rgb(${shade}, ${shade + 1}, ${shade + 2})`;
        ctx.fillRect(hash2d(i, 5) * w, hash2d(i, 11) * h, 4 + hash2d(i, 17) * 5, 3);
      }
    },
    repeatX,
    repeatY,
    true
  );
}

export function getStainlessBodyTexture(): THREE.CanvasTexture {
  return makeTex('r160_stainless_v2', 256, 256, (ctx, w, h) => {
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#AEB7C2');
    grad.addColorStop(0.5, '#CFD6DF');
    grad.addColorStop(0.88, '#909AA6');
    grad.addColorStop(1, '#585F68');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle vertical panel weld seams & road grime
    ctx.fillStyle = 'rgba(20, 26, 34, 0.22)';
    ctx.fillRect(62, 0, 2, h);
    ctx.fillRect(192, 0, 2, h);

    // Horizontal corrugated fluting along lower car body
    for (let y = h * 0.62; y < h * 0.94; y += 6) {
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      ctx.fillRect(0, y, w, 2);
      ctx.fillStyle = 'rgba(25,32,42,0.32)';
      ctx.fillRect(0, y + 3, w, 2);
    }

    // MTA Blue stripe accent
    ctx.fillStyle = '#0039A6';
    ctx.fillRect(0, h * 0.56, w, 8);
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const cr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + cr, y);
  ctx.lineTo(x + w - cr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + cr);
  ctx.lineTo(x + w, y + h - cr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - cr, y + h);
  ctx.lineTo(x + cr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - cr);
  ctx.lineTo(x, y + cr);
  ctx.quadraticCurveTo(x, y, x + cr, y);
  ctx.closePath();
}

function drawCarWindowWithInterior(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  // Black EPDM rubber window gasket
  drawRoundedRect(ctx, x - 3, y - 3, w + 6, h + 6, 8);
  ctx.fillStyle = '#14181F';
  ctx.fill();

  // Warm shaded subway cabin interior behind glass (no glaring solid white!)
  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, 5);
  ctx.clip();

  const cabGrad = ctx.createLinearGradient(0, y, 0, y + h);
  cabGrad.addColorStop(0, '#D4CEBD');
  cabGrad.addColorStop(0.45, '#AAA495');
  cabGrad.addColorStop(0.72, '#5F6978');
  cabGrad.addColorStop(1, '#26539C'); // MTA blue bench seat silhouette
  ctx.fillStyle = cabGrad;
  ctx.fillRect(x, y, w, h);

  // Subtle vertical stainless interior stanchion poles
  ctx.fillStyle = 'rgba(210, 218, 228, 0.52)';
  ctx.fillRect(x + w * 0.34, y, 2.5, h);
  ctx.fillRect(x + w * 0.68, y, 2.5, h);

  // Tinted glass diagonal sheen reflection
  const glassSheen = ctx.createLinearGradient(x, y, x + w, y + h);
  glassSheen.addColorStop(0, 'rgba(180, 210, 235, 0.16)');
  glassSheen.addColorStop(0.5, 'rgba(30, 45, 62, 0.24)');
  glassSheen.addColorStop(1, 'rgba(15, 22, 32, 0.34)');
  ctx.fillStyle = glassSheen;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

export function getCarSideTexture(
  routeId: string,
  routeColor: string,
  routeTextColor: string,
  isIrt: boolean
): THREE.CanvasTexture {
  return makeTex(`mta_car_side_v1_${routeId}`, 1024, 256, (ctx, w, h) => {
    // 1. Brushed stainless steel MTA carbody base
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#9AA4B0');
    grad.addColorStop(0.08, '#C8D0DA');
    grad.addColorStop(0.48, '#DCE2EA');
    grad.addColorStop(0.65, '#B2BAC5');
    grad.addColorStop(0.92, '#8E97A3');
    grad.addColorStop(1, '#4C525C');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle horizontal brushed stainless micro-grain
    for (let i = 0; i < 1800; i++) {
      ctx.fillStyle =
        i % 2 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(25,32,42,0.08)';
      ctx.fillRect(hash2d(i, 3) * w, hash2d(i, 7) * h, 14 + hash2d(i, 11) * 18, 1.5);
    }

    // 2. Roofline rain drip rail & under-floor dark sill shadow
    ctx.fillStyle = '#6D7682';
    ctx.fillRect(0, 4, w, 4);
    ctx.fillStyle = '#252930';
    ctx.fillRect(0, h - 10, w, 10);

    // 3. Corrugated lower stainless fluting bands
    for (let y = Math.round(h * 0.67); y < h - 14; y += 6) {
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      ctx.fillRect(0, y, w, 2);
      ctx.fillStyle = 'rgba(30,36,46,0.34)';
      ctx.fillRect(0, y + 3, w, 2);
    }

    // 4. Iconic MTA Blue waist accent stripe (broken cleanly around doorways)
    ctx.fillStyle = '#0039A6';
    ctx.fillRect(0, Math.round(h * 0.59), w, 9);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, Math.round(h * 0.59) - 2, w, 1.5);

    // 5. Recessed door pocket bays matching 4 door pairs at u = 0.174, 0.393, 0.607, 0.826
    // Door top aligns with 1.98m door height (y = 66..h-10), with stainless header + red door-ajar beacon above
    // When buildPierCarBodyGeometry is used on player cars, the doorway opening itself is physically cut out!
    const doorCenters = [0.174, 0.393, 0.607, 0.826];
    const doorW = w * 0.072;
    const doorTopY = 66;
    for (const dc of doorCenters) {
      const dx = dc * w - doorW * 0.5;
      // Overhead brushed stainless door header housing & red indicator lens
      ctx.fillStyle = '#9EA8B4';
      ctx.fillRect(dx - 3, 38, doorW + 6, 26);
      ctx.strokeStyle = '#535C68';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(dx - 3, 38, doorW + 6, 26);
      ctx.fillStyle = '#DC2626';
      ctx.beginPath();
      ctx.arc(dc * w, 50, 3.5, 0, Math.PI * 2);
      ctx.fill();

      // Doorway opening shadow recess (strictly below doorTopY)
      ctx.fillStyle = '#14181F';
      ctx.fillRect(dx - 2, doorTopY, doorW + 4, h - doorTopY - 10);
      ctx.fillStyle = '#68717D';
      ctx.fillRect(dx - 3, doorTopY, 2, h - doorTopY - 10);
      ctx.fillRect(dx + doorW + 1, doorTopY, 2, h - doorTopY - 10);
    }

    // 6. Vertical stainless panel seams between car modules
    for (const sx of [w * 0.283, w * 0.5, w * 0.717]) {
      ctx.fillStyle = 'rgba(25, 30, 38, 0.28)';
      ctx.fillRect(sx, 8, 2, h - 18);
    }

    // 7. Authentic rounded-corner passenger windows with visible cabin depth (between doors)
    const winY = 44;
    const winH = 82;
    const winRects: Array<[number, number]> = [
      [0.035, 0.072],
      [0.242, 0.095],
      [0.448, 0.104],
      [0.663, 0.095],
      [0.893, 0.072],
    ];
    for (const [u0, uw] of winRects) {
      const wx = u0 * w;
      const ww = uw * w;
      if (Math.abs(u0 - 0.448) < 0.01) {
        // Center bay: illuminated black-bezel LED route bullet + half window / side sign
        drawCarWindowWithInterior(ctx, wx, winY, ww * 0.55, winH);
        const signX = wx + ww * 0.61;
        const signW = ww * 0.44;
        ctx.fillStyle = '#11151C';
        ctx.fillRect(signX, winY + 4, signW, 56);
        ctx.strokeStyle = '#525C6B';
        ctx.lineWidth = 2;
        ctx.strokeRect(signX, winY + 4, signW, 56);
        // Route bullet
        const bx = signX + signW * 0.34;
        const by = winY + 32;
        ctx.fillStyle = routeColor;
        ctx.beginPath();
        ctx.arc(bx, by, 14, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = routeTextColor;
        ctx.font = 'bold 18px "Helvetica Neue", Helvetica, Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(routeId.replace(/[<>]/g, ''), bx, by + 1);
      } else {
        drawCarWindowWithInterior(ctx, wx, winY, ww, winH);
      }
    }

    // 8. Stenciled NYCT Car Fleet Numbers & miniature MTA roundel
    ctx.fillStyle = '#1E242E';
    ctx.font = 'bold 16px monospace';
    ctx.textAlign = 'center';
    const carNum = isIrt ? '6412' : '8712';
    ctx.fillText(carNum, w * 0.071, Math.round(h * 0.51));
    ctx.fillText(carNum, w * 0.929, Math.round(h * 0.51));

    // Tiny MTA badge near center waist
    ctx.fillStyle = '#0039A6';
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.49, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 9px sans-serif';
    ctx.fillText('MTA', w * 0.5, h * 0.49 + 1);
  });
}

export function getCarDoorTexture(): THREE.CanvasTexture {
  return makeTex('mta_car_door_leaf_v2', 160, 512, (ctx, w, h) => {
    // Single sliding door leaf (2 independent opposing leaves per doorway)
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, '#96A0AD');
    grad.addColorStop(0.5, '#D2DAE5');
    grad.addColorStop(1, '#8D97A5');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle horizontal brushed stainless micro-grain
    for (let i = 0; i < 420; i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(20,28,38,0.08)';
      ctx.fillRect(hash2d(i, 5) * w, hash2d(i, 19) * h, 18, 1.5);
    }

    // Dark EPDM rubber leading/trailing perimeter weatherseal & frame bezel
    ctx.strokeStyle = '#202630';
    ctx.lineWidth = 10;
    ctx.strokeRect(3, 3, w - 6, h - 6);
    ctx.strokeStyle = '#5C6673';
    ctx.lineWidth = 3;
    ctx.strokeRect(10, 10, w - 20, h - 20);

    // Lower ribbed stainless kickplate + MTA Blue waist stripe continuity
    ctx.fillStyle = '#0039A6';
    ctx.fillRect(10, Math.round(h * 0.54), w - 20, 14);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(10, Math.round(h * 0.54) - 2, w - 20, 2);

    ctx.fillStyle = '#757F8D';
    ctx.fillRect(12, h * 0.72, w - 24, h * 0.24);
    for (let y = Math.round(h * 0.74); y < h * 0.94; y += 10) {
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fillRect(14, y, w - 28, 3);
      ctx.fillStyle = 'rgba(24,30,38,0.28)';
      ctx.fillRect(14, y + 4, w - 28, 3);
    }

    // Single tall rounded door window centered in this leaf
    drawCarWindowWithInterior(ctx, w * 0.22, h * 0.09, w * 0.56, h * 0.41);
  });
}

export function getCarInteriorDoorwayTexture(): THREE.CanvasTexture {
  return makeTex('mta_car_interior_atlas_v3', 512, 512, (ctx) => {
    // 512x512 4-Quadrant UV Atlas for True 3D Recessed Car Interior Geometry:
    // Quadrant TL (u: 0..0.5, v: 0.5..1.0): Interior cream/tan walls, opposite windows, and overhead ad coves
    ctx.fillStyle = '#C9C4B4';
    ctx.fillRect(0, 0, 256, 256);
    const wallGrad = ctx.createLinearGradient(0, 0, 0, 256);
    wallGrad.addColorStop(0, '#DCD6C4');
    wallGrad.addColorStop(0.22, '#C7C2B2');
    wallGrad.addColorStop(0.65, '#9BA1AB');
    wallGrad.addColorStop(1, '#58606E');
    ctx.fillStyle = wallGrad;
    ctx.fillRect(0, 0, 256, 256);
    // Opposite interior windows & advertising coves
    ctx.fillStyle = '#E8E0C8';
    ctx.fillRect(10, 10, 236, 24);
    ctx.fillStyle = '#2563EB';
    ctx.fillRect(16, 38, 104, 22);
    ctx.fillStyle = '#D97706';
    ctx.fillRect(132, 38, 108, 22);
    drawRoundedRect(ctx, 22, 74, 92, 92, 8);
    ctx.fillStyle = '#1E2836';
    ctx.fill();
    ctx.strokeStyle = '#646E7C';
    ctx.lineWidth = 4;
    ctx.stroke();
    drawRoundedRect(ctx, 140, 74, 92, 92, 8);
    ctx.fillStyle = '#1E2836';
    ctx.fill();
    ctx.stroke();

    // Quadrant TR (u: 0.5..1.0, v: 0.5..1.0): MTA Blue fiberglass seats (top half) + Brushed Stainless Steel (bottom half)
    const seatGrad = ctx.createLinearGradient(256, 0, 512, 128);
    seatGrad.addColorStop(0, '#1D4ED8');
    seatGrad.addColorStop(0.5, '#2563EB');
    seatGrad.addColorStop(1, '#1E40AF');
    ctx.fillStyle = seatGrad;
    ctx.fillRect(256, 0, 256, 136);
    const steelGrad = ctx.createLinearGradient(256, 136, 512, 256);
    steelGrad.addColorStop(0, '#9DA7B4');
    steelGrad.addColorStop(0.5, '#DCE4EE');
    steelGrad.addColorStop(1, '#848E9C');
    ctx.fillStyle = steelGrad;
    ctx.fillRect(256, 136, 256, 120);

    // Quadrant BL (u: 0..0.5, v: 0..0.5): Dark speckled charcoal subway rubber floor + yellow threshold edge
    ctx.fillStyle = '#282D36';
    ctx.fillRect(0, 256, 256, 256);
    for (let i = 0; i < 900; i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(200,210,225,0.16)' : 'rgba(12,15,20,0.25)';
      ctx.fillRect(hash2d(i, 31) * 256, 256 + hash2d(i, 37) * 230, 3, 3);
    }
    // Yellow threshold safety strip along bottom edge of BL quadrant
    ctx.fillStyle = '#EAB308';
    ctx.fillRect(0, 482, 256, 30);

    // Quadrant BR (u: 0.5..1.0, v: 0..0.5): Warm illuminated ceiling light diffuser & off-white ceiling panels
    ctx.fillStyle = '#DFD9C8';
    ctx.fillRect(256, 256, 256, 256);
    ctx.fillStyle = '#FFF9E6';
    ctx.fillRect(280, 280, 208, 76);
    ctx.fillStyle = '#FFF9E6';
    ctx.fillRect(280, 396, 208, 76);
  });
}

export function getSkyscraperFacadeTexture(nightMode: boolean): THREE.CanvasTexture {
  return makeTex(
    `facade_${nightMode ? 'night' : 'day'}`,
    256,
    512,
    (ctx, w, h) => {
      ctx.fillStyle = nightMode ? '#141923' : '#586675';
      ctx.fillRect(0, 0, w, h);
      const cols = 8;
      const rows = 24;
      const cw = w / cols;
      const rh = h / rows;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const seed = (r * 31 + c * 17) % 11;
          if (nightMode) {
            ctx.fillStyle =
              seed < 4
                ? '#F6D983'
                : seed < 6
                  ? '#9EC5E8'
                  : '#1D2432';
          } else {
            ctx.fillStyle =
              seed < 3
                ? '#8BA8C4'
                : seed < 7
                  ? '#7590AA'
                  : '#4E6278';
          }
          ctx.fillRect(c * cw + 4, r * rh + 3, cw - 8, rh - 6);
        }
      }
    },
    1,
    1
  );
}

export function getExitSignTexture(): THREE.CanvasTexture {
  return makeTex('mta_exit_sign_v1', 512, 128, (ctx, w, h) => {
    ctx.fillStyle = '#0D1016';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#64748B';
    ctx.lineWidth = 4;
    ctx.strokeRect(3, 3, w - 6, h - 6);

    // Top white rule + green MTA exit indicator bar
    ctx.fillStyle = '#E2E8F0';
    ctx.fillRect(18, 16, w - 36, 3);
    ctx.fillStyle = '#16A34A';
    ctx.fillRect(22, 32, 18, 74);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 46px "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('Exit  ↗', 58, 76);

    ctx.fillStyle = '#CBD5E1';
    ctx.font = 'bold 20px "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.fillText('MEZZANINE • STREET', 58, 106);
  });
}

export function getElevatorDoorTexture(): THREE.CanvasTexture {
  return makeTex('mta_elevator_door_v1', 256, 512, (ctx, w, h) => {
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, '#8B95A3');
    grad.addColorStop(0.5, '#C8D0DA');
    grad.addColorStop(1, '#7D8796');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Brushed metal horizontal texture
    for (let i = 0; i < 600; i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)';
      ctx.fillRect(hash2d(i, 9) * w, hash2d(i, 13) * h, 24, 1.5);
    }

    // Center split seam + rubber bumper edges
    ctx.fillStyle = '#1E293B';
    ctx.fillRect(w * 0.5 - 4, 28, 8, h - 28);
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(0, 0, 14, h);
    ctx.fillRect(w - 14, 0, 14, h);
    ctx.fillRect(0, 0, w, 34);

    // Upper floor indicator window ("P")
    ctx.fillStyle = '#090D14';
    ctx.fillRect(w * 0.5 - 24, 6, 48, 22);
    ctx.fillStyle = '#FACC15';
    ctx.font = 'bold 16px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('P', w * 0.5, 22);

    // Blue/White ADA Wheelchair Placard on right leaf
    ctx.fillStyle = '#0039A6';
    ctx.fillRect(w * 0.62, 168, 66, 66);
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 3;
    ctx.strokeRect(w * 0.62 + 3, 171, 60, 60);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText('♿', w * 0.62 + 33, 212);
    ctx.font = 'bold 11px sans-serif';
    ctx.fillText('ELEVATOR', w * 0.62 + 33, 228);

    // Stainless Call-Button Faceplate & Lit LEDs on right stile
    ctx.fillStyle = '#334155';
    ctx.fillRect(w - 28, 276, 12, 46);
    ctx.fillStyle = '#22C55E';
    ctx.beginPath();
    ctx.arc(w - 22, 290, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FACC15';
    ctx.beginPath();
    ctx.arc(w - 22, 308, 3.2, 0, Math.PI * 2);
    ctx.fill();
  });
}

export function getElevatorHeaderTexture(): THREE.CanvasTexture {
  return makeTex('mta_elevator_header_v1', 512, 128, (ctx, w, h) => {
    ctx.fillStyle = '#0C1118';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#64748B';
    ctx.lineWidth = 4;
    ctx.strokeRect(3, 3, w - 6, h - 6);

    ctx.fillStyle = '#0039A6';
    ctx.fillRect(16, 18, 92, 92);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 54px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('♿', 62, 82);

    ctx.textAlign = 'left';
    ctx.font = 'bold 34px "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.fillText('ELEVATOR', 128, 62);
    ctx.fillStyle = '#93C5FD';
    ctx.font = 'bold 20px "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.fillText('STREET & MEZZANINE • ADA', 128, 96);
  });
}

export function getCountdownClockTexture(): THREE.CanvasTexture {
  return makeTex('mta_countdown_clock_v1', 512, 160, (ctx, w, h) => {
    ctx.fillStyle = '#090C10';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, w - 6, h - 6);

    // Header band
    ctx.fillStyle = '#1E293B';
    ctx.fillRect(14, 14, w - 28, 30);
    ctx.fillStyle = '#F8FAFC';
    ctx.font = 'bold 18px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('NEXT TRAINS', 24, 35);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#94A3B8';
    ctx.fillText('MTA LIVE', w - 24, 35);

    // LED Arrival Matrix Rows
    ctx.textAlign = 'left';
    ctx.font = 'bold 30px monospace';
    ctx.fillStyle = '#22C55E';
    ctx.fillText('1. Express', 24, 92);
    ctx.fillStyle = '#FACC15';
    ctx.textAlign = 'right';
    ctx.fillText('2 min', w - 26, 92);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#38BDF8';
    ctx.fillText('2. Local', 24, 134);
    ctx.fillStyle = '#F59E0B';
    ctx.textAlign = 'right';
    ctx.fillText('5 min', w - 26, 134);
  });
}

export function getHelpPointTexture(): THREE.CanvasTexture {
  return makeTex('mta_help_point_v1', 256, 512, (ctx, w, h) => {
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, '#475569');
    grad.addColorStop(0.5, '#64748B');
    grad.addColorStop(1, '#334155');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, w - 8, h - 8);

    // MTA Blue top Help Point header band
    ctx.fillStyle = '#0039A6';
    ctx.fillRect(14, 18, w - 28, 84);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 24px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('MTA', w / 2, 50);
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText('HELP POINT', w / 2, 84);

    // Dark recessed intercom faceplate
    ctx.fillStyle = '#111827';
    ctx.fillRect(28, 122, w - 56, 268);

    // Speaker grille slots
    ctx.fillStyle = '#334155';
    for (let y = 140; y <= 188; y += 12) {
      ctx.fillRect(52, y, w - 104, 5);
    }

    // Green INFO button
    ctx.fillStyle = '#16A34A';
    ctx.beginPath();
    ctx.arc(w / 2, 242, 26, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 16px sans-serif';
    ctx.fillText('INFO', w / 2, 286);

    // Red EMERGENCY button
    ctx.fillStyle = '#DC2626';
    ctx.beginPath();
    ctx.arc(w / 2, 336, 26, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 15px sans-serif';
    ctx.fillText('EMERGENCY', w / 2, 380);

    // Subtle NYCT footer plate
    ctx.fillStyle = '#CBD5E1';
    ctx.font = 'bold 14px monospace';
    ctx.fillText('NYC TRANSIT • SECURITY', w / 2, 444);
  });
}
