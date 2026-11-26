#!/usr/bin/env node
/**
 * Programmatic NYC Subway Data Ingestion Script
 * Downloads official MTA Stations CSV, MTA Static GTFS, and OpenStreetMap
 * Overpass track/platform/skyline datasets into data/raw/.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ROOT = path.resolve(import.meta.dirname, '..');
const RAW_DIR = path.join(ROOT, 'data', 'raw');
const GTFS_DIR = path.join(RAW_DIR, 'gtfs');

const USER_AGENT = 'NYCSubwaySimBuilder/1.0 (+https://github.com/nyc-subway-sim)';

const MTA_STATIONS_URL =
  'https://data.ny.gov/api/views/39hk-dx4f/rows.csv?accessType=DOWNLOAD';
const MTA_GTFS_URLS = [
  'https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip',
  'http://web.mta.info/developers/data/nyct/subway/google_transit.zip',
];
const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const args = new Set(process.argv.slice(2));
const FORCE = args.has('--force');
const ALL_NYC = args.has('--all-nyc');

async function existsNonEmpty(filePath, minBytes = 100) {
  try {
    const st = await fs.stat(filePath);
    return st.isFile() && st.size >= minBytes;
  } catch {
    return false;
  }
}

async function fetchWithRetry(url, init = {}, retries = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 90_000);
      const res = await fetch(url, {
        ...init,
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          ...(init.headers || {}),
        },
      });
      clearTimeout(timer);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText} from ${url}`);
      }
      return res;
    } catch (err) {
      lastErr = err;
      console.warn(
        `[fetch-nyc-data] Attempt ${attempt}/${retries} failed for ${url}: ${err.message}`
      );
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
  }
  throw lastErr;
}

async function downloadMtaStations() {
  const outPath = path.join(RAW_DIR, 'mta-stations.csv');
  if (!FORCE && (await existsNonEmpty(outPath, 5000))) {
    console.log('[fetch-nyc-data] Using cached mta-stations.csv');
    return outPath;
  }
  console.log('[fetch-nyc-data] Downloading MTA Subway Stations CSV...');
  const res = await fetchWithRetry(MTA_STATIONS_URL);
  const text = await res.text();
  if (!text.includes('GTFS Stop ID') && !text.includes('Stop Name')) {
    throw new Error('Downloaded MTA stations CSV did not match expected schema');
  }
  await fs.writeFile(outPath, text, 'utf8');
  return outPath;
}

async function downloadAndExtractGtfs() {
  const zipPath = path.join(RAW_DIR, 'gtfs_subway.zip');
  const requiredFiles = ['routes.txt', 'stops.txt', 'trips.txt', 'stop_times.txt', 'shapes.txt'];

  let allPresent = !FORCE;
  if (allPresent) {
    for (const f of requiredFiles) {
      if (!(await existsNonEmpty(path.join(GTFS_DIR, f), 100))) {
        allPresent = false;
        break;
      }
    }
  }
  if (allPresent) {
    console.log('[fetch-nyc-data] Using cached GTFS files in data/raw/gtfs/');
    return;
  }

  let downloaded = false;
  for (const url of MTA_GTFS_URLS) {
    try {
      console.log(`[fetch-nyc-data] Downloading MTA Static GTFS from ${url}...`);
      const res = await fetchWithRetry(url);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 100_000) {
        throw new Error(`GTFS zip unexpectedly small (${buf.length} bytes)`);
      }
      await fs.writeFile(zipPath, buf);
      downloaded = true;
      break;
    } catch (err) {
      console.warn(`[fetch-nyc-data] GTFS source failed (${url}): ${err.message}`);
    }
  }
  if (!downloaded) {
    throw new Error('All MTA GTFS download URLs failed');
  }

  console.log('[fetch-nyc-data] Extracting GTFS files...');
  await fs.mkdir(GTFS_DIR, { recursive: true });
  await execFileAsync('unzip', ['-o', zipPath, ...requiredFiles, '-d', GTFS_DIR]);
}

async function queryOverpass(query, outPath, label) {
  if (!FORCE && (await existsNonEmpty(outPath, 500))) {
    console.log(`[fetch-nyc-data] Using cached ${path.basename(outPath)}`);
    return JSON.parse(await fs.readFile(outPath, 'utf8'));
  }

  let lastErr;
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      console.log(`[fetch-nyc-data] Querying Overpass (${label}) via ${endpoint}...`);
      const body = new URLSearchParams({ data: query }).toString();
      const res = await fetchWithRetry(
        endpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body,
        },
        2
      );
      const json = await res.json();
      if (!json || !Array.isArray(json.elements) || json.elements.length === 0) {
        throw new Error(`Overpass returned 0 elements for ${label}`);
      }
      await fs.writeFile(outPath, JSON.stringify(json), 'utf8');
      return json;
    } catch (err) {
      lastErr = err;
      console.warn(`[fetch-nyc-data] Overpass mirror ${endpoint} failed: ${err.message}`);
    }
  }
  throw lastErr;
}

async function downloadOverpassData() {
  const tracksQuery = `
[out:json][timeout:60];
(
  way["railway"="subway"](40.680,-74.010,40.756,-73.972);
  node["railway"="switch"](40.680,-74.010,40.756,-73.972);
  way["railway"="platform"](40.680,-74.010,40.756,-73.972);
  way["public_transport"="platform"](40.680,-74.010,40.756,-73.972);
);
out body;
>;
out skel qt;
`.trim();

  const skylineQuery = `
[out:json][timeout:60];
(
  way["building"]["height"](40.695,-74.012,40.720,-73.978);
  way["building"]["building:levels"](40.695,-74.012,40.720,-73.978);
);
out body;
>;
out skel qt;
`.trim();

  const tracksJson = await queryOverpass(
    tracksQuery,
    path.join(RAW_DIR, 'osm-corridor-tracks.json'),
    'corridor tracks & platforms'
  );
  const skylineJson = await queryOverpass(
    skylineQuery,
    path.join(RAW_DIR, 'osm-bridge-skyline.json'),
    'bridge skyline buildings'
  );

  if (ALL_NYC) {
    const quadrants = [
      { id: 'sw', bbox: '40.49,-74.26,40.705,-73.98' },
      { id: 'se', bbox: '40.49,-73.98,40.705,-73.70' },
      { id: 'nw', bbox: '40.705,-74.26,40.92,-73.98' },
      { id: 'ne', bbox: '40.705,-73.98,40.92,-73.70' },
    ];
    for (const q of quadrants) {
      const qQuery = `
[out:json][timeout:90];
(
  way["railway"="subway"](${q.bbox});
  node["railway"="switch"](${q.bbox});
);
out body;
>;
out skel qt;
`.trim();
      await queryOverpass(
        qQuery,
        path.join(RAW_DIR, `osm-nyc-tracks-${q.id}.json`),
        `NYC quadrant ${q.id}`
      );
    }
  }

  return { tracksJson, skylineJson };
}

async function verifyOutputs() {
  const csvPath = path.join(RAW_DIR, 'mta-stations.csv');
  const routesPath = path.join(GTFS_DIR, 'routes.txt');
  const tracksPath = path.join(RAW_DIR, 'osm-corridor-tracks.json');
  const skylinePath = path.join(RAW_DIR, 'osm-bridge-skyline.json');

  const csvLines = (await fs.readFile(csvPath, 'utf8')).trim().split(/\r?\n/);
  const routeLines = (await fs.readFile(routesPath, 'utf8')).trim().split(/\r?\n/);
  const tracks = JSON.parse(await fs.readFile(tracksPath, 'utf8'));
  const skyline = JSON.parse(await fs.readFile(skylinePath, 'utf8'));

  const stationRows = csvLines.length - 1;
  const routeRows = routeLines.length - 1;
  console.log('[fetch-nyc-data] Verification summary:');
  console.log(`  mta-stations.csv: ${stationRows} station rows`);
  console.log(`  gtfs/routes.txt:  ${routeRows} routes`);
  console.log(`  osm-corridor-tracks.json:  ${tracks.elements.length} OSM elements`);
  console.log(`  osm-bridge-skyline.json:   ${skyline.elements.length} OSM elements`);

  if (stationRows < 450) throw new Error(`Expected >450 stations, got ${stationRows}`);
  if (routeRows < 20) throw new Error(`Expected >20 routes, got ${routeRows}`);
  if (tracks.elements.length === 0) throw new Error('OSM tracks file empty');
  if (skyline.elements.length === 0) throw new Error('OSM skyline file empty');
}

async function main() {
  await fs.mkdir(RAW_DIR, { recursive: true });
  await fs.mkdir(GTFS_DIR, { recursive: true });

  await downloadMtaStations();
  await downloadAndExtractGtfs();
  await downloadOverpassData();
  await verifyOutputs();
}

main().catch((err) => {
  console.error('[fetch-nyc-data] FATAL:', err);
  process.exit(1);
});
