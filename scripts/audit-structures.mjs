// Audits every station platform binding's built track level against the real MTA station structure.
// Usage: node scripts/audit-structures.mjs [--json]
import fs from 'node:fs';

const net = JSON.parse(fs.readFileSync('public/data/corridor-manhattan-bridge.json', 'utf8'));
const lines = fs.readFileSync('data/raw/mta-stations.csv', 'utf8').trim().split(/\r?\n/);
const hdr = lines[0].split(',');
const col = (k) => hdr.indexOf(k);
const csv = new Map(
  lines.slice(1).map((l) => {
    const c = l.split(',');
    return [c[col('GTFS Stop ID')], { structure: c[col('Structure')], name: c[col('Stop Name')] }];
  })
);
const edgeById = new Map(net.edges.map((e) => [e.id, e]));

const yAt = (edge, s) => {
  const pts = edge.points;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].s >= s) {
      const a = pts[i - 1];
      const b = pts[i];
      const t = (s - a.s) / Math.max(1e-6, b.s - a.s);
      return a.y + (b.y - a.y) * t;
    }
  }
  return pts[pts.length - 1].y;
};

// Built level classification (matches renderer: portal edges are open-air above 0.8 m, enclosed below)
const builtLevel = (edge, y) => {
  if (edge.structure === 'elevated' || edge.structure.startsWith('bridge')) return 'open';
  if (edge.structure === 'portal') return y >= 0.8 ? 'open' : 'underground';
  return 'underground';
};
const realLevel = (structure) => (structure === 'Subway' ? 'underground' : 'open');

const mismatches = [];
for (const st of net.stations) {
  const real = csv.get(st.gtfsStopId);
  if (!real) continue;
  for (const b of st.stops) {
    const e = edgeById.get(b.edgeId);
    if (!e) continue;
    const y = yAt(e, b.stopS);
    const built = builtLevel(e, y);
    if (built !== realLevel(real.structure)) {
      mismatches.push({
        id: st.id,
        name: real.name,
        real: real.structure,
        built,
        edge: e.id,
        y: Number(y.toFixed(1)),
      });
    }
  }
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(mismatches));
} else {
  for (const m of mismatches) {
    console.log(`${m.id.padEnd(5)} ${m.name.padEnd(30)} real=${m.real.padEnd(10)} built=${m.built.padEnd(11)} ${m.edge} y=${m.y}`);
  }
  const stations = new Set(mismatches.map((m) => m.id));
  console.log(`\n${mismatches.length} mismatched platform bindings across ${stations.size} stations`);
}
