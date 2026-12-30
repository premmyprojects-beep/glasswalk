import { StreetMap, Navigator, StepCounter, overpassQuery, boxAround, dist, speakDistance } from './engine.js';

const $ = id => document.getElementById(id);
/** Builds an element. Text is always set as text, so names from maps and news can't inject markup. */
function el(tag, props = {}, ...kids) { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(k => k != null)); return e; }
const today = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

// ---- Saved on this phone ----
const state = Object.assign({ spots: [], groceries: [], reminders: [], guide: true, stepsay: false, imperial: false, voice: '', steps: {}, sights: [], heard: {} },
  (() => { try { return JSON.parse(localStorage.getItem('glasswalk')) || {}; } catch { return {}; } })());
function save() { try { localStorage.setItem('glasswalk', JSON.stringify(state)); } catch { note('This phone is not letting the app save. Private browsing may be on.', true); } }

const db = new Promise((ok, no) => { const r = indexedDB.open('glasswalk', 1); r.onupgradeneeded = () => r.result.createObjectStore('maps'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const store = async (mode, f) => { const t = (await db).transaction('maps', mode), r = f(t.objectStore('maps')); return new Promise((ok, no) => { t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error); }); };

// ---- Speaking ----
const queue = [];
let speaking = false, voices = [];
function say(text, urgent = false) {
  if (!text) return;
  // A turn matters more than a landmark or a headline, so it cuts in.
  if (urgent) { queue.length = 0; speechSynthesis.cancel(); speaking = false; }
  queue.push(text); next();
}
function next() {
  if (speaking || !queue.length) return;
  const u = new SpeechSynthesisUtterance(queue.shift());
  u.voice = voices.find(v => v.voiceURI === state.voice) || null;
  u.lang = u.voice?.lang || 'en-US';
  speaking = u; // also keeps it from being collected mid-sentence, which would lose the end event
  u.onend = u.onerror = () => { if (speaking === u) { speaking = false; next(); } };
  speechSynthesis.speak(u);
}
function hush() { queue.length = 0; speaking = false; speechSynthesis.cancel(); }
function loadVoices() {
  voices = speechSynthesis.getVoices().filter(v => v.lang.startsWith('en'));
  $('voice').replaceChildren(el('option', { value: '', textContent: 'Phone default' }), ...voices.map(v => el('option', { value: v.voiceURI, textContent: `${v.name} (${v.lang.slice(3)})` })));
  $('voice').value = state.voice;
}
speechSynthesis.addEventListener?.('voiceschanged', loadVoices); loadVoices();

// ---- Position ----
let fix = null, nav = null, dest = null, watch = null, lock = null, prevFix = null, walked = 0, waiting = [];
const counter = new StepCounter();
const day = () => state.steps[today()] || 0;

/** The current fix, waiting for a good one if there is none. */
function here() {
  if (fix && Date.now() / 1000 - fix.time < 20 && fix.accuracy <= 50) return Promise.resolve(fix);
  if (watch === null) return Promise.reject(new Error('Tap Start first, so I can use your location.'));
  // Standing still, the phone may stop sending positions, so ask for one.
  navigator.geolocation.getCurrentPosition(onPosition, () => {}, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  return new Promise((ok, no) => {
    const w = { ok }, old = fix, drop = () => { waiting = waiting.filter(x => x !== w); };
    waiting.push(w);
    // No news for a few seconds usually means no movement, so a recent position still holds.
    setTimeout(() => { if (old && old.accuracy <= 50 && Date.now() / 1000 - old.time < 180) { drop(); ok(old); } }, 4000);
    setTimeout(() => { drop(); no(new Error("I can't get a good GPS position yet. Try again outdoors.")); }, 20000);
  });
}

function onPosition({ coords: c, timestamp }) {
  fix = { lat: c.latitude, lon: c.longitude, accuracy: c.accuracy, time: timestamp / 1000 };
  $('gps').textContent = c.accuracy <= 50 ? `GPS good to ${speakDistance(c.accuracy, state.imperial)}` : 'GPS weak';
  if (c.accuracy <= 50) {
    waiting.splice(0).forEach(w => w.ok(fix));
    // Count a move only once it is clearly more than GPS wobble.
    if (!prevFix) prevFix = fix;
    else { const d = dist(prevFix, fix); if (d > Math.max(12, c.accuracy)) { if (d / (fix.time - prevFix.time || 1) < 4) walked += d; prevFix = fix; } }
  }
  if (nav) {
    const was = nav.route, text = nav.update(fix);
    if (text) say(text, true);
    if (was && !nav.route) endWalk();
  }
  nearby(); draw();
}

async function keepAwake() { try { lock = await navigator.wakeLock?.request('screen'); } catch { lock = null; } }

$('start').onclick = async () => {
  // These must begin inside the tap, or iPhone refuses them.
  say('Glasswalk is ready.');
  const motion = window.DeviceMotionEvent?.requestPermission?.().catch(() => 'denied');
  $('gps').textContent = 'Finding you';
  watch = navigator.geolocation.watchPosition(onPosition, e => {
    if (e.code !== 1) { $('gps').textContent = 'GPS weak'; return; }
    navigator.geolocation.clearWatch(watch); watch = null;
    $('gps').textContent = 'Location is off'; $('start').hidden = false;
    note('Allow location for this page: Settings, Privacy & Security, Location Services, Safari Websites.', true);
  }, { enableHighAccuracy: true, maximumAge: 0 });
  $('start').hidden = true;
  keepAwake();
  if ((await motion) === 'denied') note('Steps are off because motion access was refused. Close and reopen Glasswalk to be asked again.', true);
  else addEventListener('devicemotion', onMotion);
  draw();
};
function onMotion(e) {
  const a = e.accelerationIncludingGravity;
  if (!a || a.x === null) return;
  const before = counter.count;
  counter.add(a.x, a.y, a.z, e.timeStamp / 1000);
  const added = counter.count - before;
  if (!added) return;
  const old = day(), now = old + added;
  state.steps = { [today()]: now };
  if (now % 20 < added) save();
  $('steps').textContent = now.toLocaleString();
  if (state.stepsay && Math.floor(now / 1000) > Math.floor(old / 1000)) say(`${Math.floor(now / 1000) * 1000} steps today.`);
}
addEventListener('pagehide', save);
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); save(); return; }
  if (watch === null) return;
  keepAwake();
  if (nav?.route && Date.now() - hiddenAt > 15000) say('Guidance was paused while the app was closed. Picking up again.', true);
});

