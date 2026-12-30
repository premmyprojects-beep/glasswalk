// Navigation with no network: streets, search, routing and spoken directions.
const R = 6371008.8, rad = d => d * Math.PI / 180;

export function dist(a, b) {
  const s1 = Math.sin(rad(b.lat - a.lat) / 2), s2 = Math.sin(rad(b.lon - a.lon) / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s1 * s1 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * s2 * s2)));
}
function bearing(a, b) {
  const d = rad(b.lon - a.lon), la = rad(a.lat), lb = rad(b.lat);
  return (Math.atan2(Math.sin(d) * Math.cos(lb), Math.cos(la) * Math.sin(lb) - Math.sin(la) * Math.cos(lb) * Math.cos(d)) * 180 / Math.PI + 360) % 360;
}
/** Signed turn, -180 to 180. Positive is to the right. */
const turn = (from, to) => ((to - from + 540) % 360) - 180;
const compass = b => ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.floor((b + 22.5) / 45) % 8];
const between = (a, b, t) => ({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });

function project(p, a, b) {
  const k = Math.cos(rad(p.lat)), bx = (b.lon - a.lon) * k, by = b.lat - a.lat, len2 = bx * bx + by * by;
  const t = len2 ? Math.min(1, Math.max(0, ((p.lon - a.lon) * k * bx + (p.lat - a.lat) * by) / len2)) : 0;
  const point = between(a, b, t);
  return { point, t, d: dist(p, point) };
}

export function speakDistance(m, imperial) {
  const round = (v, step) => Math.max(step, Math.round(v / step) * step);
  const long = (v, unit) => { const x = Math.round(v * 10) / 10; return `${x} ${unit}${x === 1 ? '' : 's'}`; };
  if (imperial) { const ft = m * 3.28084; return ft < 1000 ? `${round(ft, ft < 200 ? 10 : 50)} feet` : long(m / 1609.344, 'mile'); }
  return m < 950 ? `${round(m, m < 100 ? 10 : 50)} meters` : long(m / 1000, 'kilometer');
}

const words = s => (s || '').toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const KINDS = ['amenity', 'shop', 'tourism', 'leisure', 'office', 'railway', 'public_transport', 'historic'];

/** How much longer than its real length a way feels on foot; null when walkers may not use it. */
function walkFactor(t) {
  if (!t.highway || t.area === 'yes' || ['no', 'private', 'use_sidepath'].includes(t.foot)) return null;
  // Where the sidewalk is mapped on its own, walk on that and not down the middle of the road.
  const apart = [t.sidewalk, t['sidewalk:both'], t['sidewalk:left'], t['sidewalk:right']].includes('separate');
  if (apart) return 1.6;
  if (t.footway === 'crossing') return 1.3;
  if (['yes', 'designated', 'permissive'].includes(t.foot)) return 1;
  if (['no', 'private'].includes(t.access)) return null;
  const f = { footway: 1, pedestrian: 1, path: 1, living_street: 1, residential: 1, unclassified: 1, service: 1, track: 1, steps: 1, tertiary: 1.05, secondary: 1.15, primary: 1.3 };
  return f[t.highway.replace(/_link$/, '')] ?? null; // motorways, trunk roads, cycleways and building sites are left out
}

/** Overpass query for the walkable streets and named places in a box. */
export function overpassQuery({ s, w, n, e }) {
  const box = [s, w, n, e].map(x => x.toFixed(5)).join(',');
  return `[out:json][timeout:60][bbox:${box}];way[highway][highway!~"^(motorway|trunk|construction|proposed|raceway)"]->.w;.w out body;node(w.w);out skel qt;(${KINDS.map(k => `nwr[name][${k}];`).join('')});out tags center qt;`;
}

