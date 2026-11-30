#!/usr/bin/env node
/**
 * Fetches & cross-checks real-world elevation & vertical-layer datasets for all 496 NYC Subway stations:
 *   1) Open-Meteo Elevation API (Copernicus/USGS DEM) for all 496 stations
 *   2) USGS 3DEP 1m LiDAR EPQS API on 25 landmark stations (ground-truth DEM cross-check)
 *   3) OpenStreetMap Overpass API (`railway=subway` + stations `layer`, `level`, `tunnel`, `bridge`, `ele`)
 *   4) MTA Subway Elevator & Escalator Asset Inventory (`data.ny.gov/resource/94fv-bak7.json`)
 *
 * Saves merged output to `data/raw/station-elevations.json` and prints a detailed agreement report.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const CSV_PATH = path.join(ROOT, 'data', 'raw', 'mta-stations.csv');
const OUT_PATH = path.join(ROOT, 'data', 'raw', 'station-elevations.json');

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

async function loadMtaStations() {
  const text = await fs.readFile(CSV_PATH, 'utf8');
  const lines = text.trim().split(/\r?\n/);
  const headers = parseCsvLine(lines[0]);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = parseCsvLine(lines[i]);
    const obj = {};
    for (let j = 0; j < headers.length; j++) obj[headers[j]] = vals[j] ?? '';
    const lat = Number(obj['GTFS Latitude']);
    const lon = Number(obj['GTFS Longitude']);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    rows.push({
      gtfsId: obj['GTFS Stop ID'],
      complexId: obj['Complex ID'],
      name: obj['Stop Name'],
      division: obj['Division'],
      line: obj['Line'],
      borough: obj['Borough'],
      routes: (obj['Daytime Routes'] || '').trim().split(/\s+/).filter(Boolean),
      structure: obj['Structure'],
      lat,
      lon,
    });
  }
  return rows;
}

function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

async function fetchJson(url, options = {}, timeoutMs = 15000) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url.slice(0, 90)}`);
  }
  return res.json();
}

// 1) Open-Meteo Elevation API (batched 90 stations per request -> 6 calls total)
async function fetchOpenMeteoElevations(stations) {
  const result = new Map();
  const batchSize = 90;
  for (let i = 0; i < stations.length; i += batchSize) {
    const slice = stations.slice(i, i + batchSize);
    const lats = slice.map((s) => s.lat.toFixed(6)).join(',');
    const lons = slice.map((s) => s.lon.toFixed(6)).join(',');
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lons}`;
    const data = await fetchJson(url);
    const eles = data.elevation || [];
    for (let k = 0; k < slice.length; k++) {
      const val = Number(eles[k]);
      if (Number.isFinite(val)) {
        result.set(slice[k].gtfsId, Number(val.toFixed(2)));
      }
    }
  }
  return result;
}

// 2) USGS 3DEP 1m LiDAR EPQS spot-check on 25 iconic NYC stations
const USGS_LANDMARK_IDS = [
  '110', // 191 St (deepest in NYC, Washington Heights hilltop)
  '116', // 125 St (1 train Manhattan Valley viaduct)
  '127', // Times Sq-42 St (1/2/3)
  'R16', // Times Sq-42 St (N/Q/R/W)
  '631', // Grand Central-42 St (4/5/6)
  '723', // Grand Central-42 St (7 deep Steinway)
  'R17', // 34 St-Herald Sq
  '635', // 14 St-Union Sq
  'A36', // Chambers St (A/C)
  'E01', // World Trade Center (E)
  '142', // South Ferry
  'R09', // Queensboro Plaza
  'R11', // Lexington Av/59 St
  'B06', // Roosevelt Island (F deep 63rd St)
  'F22', // Smith-9 Sts (highest subway station in the world)
  'D24', // Atlantic Av-Barclays Ctr
  'R30', // DeKalb Av
  'D43', // Coney Island-Stillwell Av
  '701', // Flushing-Main St
  'G05', // Jamaica Center
  'H04', // Broad Channel
  '414', // 161 St-Yankee Stadium
  '201', // Wakefield-241 St
  'S31', // St George (SIR)
  'S09', // Tottenville (SIR)
];

async function fetchUsgsMissingStations(stations, cachedUsgs) {
  const result = new Map(cachedUsgs);
  const missing = stations.filter((s) => !result.has(s.gtfsId));
  if (missing.length === 0) return result;
  const concurrency = 10;
  let nextIdx = 0;
  let done = 0;
  const worker = async () => {
    while (nextIdx < missing.length) {
      const st = missing[nextIdx++];
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        try {
          const url = `https://epqs.nationalmap.gov/v1/json?x=${st.lon}&y=${st.lat}&wkid=4326&units=Meters`;
          const data = await fetchJson(url, {}, 10000);
          const val = Number(data?.value);
          if (Number.isFinite(val) && val > -1000) {
            result.set(st.gtfsId, Number(val.toFixed(2)));
            ok = true;
          }
        } catch {
          // retry once
        }
      }
      done++;
      if (done % 25 === 0 || done === missing.length) {
        console.log(`  [USGS] ${done}/${missing.length} remaining queried (${result.size}/${stations.length} total ok)...`);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return result;
}

// 3) OpenStreetMap Overpass API: NYC subway tracks & station nodes with layer/level/tunnel/bridge/ele
async function fetchOsmSubwayLayers() {
  const query = `
[out:json][timeout:45];
(
  node["railway"="station"]["station"="subway"](40.49,-74.26,40.92,-73.70);
  way["railway"="subway"](40.49,-74.26,40.92,-73.70);
);
out center tags;
`.trim();

  const endpoints = [
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass-api.de/api/interpreter',
  ];
  let lastErr;
  for (const ep of endpoints) {
    try {
      const data = await fetchJson(
        ep,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: '*/*',
            'User-Agent': 'ThirdRailSubwaySim/1.0 (local-dev)',
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        45000
      );
      return data.elements || [];
    } catch (err) {
      lastErr = err;
      console.warn(`  [OSM] ${ep} failed (${err.message}), trying fallback...`);
    }
  }
  throw lastErr;
}

