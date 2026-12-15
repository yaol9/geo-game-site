import { drawMap, drawWorld, prepareMap, rng } from './map.js';

const POOL = { easy: 100, medium: 250, hard: 500 };
const MAX_GUESSES = 5;
const LS = {
  state: 'ti.state.v1',
  diff: 'ti.diff',
  help: 'ti.help.v1',
  seen: (d) => `ti.seen.${d}`,
  stats: (d) => `ti.stats.${d}`,
};

const $ = (s) => document.querySelector(s);
const el = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

// ---------------------------------------------------------------- text matching
const SPECIAL = { 'ł': 'l', 'ø': 'o', 'æ': 'ae', 'œ': 'oe', 'ß': 'ss', 'đ': 'd', 'ı': 'i', 'þ': 'th', 'ð': 'd' };
function foldChar(ch) {
  const lo = ch.toLowerCase();
  if (SPECIAL[lo]) return SPECIAL[lo];
  return lo.normalize('NFD').replace(/[̀-ͯ]/g, '');
}
function fold(s) {
  let out = '';
  for (const ch of s) out += foldChar(ch);
  return out.replace(/[^a-z0-9]+/g, ' ').trim();
}
function variants(k) {
  const v = [k];
  if (k.startsWith('saint ')) v.push('st ' + k.slice(6));
  if (k.startsWith('st ')) v.push('saint ' + k.slice(3));
  if (k.startsWith('the ')) v.push(k.slice(4));
  if (k.includes(' ')) v.push(k.replace(/ /g, ''));
  return v;
}
const flag = (cc) => (/^[A-Z]{2}$/.test(cc) ? String.fromCodePoint(...[...cc].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : '');

// ---------------------------------------------------------------- geo helpers
const toRad = (d) => (d * Math.PI) / 180;
function distanceKm(a, b) {
  const dLat = toRad(b.lat - a.lat), dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
// Direction as it looks on a flat world map (not the great-circle heading, which
// can point over the pole and confuse players). Takes the shorter way around in longitude.
function bearing(a, b) {
  let dLon = b.lon - a.lon;
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  const dx = dLon * Math.cos(toRad((a.lat + b.lat) / 2));
  const dy = b.lat - a.lat;
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}
function destination(p, km, brgDeg) {
  const d = km / 6371, b = toRad(brgDeg), la = toRad(p.lat), lo = toRad(p.lon);
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return { lat: (la2 * 180) / Math.PI, lon: ((((lo2 * 180) / Math.PI) + 540) % 360) - 180 };
}
function fmtPop(p) {
  if (p >= 1e6) return `about ${(p / 1e6).toFixed(p >= 1e7 ? 0 : 1)} million`;
  const mag = 10 ** Math.max(0, Math.floor(Math.log10(p)) - 1);
  return `about ${(Math.round(p / mag) * mag).toLocaleString('en-US')}`;
}
const fmtKm = (d) => (d < 10 ? `${d.toFixed(1)} km` : `${Math.round(d).toLocaleString('en-US')} km`);

// ---------------------------------------------------------------- data
let CITIES = [], ALL = [], BY_ID = new Map(), WORLD = null;
const mapCache = new Map();

async function loadData() {
  const [cities, extra] = await Promise.all([
    fetch('data/cities.json').then((r) => r.json()),
    fetch('data/extra.json').then((r) => r.json()),
  ]);
  CITIES = cities;
  ALL = [...cities, ...extra];
  for (const c of ALL) {
    const keys = new Set();
    for (const k of variants(fold(c.n))) keys.add(k);
    for (const a of c.a || []) for (const k of variants(fold(a))) keys.add(k);
    c.keys = [...keys];
    c.fn = fold(c.n);
    BY_ID.set(c.id, c);
  }
}
async function getMap(id) {
  if (!mapCache.has(id)) mapCache.set(id, fetch(`data/maps/${id}.json`).then((r) => { if (!r.ok) throw new Error('map'); return r.json(); }).then(prepareMap));
  return mapCache.get(id);
}
async function getWorld() {
  if (!WORLD) WORLD = fetch('data/world.json').then((r) => r.json());
  return WORLD;
}

function search(q) {
  const fq = fold(q);
  if (!fq) return [];
  const res = [];
  for (const c of ALL) {
    let best = 9, via = null;
    for (const k of c.keys) {
      let s = 9;
      if (k === fq) s = 0;
      else if (k.startsWith(fq)) s = 1;
      else if (k.includes(' ' + fq)) s = 3;
      else if (fq.length >= 3 && k.includes(fq)) s = 4;
      if (s < 9 && k !== c.fn && !c.fn.startsWith(fq)) s += 1; // alias match ranks a little lower
      if (s < best) { best = s; via = k; }
    }
    if (best < 9) res.push({ c, s: best, via });
  }
  res.sort((a, b) => a.s - b.s || b.c.p - a.c.p);
  return res.slice(0, 8);
}

// ---------------------------------------------------------------- state
let S = null; // { diff, target, guesses: [id], done, won, view, recorded }
const target = () => BY_ID.get(S.target);
const wrongCount = () => S.guesses.length - (S.won ? 1 : 0);
const hintsOpen = () => (S.done ? 4 : Math.min(4, wrongCount()));

function persist() { save(LS.state, S); }

function newRound(diff) {
  const pool = CITIES.filter((c) => c.r <= POOL[diff]);
  let seen = load(LS.seen(diff), []);
  let candidates = pool.filter((c) => !seen.includes(c.id));
  if (!candidates.length) { seen = []; candidates = pool; }
  const pick = candidates[Math.floor(Math.random() * candidates.length)];
  seen.push(pick.id);
  save(LS.seen(diff), seen);
  save(LS.diff, diff);
  S = { diff, target: pick.id, guesses: [], done: false, won: false, view: 'near', recorded: false };
  persist();
  render(true);
}

function isCorrect(g) {
  const t = target();
  return g.id === t.id || (g.fn === t.fn && distanceKm(g, t) < 40);
}

function submitGuess(entry) {
  if (!S || S.done) return;
  if (S.guesses.includes(entry.id)) { say(`You already tried ${entry.n}.`); return; }
  S.guesses.push(entry.id);
  input.value = '';
  closeSuggestions();
  if (isCorrect(entry)) {
    S.done = true; S.won = true;
    say(`Yes, ${target().n}!`);
  } else if (S.guesses.length >= MAX_GUESSES) {
    S.done = true;
    say('Out of guesses. The answer is revealed.');
  } else {
    const n = hintsOpen();
    say(`Not ${entry.n}. A new clue is unlocked.`);
    if (n === 2) S.view = 'wide';
  }
  if (S.done) finish();
  persist();
  render(false);
  if (!S.done && matchMedia('(pointer: fine)').matches) input.focus();
  else input.blur();
}

function giveUp() {
  if (!S || S.done) return;
  if (S.guesses.length === 0 && !confirm('Reveal the answer? This counts as a loss.')) return;
  S.done = true;
  finish();
  persist();
  render(false);
}

function finish() {
  if (S.recorded) return;
  S.recorded = true;
  const st = load(LS.stats(S.diff), { played: 0, won: 0, streak: 0, best: 0, dist: [0, 0, 0, 0, 0] });
  st.played++;
  if (S.won) {
    st.won++;
    st.streak++;
    st.best = Math.max(st.best, st.streak);
    st.dist[S.guesses.length - 1]++;
  } else st.streak = 0;
  save(LS.stats(S.diff), st);
  setTimeout(showResult, 1100);
}

// ---------------------------------------------------------------- rendering
const canvas = $('#map');
const input = $('#guess-input');
const sugg = $('#suggestions');
let lastDrawKey = '';

function say(t) { $('#message').textContent = t; }

async function drawCurrent(animate) {
  const id = S.target;
  const key = `${id}|${S.view}|${S.done}|${canvas.clientWidth}`;
  const loading = $('#map-loading');
  let data;
  try {
    if (!mapCache.has(id)) loading.hidden = false;
    data = await getMap(id);
  } catch {
    loading.textContent = 'This map could not be loaded. Try the next one.';
    loading.hidden = false;
    return;
  }
  if (S.target !== id) return;
  loading.hidden = true;
  if (key === lastDrawKey) return;
  const paint = () => {
    drawMap(canvas, data, { seed: id, view: S.view, showNearBox: S.view === 'wide', label: S.done ? target().n : '' });
    lastDrawKey = key;
  };
  if (animate && lastDrawKey && lastDrawKey.split('|')[0] === String(id)) {
    canvas.classList.add('fading');
    setTimeout(() => { paint(); canvas.classList.remove('fading'); }, 220);
  } else paint();
  const km = data[S.view].km;
  $('#map-note').textContent = S.view === 'near'
    ? `The red pin marks the city centre. ${km} km across.`
    : `Wide view: ${km} km across. The dashed square is the close view.`;
}

function render(newMap) {
  // difficulty
  for (const b of document.querySelectorAll('.difficulty button')) b.setAttribute('aria-checked', String(b.dataset.diff === S.diff));
  // guesses
  const t = target();
  const ol = $('#guesses');
  ol.innerHTML = '';
  for (let i = 0; i < MAX_GUESSES; i++) {
    const li = el('li');
    const gid = S.guesses[i];
    if (gid == null) {
      li.innerHTML = `<span class="n">${i + 1}</span><span></span>`;
    } else {
      const g = BY_ID.get(gid);
      li.classList.add('filled');
      if (isCorrect(g)) {
        li.classList.add('correct');
        li.innerHTML = `<span class="n">${i + 1}</span><span class="gname">${flag(g.cc)} ${esc(g.n)} <small>${esc(g.c)}</small></span><span class="dist">Found it!</span><span class="arrow">🏰</span>`;
      } else {
        const d = distanceKm(g, t), b = bearing(g, t);
        li.innerHTML = `<span class="n">${i + 1}</span><span class="gname">${flag(g.cc)} ${esc(g.n)} <small>${esc(g.c)}</small></span>` +
          `<span class="dist">${fmtKm(d)}</span>` +
          `<span class="arrow" title="Head ${Math.round(b)}° from ${esc(g.n)}" style="transform:rotate(${b}deg)">` +
          `<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M10 2 L16 11 H12 V18 H8 V11 H4 Z" fill="currentColor"/></svg></span>`;
      }
    }
    ol.append(li);
  }
  // hints
  renderHints();
  // controls
  input.disabled = S.done;
  $('#guess-btn').disabled = S.done;
  input.placeholder = S.done ? 'Round over' : `Guess ${S.guesses.length + 1} of ${MAX_GUESSES}: type a city…`;
  $('#btn-giveup').hidden = S.done;
  $('#btn-next').hidden = !S.done;
  const vt = $('#view-toggle');
  vt.hidden = hintsOpen() < 2;
  for (const b of vt.querySelectorAll('button')) b.classList.toggle('active', b.dataset.view === S.view);
  if (newMap) { say(''); lastDrawKey = ''; }
  drawCurrent(!newMap);
}

const HINTS = [
  { ico: '🌍', title: 'Continent', text: (t) => `This city lies in <b>${esc(t.ct)}</b>.` },
  { ico: '🗺️', title: 'Wider view', text: () => 'The map zooms out to show <b>320 km</b> around the city. Use the Close / Wide buttons on the map to switch.' },
  {
    ico: '👥', title: 'Population & elevation', text: (t) =>
      `Home to <b>${fmtPop(t.p)}</b> people. The centre sits about <b>${t.e.toLocaleString('en-US')} m</b> above sea level. ${t.cap == null ? '' : t.cap ? 'It is a <b>national capital</b>.' : 'It is <b>not</b> a national capital.'}`,
  },
  { ico: '🧭', title: 'Whereabouts', text: (t) => `It lies somewhere inside the red circle. The country's name begins with <b>“${esc(t.c[0])}”</b>.`, world: true },
];

function renderHints() {
  const box = $('#hints');
  const t = target();
  const open = hintsOpen();
  box.innerHTML = '';
  HINTS.forEach((h, i) => {
    const d = el('div', 'hint' + (i < open ? ' open' : ''));
    if (i < open) {
      d.innerHTML = `<span class="ico">${h.ico}</span><div><div class="t">${h.title}</div><div class="d">${h.text(t)}</div></div>`;
      if (h.world) {
        const cv = el('canvas', 'world');
        d.querySelector('.d').append(cv);
        getWorld().then((w) => {
          const r = rng(t.id * 7 + 3);
          const c = destination(t, 120 + r() * 480, r() * 360);
          drawWorld(cv, w, { lat: c.lat, lon: c.lon, r: 1000 });
        });
      }
    } else {
      d.innerHTML = `<span class="ico">🔒</span><div><div class="t">${h.title}</div><div class="d">Unlocks after ${i + 1} wrong guess${i ? 'es' : ''}</div></div>`;
    }
    box.append(d);
  });
  $('#clue-count').textContent = `${open} of 4 unlocked`;
}

// ---------------------------------------------------------------- dialogs
function statsHTML(diff, highlight) {
  const st = load(LS.stats(diff), { played: 0, won: 0, streak: 0, best: 0, dist: [0, 0, 0, 0, 0] });
  const pct = st.played ? Math.round((st.won / st.played) * 100) : 0;
  const max = Math.max(1, ...st.dist);
  return `<div class="nums"><div><b>${st.played}</b><span>Played</span></div><div><b>${pct}</b><span>Win %</span></div>` +
    `<div><b>${st.streak}</b><span>Streak</span></div><div><b>${st.best}</b><span>Best streak</span></div></div>` +
    `<h3>Guesses needed</h3><div class="dist">` +
    st.dist.map((n, i) => `<div class="row"><span>${i + 1}</span><span class="bar${highlight === i + 1 ? ' hl' : ''}" style="width:${Math.max(8, (n / max) * 100)}%">${n}</span></div>`).join('') +
    `</div>`;
}

function showResult() {
  if (!S.done) return;
  const t = target();
  const dlg = $('#dlg-result');
  $('#result-kicker').textContent = S.won
    ? (S.guesses.length === 1 ? 'Found on the first guess. Well done!' : `Found in ${S.guesses.length} guesses.`)
    : 'The map was of…';
  $('#result-name').textContent = t.n;
  $('#result-country').textContent = `${flag(t.cc)} ${t.c} · ${t.ct}`;
  $('#result-facts').innerHTML =
    `<li><b>Population</b>${fmtPop(t.p).replace('about ', '≈ ')}</li>` +
    `<li><b>Elevation</b>${t.e.toLocaleString('en-US')} m</li>` +
    `<li><b>Coordinates</b>${Math.abs(t.lat).toFixed(2)}°${t.lat >= 0 ? 'N' : 'S'}, ${Math.abs(t.lon).toFixed(2)}°${t.lon >= 0 ? 'E' : 'W'}</li>` +
    `<li><b>Rank</b>#${t.r} of 500</li>`;
  $('#result-osm').href = `https://www.openstreetmap.org/#map=10/${t.lat}/${t.lon}`;
  $('#result-stats').innerHTML = `<h3>${S.diff[0].toUpperCase() + S.diff.slice(1)} mode</h3>` + statsHTML(S.diff, S.won ? S.guesses.length : 0);
  dlg.returnValue = '';
  if (!dlg.open) dlg.showModal();
}

function showStats(diff = S.diff) {
  const body = $('#stats-body');
  body.innerHTML = `<div class="tabs">${Object.keys(POOL).map((d) => `<button type="button" data-d="${d}" class="${d === diff ? 'on' : ''}">${d[0].toUpperCase() + d.slice(1)}</button>`).join('')}</div>` + statsHTML(diff);
  body.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showStats(b.dataset.d)));
  const dlg = $('#dlg-stats');
  if (!dlg.open) dlg.showModal();
}