/** Finds the street a nameless sidewalk or crossing runs along: the nearest named one pointing the same way. */
function streetNamer(ways, at) {
  const cells = new Map(), size = 0.0005, key = p => `${Math.floor(p.lat / size)},${Math.floor(p.lon / size)}`;
  for (const w of ways) {
    if (!w.tags.name || ['footway', 'path', 'steps', 'cycleway'].includes(w.tags.highway)) continue;
    for (let i = 1; i < w.nodes.length; i++) {
      const a = at.get(w.nodes[i - 1]), b = at.get(w.nodes[i]);
      if (!a || !b) continue;
      const seg = { a, b, name: w.tags.name, dir: bearing(a, b) }, n = Math.ceil(dist(a, b) / 30) || 1;
      for (let j = 0; j <= n; j++) { const k = key(between(a, b, j / n)); if (!cells.has(k)) cells.set(k, new Set()); cells.get(k).add(seg); }
    }
  }
  return (a, b) => {
    const mid = between(a, b, 0.5), dir = bearing(a, b);
    let best = '', near = 25;
    for (const y of [-size, 0, size]) for (const x of [-size, 0, size]) for (const g of cells.get(key({ lat: mid.lat + y, lon: mid.lon + x })) || []) {
      const bend = Math.abs(turn(g.dir, dir)), d = Math.min(bend, 180 - bend) <= 25 ? project(mid, g.a, g.b).d : Infinity;
      if (d < near) { near = d; best = g.name; }
    }
    return best;
  };
}

export function boxAround(points, padM) {
  const lat = points.map(p => p.lat), lon = points.map(p => p.lon), dy = padM / 111195, dx = dy / Math.cos(rad(lat[0]));
  return { s: Math.min(...lat) - dy, n: Math.max(...lat) + dy, w: Math.min(...lon) - dx, e: Math.max(...lon) + dx };
}

export class StreetMap {
  /** data is what fromOverpass returns; it is plain, so it can be stored in IndexedDB. */
  constructor(data) {
    Object.assign(this, data);
    this.edges = this.nodes.map(() => []);
    for (const [a, b, name, factor] of this.links) {
      const m = dist(this.nodes[a], this.nodes[b]);
      this.edges[a].push({ to: b, name, m, factor });
      this.edges[b].push({ to: a, name, m, factor });
    }
  }

  static fromOverpass(json) {
    const at = new Map(), ways = [], places = [];
    for (const el of json.elements) {
      const t = el.tags || {}, pos = el.center || (el.type === 'node' ? el : null);
      if (el.type === 'node') at.set(el.id, { lat: el.lat, lon: el.lon });
      if (el.type === 'way' && el.nodes && t.highway) ways.push(el);
      const kind = KINDS.find(k => t[k]);
      if (t.name && kind && pos) places.push({
        name: t.name, kind: (t[kind] === 'yes' ? kind : t[kind]).replace(/_/g, ' '), lat: pos.lat, lon: pos.lon,
        address: t['addr:housenumber'] && t['addr:street'] ? `${t['addr:housenumber']} ${t['addr:street']}` : '',
      });
    }
    const index = new Map(), all = [], links = [];
    const id = r => { if (!index.has(r)) { index.set(r, all.length); all.push(at.get(r)); } return index.get(r); };
    const streetFor = streetNamer(ways, at);
    for (const w of ways) {
      const f = walkFactor(w.tags), roadside = !w.tags.name && w.tags.footway;
      if (f) w.nodes.forEach((r, i) => {
        const q = w.nodes[i - 1];
        if (i && q !== r && at.has(q) && at.has(r)) links.push([id(q), id(r), w.tags.name || (roadside ? streetFor(at.get(q), at.get(r)) : ''), f]);
      });
    }
    // Keep only the largest connected part, so no route starts or ends on a scrap that leads nowhere.
    const root = all.map((_, i) => i);
    const find = i => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
    for (const [a, b] of links) root[find(a)] = find(b);
    const size = new Map();
    all.forEach((_, i) => size.set(find(i), (size.get(find(i)) || 0) + 1));
    const main = [...size].sort((a, b) => b[1] - a[1])[0]?.[0];
    const nodes = [], renumber = all.map((p, i) => find(i) === main ? nodes.push(p) - 1 : -1);
    return new StreetMap({ nodes, places, links: links.filter(l => renumber[l[0]] >= 0).map(([a, b, n, f]) => [renumber[a], renumber[b], n, f]) });
  }

