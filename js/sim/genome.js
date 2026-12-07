// Геном: тело — дерево частей. Мутации добавляют/удаляют/меняют части и параметры.
import { BAL } from './balance.js';

export const PART = { CELL: 0, LEAF: 1, FLAGELLUM: 2 };
export const PART_NAMES = ['клетка', 'лист', 'жгутик'];

// r — базовый радиус, mass — масса на единицу (размер²), upkeep — множитель поддержания
export const PART_DEF = [
  { r: 1.0, mass: 1.0, upkeep: 1.0 },  // клетка
  { r: 1.0, mass: 0.45, upkeep: 0.7 }, // лист
  { r: 0.8, mass: 0.3, upkeep: 2.2 },  // жгутик
];

export const MAX_PARTS = 12;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function makeInitialGenome(id) {
  return compile({
    id, parentId: 0, gen: 0,
    parts: [{ t: PART.CELL, p: -1, a: 0, s: 1 }],
    hue: 0.5, sat: 0.55,
    size: 1.3,
    mutRate: 0.07,
    splitAt: 0.8,
    childShare: 0.5,
    wander: 0.04,
  });
}

// Вычисляет геометрию и производные параметры тела
export function compile(g) {
  const geom = [];
  let mass = 0, upkeep = 0, cellArea = 0, leafArea = 0;
  let tx = 0, ty = 0, torque = 0, radius = 0, inertia = 0;
  let nCell = 0, nLeaf = 0, nFlag = 0;
  for (let i = 0; i < g.parts.length; i++) {
    const p = g.parts[i];
    const def = PART_DEF[p.t];
    const r = def.r * p.s * g.size;
    let x = 0, y = 0;
    if (p.p >= 0) {
      const par = geom[p.p];
      const dist = par.r + r * (p.t === PART.FLAGELLUM ? 0.15 : 0.8);
      x = par.x + Math.cos(p.a) * dist;
      y = par.y + Math.sin(p.a) * dist;
    }
    geom.push({ t: p.t, x, y, r, a: p.a });
    const m = def.mass * p.s * p.s * g.size * g.size;
    mass += m;
    upkeep += m * def.upkeep;
    if (p.t === PART.CELL) { cellArea += Math.PI * r * r; nCell++; }
    else if (p.t === PART.LEAF) { leafArea += Math.PI * r * r * 0.6; nLeaf++; }
    else if (p.t === PART.FLAGELLUM) {
      // жгутик толкает тело от себя
      const f = p.s * g.size;
      const fx = -Math.cos(p.a) * f, fy = -Math.sin(p.a) * f;
      tx += fx; ty += fy;
      torque += x * fy - y * fx;
      nFlag++;
    }
    const reach = Math.hypot(x, y) + (p.t === PART.FLAGELLUM ? r * 2.2 : r);
    if (reach > radius) radius = reach;
    inertia += m * (x * x + y * y + r * r * 0.5);
  }
  g.geom = geom;
  g.mass = mass;
  g.buildCost = mass * BAL.buildCost;
  g.upkeep = upkeep * BAL.upkeep;
  g.cellArea = cellArea;
  g.leafArea = leafArea;
  g.tx = tx; g.ty = ty; g.torque = torque;
  g.inertia = Math.max(inertia, 0.1);
  g.radius = radius;
  g.hitR = Math.max(geom[0].r, radius * 0.75);
  g.nCell = nCell; g.nLeaf = nLeaf; g.nFlag = nFlag;
  return g;
}

function cloneGenome(g, id) {
  return {
    id, parentId: g.id, gen: g.gen + 1,
    parts: g.parts.map((p) => ({ t: p.t, p: p.p, a: p.a, s: p.s })),
    hue: g.hue, sat: g.sat, size: g.size, mutRate: g.mutRate,
    splitAt: g.splitAt, childShare: g.childShare, wander: g.wander,
  };
}

function hasChildren(parts, i) {
  for (let j = 0; j < parts.length; j++) if (parts[j].p === i) return true;
  return false;
}

