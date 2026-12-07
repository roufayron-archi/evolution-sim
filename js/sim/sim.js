// Ядро симуляции. Без DOM — работает в воркере и в Node.
import { RNG } from './rng.js';
import { World, WORLD_SIZE, GRID, CELL } from './world.js';
import { makeInitialGenome, mutate, describeGenome } from './genome.js';
import { BAL, TICKS_PER_DAY, DAYS_PER_YEAR } from './balance.js';

export const ORG_STRIDE = 6; // x, y, угол, id генома, заполненность энергией, id существа

const HB = 64;                       // корзины пространственного хеша
const HCELL = WORLD_SIZE / HB;
const SEASONS = ['Весна', 'Лето', 'Осень', 'Зима'];

export class Simulation {
  constructor(seed) {
    this.seed = seed >>> 0;
    this.rng = new RNG(this.seed);
    this.world = new World(this.rng);
    this.tick = 0;
    this.orgs = [];
    this.nextOrgId = 1;
    this.nextGenomeId = 1;
    this.genomes = new Map();
    this.newGenomes = [];
    this.deadGenomes = [];
    this.events = [];
    this.milestones = {};
    this.births = 0;
    this.deaths = 0;
    this.leafLoad = new Float32Array(GRID * GRID);
    this.sun = 0;
    this.hashStart = new Int32Array(HB * HB + 1);
    this.hashItems = new Int32Array(1024);
    this.hashCell = new Int32Array(1024);
    this._spawnFirst(false);
  }

  // --- время -------------------------------------------------------------
  timeInfo() {
    const day = Math.floor(this.tick / TICKS_PER_DAY);
    const year = Math.floor(day / DAYS_PER_YEAR);
    const dayOfYear = day % DAYS_PER_YEAR;
    const season = Math.floor(dayOfYear / (DAYS_PER_YEAR / 4));
    return { day: dayOfYear + 1, year: year + 1, season: SEASONS[season], seasonIdx: season };
  }

  _updateSun() {
    const dayPhase = (this.tick % TICKS_PER_DAY) / TICKS_PER_DAY;
    // солнце: светло ~60% суток, мягкие рассвет и закат
    const s = Math.sin(dayPhase * Math.PI * 2 - 0.35) + 0.3;
    this.sun = s > 0 ? Math.min(1, s / 1.1) : 0;
    this.yearPhase = (this.tick / (TICKS_PER_DAY * DAYS_PER_YEAR)) % 1;
  }

  // Сезонный множитель света: полушария в противофазе
  _seasonLight(lat) {
    return 1 + 0.35 * Math.sin(this.yearPhase * Math.PI * 2) * -lat - 0.15 * Math.abs(lat);
  }

  // --- геномы и существа -------------------------------------------------
  _registerGenome(g) {
    g.count = 0;
    this.genomes.set(g.id, g);
    this.newGenomes.push(g);
  }

  _addOrg(g, x, y, energy, parentId) {
    if (!this.genomes.has(g.id)) this._registerGenome(g);
    g.count++;
    const o = {
      id: this.nextOrgId++, g, x, y, vx: 0, vy: 0,
      a: this.rng.range(-Math.PI, Math.PI), va: 0,
      e: energy, age: 0,
      maxAge: BAL.lifespan * this.rng.range(0.7, 1.3),
      parentId, children: 0, dead: false,
    };
    this.orgs.push(o);
    this.births++;
    return o;
  }

  _kill(o) {
    if (o.dead) return;
    o.dead = true;
    this.deaths++;
    // вся материя тела и запаса возвращается в среду
    const i = this.world.cellAt(o.x, o.y);
    this.world.nutr[i] += o.g.buildCost + Math.max(0, o.e);
    o.e = 0;
    const g = o.g;
    if (--g.count <= 0) {
      this.genomes.delete(g.id);
      this.deadGenomes.push(g.id);
    }
  }