  get data() { return { nodes: this.nodes, links: this.links, places: this.places }; }

  /** The spot on the nearest street to p, or null when none is within maxM. */
  snap(p, maxM = 250) {
    let best = null;
    const dLat = maxM / 111000;
    for (const [a, b, name, factor] of this.links) {
      const na = this.nodes[a], nb = this.nodes[b];
      if (Math.min(na.lat, nb.lat) > p.lat + dLat || Math.max(na.lat, nb.lat) < p.lat - dLat) continue;
      const pr = project(p, na, nb);
      if (pr.d <= (best ? best.d : maxM)) best = { a, b, name, factor, point: pr.point, d: pr.d };
    }
    return best;
  }

  /** Every word must match the name, address or kind. Best match first, then nearest. */
  search(query, near, limit = 6) {
    const q = words(query);
    if (!q.length) return [];
    const hits = [];
    for (const p of this.places) {
      const name = words(p.name), address = words(p.address), all = [...name, ...address, ...words(p.kind)];
      if (!q.every(w => all.some(x => x === w || (w.length > 1 && !/^\d/.test(w) && x.startsWith(w))))) continue;
      const same = a => a.length === q.length && a.every((w, i) => w === q[i]);
      hits.push({ p, rank: same(name) || same(address) ? 0 : q.every(w => name.includes(w)) ? 1 : 2, d: dist(near, p) });
    }
    return hits.sort((a, b) => a.rank - b.rank || a.d - b.d).slice(0, limit).map(h => ({ ...h.p, away: h.d }));
  }

  /** The spoken answer to "where am I?" */
  describe(p) {
    const s = this.snap(p, 100);
    if (!s) return 'You are not near any street on the saved map.';
    const cross = [[s.a, s.b], [s.b, s.a]].map(([f, t]) => this.#cross(f, t, s.name, s.point)).filter(Boolean).sort((a, b) => a.d - b.d)[0];
    const street = s.name || 'an unnamed path';
    return cross ? `You are on ${street}, ${cross.d < 25 ? 'at' : 'near'} ${cross.name}.` : `You are on ${street}.`;
  }

  /** Follows a street to its first junction with another named street. */
  #cross(prev, cur, name, start) {
    let d = dist(start, this.nodes[cur]);
    for (let i = 0; i < 50; i++) {
      const other = this.edges[cur].find(e => e.name && e.name !== name);
      if (other) return { name: other.name, d };
      const next = this.edges[cur].find(e => e.to !== prev && e.name === name);
      if (!next) return null;
      prev = cur; cur = next.to; d += next.m;
    }
    return null;
  }

  /** Shortest walk by A*, starting and ending part-way along streets. Null if either end is off the map. */
  route(from, dest) {
    const s = this.snap(from), g = this.snap(dest);
    if (!s || !g) return null;
    const { nodes, edges } = this, sameLink = s.a === g.a && s.b === g.b;
    const cost = new Map(), prev = new Map(), done = new Set(), heap = new Heap();
    const reach = (n, c, via) => {
      if (c < (cost.get(n) ?? Infinity)) { cost.set(n, c); prev.set(n, via); heap.push(n, c + dist(nodes[n], g.point)); }
    };
    reach(s.a, dist(s.point, nodes[s.a]) * s.factor);
    reach(s.b, dist(s.point, nodes[s.b]) * s.factor);
    let best = sameLink ? dist(s.point, g.point) * s.factor : Infinity, end;
    for (let top; (top = heap.pop()) && top.key < best;) {
      const n = top.node;
      if (done.has(n)) continue;
      done.add(n);
      if (n === g.a || n === g.b) {
        const total = cost.get(n) + dist(nodes[n], g.point) * g.factor;
        if (total < best) { best = total; end = n; }
      }
      for (const e of edges[n]) reach(e.to, cost.get(n) + e.m * e.factor, n);
    }
    if (end === undefined && !sameLink) return null;
    const ids = [];
    for (let n = end; n !== undefined; n = prev.get(n)) ids.unshift(n);

    const points = [s.point], names = [], junction = [false];
    const add = (p, name, j) => {
      if (dist(points.at(-1), p) < 0.5) { junction[junction.length - 1] ||= j; return; }
      points.push(p); names.push(name); junction.push(j);
    };
    ids.forEach((n, i) => add(nodes[n], i ? edges[ids[i - 1]].filter(e => e.to === n).sort((a, b) => a.factor - b.factor)[0].name : s.name, edges[n].length > 2));
    add(g.point, g.name, false);
    if (points.length === 1) { points.push(g.point); names.push(g.name); junction.push(false); }
    return new Route(points, names, junction, dest);
  }
}