// 4) MTA Subway Elevator & Escalator Asset Inventory (data.ny.gov SODA API)
async function fetchMtaElevatorInventory() {
  const url = 'https://data.ny.gov/resource/94fv-bak7.json?$limit=5000';
  return fetchJson(url);
}

function normalizeName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

async function main() {
  console.log('[elevations] Loading MTA stations from data/raw/mta-stations.csv...');
  const stations = await loadMtaStations();
  console.log(`  Loaded ${stations.length} stations.`);

  // Reuse cached Open-Meteo & USGS 3DEP values from previous run if available
  const openMeteo = new Map();
  const cachedUsgs = new Map();
  try {
    const prev = JSON.parse(await fs.readFile(OUT_PATH, 'utf8'));
    for (const s of prev.stations || []) {
      if (Number.isFinite(s.groundEleOpenMeteoM)) {
        openMeteo.set(s.gtfsId, s.groundEleOpenMeteoM);
      }
      if (Number.isFinite(s.groundEleUsgs3DepM)) {
        cachedUsgs.set(s.gtfsId, s.groundEleUsgs3DepM);
      }
    }
  } catch {
    // No cache yet
  }
  if (openMeteo.size < stations.length) {
    console.log('\n[1/4] Fetching Open-Meteo DEM ground elevation for all 496 stations...');
    try {
      const fresh = await fetchOpenMeteoElevations(stations);
      for (const [k, v] of fresh) openMeteo.set(k, v);
    } catch (err) {
      console.warn(`  [Open-Meteo] skipped: ${err.message}`);
    }
  } else {
    console.log(`\n[1/4] Reusing cached Open-Meteo DEM (${openMeteo.size} / ${stations.length} stations).`);
  }

  console.log(`\n[2/4] Fetching remaining USGS 3DEP 1m Bare-Earth LiDAR (${cachedUsgs.size} cached, ${stations.length - cachedUsgs.size} remaining)...`);
  const usgs = await fetchUsgsMissingStations(stations, cachedUsgs);
  console.log(`  Got ${usgs.size} / ${stations.length} USGS 3DEP ground elevations.`);

  console.log('\n[3/4] Fetching OpenStreetMap Overpass subway layers/tunnels/bridges...');
  let osmElements = [];
  try {
    osmElements = await fetchOsmSubwayLayers();
    console.log(`  Got ${osmElements.length} OSM subway nodes/ways.`);
  } catch (err) {
    console.warn(`  [OSM] Overpass fetch failed: ${err.message}`);
  }

  console.log('\n[4/4] Fetching MTA Elevator & Escalator Inventory (data.ny.gov/resource/94fv-bak7.json)...');
  let mtaVertical = [];
  try {
    mtaVertical = await fetchMtaElevatorInventory();
    console.log(`  Got ${mtaVertical.length} MTA elevator/escalator records.`);
  } catch (err) {
    console.warn(`  [MTA] Elevator inventory fetch failed: ${err.message}`);
  }

  // Index OSM features by rough 0.01 deg grid cell for fast spatial matching
  const osmGrid = new Map();
  for (const el of osmElements) {
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const key = `${Math.floor(lat * 100)},${Math.floor(lon * 100)}`;
    let arr = osmGrid.get(key);
    if (!arr) {
      arr = [];
      osmGrid.set(key, arr);
    }
    arr.push({ lat, lon, type: el.type, tags: el.tags || {} });
  }

  // Index MTA elevator/escalator records spatially using georeference [lon, lat] + escalator_rise (ft)!
  const mtaGeoAssets = [];
  for (const rec of mtaVertical) {
    const coords = rec.georeference?.coordinates;
    if (Array.isArray(coords) && coords.length >= 2) {
      const lon = Number(coords[0]);
      const lat = Number(coords[1]);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        const riseFt = Number(rec.escalator_rise);
        mtaGeoAssets.push({
          lat,
          lon,
          type: rec.elevator_or_escalator || '',
          riseM: Number.isFinite(riseFt) && riseFt > 0 ? Number((riseFt * 0.3048).toFixed(2)) : null,
          stationName: rec.station_name || '',
        });
      }
    }
  }

  // Merge & Cross-Check
  const merged = [];
  const demDiffs = [];
  let osmMatchedCount = 0;
  let osmStructAgree = 0;
  let osmStructDisagree = 0;
  const osmDisagreements = [];
  let osmLayerTaggedCount = 0;
  let mtaAssetMatchedCount = 0;

  for (const st of stations) {
    const omEle = openMeteo.get(st.gtfsId) ?? null;
    const usgsEle = usgs.get(st.gtfsId) ?? null;
    if (omEle !== null && usgsEle !== null) {
      demDiffs.push({
        id: st.gtfsId,
        name: st.name,
        openMeteoM: omEle,
        usgsM: usgsEle,
        diffM: Number((omEle - usgsEle).toFixed(2)),
      });
    }

    // Gather OSM features within 85m
    const gx = Math.floor(st.lat * 100);
    const gy = Math.floor(st.lon * 100);
    const nearbyOsm = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = osmGrid.get(`${gx + dx},${gy + dy}`);
        if (!bucket) continue;
        for (const f of bucket) {
          const d = haversineM(st.lat, st.lon, f.lat, f.lon);
          if (d <= 85) nearbyOsm.push({ ...f, distM: d });
        }
      }
    }
    nearbyOsm.sort((a, b) => a.distM - b.distM);

    const osmLayers = new Set();
    const osmLevels = new Set();
    let hasTunnel = false;
    let hasBridge = false;
    let hasCutting = false;
    let osmEle = null;

    for (const f of nearbyOsm) {
      const t = f.tags;
      if (t.layer !== undefined && t.layer !== '') osmLayers.add(Number(t.layer));
      if (t.level !== undefined && t.level !== '') osmLevels.add(String(t.level));
      if (t.tunnel && t.tunnel !== 'no') hasTunnel = true;
      if (t.bridge && t.bridge !== 'no') hasBridge = true;
      if (t.cutting && t.cutting !== 'no') hasCutting = true;
      if (t.ele && Number.isFinite(Number(t.ele)) && osmEle === null) osmEle = Number(t.ele);
    }

    if (nearbyOsm.length > 0) {
      osmMatchedCount++;
      if (osmLayers.size > 0 || osmLevels.size > 0) osmLayerTaggedCount++;

      // Cross-check MTA Structure vs OSM tunnel/bridge/layer
      const mtaIsUnderground = st.structure === 'Subway';
      const mtaIsElevated = st.structure === 'Elevated' || st.structure === 'Viaduct';
      const minLayer = osmLayers.size > 0 ? Math.min(...osmLayers) : null;
      const maxLayer = osmLayers.size > 0 ? Math.max(...osmLayers) : null;

      let osmSaysUnderground = hasTunnel || (minLayer !== null && minLayer < 0);
      let osmSaysElevated = hasBridge || (maxLayer !== null && maxLayer > 0);

      if (mtaIsUnderground && osmSaysUnderground) {
        osmStructAgree++;
      } else if (mtaIsElevated && osmSaysElevated) {
        osmStructAgree++;
      } else if (
        (mtaIsUnderground && !osmSaysUnderground && osmSaysElevated) ||
        (mtaIsElevated && !osmSaysElevated && osmSaysUnderground)
      ) {
        osmStructDisagree++;
        osmDisagreements.push({
          id: st.gtfsId,
          name: st.name,
          mtaStructure: st.structure,
          osmLayers: [...osmLayers],
          hasTunnel,
          hasBridge,
        });
      }
    }

    // Match MTA Elevator/Escalator inventory spatially within 110m (captures real escalator vertical rise!)
    const nearbyAssets = mtaGeoAssets.filter((a) => haversineM(st.lat, st.lon, a.lat, a.lon) <= 110);
    if (nearbyAssets.length > 0) mtaAssetMatchedCount++;
    const rises = nearbyAssets.map((a) => a.riseM).filter((v) => v !== null);
    const maxEscalatorRiseM = rises.length > 0 ? Math.max(...rises) : null;

    merged.push({
      gtfsId: st.gtfsId,
      complexId: st.complexId,
      name: st.name,
      division: st.division,
      line: st.line,
      routes: st.routes,
      mtaStructure: st.structure,
      lat: st.lat,
      lon: st.lon,
      groundEleOpenMeteoM: omEle,
      groundEleUsgs3DepM: usgsEle,
      osmLayers: [...osmLayers].sort((a, b) => a - b),
      osmLevels: [...osmLevels],
      osmHasTunnel: hasTunnel,
      osmHasBridge: hasBridge,
      osmHasCutting: hasCutting,
      osmEleM: osmEle,
      mtaVerticalAssetCount: nearbyAssets.length,
      mtaMaxEscalatorRiseM: maxEscalatorRiseM,
    });
  }

  await fs.writeFile(
    OUT_PATH,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        stationCount: merged.length,
        stations: merged,
      },
      null,
      2
    )
  );

  // Print Cross-Dataset Agreement Report
  console.log('\n================ CROSS-DATASET AGREEMENT REPORT ================');
  if (demDiffs.length > 0) {
    const absDiffs = demDiffs.map((d) => Math.abs(d.diffM));
    const meanAbs = absDiffs.reduce((a, b) => a + b, 0) / absDiffs.length;
    const maxAbs = Math.max(...absDiffs);
    const rmse = Math.sqrt(absDiffs.reduce((a, b) => a + b * b, 0) / absDiffs.length);
    console.log(`\n1) Open-Meteo DEM vs USGS 3DEP 1m LiDAR (${demDiffs.length} landmark stations):`);
    console.log(`   Mean |diff|: ${meanAbs.toFixed(2)} m | RMSE: ${rmse.toFixed(2)} m | Max |diff|: ${maxAbs.toFixed(2)} m`);
    for (const d of demDiffs.slice(0, 12)) {
      console.log(
        `   - ${d.id.padEnd(4)} ${d.name.padEnd(28)} OpenMeteo=${String(d.openMeteoM).padStart(6)}m  USGS=${String(d.usgsM).padStart(6)}m  diff=${d.diffM >= 0 ? '+' : ''}${d.diffM}m`
      );
    }
  } else {
    console.log('\n1) USGS 3DEP spot-check returned 0 rows (API unreachable or rate-limited).');
  }

  console.log(`\n2) MTA Structure vs OpenStreetMap Subway Tags:`);
  console.log(`   OSM spatial match (<=85m): ${osmMatchedCount} / ${stations.length} stations`);
  console.log(`   OSM explicit layer/level tagged: ${osmLayerTaggedCount} / ${stations.length} stations`);
  console.log(`   Direct Subway/Elevated agreement: ${osmStructAgree} agree, ${osmStructDisagree} disagree`);
  if (osmDisagreements.length > 0) {
    console.log('   Sample disagreements (often multi-level complexes where subway & el cross):');
    for (const d of osmDisagreements.slice(0, 10)) {
      console.log(
        `   - ${d.id.padEnd(4)} ${d.name.padEnd(28)} MTA=${d.mtaStructure.padEnd(9)} OSM layers=${JSON.stringify(d.osmLayers)} tunnel=${d.hasTunnel} bridge=${d.hasBridge}`
      );
    }
  }

  console.log(`\n3) MTA Elevator & Escalator Asset Inventory (data.ny.gov):`);
  const withRise = merged
    .filter((m) => m.mtaMaxEscalatorRiseM !== null)
    .sort((a, b) => b.mtaMaxEscalatorRiseM - a.mtaMaxEscalatorRiseM);
  console.log(`   Matched to ${mtaAssetMatchedCount} / ${stations.length} stations (${mtaVertical.length} total assets, ${withRise.length} with measured escalator vertical rise).`);
  for (const s of withRise.slice(0, 10)) {
    console.log(
      `   - ${s.gtfsId.padEnd(4)} ${s.name.padEnd(28)} (${s.mtaStructure.padEnd(8)}) maxEscalatorRise=${s.mtaMaxEscalatorRiseM}m (${Math.round(s.mtaMaxEscalatorRiseM / 0.3048)} ft)  USGS_ground=${s.groundEleUsgs3DepM}m`
    );
  }
  console.log(`\nSaved full dataset to ${path.relative(ROOT, OUT_PATH)}`);
}

main().catch((err) => {
  console.error('[elevations] FATAL:', err);
  process.exit(1);
});