  // Первая клетка — на богатом веществами мелководье. Её материя берётся из среды.
  _spawnFirst(isReseed) {
    const w = this.world;
    let best = -1, bestScore = -1;
    for (let k = 0; k < 400; k++) {
      const i = this.rng.int(GRID * GRID);
      if (!w.water[i]) continue;
      const score = w.nutr[i] * (1 - Math.abs(w.depth[i] - 0.25));
      if (score > bestScore) { bestScore = score; best = i; }
    }
    if (best < 0) best = w.water.indexOf(1);
    const x = (best % GRID + 0.5) * CELL, y = (Math.floor(best / GRID) + 0.5) * CELL;
    const g = makeInitialGenome(this.nextGenomeId++);
    const energy = g.buildCost * 2;
    this._takeMatter(g.buildCost + energy);
    this._addOrg(g, x, y, energy, 0);
    if (isReseed) this._event('Жизнь угасла… но в тёплом мелководье зародилась новая клетка', 'warn');
  }

  // Изъять материю из среды равномерно (для искры жизни — материя сохраняется)
  _takeMatter(amount) {
    const n = this.world.nutr, w = this.world.water;
    let total = 0;
    for (let i = 0; i < n.length; i++) if (w[i]) total += n[i];
    if (total <= 0) return;
    const k = Math.max(0, 1 - amount / total);
    for (let i = 0; i < n.length; i++) if (w[i]) n[i] *= k;
  }

  _event(text, kind = 'milestone') {
    this.events.push({ text, kind, tick: this.tick });
  }

  _milestone(key, text) {
    if (this.milestones[key]) return;
    this.milestones[key] = this.tick;
    this._event(text, 'milestone');
  }

  // Веха засчитывается, только когда признак закрепился: его несёт заметная
  // часть популяции, а не единственный мутант-однодневка.
  _checkMilestones() {
    const n = this.orgs.length;
    if (n === 0) return;
    let leaf = 0, flag = 0, multi = 0, p6 = 0, p10 = 0, bush = 0, swim = 0;
    for (const o of this.orgs) {
      const g = o.g;
      if (g.nLeaf > 0) leaf++;
      if (g.nFlag > 0) flag++;
      if (g.nCell >= 3) multi++;
      if (g.geom.length >= 6) p6++;
      if (g.geom.length >= 10) p10++;
      if (g.nLeaf >= 3 && g.nFlag === 0) bush++;
      if (g.nFlag >= 2 && g.nLeaf === 0) swim++;
    }
    const need = Math.max(15, n * 0.03);
    if (leaf >= need) this._milestone('leaf', 'Первый лист: жизнь научилась ловить солнце');
    if (flag >= need) this._milestone('flag', 'Первый жгутик: жизнь начала двигаться');
    if (multi >= need) this._milestone('multi', 'Первые многоклеточные');
    if (bush >= need) this._milestone('bush', 'Первые «водоросли» с тремя листьями');
    if (swim >= need) this._milestone('swimmer', 'Первые пловцы с несколькими жгутиками');
    if (p6 >= need) this._milestone('complex6', 'Существа из 6 частей');
    if (p10 >= need) this._milestone('complex10', 'Существа из 10 частей');
  }