// ---------------------------------------------------------------- autocomplete
let current = [], active = -1;

function highlight(name, q) {
  const fq = fold(q);
  let acc = '', i = 0;
  const chars = [...name];
  for (; i < chars.length && acc.length < fq.length; i++) acc += foldChar(chars[i]).replace(/[^a-z0-9]/g, (m) => (m ? ' ' : ''));
  if (fold(acc) === fq.trim() && fq) return `<mark>${esc(chars.slice(0, i).join(''))}</mark>${esc(chars.slice(i).join(''))}`;
  return esc(name);
}

function openSuggestions(q) {
  current = search(q);
  active = current.length ? 0 : -1;
  if (!current.length) {
    sugg.innerHTML = q.trim().length >= 2 ? '<li aria-disabled="true"><span class="ct">No matching city on our charts</span></li>' : '';
    sugg.hidden = q.trim().length < 2;
    input.setAttribute('aria-expanded', String(!sugg.hidden));
    return;
  }
  sugg.innerHTML = current.map(({ c, via }, i) => {
    const used = S.guesses.includes(c.id);
    const alias = via && via !== c.fn && !c.fn.startsWith(fold(q)) ? `<span class="al">${esc((c.a || []).find((a) => variants(fold(a)).includes(via)) || '')}</span>` : '';
    return `<li role="option" id="opt-${i}" data-i="${i}" class="${used ? 'used' : ''}" aria-selected="${i === active}">` +
      `<span><span class="nm">${highlight(c.n, q)}</span> ${alias}</span><span class="ct">${flag(c.cc)} ${esc(c.c)}</span></li>`;
  }).join('');
  sugg.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-activedescendant', 'opt-0');
}
function closeSuggestions() {
  sugg.hidden = true;
  current = [];
  active = -1;
  input.setAttribute('aria-expanded', 'false');
}
function setActive(i) {
  if (!current.length) return;
  active = (i + current.length) % current.length;
  sugg.querySelectorAll('li').forEach((li, k) => li.setAttribute('aria-selected', String(k === active)));
  const li = sugg.querySelector(`#opt-${active}`);
  if (li) { li.scrollIntoView({ block: 'nearest' }); input.setAttribute('aria-activedescendant', li.id); }
}

