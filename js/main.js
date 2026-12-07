// Главный поток: камера, ввод, интерфейс, отрисовка. Симуляция — в воркере.
import { prepareGenome, drawCreature, drawPortrait, drawBrain, brainLayout } from './render.js';

const STRIDE = 7;
const SPEEDS = [0, 1, 2, 5, 10, 20, 50, 100];
const TICKS_PER_DAY = 900, DAYS_PER_YEAR = 12;
const SEASONS = ['Весна', 'Лето', 'Осень', 'Зима'];

const $ = (id) => document.getElementById(id);
const canvas = $('view');
const ctx = canvas.getContext('2d', { alpha: false });

// --- состояние ------------------------------------------------------------
let worker = null;
let worldSize = 512;
let terrainCanvas = null;
let nutrCanvas = null;
let gridSize = 128;
const genomes = new Map();
let orgs = new Float32Array(0);
let stats = null;
let realSpeed = 0;
let speed = 1;
let mapMode = 'normal';
let selectedId = 0;
let selected = null;
let selectedGone = false;
let follow = false;
let seed = '';
let chronicle = [];
let darkness = 0;

const cam = { x: 256, y: 256, zoom: 1, minZoom: 0.5, maxZoom: 48 };
let W = 0, H = 0, DPR = 1;