  // --- шаг симуляции -----------------------------------------------------
  step() {
    const w = this.world, orgs = this.orgs, rng = this.rng;
    this.tick++;
    this._updateSun();
    if (this.tick % BAL.diffuseEvery === 0) w.diffuse();

    // нагрузка листьев на клетку сетки — для затенения
    const load = this.leafLoad;
    load.fill(0);
    for (let k = 0; k < orgs.length; k++) {
      const o = orgs[k];
      if (o.g.leafArea > 0) load[w.cellAt(o.x, o.y)] += o.g.leafArea;
    }

    const nutr = w.nutr;
    const n0 = orgs.length;
    for (let k = 0; k < n0; k++) {
      const o = orgs[k];
      if (o.dead) continue;
      const g = o.g;
      const gi = w.cellAt(o.x, o.y);
      const inWater = w.water[gi] === 1;
      o.age++;

      // питание
      let gain = 0;
      if (inWater) {
        const N = nutr[gi];
        if (g.cellArea > 0) gain += BAL.osmo * g.cellArea * N / (N + BAL.osmoK);
        if (g.leafArea > 0 && this.sun > 0) {
          const light = this.sun * w.lightF[gi] * this._seasonLight(w.lat[(gi / GRID) | 0]);
          const share = load[gi] > BAL.leafCap ? BAL.leafCap / load[gi] : 1;
          gain += BAL.photo * g.leafArea * light * share * N / (N + BAL.photoK);
        }
        if (gain > N * 0.5) gain = N * 0.5;
        nutr[gi] -= gain;
        o.e += gain;
      }

      // поддержание (дыхание возвращает материю в среду)
      let pay = g.upkeep * (inWater ? 1 : BAL.landUpkeepMul);
      if (pay > o.e) pay = o.e;
      o.e -= pay;
      nutr[gi] += pay;
      if (o.e <= 1e-6 || o.age > o.maxAge) { this._kill(o); continue; }

      // движение
      if (g.nFlag > 0 && inWater) {
        const ca = Math.cos(o.a), sa = Math.sin(o.a);
        const kf = BAL.thrust / g.mass;
        o.vx += (g.tx * ca - g.ty * sa) * kf;
        o.vy += (g.tx * sa + g.ty * ca) * kf;
        o.va += g.torque * BAL.torque / g.inertia;
      }
      o.va += (rng.float() - 0.5) * g.wander;
      o.va *= 0.8;
      o.a += o.va;
      const drag = BAL.drag;
      o.vx = o.vx * drag + w.flowX[gi] * (1 - drag);
      o.vy = o.vy * drag + w.flowY[gi] * (1 - drag);
      const sp = Math.hypot(o.vx, o.vy);
      if (sp > BAL.maxSpeed) { o.vx *= BAL.maxSpeed / sp; o.vy *= BAL.maxSpeed / sp; }
      const nx = o.x + o.vx, ny = o.y + o.vy;
      if (w.isWaterAt(nx, ny) || !inWater) {
        o.x = Math.min(WORLD_SIZE - 0.01, Math.max(0, nx));
        o.y = Math.min(WORLD_SIZE - 0.01, Math.max(0, ny));
      } else {
        o.vx *= -0.4; o.vy *= -0.4;
      }

      // деление
      if (o.age > BAL.minDivideAge && o.e >= g.buildCost * (1 + g.splitAt)) {
        this._divide(o);
      }
    }

    this._collide();

    // убрать мёртвых
    let j = 0;
    for (let k = 0; k < orgs.length; k++) {
      if (!orgs[k].dead) orgs[j++] = orgs[k];
    }
    orgs.length = j;

    if (orgs.length === 0) this._spawnFirst(true);
    if (this.tick % 150 === 0) this._checkMilestones();
    if (orgs.length >= 100) this._milestone('pop100', 'Сотня живых существ');
    if (orgs.length >= 1000) this._milestone('pop1000', 'Тысяча живых существ');
  }

  _divide(o) {
    const g = o.g, rng = this.rng;
    const cg = rng.chance(g.mutRate) ? mutate(g, rng, this.nextGenomeId++) : g;
    const cost = cg.buildCost;
    if (o.e <= cost * 1.05) return;
    for (let t = 0; t < 4; t++) {
      const ang = rng.range(-Math.PI, Math.PI);
      const dist = g.hitR + cg.hitR + 0.2;
      const px = o.x + Math.cos(ang) * dist, py = o.y + Math.sin(ang) * dist;
      if (!this.world.isWaterAt(px, py)) continue;
      const rest = o.e - cost;
      const ce = rest * g.childShare;
      o.e = rest - ce;
      o.children++;
      const c = this._addOrg(cg, px, py, ce, o.id);
      c.a = o.a + rng.gauss() * 0.5;
      return;
    }
  }