// ---- Maps ----
const MIRRORS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const maps = {}; // area: saved by the user; trip: fetched for one walk
async function loadMap(key) { if (!(key in maps)) { const m = await store('readonly', s => s.get(key)).catch(() => null); maps[key] = m ? Object.assign(new StreetMap(m.data), { at: m.at }) : null; } return maps[key]; }
async function fetchMap(key, points, padM) {
  const body = 'data=' + encodeURIComponent(overpassQuery(boxAround(points, padM)));
  let json;
  for (const url of MIRRORS) {
    try {
      const r = await fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(70000) });
      if (r.ok) { const j = await r.json(); if (!j.remark) { json = j; break; } }
    } catch { /* try the next one */ }
  }
  if (!json) throw new Error('The map service did not answer. Check your signal and try again.');
  const m = StreetMap.fromOverpass(json);
  if (!m.nodes.length) throw new Error('There are no walkable streets on the map here.');
  maps[key] = Object.assign(m, { at: Date.now() });
  await store('readwrite', s => s.put({ data: m.data, at: m.at }, key)).catch(() => {});
  return m;
}
const covers = (m, p) => m?.snap(p);
async function localMap(p) { for (const k of ['trip', 'area']) { const m = await loadMap(k); if (covers(m, p)) return m; } return null; }

$('getmap').onclick = () => busy($('getmap'), 'Saving the map', async () => {
  const p = await here();
  await fetchMap('area', [p], 1500);
  await sights(p, true);
  drawMap();
});
async function drawMap() {
  const m = await loadMap('area');
  $('mapinfo').textContent = m ? `Saved ${new Date(m.at).toLocaleDateString()}, with ${m.places.length.toLocaleString()} places. Works with no signal.`
    : 'Save about 1.5 km around you, to get directions there with no signal.';
}