function randomPartType(rng) {
  const r = rng.float();
  return r < 0.4 ? PART.CELL : r < 0.75 ? PART.LEAF : PART.FLAGELLUM;
}

// Угол крепления: наружу от родителя, с разбросом
function outwardAngle(parts, pi, rng) {
  const par = parts[pi];
  if (par.p < 0) return rng.range(-Math.PI, Math.PI);
  return par.a + rng.gauss() * 0.9;
}

export function mutate(src, rng, newId) {
  const g = cloneGenome(src, newId);
  // цвет дрейфует всегда — родословные расходятся по цвету
  g.hue = (g.hue + rng.gauss() * 0.03 + 1) % 1;
  const count = 1 + (rng.chance(0.35) ? 1 : 0) + (rng.chance(0.1) ? 1 : 0);
  for (let k = 0; k < count; k++) {
    const r = rng.float();
    const parts = g.parts;
    if (r < 0.32) {
      // параметры
      switch (rng.int(6)) {
        case 0: g.size = clamp(g.size * (1 + rng.gauss() * 0.1), 0.7, 3.0); break;
        case 1: g.mutRate = clamp(g.mutRate * (1 + rng.gauss() * 0.2), 0.03, 0.7); break;
        case 2: g.splitAt = clamp(g.splitAt + rng.gauss() * 0.2, 0.2, 3.0); break;
        case 3: g.childShare = clamp(g.childShare + rng.gauss() * 0.08, 0.15, 0.85); break;
        case 4: g.wander = clamp(g.wander + rng.gauss() * 0.02, 0, 0.25); break;
        case 5: g.sat = clamp(g.sat + rng.gauss() * 0.1, 0.2, 0.9); break;
      }
    } else if (r < 0.58) {
      if (parts.length < MAX_PARTS) {
        // новые части крепятся только к клеткам
        const cells = [];
        for (let i = 0; i < parts.length; i++) if (parts[i].t === PART.CELL) cells.push(i);
        const pi = rng.pick(cells);
        parts.push({ t: randomPartType(rng), p: pi, a: outwardAngle(parts, pi, rng), s: rng.range(0.7, 1.1) });
      }
    } else if (r < 0.7) {
      // удалить концевую часть
      const leaves = [];
      for (let i = 1; i < parts.length; i++) if (!hasChildren(parts, i)) leaves.push(i);
      if (leaves.length) {
        const idx = rng.pick(leaves);
        parts.splice(idx, 1);
        for (const p of parts) if (p.p > idx) p.p--;
      }
    } else if (r < 0.8) {
      // сменить тип части (не корня; часть с потомками остаётся клеткой)
      if (parts.length > 1) {
        const i = 1 + rng.int(parts.length - 1);
        if (!hasChildren(parts, i)) parts[i].t = randomPartType(rng);
      }
    } else if (r < 0.9) {
      if (parts.length > 1) {
        const p = parts[1 + rng.int(parts.length - 1)];
        p.s = clamp(p.s * (1 + rng.gauss() * 0.15), 0.5, 1.6);
      }
    } else {
      if (parts.length > 1) {
        const p = parts[1 + rng.int(parts.length - 1)];
        p.a += rng.gauss() * 0.4;
      }
    }
  }
  return compile(g);
}

// Компактное описание генома для главного потока (отрисовка/инспектор)
export function describeGenome(g) {
  const parts = [];
  for (const p of g.geom) parts.push(p.t, p.x, p.y, p.r, p.a);
  return {
    id: g.id, parentId: g.parentId, gen: g.gen,
    hue: g.hue, sat: g.sat, size: g.size,
    mutRate: g.mutRate, splitAt: g.splitAt, childShare: g.childShare, wander: g.wander,
    parts, radius: g.radius,
    nCell: g.nCell, nLeaf: g.nLeaf, nFlag: g.nFlag,
    mass: g.mass, upkeep: g.upkeep,
  };
}
