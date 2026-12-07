// Процедурная отрисовка существ из частей.

export const PART_CELL = 0, PART_LEAF = 1, PART_FLAG = 2;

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
  // цвет точки при отдалении: листва делает существо зеленее
  const leafy = d.nLeaf / (d.nLeaf + d.nCell + d.nFlag);
  d.cDot = leafy > 0.4 ? `hsl(${leafH},65%,${48}%)` : `hsl(${h},${s}%,62%)`;
  return d;
}

// Рисует существо в локальных координатах (вызывающий уже сделал translate/rotate)
export function drawCreature(ctx, d, time, phase, energy) {
  const p = d.parts, n = p.length / 5;
  // жгутики — снизу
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
    ctx.strokeStyle = d.cCoreDark;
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
}

// Отдельная картинка существа для инспектора, вписанная в canvas
export function drawPortrait(canvas, d, time) {
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const grad = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w * 0.7);
  grad.addColorStop(0, 'rgba(40,120,150,0.55)');
  grad.addColorStop(1, 'rgba(8,26,50,0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  const scale = (Math.min(w, h) * 0.42) / d.radius;
  ctx.translate(w / 2, h / 2);
  ctx.scale(scale, scale);
  ctx.rotate(-Math.PI / 2);
  drawCreature(ctx, d, time, 0, 0.6);
}