// --- запуск ---------------------------------------------------------------
function startWorld(seedStr) {
  if (worker) worker.terminate();
  genomes.clear();
  orgs = new Float32Array(0);
  stats = null;
  selectedId = 0; selected = null; follow = false;
  chronicle = [];
  $('inspector').classList.add('hidden');
  seed = seedStr;
  $('seedInput').value = seed;
  const url = new URL(location.href);
  url.searchParams.set('seed', seed);
  history.replaceState(null, '', url);

  worker = new Worker(new URL('./sim/worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = onWorkerMessage;
  worker.postMessage({ type: 'init', seed: seedToNumber(seed) });
  worker.postMessage({ type: 'speed', speed });
  worker.postMessage({ type: 'nutr', on: mapMode === 'nutr' });
}

function seedToNumber(s) {
  if (/^\d+$/.test(s)) return Number(s) >>> 0;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function randomSeed() {
  return String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
}

function onWorkerMessage(e) {
  const m = e.data;
  if (m.type === 'world') {
    worldSize = m.worldSize;
    gridSize = m.grid;
    terrainCanvas = document.createElement('canvas');
    terrainCanvas.width = terrainCanvas.height = m.terrRes;
    terrainCanvas.getContext('2d').putImageData(new ImageData(m.terrain, m.terrRes, m.terrRes), 0, 0);
    nutrCanvas = document.createElement('canvas');
    nutrCanvas.width = nutrCanvas.height = m.grid;
    nutrCanvas.water = m.water;
    fitWorld();
    worker.postMessage({ type: 'req' });
  } else if (m.type === 'snap') {
    for (const id of m.dead) genomes.delete(id);
    for (const g of m.born) genomes.set(g.id, prepareGenome(g));
    orgs = m.orgs;
    stats = m.stats;
    realSpeed = m.realSpeed;
    if (m.nutr) paintNutrients(m.nutr);
    if (selectedId) {
      if (m.selected) { selected = m.selected; selectedGone = false; }
      else if (selected) { selectedGone = true; follow = false; }
    }
    for (const ev of m.events) onEvent(ev);
    updateHud();
    // следующий снимок запросим после отрисовки кадра
    needSnap = true;
  }
}
let needSnap = false;

// --- события и летопись ----------------------------------------------------
function timeLabel(tick) {
  const day = Math.floor(tick / TICKS_PER_DAY);
  return `Г${Math.floor(day / DAYS_PER_YEAR) + 1} · д${(day % DAYS_PER_YEAR) + 1}`;
}

function onEvent(ev) {
  if (ev.kind === 'milestone') chronicle.push({ t: timeLabel(ev.tick), text: ev.text });
  toast(ev.text, ev.kind);
  renderChronicle();
}

function toast(text, kind) {
  const el = document.createElement('div');
  el.className = 'toast' + (kind === 'warn' ? ' warn' : '');
  el.textContent = text;
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), 6100);
  while ($('toasts').children.length > 3) $('toasts').firstChild.remove();
}

function renderChronicle() {
  const box = $('chronicle');
  box.innerHTML = chronicle.length ? '<b>Летопись</b>' : '';
  for (const c of chronicle) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<span class="t">${c.t}</span><span></span>`;
    row.lastChild.textContent = c.text;
    box.appendChild(row);
  }
}

// --- HUD ------------------------------------------------------------------
function buildSpeedButtons() {
  const box = $('speeds');
  for (const s of SPEEDS) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = s === 0 ? '❚❚' : '×' + s;
    b.dataset.speed = s;
    b.onclick = () => setSpeed(s);
    box.appendChild(b);
  }
  markSpeed();
}

function setSpeed(s) {
  speed = s;
  worker?.postMessage({ type: 'speed', speed });
  markSpeed();
}

function markSpeed() {
  for (const b of $('speeds').children) b.classList.toggle('active', Number(b.dataset.speed) === speed);
}

function updateHud() {
  if (!stats) return;
  $('clockText').textContent = `Год ${stats.year} · ${stats.season} · день ${stats.day}`;
  $('sunIcon').textContent = stats.sun > 0.05 ? '☀' : '☾';
  $('popText').textContent = stats.pop.toLocaleString('ru-RU');
  $('realSpeed').textContent = speed > 0 && realSpeed < speed * 0.85 ? `реально ×${Math.max(1, Math.round(realSpeed))}` : '';
  if (!$('menu').classList.contains('hidden')) renderWorldStats();
  if (selectedId && !$('inspector').classList.contains('hidden')) renderInspector();
}

function renderWorldStats() {
  const s = stats, pct = (a) => (s.pop ? Math.round((a / s.pop) * 100) : 0) + '%';
  const rows = [
    ['Seed', seed],
    ['Живых существ', s.pop.toLocaleString('ru-RU')],
    ['Разных геномов', s.genomes.toLocaleString('ru-RU')],
    ['С листьями', pct(s.leafy)],
    ['Со жгутиками', pct(s.motile)],
    ['Многоклеточные (3+)', pct(s.multi)],
    ['Со ртом / глазами / шипами', `${pct(s.mouths)} / ${pct(s.eyes)} / ${pct(s.spikes)}`],
    ['Травоядных / хищников', `${s.grazers} / ${s.predators}`],
    ['С мозгом / зрячих охотников', `${s.brains} / ${s.seeing}`],
    ['С памятью', s.memory],
    ['Частей тела: ср. / макс.', `${s.avgParts.toFixed(1)} / ${s.maxParts}`],
    ['Рождений / смертей', `${s.births.toLocaleString('ru-RU')} / ${s.deaths.toLocaleString('ru-RU')}`],
    ['Съедено заживо', s.kills.toLocaleString('ru-RU')],
  ];
  fillKv($('worldStats'), rows);
}

function fillKv(el, rows) {
  el.innerHTML = '';
  for (const [k, v] of rows) {
    const a = document.createElement('div'); a.textContent = k;
    const b = document.createElement('div'); b.textContent = v;
    el.append(a, b);
  }
}

// --- инспектор -------------------------------------------------------------
function selectAt(sx, sy) {
  const wx = (sx - W / 2) / cam.zoom + cam.x;
  const wy = (sy - H / 2) / cam.zoom + cam.y;
  let best = 0, bestD = Infinity;
  for (let k = 0; k < orgs.length; k += STRIDE) {
    const g = genomes.get(orgs[k + 3]);
    const r = g ? g.radius : 1;
    const dx = orgs[k] - wx, dy = orgs[k + 1] - wy;
    const d = Math.hypot(dx, dy);
    const reach = r + 18 / cam.zoom;
    if (d < reach && d - r < bestD) { bestD = d - r; best = orgs[k + 5]; }
  }
  if (best) {
    selectedId = best;
    selected = null;
    selectedGone = false;
    worker.postMessage({ type: 'select', id: best });
    $('inspector').classList.remove('hidden');
    $('menu').classList.add('hidden');
    $('followBtn').classList.toggle('active', follow);
  } else {
    closeInspector();
  }
}

function closeInspector() {
  selectedId = 0; selected = null; follow = false;
  worker?.postMessage({ type: 'select', id: 0 });
  $('inspector').classList.add('hidden');
}

const ROLE_NAMES = {
  none: 'пока не ясно', producer: 'производитель (солнце и вещества)',
  grazer: 'травоядное', predator: 'хищник', omnivore: 'всеядное',
};

function renderInspector() {
  if (!selected) return;
  const g = genomes.get(selected.genomeId);
  $('inspName').textContent = g ? describeForm(g) : 'Существо';
  $('inspSub').textContent = selectedGone ? 'погибло' : `особь #${selected.id} · геном #${selected.genomeId}`;
  $('inspEnergy').style.width = Math.round(Math.min(1, selected.energy / selected.energyMax) * 100) + '%';
  $('inspHealth').style.width = Math.round(Math.min(1, selected.health) * 100) + '%';
  const total = selected.inSun + selected.inPlant + selected.inMeat || 1;
  const pc = (v) => Math.round((v / total) * 100) + '%';
  const rows = [
    ['Роль', ROLE_NAMES[selected.role] || selected.role],
    ['Питание', `среда ${pc(selected.inSun)}, растения ${pc(selected.inPlant)}, мясо ${pc(selected.inMeat)}`],
    ['Возраст', `${(selected.age / TICKS_PER_DAY).toFixed(1)} из ~${(selected.maxAge / TICKS_PER_DAY).toFixed(1)} дн.`],
    ['Энергия', `${selected.energy.toFixed(2)} из ${selected.energyMax.toFixed(2)}`],
    ['Здоровье', Math.round(selected.health * 100) + '%'],
    ['Поколение', `${selected.gen}, потомков ${selected.children}`],
    ['Таких же сейчас', selected.relatives],
  ];
  if (g) {
    const body = [];
    if (g.nCell) body.push(`клеток ${g.nCell}`);
    if (g.nLeaf) body.push(`листьев ${g.nLeaf}`);
    if (g.nFlag) body.push(`жгутиков ${g.nFlag}`);
    if (g.nMouth) body.push(`ртов ${g.nMouth}`);
    if (g.nEye) body.push(`глаз ${g.nEye}`);
    if (g.nSpike) body.push(`шипов ${g.nSpike}`);
    rows.push(
      ['Тело', body.join(', ')],
      ['Размер / масса', `${g.size.toFixed(2)} / ${g.mass.toFixed(2)}`],
      ['Диета', g.nMouth ? (g.diet < 0.35 ? 'растения' : g.diet > 0.65 ? 'мясо' : 'смешанная') + ` (${g.diet.toFixed(2)})` : '—'],
      ['Расход', `${(g.upkeep * 30).toFixed(3)}/с, мозг ${Math.round((g.brainCost / g.upkeep) * 100)}%`],
      ['Шанс мутации', Math.round(g.mutRate * 100) + '%'],
      ['Деление', `при ×${(1 + g.splitAt).toFixed(2)}, потомку ${Math.round(g.childShare * 100)}%`],
    );
  }
  fillKv($('inspGrid'), rows);
  renderBrainInfo(g);
}

let brainFor = 0, brainLay = null;
function renderBrainInfo(g) {
  const box = $('brainBox');
  if (!g || !selected.act) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  const b = g.brain;
  const nConn = b.conns.length / 3;
  if (nConn === 0) {
    $('brainInfo').textContent = 'Мозга пока нет — работают рефлексы: плыть вперёд и кусать всё, что касается.';
    $('brainCanvas').classList.add('hidden');
    return;
  }
  $('brainCanvas').classList.remove('hidden');
  $('brainInfo').textContent =
    `Нейронов ${b.nHidden}, связей ${nConn}` + (b.memory ? ' · есть память (петля)' : '') +
    (g.nEye ? '' : ' · глаз нет — чует только вплотную');
  if (brainFor !== g.id) {
    brainFor = g.id;
    brainLay = brainLayout(g);
    $('brainCanvas').style.height = brainLay.height + 'px';
  }
}

// Короткое имя по форме тела — виды появятся в слое 3
function describeForm(g) {
  const parts = g.nCell + g.nLeaf + g.nFlag + g.nMouth + g.nEye + g.nSpike;
  if (parts === 1) return 'Одиночная клетка';
  const moves = g.nFlag > 0;
  if (g.nMouth > 0) {
    const meat = g.diet > 0.6, grass = g.diet < 0.35;
    if (moves && g.nEye > 0) return meat ? 'Зрячий хищник' : grass ? 'Зрячий травоед' : 'Зрячий охотник';
    if (moves) return meat ? 'Плавучий хищник' : 'Плавучий едок';
    if (g.nLeaf > 0) return 'Хищная водоросль';
    return 'Сидячий едок';
  }
  if (g.nSpike > 0 && g.nLeaf > 0 && !moves) return 'Колючая водоросль';
  if (moves && g.nLeaf > 0) return 'Подвижная водоросль';
  if (moves) return g.nCell >= 3 ? 'Многоклеточный пловец' : 'Жгутиконосец';
  if (g.nLeaf > 0) return g.nLeaf >= 3 ? 'Ветвистая водоросль' : 'Водоросль';
  return g.nCell >= 3 ? 'Колония клеток' : 'Пара клеток';
}

function selectedFlags() {
  for (let k = 0; k < orgs.length; k += STRIDE) if (orgs[k + 5] === selectedId) return orgs[k + 6];
  return 0;
}

// --- отрисовка -------------------------------------------------------------
function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = Math.round(W * DPR);
  canvas.height = Math.round(H * DPR);
  cam.minZoom = Math.min(W, H) / worldSize * 0.6;
  clampCam();
}

