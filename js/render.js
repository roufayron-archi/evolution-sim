// Процедурная отрисовка существ из частей и схемы мозга.

export const PART_CELL = 0, PART_LEAF = 1, PART_FLAG = 2, PART_MOUTH = 3, PART_EYE = 4, PART_SPIKE = 5;

export const IN_NAMES = [
  '1', 'энергия', 'здоровье', 'боль', 'свет', 'вещества', 'вода',
  'чужой: угол', 'чужой: близко', 'чужой: размер', 'чужой: растение', 'чужой: рот',
  'свой: угол', 'свой: близко', 'толпа',
];
export const OUT_NAMES = ['поворот', 'скорость', 'есть'];
const OUT_BASE = 32, HID_BASE = 48;

// Готовит цвета для генома (один раз при появлении)
export function prepareGenome(d) {
  const h = Math.round(d.hue * 360);
  const s = Math.round(d.sat * 100);
  // листья зеленоватые, но с оттенком родословной
  const leafH = Math.round(95 + ((d.hue * 360 + 180) % 360 - 180) * 0.12);
  d.cCore = `hsl(${h},${s}%,58%)`;
  d.cCoreDark = `hsl(${h},${s}%,32%)`;
  d.cNucleus = `hsl(${h},${Math.min(100, s + 15)}%,22%)`;
  d.cLeaf = `hsl(${leafH},62%,38%)`;
  d.cLeafLight = `hsl(${leafH},70%,55%)`;
  d.cFlag = `hsla(${h},${s}%,78%,0.9)`;
  // челюсти краснее у мясоедов
  d.cJaw = `hsl(${Math.round(30 - d.diet * 30)},${55 + d.diet * 30}%,${42 - d.diet * 8}%)`;
  d.cSpike = `hsl(${h},18%,84%)`;
  // цвет точки при отдалении: растения зелёные, едоки тёплые, остальные — цвет рода
  const total = d.nCell + d.nLeaf + d.nFlag + d.nMouth + d.nEye + d.nSpike;
  const leafy = d.nLeaf / total;
  if (d.nMouth > 0) d.cDot = `hsl(${Math.round(35 - d.diet * 35)},85%,${58 - d.diet * 6}%)`;
  else if (leafy > 0.3) d.cDot = `hsl(${leafH},65%,48%)`;
  else d.cDot = `hsl(${h},${s}%,64%)`;
  // мозг: сколько связей, есть ли память
  d.brainSize = d.brain.conns.length / 3;
  return d;
}