class Heap {
  #a = [];
  push(node, key) {
    const a = this.#a;
    let i = a.push({ node, key }) - 1;
    for (let p; i && a[i].key < a[p = (i - 1) >> 1].key; i = p) [a[i], a[p]] = [a[p], a[i]];
  }
  pop() {
    const a = this.#a, top = a[0], last = a.pop();
    if (!a.length) return top;
    a[0] = last;
    for (let i = 0; ;) {
      let m = i;
      for (const c of [2 * i + 1, 2 * i + 2]) if (c < a.length && a[c].key < a[m].key) m = c;
      if (m === i) return top;
      [a[i], a[m]] = [a[m], a[i]]; i = m;
    }
  }
}

/** points[i] to points[i + 1] runs along names[i]; along[i] is the distance walked to reach points[i]. */
class Route {
  constructor(points, names, junction, dest) {
    Object.assign(this, { points, names, dest, along: [0], turns: [] });
    for (let i = 1; i < points.length; i++) this.along.push(this.along[i - 1] + dist(points[i - 1], points[i]));
    this.length = this.along.at(-1);
    const { along } = this, found = [];
    for (let i = 1; i < points.length - 1; i++) {
      if (!junction[i]) continue; // at a plain bend there is only one way to go
      // Look a little either side, so tiny kinks in the map are not read as turns.
      const before = Math.max(along[i] - 12, found.at(-1)?.along ?? 0);
      let next = i + 1;
      while (next < points.length - 1 && !junction[next]) next++;
      const after = Math.min(along[i] + 12, along[next]);
      if (along[i] - before < 1 || after - along[i] < 1) continue;
      const angle = turn(bearing(this.at(before), points[i]), bearing(points[i], this.at(after)));
      const renamed = names[i] && names[i - 1] && names[i] !== names[i - 1];
      if (Math.abs(angle) >= 28 || renamed) found.push({ along: along[i], angle, from: names[i - 1], onto: names[i] });
    }
    // Crossings and sidewalk corners make several small turns out of what a person would call one, or none.
    for (let i = 0; i < found.length;) {
      let j = i;
      while (found[j + 1] && found[j + 1].along - found[j].along <= 30 && found[j + 1].along - found[i].along <= 45) j++;
      const one = j > i && this.#asOne(found[i], found[j]);
      if (one) { if (one.say) this.turns.push(one); } else for (const t of found.slice(i, j + 1)) this.turns.push(name(t));
      i = j + 1;
    }
  }
  /** Joins turns that come right after each other. Null when they must be said one by one. */
  #asOne(a, b) {
    const pa = this.at(a.along), pb = this.at(b.along), start = Math.max(0, a.along - 20), end = Math.min(this.length, b.along + 20);
    if (a.along - start < 3 || end - b.along < 3) return null;
    const dir = bearing(this.at(start), pa), angle = turn(dir, bearing(pb, this.at(end)));
    const t = { along: a.along, angle, from: a.from, onto: b.onto };
    if (Math.abs(angle) >= 28) return b.onto || b.along - a.along <= 20 ? name(t) : null;
    // Still heading the same way: nothing to say, unless it means moving well over to one side.
    const aside = Math.abs(Math.sin(rad(turn(dir, bearing(pa, pb))))) * dist(pa, pb);
    if (aside > 15) return null;
    return b.onto && a.from && b.onto !== a.from ? name(t) : { say: null };
  }
  at(d) {
    const { along, points } = this;
    let i = 0;
    while (i < points.length - 2 && along[i + 1] <= d) i++;
    const seg = along[i + 1] - along[i];
    return between(points[i], points[i + 1], seg ? Math.min(1, Math.max(0, (d - along[i]) / seg)) : 0);
  }
  heading(d) { const f = Math.max(0, Math.min(d, this.length - 1)); return bearing(this.at(f), this.at(Math.min(f + 15, this.length))); }
}