function fitWorld() {
  cam.zoom = Math.min(W, H) / worldSize * 0.98;
  cam.x = worldSize / 2; cam.y = worldSize / 2;
  clampCam();
}

function clampCam() {
  cam.zoom = Math.max(cam.minZoom, Math.min(cam.maxZoom, cam.zoom));
  cam.x = Math.max(0, Math.min(worldSize, cam.x));
  cam.y = Math.max(0, Math.min(worldSize, cam.y));
}

function paintNutrients(n) {
  const G = gridSize, c = nutrCanvas.getContext('2d');
  const img = c.createImageData(G, G), d = img.data, water = nutrCanvas.water;
  for (let i = 0; i < G * G; i++) {
    const v = Math.min(1, n[i] / 2.2);
    const t = Math.sqrt(v);
    d[i * 4] = 30 + 225 * t; d[i * 4 + 1] = 20 + 200 * t * t + 30 * t; d[i * 4 + 2] = 60 * (1 - t) + 20;
    d[i * 4 + 3] = water[i] ? 215 : 120;
  }
  c.putImageData(img, 0, 0);
}

function frame(now) {
  const time = now / 1000;
  if (follow && selectedId) {
    for (let k = 0; k < orgs.length; k += STRIDE) {
      if (orgs[k + 5] === selectedId) {
        cam.x += (orgs[k] - cam.x) * 0.15;
        cam.y += (orgs[k + 1] - cam.y) * 0.15;
        break;
      }
    }
  }

  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.fillStyle = '#041020';
  ctx.fillRect(0, 0, W, H);
  if (terrainCanvas) {
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(terrainCanvas, 0, 0, worldSize, worldSize);
    if (mapMode === 'nutr') {
      ctx.imageSmoothingEnabled = cam.zoom < 6;
      ctx.drawImage(nutrCanvas, 0, 0, worldSize, worldSize);
    }
    drawOrgs(time);
    ctx.restore();
    drawNight();
  }
  if (selectedId && selected && !$('inspector').classList.contains('hidden')) {
    const g = genomes.get(selected.genomeId);
    if (g) {
      drawPortrait($('portrait'), g, time, selectedFlags());
      if (selected.act && brainLay && brainFor === g.id && g.brain.conns.length) {
        drawBrain($('brainCanvas'), g, selected.act, brainLay);
      }
    }
  }
  if (needSnap && worker) { needSnap = false; worker.postMessage({ type: 'req' }); }
  requestAnimationFrame(frame);
}

