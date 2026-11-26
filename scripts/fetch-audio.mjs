#!/usr/bin/env node
/**
 * Programmatic Real NYC Subway & Rail Audio Fetcher
 * Queries Internet Archive Metadata/Search APIs and Wikimedia Commons API for
 * playable MP3/OGG field recordings, caches them in public/audio/, and writes
 * public/audio/manifest.json for the hybrid Web Audio SoundEngine.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const AUDIO_DIR = path.join(ROOT, 'public', 'audio');
const USER_AGENT = 'NYCSubwaySimBuilder/1.0 (+https://github.com/nyc-subway-sim)';

const FORCE = process.argv.slice(2).includes('--force');
const MAX_FILE_BYTES = 4_500_000;

async function existsValid(filePath, minBytes = 4000) {
  try {
    const st = await fs.stat(filePath);
    return st.isFile() && st.size >= minBytes;
  } catch {
    return false;
  }
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(25_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function downloadFile(url, destPath) {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    redirect: 'follow',
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 4000) throw new Error(`Audio file too small (${buf.length} bytes): ${url}`);
  await fs.writeFile(destPath, buf);
  return buf.length;
}

const TRANSIT_REQUIRED_RE =
  /\b(subway|metro|mta|train|trains|rail|railroad|railway|underground|locomotive|tram|nyct|r160|r142|s-bahn|u-bahn|mrt|tube)\b/i;
const REJECT_WORDS_RE =
  /\b(police|siren|ambulance|firetruck|escalator|garage|overhead door|truck|automobile|car passing|traffic|helicopter|airplane|aircraft|jet|motorcycle|podcast|interview|audiobook|song|music|remix|hip hop|piano|guitar|concert|amy ray|salvage station|bootleg|live at|festival|band|orchestra|jazz|blues|symphony|album|soundtrack|surfers|vegas queen|acoustix|busk|vocal|karaoke|cover|dj|ost|techno|rock|pop|metal|edm|rap|poem|speech|lecture|bob and ray|wally|ballou|egghead|comedy|radio show|episode|drama|1963)\b/i;

async function discoverArchiveItems() {
  const candidates = [];
  const seedIds = [
    'SoundsOfTheSubway',
    'sounds-of-the-subway',
    'lp_live-mechanical-sound-effects-in-stereo_no-artist',
  ];

  const queries = [
    '(subway+OR+"new+york+subway")+AND+collection:(sound_effects)',
    '(soundmap+AND+(subway+OR+metro+OR+railway+OR+train))',
    '("railroad"+OR+"train+horn"+OR+"train+brake"+OR+"subway+train")+AND+(subject:"sound+effects"+OR+collection:sound_effects)',
  ];

  for (const q of queries) {
    try {
      const searchUrl =
        `https://archive.org/advancedsearch.php?q=${q}&fl[]=identifier,title,collection&rows=12&output=json`;
      const data = await fetchJson(searchUrl);
      for (const doc of data?.response?.docs ?? []) {
        const titleLower = `${doc.title || ''}`.toLowerCase();
        if (REJECT_WORDS_RE.test(titleLower)) continue;
        if (doc.identifier && !seedIds.includes(doc.identifier)) {
          seedIds.push(doc.identifier);
        }
      }
    } catch (err) {
      console.warn('[fetch-audio] Archive search fallback:', err.message);
    }
  }

  for (const id of seedIds) {
    try {
      const meta = await fetchJson(`https://archive.org/metadata/${encodeURIComponent(id)}`);
      const files = Array.isArray(meta?.files) ? meta.files : [];
      const title = meta?.metadata?.title || id;
      const subject = Array.isArray(meta?.metadata?.subject)
        ? meta.metadata.subject.join(' ')
        : meta?.metadata?.subject || '';
      const metaBlob = `${title} ${subject}`.toLowerCase();
      if (REJECT_WORDS_RE.test(metaBlob)) continue;
      for (const f of files) {
        if (!f.name || !/\.(mp3|ogg|oga)$/i.test(f.name)) continue;
        const size = Number(f.size || 0);
        if (size < 10_000 || size > MAX_FILE_BYTES) continue;
        const nameLower = `${title} ${subject} ${f.name} ${f.title || ''}`.toLowerCase();
        candidates.push({
          source: 'archive.org',
          itemId: id,
          title: f.title || f.name,
          itemTitle: title,
          nameLower,
          ext: path.extname(f.name).toLowerCase() === '.oga' ? '.ogg' : path.extname(f.name).toLowerCase(),
          url: `https://archive.org/download/${encodeURIComponent(id)}/${f.name.split('/').map(encodeURIComponent).join('/')}`,
          size,
        });
      }
    } catch {
      // Ignore unavailable item
    }
  }
  return candidates;
}

async function discoverWikimediaFiles() {
  const candidates = [];
  const seenCats = new Set();
  const seenFiles = new Set();
  const fileTitles = [];

  // 1) Category search queries via CirrusSearch (proven to return direct File: items)
  const searchQueries = [
    'incategory:Sounds_of_trains',
    'incategory:Audio_files_of_trains',
    'incategory:Sounds_of_metros',
    'incategory:Audio_files_of_metros',
    'incategory:Audio_files_of_the_New_York_City_Subway',
    'incategory:Sounds_of_rail_transport',
    'incategory:Audio_files_of_rail_transport',
    'deepcategory:"Sounds of rail transport"',
  ];
  for (const sq of searchQueries) {
    try {
      const searchUrl = `https://commons.wikimedia.org/w/api.php?action=query&list=search&srnamespace=6&srsearch=${encodeURIComponent(sq)}&srlimit=30&format=json`;
      const res = await fetchJson(searchUrl);
      for (const m of res?.query?.search ?? []) {
        if (/\.(ogg|oga|mp3|wav)$/i.test(m.title) && !seenFiles.has(m.title)) {
          seenFiles.add(m.title);
          fileTitles.push({ title: m.title, cat: sq });
        }
      }
    } catch {
      // Continue
    }
  }

  // 2) Also walk subcategories depth-2 from core rail categories
  const queue = [
    { title: 'Category:Sounds_of_rail_transport', depth: 0 },
    { title: 'Category:Audio_files_of_rail_transport', depth: 0 },
    { title: 'Category:Sounds_of_trains', depth: 0 },
    { title: 'Category:Sounds_of_metros', depth: 0 },
  ];
  while (queue.length > 0 && seenCats.size < 24) {
    const { title: cat, depth } = queue.shift();
    if (seenCats.has(cat)) continue;
    seenCats.add(cat);
    try {
      const listUrl = `https://commons.wikimedia.org/w/api.php?action=query&list=categorymembers&cmtitle=${encodeURIComponent(cat)}&cmtype=${encodeURIComponent('subcat|file')}&cmlimit=40&format=json`;
      const res = await fetchJson(listUrl);
      for (const m of res?.query?.categorymembers ?? []) {
        if (m.ns === 14 && depth < 2 && !seenCats.has(m.title)) {
          queue.push({ title: m.title, depth: depth + 1 });
        } else if (m.ns === 6 && /\.(ogg|oga|mp3|wav)$/i.test(m.title) && !seenFiles.has(m.title)) {
          seenFiles.add(m.title);
          fileTitles.push({ title: m.title, cat });
        }
      }
    } catch {
      // Ignore unavailable category
    }
  }

  for (let i = 0; i < fileTitles.length; i += 15) {
    const batch = fileTitles.slice(i, i + 15);
    const joined = batch.map((b) => b.title).join('|');
    try {
      const infoUrl = `https://commons.wikimedia.org/w/api.php?action=query&titles=${encodeURIComponent(joined)}&prop=imageinfo&iiprop=url|size|mime&format=json`;
      const info = await fetchJson(infoUrl);
      const pages = Object.values(info?.query?.pages ?? {});
      for (const pg of pages) {
        const ii = pg?.imageinfo?.[0];
        if (!ii?.url || !/\.(ogg|oga|mp3)$/i.test(ii.url)) continue;
        if (ii.size < 8000 || ii.size > MAX_FILE_BYTES) continue;
        const cat = batch.find((b) => b.title === pg.title)?.cat || 'Wikimedia Commons';
        candidates.push({
          source: 'commons.wikimedia.org',
          itemId: pg.title,
          title: pg.title.replace(/^File:/, ''),
          itemTitle: cat.replace(/^Category:/, '').replace(/_/g, ' '),
          nameLower: `${pg.title} ${cat}`.toLowerCase(),
          ext: path.extname(ii.url).toLowerCase() === '.oga' ? '.ogg' : path.extname(ii.url).toLowerCase(),
          url: ii.url,
          size: ii.size,
        });
      }
    } catch (err) {
      console.warn('[fetch-audio] Wikimedia imageinfo failed:', err.message);
    }
  }
  return candidates;
}

function pickBestCandidate(candidates, keywords, excludeUrls, excludeBases) {
  let best = null;
  let bestScore = -1;
  for (const c of candidates) {
    if (excludeUrls.has(c.url)) continue;
    const baseKey = c.title.replace(/\.[^.]+$/, '').toLowerCase();
    if (excludeBases.has(baseKey)) continue;
    const text = `${c.title} ${c.nameLower}`.toLowerCase();
    if (!TRANSIT_REQUIRED_RE.test(text)) continue;
    if (REJECT_WORDS_RE.test(text)) continue;

    let keywordHits = 0;
    let score = 0;
    for (const [kw, pts] of keywords) {
      if (text.includes(kw)) {
        score += pts;
        keywordHits++;
      }
    }
    if (keywordHits === 0) continue;
    if (/\b(new york|nyc|mta|subway)\b/i.test(text)) score += 4;
    if (c.source === 'commons.wikimedia.org') score += 3;
    if (c.ext === '.ogg' || c.ext === '.mp3') score += 1;
    // Prefer medium-sized clips (20KB..2.5MB) so they loop cleanly and load quickly
    if (c.size >= 20_000 && c.size <= 2_500_000) score += 2;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return bestScore >= 6 ? best : null;
}

async function main() {
  await fs.mkdir(AUDIO_DIR, { recursive: true });
  const manifestPath = path.join(AUDIO_DIR, 'manifest.json');

  if (!FORCE && (await existsValid(manifestPath, 40))) {
    try {
      const existing = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      if (Array.isArray(existing.tracks) && existing.tracks.length >= 2) {
        let allOk = true;
        for (const tr of existing.tracks) {
          const p = path.join(ROOT, 'public', tr.url.replace(/^\//, ''));
          if (!(await existsValid(p))) allOk = false;
        }
        if (allOk) {
          console.log(`[fetch-audio] Using cached ${existing.tracks.length} real audio stems in public/audio/`);
          return;
        }
      }
    } catch {
      // Rebuild
    }
  }

  console.log('[fetch-audio] Querying Internet Archive & Wikimedia Commons for real subway/rail audio...');
  const [arch, wiki] = await Promise.all([discoverArchiveItems(), discoverWikimediaFiles()]);
  const all = [...arch, ...wiki];
  console.log(`[fetch-audio] Discovered ${all.length} candidate audio files (${arch.length} archive.org, ${wiki.length} wikimedia)`);

  const roleDefs = [
    {
      role: 'ambience',
      outBase: 'station-ambience',
      keywords: [
        ['subway', 8],
        ['new york', 6],
        ['nyc', 6],
        ['station', 5],
        ['platform', 4],
        ['ambience', 4],
        ['metro', 3],
      ],
    },
    {
      role: 'railRoll',
      outBase: 'rail-roll',
      keywords: [
        ['ride', 7],
        ['train', 5],
        ['rail', 5],
        ['metro', 5],
        ['track', 4],
        ['tunnel', 6],
        ['subway', 4],
      ],
    },
    {
      role: 'trainPass',
      outBase: 'train-pass',
      keywords: [
        ['pass', 7],
        ['passing', 7],
        ['arrival', 6],
        ['depart', 6],
        ['express', 5],
        ['subway', 4],
        ['metro', 4],
        ['train', 3],
      ],
    },
    {
      role: 'brakeAir',
      outBase: 'door-brake',
      keywords: [
        ['brake', 8],
        ['air', 5],
        ['door', 7],
        ['hiss', 6],
        ['horn', 5],
        ['whistle', 4],
        ['subway', 3],
      ],
    },
  ];

  const usedUrls = new Set();
  const usedBases = new Set();
  const downloadedTracks = [];

  for (const spec of roleDefs) {
    // Try up to 3 top candidates in case one fails download
    for (let attempt = 0; attempt < 3; attempt++) {
      const pick = pickBestCandidate(all, spec.keywords, usedUrls, usedBases);
      if (!pick) break;
      usedUrls.add(pick.url);
      usedBases.add(pick.title.replace(/\.[^.]+$/, '').toLowerCase());
      const filename = `${spec.outBase}${pick.ext}`;
      const destPath = path.join(AUDIO_DIR, filename);
      try {
        // Remove stale alternate extension from previous runs
        for (const oldExt of ['.mp3', '.ogg']) {
          if (oldExt !== pick.ext) {
            await fs.rm(path.join(AUDIO_DIR, `${spec.outBase}${oldExt}`), { force: true });
          }
        }
        console.log(`[fetch-audio] Downloading ${spec.role} <- ${pick.title} (${(pick.size / 1024).toFixed(0)} KB)...`);
        const bytes = await downloadFile(pick.url, destPath);
        downloadedTracks.push({
          role: spec.role,
          url: `/audio/${filename}`,
          title: pick.title,
          source: pick.source,
          attribution: pick.itemTitle,
          bytes,
        });
        break;
      } catch (err) {
        console.warn(`[fetch-audio] Failed ${pick.url}: ${err.message}`);
      }
    }
  }

  if (downloadedTracks.length === 0) {
    throw new Error('Failed to download any real audio stems');
  }
  const manifest = {
    generatedAt: new Date().toISOString(),
    tracks: downloadedTracks,
  };
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  console.log(`[fetch-audio] Wrote manifest.json with ${downloadedTracks.length} real audio tracks!`);
}

main().catch((err) => {
  console.error('[fetch-audio] FATAL:', err);
  process.exit(1);
});
