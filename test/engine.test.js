import test from 'node:test';
import assert from 'node:assert/strict';
import { StreetMap, Navigator, StepCounter, dist } from '../site/engine.js';

// A made-up 6 x 6 block town: 1st to 6th Street run east-west, A to F Avenue north-south, 100 m apart.
const K = 111195, k = K * Math.cos(51.5 * Math.PI / 180);
const at = (e, n) => ({ lat: 51.5 + n / K, lon: -0.12 + e / k });
const xy = p => [(p.lon + 0.12) * k, (p.lat - 51.5) * K];
const node = (id, e, n, tags) => ({ type: 'node', id, ...at(e, n), tags });
const way = (id, nodes, highway, name) => ({ type: 'way', id, nodes, tags: { highway, name } });
const six = [0, 1, 2, 3, 4, 5];
export const town = { elements: [
  ...six.map(i => way(100 + i, six.map(c => i * 10 + c), 'residential', `${['1st', '2nd', '3rd', '4th', '5th', '6th'][i]} Street`)),
  ...six.map(i => way(200 + i, six.map(r => r * 10 + i), 'residential', `${'ABCDEF'[i]} Avenue`)),
  way(300, [0, 55], 'motorway', 'Big Motorway'), way(301, [900, 901], 'footway', 'Island Path'),
  ...six.flatMap(r => six.map(c => node(r * 10 + c, c * 100, r * 100))), node(900, 250, 250), node(901, 260, 250),
  node(800, 350, 312, { name: "Joe's Cafe", amenity: 'cafe', 'addr:housenumber': '12', 'addr:street': '4th Street' }),
] };
const map = StreetMap.fromOverpass(town), cafe = map.search('joes cafe', at(0, 0))[0];

function begin(e, n, imperial = false) {
  const nav = new Navigator(map); nav.imperial = imperial;
  return [nav, nav.start({ ...at(e, n), accuracy: 5, time: 0 }, cafe)];
}
const path = nav => nav.route.points.map(xy);
function rng(seed) { return () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

/** 1.4 m/s, one fix a second. GPS error drifts slowly, as it does in life. */
function walk(nav, pts, noise = 0, seed = 1) {
  const r = rng(seed), g = () => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r()), said = [];
  let t = 0, ex = 0, ny = 0;
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let d = 0; d < len; d += 1.4, t++) {
      ex = ex * 0.95 + g() * noise * 0.31; ny = ny * 0.95 + g() * noise * 0.31;
      const s = nav.update({ ...at(a[0] + (b[0] - a[0]) * d / len + ex, a[1] + (b[1] - a[1]) * d / len + ny), accuracy: 8, time: t });
      if (s) said.push(s);
    }
  }
  // People stop when they get there, and the GPS catches up.
  for (let i = 0; i < 40; i++, t++) {
    ex = ex * 0.95 + g() * noise * 0.31; ny = ny * 0.95 + g() * noise * 0.31;
    const s = nav.update({ ...at(pts.at(-1)[0] + ex, pts.at(-1)[1] + ny), accuracy: 8, time: t });
    if (s) said.push(s);
  }
  return said;
}