function drawOrgs(time) {
  const z = cam.zoom;
  const halfW = W / 2 / z, halfH = H / 2 / z;
  const x0 = cam.x - halfW - 8, x1 = cam.x + halfW + 8;
  const y0 = cam.y - halfH - 8, y1 = cam.y + halfH + 8;
  // на высокой скорости детализацию снижаем раньше
  const detailPx = speed >= 50 ? 5 : 3;
  let selX = 0, selY = 0, selR = 0;
  for (let k = 0; k < orgs.length; k += STRIDE) {
    const x = orgs[k], y = orgs[k + 1];
    if (x < x0 || x > x1 || y < y0 || y > y1) continue;
    const g = genomes.get(orgs[k + 3]);
    if (!g) continue;
    const id = orgs[k + 5];
    if (id === selectedId) { selX = x; selY = y; selR = g.radius; }
    if (g.radius * z < detailPx) {
      const r = Math.max(g.radius * 0.8, 1.3 / z);
      ctx.fillStyle = g.cDot;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    } else {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(orgs[k + 2]);
      drawCreature(ctx, g, time, (id * 0.6180339) % 1 * 6.28, orgs[k + 4], orgs[k + 6]);
      ctx.restore();
    }
  }
  if (selR) {
    ctx.beginPath();
    ctx.arc(selX, selY, selR + 3 / z + Math.sin(time * 4) * 1 / z, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.6 / z;
    ctx.stroke();
  }
}

function drawNight() {
  if (!stats) return;
  // на большой скорости день и ночь мелькают — показываем усреднённо
  const target = speed > 0 && speed <= 5 ? (1 - stats.sun) * 0.5 : 0.18;
  darkness += (target - darkness) * 0.08;
  if (darkness > 0.01) {
    ctx.fillStyle = `rgba(4,8,36,${darkness.toFixed(3)})`;
    ctx.fillRect(0, 0, W, H);
  }
}

// --- ввод ------------------------------------------------------------------
const pointers = new Map();
let gesture = null;

canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 1) {
    gesture = { type: 'drag', sx: e.clientX, sy: e.clientY, t: performance.now(), moved: false };
  } else if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    gesture = { type: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, moved: true };
  }
});