// Рисует существо в локальных координатах (вызывающий уже сделал translate/rotate)
export function drawCreature(ctx, d, time, phase, energy, flags = 0) {
  const p = d.parts, n = p.length / 5;
  const eating = flags & 1, hurt = flags & 2;
  // шипы — самые нижние
  for (let i = 0; i < n; i++) {
    if (p[i * 5] !== PART_SPIKE) continue;
    const x = p[i * 5 + 1], y = p[i * 5 + 2], r = p[i * 5 + 3], a = p[i * 5 + 4];
    const ca = Math.cos(a), sa = Math.sin(a);
    ctx.beginPath();
    ctx.moveTo(x - sa * r * 0.55, y + ca * r * 0.55);
    ctx.lineTo(x + ca * r * 1.7, y + sa * r * 1.7);
    ctx.lineTo(x + sa * r * 0.55, y - ca * r * 0.55);
    ctx.closePath();
    ctx.fillStyle = d.cSpike;
    ctx.fill();
    ctx.lineWidth = r * 0.1;
    ctx.strokeStyle = 'rgba(40,40,50,0.5)';
    ctx.stroke();
  }
  // жгутики
  for (let i = 0; i < n; i++) {
    if (p[i * 5] !== PART_FLAG) continue;
    const x = p[i * 5 + 1], y = p[i * 5 + 2], r = p[i * 5 + 3], a = p[i * 5 + 4];
    const len = r * 2.2;
    const ca = Math.cos(a), sa = Math.sin(a);
    ctx.beginPath();
    ctx.moveTo(x - ca * r * 0.1, y - sa * r * 0.1);
    const segs = 8;
    for (let k = 1; k <= segs; k++) {
      const t = k / segs;
      const wave = Math.sin(time * 14 + phase - t * 6) * r * 0.32 * t;
      ctx.lineTo(x + ca * len * t - sa * wave, y + sa * len * t + ca * wave);
    }
    ctx.strokeStyle = d.cFlag;
    ctx.lineWidth = Math.max(r * 0.22, 0.12);
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  // листья
  for (let i = 0; i < n; i++) {
    if (p[i * 5] !== PART_LEAF) continue;
    const x = p[i * 5 + 1], y = p[i * 5 + 2], r = p[i * 5 + 3], a = p[i * 5 + 4];
    const sway = Math.sin(time * 1.5 + phase + i) * 0.08;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a + sway);
    ctx.beginPath();
    ctx.moveTo(-r * 0.9, 0);
    ctx.quadraticCurveTo(0, -r * 0.75, r * 1.05, 0);
    ctx.quadraticCurveTo(0, r * 0.75, -r * 0.9, 0);
    ctx.fillStyle = d.cLeaf;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-r * 0.8, 0);
    ctx.lineTo(r * 0.85, 0);
    ctx.strokeStyle = d.cLeafLight;
    ctx.lineWidth = r * 0.09;
    ctx.stroke();
    ctx.restore();
  }
  // челюсти (под клетками, чтобы «росли» из тела)
  for (let i = 0; i < n; i++) {
    if (p[i * 5] !== PART_MOUTH) continue;
    const x = p[i * 5 + 1], y = p[i * 5 + 2], r = p[i * 5 + 3], a = p[i * 5 + 4];
    const open = eating ? 0.35 + 0.35 * Math.abs(Math.sin(time * 16 + phase)) : 0.22;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    ctx.fillStyle = d.cJaw;
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.rotate(side * open);
      ctx.beginPath();
      ctx.moveTo(-r * 0.6, 0);
      ctx.quadraticCurveTo(r * 0.3, side * r * 0.95, r * 1.25, side * r * 0.12);
      ctx.quadraticCurveTo(r * 0.4, side * r * 0.25, -r * 0.6, 0);
      ctx.fill();
      ctx.restore();
    }
    ctx.beginPath();
    ctx.arc(-r * 0.15, 0, r * 0.42, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(60,10,16,0.85)';
    ctx.fill();
    ctx.restore();
  }
  // клетки
  for (let i = 0; i < n; i++) {
    if (p[i * 5] !== PART_CELL) continue;
    const x = p[i * 5 + 1], y = p[i * 5 + 2], r = p[i * 5 + 3];
    const pulse = 1 + Math.sin(time * 2.2 + phase + i * 1.7) * 0.035;
    ctx.beginPath();
    ctx.arc(x, y, r * pulse, 0, Math.PI * 2);
    ctx.fillStyle = d.cCore;
    ctx.fill();
    ctx.lineWidth = r * 0.16;
    ctx.strokeStyle = hurt ? 'rgba(255,80,70,0.95)' : d.cCoreDark;
    ctx.stroke();
    // запас энергии — светлая сердцевина
    ctx.beginPath();
    ctx.arc(x, y, r * (0.25 + 0.4 * energy), 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,250,220,0.35)';
    ctx.fill();
    if (i === 0) {
      ctx.beginPath();
      ctx.arc(x + r * 0.2, y - r * 0.15, r * 0.28, 0, Math.PI * 2);
      ctx.fillStyle = d.cNucleus;
      ctx.fill();
    }
  }
  // глаза — сверху
  for (let i = 0; i < n; i++) {
    if (p[i * 5] !== PART_EYE) continue;
    const x = p[i * 5 + 1], y = p[i * 5 + 2], r = p[i * 5 + 3], a = p[i * 5 + 4];
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = '#f4f1e6';
    ctx.fill();
    ctx.lineWidth = r * 0.14;
    ctx.strokeStyle = d.cCoreDark;
    ctx.stroke();
    const look = Math.sin(time * 0.7 + phase + i) * 0.25;
    ctx.beginPath();
    ctx.arc(x + Math.cos(a + look) * r * 0.38, y + Math.sin(a + look) * r * 0.38, r * 0.45, 0, Math.PI * 2);
    ctx.fillStyle = '#101418';
    ctx.fill();
  }
}