/** Puts a turn into words. */
function name(t) {
  const size = Math.abs(t.angle), side = t.angle > 0 ? 'right' : 'left';
  const say = size >= 125 ? `make a sharp ${side}` : size >= 50 ? `turn ${side}` : size >= 28 ? `bear ${side}` : 'continue straight';
  return { along: t.along, say, onto: t.onto, stay: t.onto === t.from, angle: size < 28 ? 0 : t.angle };
}

const phrase = t => t.say + (t.onto ? ` ${t.stay ? 'to stay on' : 'onto'} ${t.onto}` : '');

/** Turns GPS fixes ({lat, lon, accuracy, time in seconds}) into sentences to speak. */
export class Navigator {
  route = null; last = null; imperial = false;
  #along = 0; #furthest = 0; #next = 0; #warned = -1; #off = 0; #back = 0; #weakSince = null; #saidWeak = false; #trail = []; #at = 0; #tracks = [];

  constructor(map) { this.map = map; }

  /** What the screen shows: the next turn and the distances left. */
  get status() {
    const r = this.route;
    if (!r) return null;
    const t = r.turns[this.#next];
    return { angle: t?.angle ?? 0, text: t ? phrase(t) : `Go to ${r.dest.name}`, toTurn: (t ? t.along : r.length) - this.#along, left: r.length - this.#along, last: !t };
  }

  start(fix, dest) {
    this.last = fix; this.#at = fix.time;
    const r = this.map.route(fix, dest);
    if (!r) return null;
    this.#begin(r);
    return `Walking to ${dest.name}, ${this.#say(r.length)}. ${this.#opening(r)}`;
  }
  stop() { this.route = null; }

  repeat() {
    const s = this.status;
    if (!s) return 'You are not following a route.';
    return s.last ? `Continue for ${this.#say(s.left)} to ${this.route.dest.name}.` : `In ${this.#say(s.toTurn)}, ${s.text}. ${this.#say(s.left)} to go.`;
  }

  /** Call for every fix. Returns what to say now, or null. */
  update(f) {
    if (!(f.accuracy <= 50)) {
      this.#weakSince ??= f.time;
      if (!this.route || this.#saidWeak || f.time - this.#weakSince < 20) return null;
      this.#saidWeak = true;
      return "GPS signal is weak. Keep going and I'll catch up.";
    }
    this.#weakSince = null; this.#saidWeak = false; this.last = f;
    if (!this.#trail.length || dist(this.#trail.at(-1), f) >= 5) this.#trail = [...this.#trail.slice(-3), f];
    const r = this.route;
    if (!r) return null;

    const { along, off } = this.#locate(r, f);
    if (off > Math.max(30, f.accuracy * 1.5)) {
      if (++this.#off < 4) return null;
      this.#off = 0;
      const fresh = this.map.route(f, r.dest);
      if (!fresh) return 'You have left the saved map. Head back the way you came.';
      this.#begin(fresh);
      return `New route. ${this.#opening(fresh)}`;
    }
    this.#off = 0;
    this.#along = along;
    if (r.length - along <= 15 || dist(f, r.dest) <= 12) { this.route = null; return this.#arrival(r); }
    if (along < this.#furthest - 30) return this.#goingBack(r) && ++this.#back === 10 ? 'You are going the wrong way. Turn around.' : null;
    if (along >= this.#furthest - 10) this.#back = 0;
    this.#furthest = Math.max(this.#furthest, along);

    // Drop turns left well behind during a GPS gap. One only just passed is still worth saying,
    // because GPS error at a corner can jump straight over it.
    while (this.#next < r.turns.length && r.turns[this.#next].along < along - 30) this.#next++;
    const t = r.turns[this.#next];
    if (!t) return null;
    const gap = t.along - along;
    if (gap <= 14) {
      // Say a turn that follows at once together with this one; there is no time for a second prompt.
      let text = phrase(t), end = t.along;
      const then = r.turns[++this.#next];
      if (then && then.along - t.along <= 25) { text += `, then ${phrase(then)}`; end = then.along; this.#next++; }
      const leg = (r.turns[this.#next]?.along ?? r.length) - end;
      if (leg >= 60) text += `, and continue for ${this.#say(leg)}`;
      return text[0].toUpperCase() + text.slice(1) + '.';
    }
    if (gap <= 55 && this.#warned !== this.#next) {
      this.#warned = this.#next;
      if (gap >= 25) return `In ${this.#say(gap)}, ${phrase(t)}.`;
    }
    return null;
  }

  /** True when the last few metres walked point against the route. */
  #goingBack(r) {
    const t = this.#trail;
    return t.length >= 3 && Math.abs(turn(bearing(t[0], t.at(-1)), r.heading(this.#along))) > 110;
  }
  #begin(r) { this.route = r; this.#tracks = [{ along: 0, score: 0 }]; this.#along = this.#furthest = this.#next = this.#off = this.#back = 0; this.#warned = -1; }
  #say(m) { return speakDistance(m, this.imperial); }
  #opening(r) {
    const h = r.heading(0), t = this.#trail;
    const back = t.length >= 3 && Math.abs(turn(bearing(t[0], t.at(-1)), h)) > 130;
    return `${back ? 'Turn around and head' : 'Head'} ${compass(h)}${r.names[0] ? ` on ${r.names[0]}` : ''} for ${this.#say(r.turns[0]?.along ?? r.length)}.`;
  }
  #arrival(r) {
    const end = r.points.at(-1), t = turn(r.heading(r.length - 15), bearing(end, r.dest)), a = Math.abs(t);
    if (dist(end, r.dest) < 8 || a < 30 || a > 150) return `You have arrived at ${r.dest.name}.`;
    return `You have arrived. ${r.dest.name} is on your ${t > 0 ? 'right' : 'left'}.`;
  }
  /** Each nearby stretch of the route keeps a running score: how far the fixes have been from it lately, plus any
      jump further than a walker could go and any step backwards. One stray fix can't win, so hairpins and parallel paths don't make it leap. */
  #locate(r, p) {
    const reach = 5 + 2.5 * Math.max(1, p.time - this.#at), now = [];
    this.#at = p.time;
    for (let i = 0; i < r.points.length - 1; i++) {
      if (r.along[i + 1] < this.#along - 80 || r.along[i] > this.#along + 150) continue;
      const pr = project(p, r.points[i], r.points[i + 1]), along = r.along[i] + pr.t * (r.along[i + 1] - r.along[i]);
      let from = Infinity;
      for (const c of this.#tracks) from = Math.min(from, c.score + Math.max(0, Math.abs(along - c.along) - reach) + 2 * Math.max(0, c.along - along));
      now.push({ along, off: pr.d, score: from * 0.93 + pr.d });
    }
    if (!now.length) return { along: this.#along, off: Infinity };
    this.#tracks = now;
    return now.reduce((a, b) => (b.score < a.score ? b : a));
  }
}

/** Counts steps from phone movement: each step is one swing of the total acceleration above, then below, its average. */
export class StepCounter {
  count = 0; #avg = 9.8; #armed = true; #last = -1; #run = 0;
  add(x, y, z, t) {
    const a = Math.hypot(x, y, z);
    this.#avg += (a - this.#avg) * 0.02;
    if (a < this.#avg) this.#armed = true;
    if (!this.#armed || a < this.#avg + 1.1 || t - this.#last < 0.28) return;
    // A few steady steps in a row are needed first, so picking the phone up doesn't count.
    this.#run = t - this.#last < 1.2 ? this.#run + 1 : 1;
    this.#last = t; this.#armed = false;
    this.count += this.#run === 6 ? 6 : this.#run > 6 ? 1 : 0;
  }
}