canvas.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (!p || !gesture) return;
  const px = p.x, py = p.y;
  p.x = e.clientX; p.y = e.clientY;
  if (gesture.type === 'drag' && pointers.size === 1) {
    if (!gesture.moved && Math.hypot(e.clientX - gesture.sx, e.clientY - gesture.sy) > 8) gesture.moved = true;
    if (gesture.moved) {
      cam.x -= (e.clientX - px) / cam.zoom;
      cam.y -= (e.clientY - py) / cam.zoom;
      follow = false;
      $('followBtn').classList.remove('active');
      clampCam();
    }
  } else if (gesture.type === 'pinch' && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    // точка мира под пальцами остаётся под пальцами
    const wx = (gesture.mx - W / 2) / cam.zoom + cam.x;
    const wy = (gesture.my - H / 2) / cam.zoom + cam.y;
    cam.zoom *= dist / Math.max(gesture.dist, 1);
    clampCam();
    cam.x = wx - (mx - W / 2) / cam.zoom;
    cam.y = wy - (my - H / 2) / cam.zoom;
    if (!follow) clampCam();
    gesture.dist = dist; gesture.mx = mx; gesture.my = my;
  }
});

function endPointer(e) {
  pointers.delete(e.pointerId);
  if (gesture && gesture.type === 'drag' && !gesture.moved && pointers.size === 0 &&
      performance.now() - gesture.t < 500 && e.type === 'pointerup') {
    selectAt(e.clientX, e.clientY);
  }
  if (pointers.size === 1) {
    const [p] = [...pointers.values()];
    gesture = { type: 'drag', sx: p.x, sy: p.y, t: 0, moved: true };
  } else if (pointers.size === 0) {
    gesture = null;
  }
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const wx = (e.clientX - W / 2) / cam.zoom + cam.x;
  const wy = (e.clientY - H / 2) / cam.zoom + cam.y;
  cam.zoom *= Math.exp(-e.deltaY * 0.0015);
  clampCam();
  if (!follow) {
    cam.x = wx - (e.clientX - W / 2) / cam.zoom;
    cam.y = wy - (e.clientY - H / 2) / cam.zoom;
    clampCam();
  }
}, { passive: false });