test('a clean walk says each turn and arrives', () => {
  const [nav, open] = begin(50, 0), r = nav.route, said = walk(nav, path(nav));
  console.log([open, ...said].join('\n'));
  assert.ok(Math.abs(r.length - 600) < 10);
  assert.equal(said.filter(s => s.startsWith('Turn ')).length, r.turns.length);
  assert.match(said.at(-1), /^You have arrived\. Joe's Cafe is on your (left|right)\.$/);
  assert.equal(nav.route, null);
});
test('2000 noisy walks say every turn once, never misdirect, and arrive', () => {
  for (let seed = 1; seed <= 2000; seed++) {
    const [nav] = begin(50, 0), turns = nav.route.turns.length, said = walk(nav, path(nav), 5, seed), why = `${seed}: ${said}`;
    assert.match(said.at(-1), /^You have arrived/, why);
    assert.ok(!said.some(s => /New route|wrong way/.test(s)), why);
    assert.equal(said.filter(s => s.startsWith('Turn ')).length, turns, why);
  }
});
test('leaving the route gives a new one that arrives', () => {
  const [nav] = begin(50, 0);
  const said = walk(nav, [[50, 0], [0, 0]]); // away from the first turn
  assert.ok(said.some(s => /New route/.test(s)), String(said));
  assert.match(walk(nav, path(nav)).at(-1), /^You have arrived/);
});
test('walking back is noticed once', () => {
  const [nav] = begin(50, 0), p = path(nav), said = walk(nav, [p[0], p[1], p[2], p[1]]);
  assert.equal(said.filter(s => /wrong way/.test(s)).length, 1, String(said));
});
test('weak GPS is mentioned once and ignored', () => {
  const [nav] = begin(50, 0), said = [];
  for (let t = 0; t <= 60; t++) { const s = nav.update({ ...at(5000, 5000), accuracy: 200, time: t }); if (s) said.push(s); }
  assert.equal(said.length, 1); assert.ok(nav.route);
});
test('says where you are', () => {
  assert.equal(map.describe(at(130, 203)), 'You are on 3rd Street, near B Avenue.');
  assert.equal(map.describe(at(205, 200)), 'You are on 3rd Street, at C Avenue.');
  assert.match(map.describe(at(9000, 0)), /not near any street/);
});
test('search by name, kind and address', () => {
  for (const q of ["Joe's Cafe", 'cafe', '12 4th street', 'joe']) assert.equal(map.search(q, at(0, 0))[0]?.name, cafe.name, q);
  for (const q of ['1 4th street', 'pharmacy', '']) assert.equal(map.search(q, at(0, 0)).length, 0, q);
});
test('motorways and cut-off paths are left out', () => {
  assert.equal(map.nodes.length, 36);
  assert.notEqual(map.snap(at(255, 250)).name, 'Island Path');
});
test('off the map is refused', () => assert.equal(new Navigator(map).start({ ...at(9000, 0), accuracy: 5, time: 0 }, cafe), null));
test('a stored map still routes', () => assert.equal(new StreetMap(structuredClone(map.data)).route(at(50, 0), cafe).length, map.route(at(50, 0), cafe).length));
test('feet and miles', () => assert.match(begin(50, 0, true)[1], /mile.*feet/));
test('steps: walking counts, sitting and one bump do not', () => {
  const run = (seconds, f) => { const s = new StepCounter(); for (let t = 0; t < seconds; t += 1 / 60) s.add(0, 0, f(t), t); return s.count; };
  const n = run(60, t => 9.8 + 3 * Math.sin(2 * Math.PI * 1.8 * t));
  assert.ok(Math.abs(n - 108) <= 3, `counted ${n} of 108`);
  assert.equal(run(60, t => 9.8 + 0.2 * Math.sin(9 * t)), 0);
  assert.equal(run(60, t => t > 5 && t < 5.2 ? 18 : 9.8), 0);
});

test('sidewalks take the name of their street, and a crossing is not a turn', () => {
  // King Street runs east with Bay Street across it at 100 m. Its sidewalk is 10 m south, with small kinks at the crossing.
  const foot = (id, nodes, footway) => ({ type: 'way', id, nodes, tags: { highway: 'footway', footway } });
  const m = StreetMap.fromOverpass({ elements: [
    { ...way(1, [1, 2, 3], 'secondary', 'King Street'), tags: { highway: 'secondary', name: 'King Street', sidewalk: 'separate' } },
    { ...way(2, [4, 2, 5], 'secondary', 'Bay Street'), tags: { highway: 'secondary', name: 'Bay Street', sidewalk: 'separate' } },
    node(1, 0, 0), node(2, 100, 0), node(3, 300, 0), node(4, 100, -200), node(5, 100, 100),
    foot(10, [20, 21, 22], 'sidewalk'), foot(11, [22, 23], 'crossing'), foot(12, [23, 24, 25], 'sidewalk'), foot(13, [22, 26], 'sidewalk'), foot(14, [23, 27], 'sidewalk'), foot(15, [21, 28], 'sidewalk'), foot(16, [24, 29], 'sidewalk'),
    node(20, 0, -10), node(21, 86, -10), node(22, 90, -16), node(23, 110, -16), node(24, 114, -10), node(25, 300, -10), node(26, 90, -200), node(27, 110, -200), node(28, 86, 0.5), node(29, 114, 0.5),
  ] });
  const start = (e, n, to) => { const nav = new Navigator(m); return [nav, nav.start({ ...at(e, n), accuracy: 5, time: 0 }, { name: 'Shop', ...to })]; };
  const [nav, open] = start(5, -10, at(290, -10));
  assert.match(open, /on King Street for 300 meters/);
  assert.deepEqual(nav.route.turns, []);
  const [south] = start(5, -10, at(110, -150));
  assert.equal(south.route.turns.length, 1, JSON.stringify(south.route.turns));
  assert.equal(south.route.turns[0].say + ' ' + south.route.turns[0].onto, 'turn right Bay Street');
});