input.addEventListener('input', () => { say(''); openSuggestions(input.value); });
input.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); if (sugg.hidden) openSuggestions(input.value); else setActive(active + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
  else if (e.key === 'Escape') closeSuggestions();
});
input.addEventListener('blur', () => setTimeout(closeSuggestions, 150));
input.addEventListener('focus', () => { if (input.value) openSuggestions(input.value); });
sugg.addEventListener('mousedown', (e) => e.preventDefault());
sugg.addEventListener('click', (e) => {
  const li = e.target.closest('li[data-i]');
  if (li) submitGuess(current[+li.dataset.i].c);
});

$('#guess-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (S.done) return;
  const q = input.value.trim();
  if (!q) { say('Type a city name first.'); return; }
  if (!sugg.hidden && active >= 0 && current[active]) { submitGuess(current[active].c); return; }
  const fq = fold(q);
  const exact = ALL.filter((c) => c.keys.includes(fq));
  if (exact.length === 1) submitGuess(exact[0]);
  else if (exact.length > 1) { openSuggestions(q); say('Several places share that name. Pick one from the list.'); }
  else {
    const s = search(q);
    if (s.length === 1) submitGuess(s[0].c);
    else { openSuggestions(q); say(s.length ? 'Pick a city from the list.' : 'That city is not on our charts. Try another spelling.'); }
  }
});

