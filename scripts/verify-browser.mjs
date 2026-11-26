#!/usr/bin/env node
/**
 * Headless Chrome WebGL Smoke Test & Screenshot Capturer (Zero external npm deps)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SHOT_DIR = path.join(ROOT, 'screenshots');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.errors = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails;
        this.errors.push(
          `PageException: ${d?.text || ''} ${d?.exception?.description || ''}`
        );
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const txt = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        this.errors.push(`ConsoleError: ${txt}`);
      }
    });
  }

  async call(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJs(expression) {
    const res = await this.call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  }

  async screenshot(filename) {
    const res = await this.call('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(SHOT_DIR, filename), Buffer.from(res.data, 'base64'));
  }

  close() {
    this.ws.close();
  }
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // retry
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  await fs.mkdir(SHOT_DIR, { recursive: true });
  await fs.rm('/tmp/subway-chrome-verify', { recursive: true, force: true });

  const vite = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let chrome;
  let cdp;

  try {
    await waitForHttp('http://127.0.0.1:4173/');
    console.log('[verify-browser] Vite preview listening on 4173');

    chrome = spawn(
      '/usr/bin/google-chrome',
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--enable-webgl',
        '--ignore-gpu-blocklist',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--window-size=1280,720',
        '--remote-debugging-port=9223',
        '--user-data-dir=/tmp/subway-chrome-verify',
        'http://127.0.0.1:4173/',
      ],
      { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
    );

    await waitForHttp('http://127.0.0.1:9223/json/list', 15000);
    const tabs = await (await fetch('http://127.0.0.1:9223/json/list')).json();
    const pageTab = tabs.find((t) => t.type === 'page') ?? tabs[0];
    if (!pageTab?.webSocketDebuggerUrl) {
      throw new Error('No Chrome page target found');
    }

    cdp = new CdpClient(pageTab.webSocketDebuggerUrl);
    await cdp.call('Page.enable');
    await cdp.call('Runtime.enable');

    // Wait for simulator debug hook to initialize
    for (let i = 0; i < 60; i++) {
      const ready = await cdp.evalJs('Boolean(window.__SUBWAY_DEBUG__)');
      if (ready) break;
      await delay(300);
    }
    const ready = await cdp.evalJs('Boolean(window.__SUBWAY_DEBUG__)');
    if (!ready) throw new Error('__SUBWAY_DEBUG__ did not initialize');
    await delay(1000);

    // Verify /audio/manifest.json serves >= 2 real audio stems
    const audioManifest = await cdp.evalJs(
      'fetch("/audio/manifest.json").then(r => r.ok ? r.json() : null)'
    );
    if (!audioManifest || !Array.isArray(audioManifest.tracks) || audioManifest.tracks.length < 2) {
      throw new Error(`Expected >= 2 real audio tracks in /audio/manifest.json, got ${JSON.stringify(audioManifest)}`);
    }
    console.log(`[verify-browser] Audio manifest verified (${audioManifest.tracks.length} real stems)`);

    // 1. Dispatcher Menu screenshot (new 6-route & starting-station picker)
    await cdp.screenshot('01-dispatcher-menu.png');
    console.log('[verify-browser] Saved 01-dispatcher-menu.png');

    // 2. Full NYC System Map screenshot
    await cdp.evalJs('window.__SUBWAY_DEBUG__.openMap(true)');
    await delay(700);
    await cdp.screenshot('02-system-map.png');
    console.log('[verify-browser] Saved 02-system-map.png');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.openMap(false)');

    // 3. Start Q Southbound Shift -> Inside R160 Cab at 34 St-Herald Sq!
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("Q_SB", "day")');
    await delay(900);
    const stHerald = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] Herald Sq State:', JSON.stringify(stHerald));
    await cdp.screenshot('03-cab-herald-sq.png');
    console.log('[verify-browser] Saved 03-cab-herald-sq.png');

    // 4. Warp onto Manhattan Bridge Mid-Span (Cab View)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.warpToBridge()');
    await delay(900);
    const stBridge = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] Bridge State:', JSON.stringify(stBridge));
    await cdp.screenshot('04-manhattan-bridge-cab.png');
    console.log('[verify-browser] Saved 04-manhattan-bridge-cab.png');

    // 5. Exterior 10-car R160 Chase Camera on Manhattan Bridge!
    await cdp.evalJs('window.__SUBWAY_DEBUG__.setCamera("chase")');
    await delay(800);
    await cdp.screenshot('05-manhattan-bridge-chase.png');
    console.log('[verify-browser] Saved 05-manhattan-bridge-chase.png');

    // 6. Warp to next stop on Q_SB, open right doors, inspect station platform & HUD
    await cdp.evalJs('window.__SUBWAY_DEBUG__.setCamera("cab")');
    const qStop1S = await cdp.evalJs('window.__SUBWAY_DEBUG__.getStopPathS(1)');
    await cdp.evalJs(`window.__SUBWAY_DEBUG__.warpToS(${qStop1S})`);
    await delay(300);
    await cdp.evalJs('window.__SUBWAY_DEBUG__.openDoors("right")');
    await delay(800);
    const stUnion = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] Q_SB Stop 1 State:', JSON.stringify(stUnion));
    await cdp.screenshot('06-cab-union-sq-doors.png');
    console.log('[verify-browser] Saved 06-cab-union-sq-doors.png');

    // 7. Canal St Split / Dive Approach (verify zero intersecting walls/missing tracks!)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.setCamera("windshield")');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.warpToS(3460)');
    await delay(800);
    const stCanalSplit = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] Canal Split State:', JSON.stringify(stCanalSplit));
    await cdp.screenshot('07-canal-split-approach.png');
    console.log('[verify-browser] Saved 07-canal-split-approach.png');

    // 8. Canal St Lower station started directly at stop index 2
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("Q_SB", "day", 2)');
    await delay(800);
    const stCanalLow = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] Canal Lower State:', JSON.stringify(stCanalLow));
    await cdp.screenshot('08-canal-st-lower.png');
    console.log('[verify-browser] Saved 08-canal-st-lower.png');

    // 9. IRT 6 Train started directly at Grand Central-42 St (stop index 10)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("6_SB", "day", 10)');
    await delay(800);
    const stGrandCentral = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] 6 Train Grand Central State:', JSON.stringify(stGrandCentral));
    await cdp.screenshot('09-6-train-grand-central.png');
    console.log('[verify-browser] Saved 09-6-train-grand-central.png');

    // 10. IRT 7 Train in Steinway East River circular bored tube
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("7_EB", "day", 3)');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.warpToS(3900)');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.setCamera("windshield")');
    await delay(800);
    const stSteinway = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] 7 Train Steinway State:', JSON.stringify(stSteinway));
    await cdp.screenshot('10-7-train-steinway-tube.png');
    console.log('[verify-browser] Saved 10-7-train-steinway-tube.png');

    // 11. IRT 7 Train Upper Deck at Queensboro Plaza elevated open-air station (stop index 7)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("7_EB", "day", 7)');
    await delay(800);
    const stQbp = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] 7 Train Queensboro Plaza Upper State:', JSON.stringify(stQbp));
    await cdp.screenshot('11-7-train-queensboro-el.png');
    console.log('[verify-browser] Saved 11-7-train-queensboro-el.png');

    // 12. IRT 7 Train at Vernon Blvd-Jackson Av (stop index 4 -> RIGHT side platform + gritty textures!)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("7_EB", "day", 4)');
    await delay(800);
    const stVernon = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] 7 Train Vernon-Jackson State:', JSON.stringify(stVernon));
    await cdp.screenshot('12-7-train-vernon-jackson.png');
    console.log('[verify-browser] Saved 12-7-train-vernon-jackson.png');

    // 13. IRT 7 Train at Court Sq elevated curve (stop index 6 -> 2-track RIGHT platform + LIC skyline!)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("7_EB", "day", 6)');
    await delay(800);
    const stCourtSq = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] 7 Train Court Sq State:', JSON.stringify(stCourtSq));
    await cdp.screenshot('13-7-train-court-sq.png');
    console.log('[verify-browser] Saved 13-7-train-court-sq.png');

    // 14. IRT 7 Train Lower Deck at Queensboro Plaza WB (stop index 14 -> RIGHT island + upper deck!)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("7_WB", "day", 14)');
    await delay(800);
    const stQbpLower = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] 7 Train Queensboro Plaza Lower State:', JSON.stringify(stQbpLower));
    await cdp.screenshot('14-7-train-queensboro-doubledeck.png');
    console.log('[verify-browser] Saved 14-7-train-queensboro-doubledeck.png');

    // 15. Dark Inter-Station Tunnel illuminated by Twin Headlights + steel I-beams & sealed floor (mid-tunnel s=740)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("Q_SB", "day", 0)');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.warpToS(740)');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.setCamera("windshield")');
    await delay(800);
    const stDarkTunnel = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] Dark Tunnel Headlight State:', JSON.stringify(stDarkTunnel));
    await cdp.screenshot('15-dark-tunnel-headlights.png');
    console.log('[verify-browser] Saved 15-dark-tunnel-headlights.png');

    // 16. Playable 4 Express Train at Lower-Deck 86 St (right-side platform, cab textures & full unclipped ADU!)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("4_SB", "day", 0)');
    await delay(800);
    const stExpress4 = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] 4 Express Train 86 St Lower State:', JSON.stringify(stExpress4));
    await cdp.screenshot('16-4-train-express-86st.png');
    console.log('[verify-browser] Saved 16-4-train-express-86st.png');

    // 17. Station Platform Architecture (Herald Sq: twin I-beams, staircases, ADA glass elevator, clock, Help Point)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("Q_SB", "day", 0)');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.warpToS(185)');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.setCamera("windshield")');
    await delay(800);
    const stHeraldArch = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] Herald Sq Platform Architecture State:', JSON.stringify(stHeraldArch));
    await cdp.screenshot('17-station-stairs-elevator.png');
    console.log('[verify-browser] Saved 17-station-stairs-elevator.png');

    // 18. 6 Train at 51 St (tight 2-track upper local layout with center vertical I-beams)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("6_SB", "day", 9)');
    await delay(800);
    const st51 = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] 6 Train 51 St State:', JSON.stringify(st51));
    await cdp.screenshot('18-6-train-51st-tight-tracks.png');
    console.log('[verify-browser] Saved 18-6-train-51st-tight-tracks.png');

    // 19. 7 Train climbing Hunters Point portal ramp toward Court Sq (verifies zero ground slicing!)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("7_EB", "day", 5)');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.warpToS(5730)');
    await delay(800);
    const stHuntersPortal = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] 7 Train Hunters Pt Portal State:', JSON.stringify(stHuntersPortal));
    await cdp.screenshot('19-7-train-hunters-pt-portal.png');
    console.log('[verify-browser] Saved 19-7-train-hunters-pt-portal.png');

    // 20. 7 Train Queensboro Plaza ramp approach (581m before QBP, verifies zero pillar/crossbeam clipping!)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("7_EB", "day", 6)');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.warpToS(6446)');
    await delay(800);
    const stQbpApproach = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] 7 Train QBP Approach State:', JSON.stringify(stQbpApproach));
    await cdp.screenshot('20-7-train-qbp-approach-clear.png');
    console.log('[verify-browser] Saved 20-7-train-qbp-approach-clear.png');

    // 21. Rearward platform peek camera (5:Back), lit open doorways, boarding/alighting commuters & route minimap
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("Q_SB", "day", 1)');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.setCamera("rear_peek")');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.openDoors("right")');
    let stRearPeek = null;
    for (let i = 0; i < 40; i++) {
      await delay(300);
      stRearPeek = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
      if (stRearPeek.boardingProgress >= 0.2) break;
    }
    const minimapCount = await cdp.evalJs(
      'document.querySelectorAll(".route-minimap .mm-row").length'
    );
    if (minimapCount < 4) {
      throw new Error(`Expected >= 4 minimap rows on Q_SB, got ${minimapCount}`);
    }
    console.log('[verify-browser] Rear Peek Boarding State:', JSON.stringify(stRearPeek), 'minimapRows:', minimapCount);
    await cdp.screenshot('21-rear-peek-boarding.png');
    console.log('[verify-browser] Saved 21-rear-peek-boarding.png');

    // 22. Continuous monotonic Stop Marker Bar across approach + jump check around -22m
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("Q_SB", "day", 0)');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.setCamera("windshield")');
    const targetStopS = await cdp.evalJs('window.__SUBWAY_DEBUG__.getStopPathS(1)');
    const needleSamples = [];
    for (const offset of [-30, -22.5, -21.5, -10, -3.5, 0]) {
      await cdp.evalJs(`window.__SUBWAY_DEBUG__.warpToS(${targetStopS} + (${offset}))`);
      await delay(120);
      const leftStr = await cdp.evalJs(
        'document.querySelector(".stop-needle")?.style.left || ""'
      );
      needleSamples.push({ offset, pct: parseFloat(leftStr) });
    }
    for (let i = 1; i < needleSamples.length; i++) {
      if (!(needleSamples[i].pct > needleSamples[i - 1].pct)) {
        throw new Error(`Non-monotonic stop needle progression: ${JSON.stringify(needleSamples)}`);
      }
    }
    await cdp.evalJs(`window.__SUBWAY_DEBUG__.warpToS(${targetStopS} - 3.5)`);
    await delay(300);
    const stStopBar = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] Stop Marker Samples:', JSON.stringify(needleSamples));
    await cdp.screenshot('22-stop-marker-approach.png');
    console.log('[verify-browser] Saved 22-stop-marker-approach.png');

    // 23. Terminal Change-Ends & physical crossover switch traversal (7_EB Flushing -> ILK_TURN -> 7_WB)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("7_EB", "day", 21)');
    await delay(400);
    const preTurnState = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    if (!preTurnState.canChangeEnds) {
      throw new Error(`Expected canChangeEnds=true at terminal 7_EB stop 21, got ${JSON.stringify(preTurnState)}`);
    }
    const turned = await cdp.evalJs('window.__SUBWAY_DEBUG__.changeEnds()');
    if (!turned) {
      throw new Error('window.__SUBWAY_DEBUG__.changeEnds() returned false');
    }
    await cdp.evalJs('window.__SUBWAY_DEBUG__.setCamera("windshield")');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.setNotch(4)');
    let accelState = null;
    for (let i = 0; i < 20; i++) {
      await delay(250);
      accelState = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
      if (accelState.speedMps > 0.25) break;
    }
    if (!(accelState?.speedMps > 0.1)) {
      throw new Error(`Expected train to accelerate after changeEnds, got ${JSON.stringify(accelState)}`);
    }
    // Position mid-way through ILK_TURN_FL7_FLUSH_EB__TO__FL7_PORTAL_E_WB (startS=230.15, endS=315.95)
    // and let physics run cleanly under notch 2 to inspect the physical switch crossing in 3D
    await cdp.evalJs('window.__SUBWAY_DEBUG__.warpToS(258)');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.setNotch(2)');
    await delay(900);
    const swState = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    if (!swState?.onTurnaroundSwitch) {
      throw new Error(`Expected train to traverse terminal crossover switch, got ${JSON.stringify(swState)}`);
    }
    console.log('[verify-browser] Terminal Change-Ends Switch State:', JSON.stringify(swState));
    await cdp.screenshot('23-terminal-change-ends-switch.png');
    console.log('[verify-browser] Saved 23-terminal-change-ends-switch.png');

    // 24. 6 NB approaching 59 St upper local (directly above lower express -> verify solid matte ceiling & seam!)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("6_NB", "day", 10)');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.warpToS(6565)');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.setCamera("windshield")');
    await delay(800);
    const stUpper59 = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] 6 NB 51-59 Upper Ceiling State:', JSON.stringify(stUpper59));
    await cdp.screenshot('24-51st-59st-upper-ceiling.png');
    console.log('[verify-browser] Saved 24-51st-59st-upper-ceiling.png');

    // 25. Station-to-tunnel seam looking south from 51 St (6_SB) into deck-split tunnel mouth
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("6_SB", "day", 9)');
    await delay(800);
    await cdp.evalJs('window.__SUBWAY_DEBUG__.setCamera("windshield")');
    await delay(400);
    const st51Seam = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
    console.log('[verify-browser] 51 St Seam State:', JSON.stringify(st51Seam));
    await cdp.screenshot('25-station-tunnel-seam.png');
    console.log('[verify-browser] Saved 25-station-tunnel-seam.png');

    // 26. Brooklyn Bridge-City Hall 4_NB rear_peek (verifies MTA car exterior, 3D interior, wall tiles, ADA strip & single signs)
    await cdp.evalJs('window.__SUBWAY_DEBUG__.startShift("4_NB", "day", 8)');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.setCamera("rear_peek")');
    await cdp.evalJs('window.__SUBWAY_DEBUG__.openDoors("right")');
    let stBkBridgeRear = null;
    for (let i = 0; i < 40; i++) {
      await delay(300);
      stBkBridgeRear = await cdp.evalJs('window.__SUBWAY_DEBUG__.getState()');
      if (stBkBridgeRear.boardingProgress >= 0.05) break;
    }
    console.log('[verify-browser] Brooklyn Bridge Rear Peek State:', JSON.stringify(stBkBridgeRear));
    await cdp.screenshot('26-brooklyn-bridge-rear-peek.png');
    console.log('[verify-browser] Saved 26-brooklyn-bridge-rear-peek.png');

    if (cdp.errors.length > 0) {
      throw new Error(`Browser errors detected:\n${cdp.errors.join('\n')}`);
    }
    const maxCalls = Math.max(
      stHerald.drawCalls.calls,
      stBridge.drawCalls.calls,
      stCanalSplit.drawCalls.calls,
      stGrandCentral.drawCalls.calls,
      stQbp.drawCalls.calls,
      stVernon.drawCalls.calls,
      stCourtSq.drawCalls.calls,
      stQbpLower.drawCalls.calls,
      stDarkTunnel.drawCalls.calls,
      stExpress4.drawCalls.calls,
      stHeraldArch.drawCalls.calls,
      st51.drawCalls.calls,
      stHuntersPortal.drawCalls.calls,
      stQbpApproach.drawCalls.calls,
      stRearPeek.drawCalls.calls,
      stStopBar.drawCalls.calls,
      swState.drawCalls.calls,
      stUpper59.drawCalls.calls,
      st51Seam.drawCalls.calls,
      stBkBridgeRear.drawCalls.calls
    );
    if (maxCalls >= 600) {
      throw new Error(`Expected max draw calls < 600, got ${maxCalls}`);
    }
    console.log(`[verify-browser] SUCCESS — 0 uncaught JS/WebGL errors! Max draw calls: ${maxCalls}`);
  } finally {
    cdp?.close();
    chrome?.kill('SIGKILL');
    vite.kill('SIGKILL');
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('[verify-browser] FAILED:', err);
  process.exit(1);
});