// ---- Finding and walking ----
function note(text, bad = false) { $('note').textContent = text; $('note').className = bad ? 'bad' : 'soft'; }
async function busy(button, label, work) {
  const was = button.textContent; button.disabled = true; button.textContent = label; note('');
  try { await work(); } catch (e) { note(e.message, true); say(e.message); } finally { button.disabled = false; button.textContent = was; }
}
$('find').onsubmit = e => { e.preventDefault(); $('q').blur(); busy(e.submitter || $('find').lastElementChild, 'Finding', async () => {
  const q = $('q').value.trim(); if (!q) return;
  const p = await here(), found = [];
  for (const k of ['area', 'trip']) for (const x of (await loadMap(k))?.search(q, p) || []) if (!found.some(y => y.name === x.name && dist(x, y) < 40)) found.push(x);
  if (found.length < 3 && navigator.onLine) {
    const b = boxAround([p], 8000);
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&bounded=1&viewbox=${[b.w, b.n, b.e, b.s].map(x => x.toFixed(4))}&q=${encodeURIComponent(q)}`;
    const list = await fetch(url, { signal: AbortSignal.timeout(15000) }).then(r => (r.ok ? r.json() : [])).catch(() => []);
    for (const r of list) {
      const parts = r.display_name.split(', '), x = { lat: +r.lat, lon: +r.lon, kind: (r.type || '').replace(/_/g, ' ') };
      x.name = r.name || parts.slice(0, 2).join(' '); x.address = parts.slice(r.name ? 1 : 2, 4).join(', '); x.away = dist(p, x);
      if (!found.some(y => dist(x, y) < 40)) found.push(x);
    }
  }
  found.sort((a, b) => a.away - b.away);
  $('results').replaceChildren(...found.slice(0, 8).map(x => row(x.name, [x.address || x.kind, speakDistance(x.away, state.imperial)].filter(Boolean).join(', '), el('button', { className: 'go', textContent: 'Walk', onclick: ev => go(x, ev.target) }))));
  if (!found.length) note(`Nothing called “${q}” within walking distance.`, true);
}); };
function row(name, small, ...buttons) { return el('li', {}, el('span', { className: 'name' }, name, small ? el('small', { textContent: small }) : null), ...buttons); }

const go = (place, button) => busy(button, 'Planning', async () => {
  const p = await here(), far = dist(p, place);
  if (far > 8000) throw new Error(`${place.name} is ${speakDistance(far, state.imperial)} away. That is too far to walk.`);
  let text = null;
  for (const k of ['area', 'trip']) {
    const m = await loadMap(k);
    if (!m) continue;
    nav = Object.assign(new Navigator(m), { imperial: state.imperial });
    // A detour this long usually means the saved map stops short, so look at a fuller one.
    if ((text = nav.start(p, place)) && (nav.route.length < far * 2 + 300 || !navigator.onLine)) break;
    text = null;
  }
  if (!text) {
    button.textContent = 'Loading map';
    nav = Object.assign(new Navigator(await fetchMap('trip', [p, place], 400)), { imperial: state.imperial });
    text = nav.start(p, place);
  }
  if (!text) { nav = null; throw new Error(`I can't find a walking route to ${place.name}.`); }
  dest = place;
  say(text, true); $('results').replaceChildren(); $('q').value = ''; sights(p); draw();
  document.querySelector('main').scrollTop = 0;
});
function endWalk() { nav = null; dest = null; draw(); }
$('stop').onclick = () => { endWalk(); say('Walk ended.', true); };
$('repeat').onclick = () => say(nav?.repeat(), true);
$('whereami').onclick = () => busy($('whereami'), 'Looking', async () => {
  const p = await here();
  const m = (await localMap(p)) || (await fetchMap('trip', [p], 500));
  const text = m.describe(p); note(text); say(text, true);
});

// ---- Take me back ----
$('save').onsubmit = e => { e.preventDefault(); busy(e.submitter || $('save').lastElementChild, 'Saving', async () => {
  const p = await here(), name = $('spot').value.trim() || `Spot saved at ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  state.spots.unshift({ id: Date.now(), name, lat: p.lat, lon: p.lon }); $('spot').value = ''; $('spot').blur(); save(); lists();
  say(`Saved ${name}.`);
  // Fetch the streets now, so the way back works even if the signal is gone later.
  if (!(await localMap(p)) && navigator.onLine) await fetchMap('area', [p], 1000).then(drawMap);
}); };

// ---- Reminders ----
const GROCERY = /^(supermarket|convenience|grocery|greengrocer|marketplace|food)$/;
$('gform').onsubmit = e => { e.preventDefault(); const v = $('gitem').value.trim(); if (!v) return; state.groceries.push({ id: Date.now(), text: v }); $('gitem').value = ''; delete state.heard.groceries; save(); lists(); };
$('rform').onsubmit = e => {
  e.preventDefault(); const text = $('rtext').value.trim(), [type, v] = $('rwhere').value.split(':'); if (!text || !type) return;
  state.reminders.push(type === 'spot' ? { id: Date.now(), text, spot: +v } : { id: Date.now(), text, kind: v }); $('rtext').value = ''; save(); lists();
};
const KIND = { grocery: ['a grocery shop', GROCERY], pharmacy: ['a pharmacy', /^(pharmacy|chemist)$/], bank: ['a bank or ATM', /^(bank|atm)$/], post: ['a post office', /^post office$/], fuel: ['a gas station', /^fuel$/], cafe: ['a café', /^cafe$/] };
const place = r => r.kind ? KIND[r.kind][0] : state.spots.find(s => s.id === r.spot)?.name ?? 'a deleted spot';
function lists() {
  const remove = (key, id) => el('button', { className: 'plain', textContent: 'Remove', onclick: () => { state[key] = state[key].filter(x => x.id !== id); save(); lists(); } });
  const done = (key, x) => el('li', {}, el('input', { type: 'checkbox', id: `${key}-${x.id}`, onchange: () => { state[key] = state[key].filter(y => y.id !== x.id); save(); setTimeout(lists, 350); } }), el('label', { htmlFor: `${key}-${x.id}` }, x.text, key === 'reminders' ? el('small', { textContent: `Near ${place(x)}` }) : null));
  $('spots').replaceChildren(...state.spots.map(s => row(s.name, '', remove('spots', s.id), el('button', { className: 'go', textContent: 'Take me', onclick: e => go(s, e.target) }))));
  $('glist').replaceChildren(...state.groceries.map(x => done('groceries', x)));
  $('rlist').replaceChildren(...state.reminders.map(x => done('reminders', x)));
  $('rwhere').replaceChildren(...Object.entries(KIND).map(([k, [n]]) => el('option', { value: `kind:${k}`, textContent: `Near ${n}` })), ...state.spots.map(s => el('option', { value: `spot:${s.id}`, textContent: `Near ${s.name}` })));
}

/** Speaks reminders and landmarks close to the walker. Each is said once, and a reminder again after three hours. */
let checked = 0;
function nearby() {
  if (!fix || fix.accuracy > 50 || Date.now() - checked < 4000) return;
  checked = Date.now();
  // Leave room for a turn that is about to be spoken.
  const st = nav?.status;
  if (st && st.toTurn < 70) return;
  const due = (key, hours) => { if (Date.now() - (state.heard[key] || 0) < hours * 36e5) return false; state.heard[key] = Date.now(); save(); return true; };
  const places = Object.values(maps).flatMap(m => m?.places || []);
  const near = re => places.find(p => re.test(p.kind) && dist(fix, p) < 90);
  if (state.groceries.length) { const shop = near(GROCERY); if (shop && due('groceries', 3)) say(`You are near ${shop.name}. Your grocery list: ${state.groceries.map(g => g.text).join(', ')}.`); }
  for (const r of state.reminders) {
    const spot = r.kind ? near(KIND[r.kind][1]) : state.spots.find(s => s.id === r.spot && dist(fix, s) < 90);
    if (spot && due(`r${r.id}`, 3)) say(`Reminder, near ${spot.name}: ${r.text}.`);
  }
  if (state.guide && !speaking) {
    const s = state.sights.filter(x => dist(fix, x) < 80 && x.text).find(x => due(`s${x.id}`, 24 * 30));
    if (s) say(`Nearby: ${s.name}. ${s.text}`);
  }
  if (state.guide && navigator.onLine && dist(fix, state.sightsAt || { lat: 0, lon: 0 }) > 700) sights(fix);
}
let sightsBusy = 0;
async function sights(p, force) {
  if (!state.guide || (!force && Date.now() - sightsBusy < 60000)) return;
  sightsBusy = Date.now();
  const q = new URLSearchParams({ action: 'query', format: 'json', origin: '*', generator: 'geosearch', ggscoord: `${p.lat.toFixed(4)}|${p.lon.toFixed(4)}`, ggsradius: 1500, ggslimit: 20, prop: 'coordinates|extracts', colimit: 'max', exintro: 1, explaintext: 1, exsentences: 2, exlimit: 'max' });
  const j = await fetch(`https://en.wikipedia.org/w/api.php?${q}`, { signal: AbortSignal.timeout(15000) }).then(r => r.json()).catch(() => null);
  if (!j) return;
  state.sights = Object.values(j.query?.pages || {}).filter(x => x.coordinates).map(x => ({ id: x.pageid, name: x.title, lat: x.coordinates[0].lat, lon: x.coordinates[0].lon, text: (x.extract || '').replace(/\s*\([^)]*\)/g, '').trim() }));
  state.sightsAt = { lat: p.lat, lon: p.lon };
  const old = Object.entries(state.heard).filter(([, t]) => Date.now() - t < 30 * 864e5); state.heard = Object.fromEntries(old);
  save();
}

// ---- Briefing ----
const SKY = c => c === 0 ? 'clear skies' : c <= 2 ? 'some cloud' : c === 3 ? 'cloudy' : c <= 48 ? 'fog' : c <= 57 ? 'drizzle' : c <= 67 ? 'rain' : c <= 77 ? 'snow' : c <= 82 ? 'rain showers' : c <= 86 ? 'snow showers' : 'thunderstorms';
let brief = null;
async function getBrief() {
  const json = url => fetch(url, { signal: AbortSignal.timeout(12000) }).then(r => (r.ok ? r.json() : null)).catch(() => null);
  const p = await here().catch(() => state.sightsAt || null), u = state.imperial ? '&temperature_unit=fahrenheit' : '';
  const [w, news] = await Promise.all([
    p && json(`https://api.open-meteo.com/v1/forecast?latitude=${p.lat.toFixed(2)}&longitude=${p.lon.toFixed(2)}&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&timezone=auto&forecast_days=1${u}`),
    json('news.json'),
  ]);
  return { w: w?.current && w?.daily ? w : null, news };
}
const stale = iso => !iso || Date.now() - Date.parse(iso) > 30 * 36e5;
const STORIES = 4;
/** Alternates what is trending, most searched first, with the top headlines. */
function stories(c) {
  const out = [];
  const size = s => parseInt((s.searches || '0').replace(/\D/g, ''), 10) * (/K/i.test(s.searches) ? 1000 : /M/i.test(s.searches) ? 1e6 : 1);
  const hot = [...c.trending.list].sort((a, b) => size(b) - size(a));
  for (let i = 0; i < 6; i++) for (const s of [hot[i], c.top.list[i]]) if (s && out.length < STORIES * 2 && !out.some(o => o.title === s.title)) out.push(s);
  return out;
}
function briefLines(b) {
  const hi = new Date().getHours(), out = [`Good ${hi < 12 ? 'morning' : hi < 18 ? 'afternoon' : 'evening'}. It is ${new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}.`];
  if (b.w) { const d = b.w.daily, r = Math.round; out.push(`It is ${r(b.w.current.temperature_2m)} degrees with ${SKY(b.w.current.weather_code)}. Today, a high of ${r(d.temperature_2m_max[0])} and a low of ${r(d.temperature_2m_min[0])}, with a ${d.precipitation_probability_max[0] ?? 0} percent chance of rain or snow.`); }
  else out.push("I couldn't get the weather.");
  if (state.groceries.length) out.push(`On your grocery list: ${state.groceries.map(g => g.text).join(', ')}.`);
  if (state.reminders.length) out.push(`You have ${state.reminders.length} place reminder${state.reminders.length > 1 ? 's' : ''}.`);
  if (!b.news) out.push("I couldn't get the news.");
  else for (const c of Object.values(b.news.countries)) { const s = stories(c).slice(0, STORIES); out.push(s.length ? `${c.name}. ${s.map(x => x.title.replace(/[.?!]*$/, m => m || '.')).join(' ')}` : `No news from ${c.name} right now.`); }
  return out;
}
async function showBrief() {
  if (!brief) { $('briefing').replaceChildren(el('p', { className: 'soft', textContent: 'Getting the weather and news' })); brief = await getBrief(); setTimeout(() => { brief = null; }, 6e5); }
  const b = brief, r = Math.round, out = [];
  if (b.w) out.push(el('h2', { textContent: `${r(b.w.current.temperature_2m)}° with ${SKY(b.w.current.weather_code)}` }), el('p', { className: 'soft', textContent: `High ${r(b.w.daily.temperature_2m_max[0])}°, low ${r(b.w.daily.temperature_2m_min[0])}°, ${b.w.daily.precipitation_probability_max[0] ?? 0}% chance of rain or snow` }));
  else out.push(el('p', { className: 'bad', textContent: watch === null ? 'Tap Start to get the weather where you are.' : "The weather didn't load." }));
  if (!b.news) out.push(el('p', { className: 'bad', textContent: "The news didn't load." }));
  for (const c of Object.values(b.news?.countries || {})) {
    const at = c.trending.at || c.top.at;
    out.push(el('h2', { textContent: c.name }), at && stale(at) ? el('p', { className: 'bad', textContent: `These stories are from ${new Date(at).toLocaleDateString()}.` }) : '',
      el('ul', {}, ...stories(c).map(s => el('li', {}, el('span', { className: 'name' }, s.url ? el('a', { href: s.url, target: '_blank', rel: 'noopener', textContent: s.title }) : s.title, el('small', { textContent: [s.source, s.searches ? `trending, ${s.searches} searches` : ''].filter(Boolean).join(', ') }))))));
  }
  $('briefing').replaceChildren(...out);
  return b;
}
$('read').onclick = async () => {
  if ($('read').dataset.on) { hush(); return stopRead(); }
  say(' '); // speech has to begin inside the tap
  $('read').dataset.on = 1; $('read').textContent = 'Stop reading';
  briefLines(await showBrief()).forEach(l => $('read').dataset.on && say(l));
  const t = setInterval(() => { if (!speaking && !queue.length) { clearInterval(t); stopRead(); } }, 500);
};
function stopRead() { delete $('read').dataset.on; $('read').textContent = 'Read my briefing'; }

// ---- Screen ----
const ARROWS = {
  up: 'M50 88V16M24 42 50 16 76 42', turn: 'M30 88V48Q30 34 44 34H80M58 12 80 34 58 56', bear: 'M38 88V60L72 24M42 22H74V54',
  sharp: 'M28 88V26Q28 14 40 18L74 56M42 58H76V26', pin: 'M50 90C22 58 20 46 20 38A30 30 0 0 1 80 38C80 46 78 58 50 90ZM50 38h.1',
};
function draw() {
  const s = nav?.status, a = s ? Math.abs(s.angle) : 0;
  $('ap').setAttribute('d', ARROWS[!s ? 'pin' : a >= 125 ? 'sharp' : a >= 50 ? 'turn' : a >= 28 ? 'bear' : 'up']);
  $('arrow').style.transform = s && s.angle < 0 ? 'scaleX(-1)' : '';
  $('now').textContent = s ? s.text[0].toUpperCase() + s.text.slice(1) : 'Where to?';
  $('dist').textContent = s ? `In ${speakDistance(Math.max(0, s.toTurn), state.imperial)}` : watch === null ? 'Connect your glasses, then tap Start.' : 'Find a place, or go back to a saved spot.';
  $('where').textContent = s ? dest?.name ?? '' : '';
  $('eta').textContent = s ? `${speakDistance(s.left, state.imperial)} left, about ${Math.max(1, Math.round(s.left / 80))} min` : '';
  $('walked').textContent = state.imperial ? `${(walked / 1609.344).toFixed(1)} mi` : walked < 1000 ? `${Math.round(walked)} m` : `${(walked / 1000).toFixed(1)} km`;
  $('steps').textContent = day().toLocaleString();
  $('guiding').hidden = !s;
}
document.querySelector('nav').onclick = e => {
  const tab = e.target.dataset.tab; if (!tab) return;
  for (const b of document.querySelectorAll('nav button')) b === e.target ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
  for (const s of document.querySelectorAll('main section')) s.hidden = s.id !== tab;
  document.querySelector('main').scrollTop = 0;
  if (tab === 'brief') showBrief();
};
$('pocketOn').onclick = () => { $('pocket').hidden = false; keepAwake(); };
let hold;
$('pocketOff').onpointerdown = () => { hold = setTimeout(() => { $('pocket').hidden = true; }, 800); };
for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) $('pocketOff').addEventListener(ev, () => clearTimeout(hold));
for (const k of ['guide', 'stepsay', 'imperial']) { $(k).checked = state[k]; $(k).onchange = () => { state[k] = $(k).checked; if (nav) nav.imperial = state.imperial; brief = null; save(); draw(); }; }
$('voice').onchange = () => { state.voice = $('voice').value; save(); say('This is how I will sound.', true); };
$('test').onclick = () => say('In 50 meters, turn left. If you hear this in your glasses, you are ready.', true);
if (state.steps[today()] === undefined) state.steps = {};
lists(); draw(); drawMap(); loadMap('trip').catch(() => {});
navigator.serviceWorker?.register('sw.js');