// ---------------------------------------------------------------- wiring
document.querySelectorAll('.difficulty button').forEach((b) => b.addEventListener('click', () => {
  const d = b.dataset.diff;
  if (d === S.diff && !S.done && S.guesses.length === 0) return;
  if (!S.done && S.guesses.length > 0 && !confirm('Leave this map unfinished and start a new one?')) return;
  newRound(d);
}));
$('#view-toggle').addEventListener('click', (e) => {
  const v = e.target.closest('button')?.dataset.view;
  if (v && v !== S.view) { S.view = v; persist(); render(false); }
});
$('#btn-giveup').addEventListener('click', giveUp);
$('#btn-next').addEventListener('click', () => newRound(S.diff));
$('#dlg-result').addEventListener('close', () => {
  if ($('#dlg-result').returnValue === 'next') newRound(S.diff);
});
$('#btn-stats').addEventListener('click', () => showStats());
$('#btn-help').addEventListener('click', () => $('#dlg-help').showModal());
for (const d of document.querySelectorAll('dialog')) {
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); }); // click on backdrop
}

let resizeT = 0;
new ResizeObserver(() => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => { if (S) drawCurrent(false); }, 120);
}).observe($('.map-frame'));

// ---------------------------------------------------------------- boot
(async function boot() {
  try {
    await loadData();
  } catch (err) {
    $('#map-loading').textContent = 'Could not load the atlas. Please refresh.';
    throw err;
  }
  // Fonts are drawn into the canvas, so wait briefly for them.
  await Promise.race([document.fonts.load('20px "IM Fell English SC"'), new Promise((r) => setTimeout(r, 1500))]).catch(() => {});
  const saved = load(LS.state, null);
  const forced = Number(new URLSearchParams(location.search).get('city')); // dev/testing aid
  if (forced && BY_ID.has(forced) && CITIES.some((c) => c.id === forced)) {
    S = { diff: load(LS.diff, 'easy'), target: forced, guesses: [], done: false, won: false, view: 'near', recorded: false };
    persist();
    render(true);
  } else if (saved && BY_ID.has(saved.target) && POOL[saved.diff]) {
    S = saved;
    render(true);
    if (S.done && !S.recorded) finish();
  } else {
    newRound(load(LS.diff, 'easy'));
  }
  if (!load(LS.help, false)) {
    save(LS.help, true);
    $('#dlg-help').showModal();
  }
})();
