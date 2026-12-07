// Мозг: маленькая нейросеть с эволюционирующей топологией (упрощённый NEAT).
// Номера узлов: входы 0..31, выходы 32..47, скрытые нейроны 48+.
// Каждая связь читает значения прошлого тика — так любые петли работают как память.

export const IN = {
  BIAS: 0, ENERGY: 1, HEALTH: 2, PAIN: 3, LIGHT: 4, NUTR: 5, WATER: 6,
  O_ANGLE: 7, O_CLOSE: 8, O_SIZE: 9, O_PLANT: 10, O_MOUTH: 11,
  K_ANGLE: 12, K_CLOSE: 13, CROWD: 14,
};
export const N_IN = 15;
export const IN_NAMES = [
  '1', 'энергия', 'здоровье', 'боль', 'свет', 'вещества', 'вода',
  'чужой: угол', 'чужой: близко', 'чужой: размер', 'чужой: растение', 'чужой: рот',
  'свой: угол', 'свой: близко', 'толпа',
];
export const OUT_BASE = 32;
export const OUT = { TURN: 32, THRUST: 33, EAT: 34 };
export const N_OUT = 3;
export const OUT_NAMES = ['поворот', 'скорость', 'есть'];
export const HID_BASE = 48;
export const MAX_HIDDEN = 12;
export const MAX_CONNS = 40;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function emptyBrain() {
  return { nHidden: 0, conns: [] };
}

export function cloneBrain(b) {
  return { nHidden: b.nHidden, conns: b.conns.map((c) => ({ f: c.f, t: c.t, w: c.w })) };
}

function randomSource(b, rng) {
  // источник: вход или скрытый нейрон
  const n = N_IN + b.nHidden;
  const k = rng.int(n);
  return k < N_IN ? k : HID_BASE + (k - N_IN);
}

function randomTarget(b, rng) {
  const n = N_OUT + b.nHidden;
  const k = rng.int(n);
  return k < N_OUT ? OUT_BASE + k : HID_BASE + (k - N_OUT);
}

export function mutateBrain(b, rng) {
  const r = rng.float();
  const conns = b.conns;
  if (r < 0.4 || conns.length === 0) {
    if (conns.length >= MAX_CONNS) return;
    const f = randomSource(b, rng);
    // иногда петля на себя — зачаток памяти
    const t = f >= HID_BASE && rng.chance(0.25) ? f : randomTarget(b, rng);
    const ex = conns.find((c) => c.f === f && c.t === t);
    if (ex) ex.w = clamp(ex.w + rng.gauss() * 0.8, -4, 4);
    else conns.push({ f, t, w: rng.gauss() * 1.5 });
  } else if (r < 0.75) {
    const c = rng.pick(conns);
    if (rng.chance(0.1)) c.w = rng.gauss() * 1.5;
    else c.w = clamp(c.w + rng.gauss() * 0.5, -4, 4);
  } else if (r < 0.87) {
    // вставить нейрон в середину связи
    if (b.nHidden >= MAX_HIDDEN || conns.length >= MAX_CONNS - 1) return;
    const c = rng.pick(conns);
    const h = HID_BASE + b.nHidden;
    b.nHidden++;
    conns.push({ f: h, t: c.t, w: c.w });
    c.t = h;
    c.w = 1;
  } else if (r < 0.97) {
    conns.splice(rng.int(conns.length), 1);
  } else if (b.nHidden > 0) {
    // убрать скрытый нейрон вместе со связями
    const h = HID_BASE + rng.int(b.nHidden);
    b.conns = conns.filter((c) => c.f !== h && c.t !== h);
    for (const c of b.conns) {
      if (c.f > h) c.f--;
      if (c.t > h) c.t--;
    }
    b.nHidden--;
  }
}

// Подготовка к быстрому вычислению
export function compileBrain(b) {
  const n = b.conns.length;
  b.cf = new Int16Array(n);
  b.ct = new Int16Array(n);
  b.cw = new Float32Array(n);
  for (let i = 0; i < n; i++) { b.cf[i] = b.conns[i].f; b.ct[i] = b.conns[i].t; b.cw[i] = b.conns[i].w; }
  b.size = HID_BASE + b.nHidden;
  b.memory = hasLoop(b);
  // используемые входы (для инспектора и индекса)
  let usesVision = false;
  for (const c of b.conns) if (c.f >= IN.O_ANGLE && c.f <= IN.CROWD) usesVision = true;
  b.usesVision = usesVision;
  return b;
}

// Есть ли петля через скрытые нейроны (память)
function hasLoop(b) {
  const adj = new Map();
  for (const c of b.conns) {
    if (c.f < HID_BASE || c.t < HID_BASE) continue;
    if (c.f === c.t) return true;
    if (!adj.has(c.f)) adj.set(c.f, []);
    adj.get(c.f).push(c.t);
  }
  const state = new Map();
  const dfs = (v) => {
    state.set(v, 1);
    for (const u of adj.get(v) || []) {
      const s = state.get(u);
      if (s === 1) return true;
      if (!s && dfs(u)) return true;
    }
    state.set(v, 2);
    return false;
  };
  for (const v of adj.keys()) if (!state.get(v) && dfs(v)) return true;
  return false;
}

const acc = new Float32Array(HID_BASE + MAX_HIDDEN + 4);

// act: Float32Array размера b.size, входы уже записаны
export function evalBrain(b, act) {
  const size = b.size;
  for (let i = OUT_BASE; i < size; i++) acc[i] = 0;
  const cf = b.cf, ct = b.ct, cw = b.cw;
  for (let i = 0; i < cf.length; i++) acc[ct[i]] += act[cf[i]] * cw[i];
  for (let i = OUT_BASE; i < OUT_BASE + N_OUT; i++) act[i] = Math.tanh(acc[i]);
  for (let i = HID_BASE; i < size; i++) act[i] = Math.tanh(acc[i]);
}