// Отдельная картинка существа для инспектора, вписанная в canvas
export function drawPortrait(canvas, d, time, flags = 0) {
  const ctx = prepCanvas(canvas);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const grad = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w * 0.7);
  grad.addColorStop(0, 'rgba(40,120,150,0.55)');
  grad.addColorStop(1, 'rgba(8,26,50,0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  const scale = (Math.min(w, h) * 0.42) / d.radius;
  ctx.translate(w / 2, h / 2);
  ctx.scale(scale, scale);
  ctx.rotate(-Math.PI / 2);
  drawCreature(ctx, d, time, 0, 0.6, flags);
}

function prepCanvas(canvas) {
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return ctx;
}

// Раскладка схемы мозга: используемые входы слева, скрытые в центре, выходы справа
export function brainLayout(d) {
  const c = d.brain.conns;
  const used = new Set();
  for (let i = 0; i < c.length; i += 3) if (c[i] < OUT_BASE) used.add(c[i]);
  const inputs = [...used].sort((a, b) => a - b);
  const hidden = [];
  for (let k = 0; k < d.brain.nHidden; k++) hidden.push(HID_BASE + k);
  const rows = Math.max(inputs.length, hidden.length, 3);
  return { inputs, hidden, rows, height: Math.max(90, rows * 22 + 16) };
}

// Живая схема мозга: узлы горят по активации, связи — по силе сигнала
export function drawBrain(canvas, d, act, layout) {
  const ctx = prepCanvas(canvas);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const { inputs, hidden } = layout;
  const pos = new Map();
  const labelW = 92;
  const colIn = labelW + 8, colOut = w - 70, colHid = (colIn + colOut) / 2;
  const place = (ids, x) => {
    const step = h / (ids.length + 1);
    ids.forEach((id, i) => pos.set(id, { x, y: step * (i + 1) }));
  };
  place(inputs, colIn);
  place([OUT_BASE, OUT_BASE + 1, OUT_BASE + 2], colOut);
  if (hidden.length <= 6) place(hidden, colHid);
  else {
    // две колонки скрытых нейронов
    place(hidden.filter((_, i) => i % 2 === 0), colHid - 22);
    place(hidden.filter((_, i) => i % 2 === 1), colHid + 22);
  }
  const val = (id) => (act ? act[id] || 0 : 0);
  const c = d.brain.conns;
  ctx.lineCap = 'round';
  for (let i = 0; i < c.length; i += 3) {
    const a = pos.get(c[i]), b = pos.get(c[i + 1]);
    if (!a || !b) continue;
    const wgt = c[i + 2];
    const signal = Math.min(1, Math.abs(val(c[i]) * wgt) / 2);
    const col = wgt >= 0 ? '111,227,192' : '255,120,110';
    ctx.strokeStyle = `rgba(${col},${(0.18 + 0.7 * signal).toFixed(2)})`;
    ctx.lineWidth = 0.8 + Math.min(3, Math.abs(wgt)) * 0.7;
    ctx.beginPath();
    if (c[i] === c[i + 1]) {
      // петля памяти
      ctx.arc(a.x, a.y - 11, 7, 0, Math.PI * 2);
    } else {
      ctx.moveTo(a.x, a.y);
      const bend = c[i] >= HID_BASE && c[i + 1] >= HID_BASE ? 26 : 0;
      ctx.quadraticCurveTo((a.x + b.x) / 2, (a.y + b.y) / 2 - bend, b.x, b.y);
    }
    ctx.stroke();
  }
  ctx.font = '11px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  for (const [id, p] of pos) {
    const v = val(id);
    const mag = Math.min(1, Math.abs(v));
    const col = v >= 0 ? `rgba(111,227,192,${0.15 + 0.85 * mag})` : `rgba(255,120,110,${0.15 + 0.85 * mag})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = '#0b1a2a';
    ctx.fill();
    ctx.fillStyle = col;
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = 'rgba(200,230,240,0.55)';
    ctx.stroke();
    ctx.fillStyle = '#cfe3ec';
    if (id < OUT_BASE) {
      ctx.textAlign = 'right';
      ctx.fillText(IN_NAMES[id] || '?', p.x - 11, p.y);
    } else if (id < HID_BASE) {
      ctx.textAlign = 'left';
      ctx.fillText(OUT_NAMES[id - OUT_BASE], p.x + 11, p.y);
    }
  }
}