window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'Space') { e.preventDefault(); setSpeed(speed === 0 ? 1 : 0); }
  const i = '12345678'.indexOf(e.key);
  if (i >= 0) setSpeed(SPEEDS[i]);
});

// --- кнопки ----------------------------------------------------------------
$('inspClose').onclick = closeInspector;
$('followBtn').onclick = () => {
  follow = !follow;
  $('followBtn').classList.toggle('active', follow);
  if (follow && cam.zoom < 6) cam.zoom = 8;
};
$('menuBtn').onclick = () => {
  $('menu').classList.toggle('hidden');
  if (!$('menu').classList.contains('hidden')) { closeInspector(); renderWorldStats(); renderChronicle(); }
};
$('menuClose').onclick = () => $('menu').classList.add('hidden');
$('newWorldBtn').onclick = () => {
  const s = $('seedInput').value.trim() || randomSeed();
  $('menu').classList.add('hidden');
  startWorld(s);
};
$('randomSeedBtn').onclick = () => { $('seedInput').value = randomSeed(); };
$('fitBtn').onclick = () => { follow = false; fitWorld(); };
$('modeBtn').onclick = () => {
  mapMode = mapMode === 'normal' ? 'nutr' : 'normal';
  $('modeBtn').textContent = mapMode === 'normal' ? 'Карта: обычная' : 'Карта: вещества';
  $('modeBtn').classList.toggle('active', mapMode !== 'normal');
  worker?.postMessage({ type: 'nutr', on: mapMode === 'nutr' });
};

window.addEventListener('resize', resize);
// отключаем системный пинч-зум страницы в Safari
document.addEventListener('gesturestart', (e) => e.preventDefault());

buildSpeedButtons();
resize();
startWorld(new URLSearchParams(location.search).get('seed') || randomSeed());
requestAnimationFrame(frame);

// Для автотестов: приблизить камеру к случайному живому существу
window.__zoomToLife = () => {
  if (!orgs.length) return;
  const k = Math.floor(orgs.length / STRIDE / 2) * STRIDE;
  cam.x = orgs[k]; cam.y = orgs[k + 1]; cam.zoom = 14;
};

// Для автотестов: выбрать существо с самым большим мозгом и навести камеру
window.__selectBrainy = () => {
  let best = -1, bestN = 0;
  for (let k = 0; k < orgs.length; k += STRIDE) {
    const g = genomes.get(orgs[k + 3]);
    if (g && g.brain.conns.length / 3 + g.nEye * 2 > bestN) { bestN = g.brain.conns.length / 3 + g.nEye * 2; best = k; }
  }
  if (best < 0) return false;
  cam.x = orgs[best]; cam.y = orgs[best + 1]; cam.zoom = 16;
  selectAt(W / 2, H / 2);
  return true;
};