  // Мягкое расталкивание через пространственный хеш (сортировка подсчётом)
  _collide() {
    const orgs = this.orgs, n = orgs.length;
    if (this.hashItems.length < n) {
      this.hashItems = new Int32Array(n * 2);
      this.hashCell = new Int32Array(n * 2);
    }
    const start = this.hashStart, items = this.hashItems, cellOf = this.hashCell;
    start.fill(0);
    for (let k = 0; k < n; k++) {
      const o = orgs[k];
      let hx = (o.x / HCELL) | 0, hy = (o.y / HCELL) | 0;
      if (hx >= HB) hx = HB - 1; if (hy >= HB) hy = HB - 1;
      const c = hy * HB + hx;
      cellOf[k] = c;
      start[c + 1]++;
    }
    for (let c = 0; c < HB * HB; c++) start[c + 1] += start[c];
    const fill = this._hashFill || (this._hashFill = new Int32Array(HB * HB));
    fill.set(start.subarray(0, HB * HB));
    for (let k = 0; k < n; k++) items[fill[cellOf[k]]++] = k;

    for (let k = 0; k < n; k++) {
      const a = orgs[k];
      if (a.dead) continue;
      const c = cellOf[k];
      const hx = c % HB, hy = (c / HB) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = hy + dy;
        if (yy < 0 || yy >= HB) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = hx + dx;
          if (xx < 0 || xx >= HB) continue;
          const cc = yy * HB + xx;
          for (let m = start[cc]; m < start[cc + 1]; m++) {
            const idx = items[m];
            if (idx <= k) continue;
            const b = orgs[idx];
            if (b.dead) continue;
            const ddx = b.x - a.x, ddy = b.y - a.y;
            const minD = a.g.hitR + b.g.hitR;
            const d2 = ddx * ddx + ddy * ddy;
            if (d2 >= minD * minD || d2 < 1e-8) continue;
            const d = Math.sqrt(d2);
            const push = (minD - d) * 0.25 / d;
            const ma = a.g.mass, mb = b.g.mass, tot = ma + mb;
            const pa = push * mb / tot * 2, pb = push * ma / tot * 2;
            const ax = a.x - ddx * pa, ay = a.y - ddy * pa;
            const bx = b.x + ddx * pb, by = b.y + ddy * pb;
            if (this.world.isWaterAt(ax, ay)) { a.x = ax; a.y = ay; }
            if (this.world.isWaterAt(bx, by)) { b.x = bx; b.y = by; }
          }
        }
      }
    }
  }

  // --- данные наружу -----------------------------------------------------
  stats() {
    let leafy = 0, motile = 0, multi = 0, parts = 0, maxParts = 0, orgMatter = 0;
    for (const o of this.orgs) {
      const g = o.g;
      if (g.nLeaf > 0) leafy++;
      if (g.nFlag > 0) motile++;
      if (g.nCell >= 3) multi++;
      parts += g.geom.length;
      if (g.geom.length > maxParts) maxParts = g.geom.length;
      orgMatter += g.buildCost + o.e;
    }
    let envMatter = 0;
    for (let i = 0; i < this.world.nutr.length; i++) envMatter += this.world.nutr[i];
    const n = this.orgs.length;
    return {
      tick: this.tick, pop: n, genomes: this.genomes.size,
      leafy, motile, multi,
      avgParts: n ? parts / n : 0, maxParts,
      births: this.births, deaths: this.deaths,
      orgMatter, envMatter, sun: this.sun,
      ...this.timeInfo(),
    };
  }

  // Плоский буфер существ для отрисовки
  packOrgs() {
    const n = this.orgs.length;
    const buf = new Float32Array(n * ORG_STRIDE);
    for (let k = 0; k < n; k++) {
      const o = this.orgs[k], b = k * ORG_STRIDE;
      buf[b] = o.x; buf[b + 1] = o.y; buf[b + 2] = o.a;
      buf[b + 3] = o.g.id;
      buf[b + 4] = Math.min(1, o.e / (o.g.buildCost * (1 + o.g.splitAt)));
      buf[b + 5] = o.id;
    }
    return buf;
  }

  takeGenomeChanges() {
    // геном мог родиться и умереть между снимками — не отправляем его вовсе
    const born = [];
    for (const g of this.newGenomes) if (g.count > 0) born.push(describeGenome(g));
    const dead = this.deadGenomes.filter((id) => !this.newGenomes.some((g) => g.id === id));
    this.newGenomes = [];
    this.deadGenomes = [];
    return { born, dead };
  }

  orgDetails(id) {
    const o = this.orgs.find((x) => x.id === id);
    if (!o) return null;
    return {
      id: o.id, genomeId: o.g.id, gen: o.g.gen, parentId: o.parentId,
      energy: o.e, energyMax: o.g.buildCost * (1 + o.g.splitAt),
      age: o.age, maxAge: o.maxAge, children: o.children,
      relatives: o.g.count, x: o.x, y: o.y,
      speed: Math.hypot(o.vx, o.vy) * 30,
    };
  }

  takeEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }
}
