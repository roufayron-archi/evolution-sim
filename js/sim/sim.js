// Ядро симуляции. Без DOM — работает в воркере и в Node.
import { RNG } from './rng.js';
import { World, WORLD_SIZE, GRID, CELL } from './world.js';
import { makeInitialGenome, mutate, describeGenome, geneticDistance } from './genome.js';
import { IN, OUT, evalBrain } from './brain.js';
import { BAL, TICKS_PER_DAY, DAYS_PER_YEAR } from './balance.js';

// x, y, угол, id генома, заполненность энергией, id существа, флаги (1 — ест, 2 — ранено)
export const ORG_STRIDE = 7;

const HB = 64;                       // корзины пространственного хеша
const HCELL = WORLD_SIZE / HB;
const SEASONS = ['Весна', 'Лето', 'Осень', 'Зима'];
const PI = Math.PI, TAU = Math.PI * 2;
// своя ячейка и 4 соседа «вперёд» — каждая пара проверяется один раз
const FWD_X = [0, 1, -1, 0, 1], FWD_Y = [0, 0, 1, 1, 1];

const wrapAngle = (a) => {
  a = (a + PI) % TAU;
  if (a < 0) a += TAU;
  return a - PI;
};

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
    this.kills = 0;
    this.leafLoad = new Float32Array(GRID * GRID);
    this.sun = 0;
    this.yearPhase = 0;
    this.hashStart = new Int32Array(HB * HB + 1);
    this.hashFill = new Int32Array(HB * HB);
    this.hashItems = new Int32Array(1024);
    this.hashCell = new Int32Array(1024);
    this.hashN = 0;
    this._spawnFirst(false);
    this._collide();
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
    const s = Math.sin(dayPhase * TAU - 0.35) + 0.3;
    this.sun = s > 0 ? Math.min(1, s / 1.1) : 0;
    this.yearPhase = (this.tick / (TICKS_PER_DAY * DAYS_PER_YEAR)) % 1;
  }

  // Сезонный множитель света: полушария в противофазе
  _seasonLight(lat) {
    return 1 + 0.35 * Math.sin(this.yearPhase * TAU) * -lat - 0.15 * Math.abs(lat);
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
      a: this.rng.range(-PI, PI), va: 0,
      e: energy, body: g.buildCost, age: 0,
      maxAge: BAL.lifespan * this.rng.range(0.7, 1.3),
      parentId, children: 0, dead: false,
      pain: 0, flags: 0,
      inSun: 0, inPlant: 0, inMeat: 0,
      // мозг только у тех, кто может им пользоваться
      act: g.nFlag > 0 || g.nMouth > 0 ? new Float32Array(g.brain.size) : null,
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
    this.world.nutr[i] += Math.max(0, o.body) + Math.max(0, o.e);
    o.e = 0; o.body = 0;
    const g = o.g;
    if (--g.count <= 0) {
      this.genomes.delete(g.id);
      this.deadGenomes.push(g.id);
    }
  }

  // Отнять материю у существа (укус, шипы). Возвращает, сколько отнято.
  _damage(o, amount) {
    const total = o.body + o.e;
    if (total <= 0) return 0;
    const take = Math.min(amount, total);
    const k = 1 - take / total;
    o.body *= k;
    o.e *= k;
    o.pain = 1;
    if (o.body < o.g.buildCost * 0.15) { this._kill(o); this.kills++; }
    return take;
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
    const c = this._census();
    const need = Math.max(15, n * 0.03);
    const few = Math.max(8, n * 0.01);   // для редких, но важных ролей
    if (c.leafy >= need) this._milestone('leaf', 'Первый лист: жизнь научилась ловить солнце');
    if (c.motile >= need) this._milestone('flag', 'Первый жгутик: жизнь начала двигаться');
    if (c.multi >= need) this._milestone('multi', 'Первые многоклеточные');
    if (c.bush >= need) this._milestone('bush', 'Первые «водоросли» с тремя листьями');
    if (c.mouths >= need) this._milestone('mouth', 'Первые рты: жизнь начала есть жизнь');
    if (c.grazers >= few) this._milestone('grazer', 'Первые травоядные');
    if (c.predators >= few) this._milestone('predator', 'Первые хищники');
    if (c.eyes >= need) this._milestone('eye', 'Первые глаза');
    if (c.spikes >= need) this._milestone('spike', 'Первые шипы: началась гонка вооружений');
    if (c.smelling >= few) this._milestone('smell', 'Первые охотники по чутью: мозг ведёт к добыче');
    if (c.seeing >= few) this._milestone('brain', 'Первые зрячие: движение по зрению');
    if (c.hidden >= few) this._milestone('hidden', 'Первые промежуточные нейроны');
    if (c.memory >= few) this._milestone('memory', 'Первая память: петля в мозге');
    if (c.p6 >= need) this._milestone('complex6', 'Существа из 6 частей');
    if (c.p10 >= need) this._milestone('complex10', 'Существа из 10 частей');
  }

  _census() {
    const c = {
      leafy: 0, motile: 0, multi: 0, bush: 0, mouths: 0, eyes: 0, spikes: 0,
      grazers: 0, predators: 0, seeing: 0, smelling: 0, hidden: 0, memory: 0, p6: 0, p10: 0,
      brains: 0, parts: 0, maxParts: 0,
    };
    for (const o of this.orgs) {
      const g = o.g, b = g.brain, np = g.geom.length;
      if (g.nLeaf > 0) c.leafy++;
      if (g.nFlag > 0) c.motile++;
      if (g.nCell >= 3) c.multi++;
      if (g.nLeaf >= 3 && g.nFlag === 0) c.bush++;
      if (g.nMouth > 0) c.mouths++;
      if (g.nEye > 0) c.eyes++;
      if (g.nSpike > 0) c.spikes++;
      const role = roleOf(o);
      if (role === 'grazer') c.grazers++;
      else if (role === 'predator') c.predators++;
      if (o.act && b.conns.length > 0) c.brains++;
      if (o.act && g.nFlag > 0 && b.usesVision) {
        if (g.nEye > 0) c.seeing++;
        else if (g.nMouth > 0) c.smelling++;
      }
      if (o.act && b.nHidden > 0) c.hidden++;
      if (o.act && b.memory) c.memory++;
      if (np >= 6) c.p6++;
      if (np >= 10) c.p10++;
      c.parts += np;
      if (np > c.maxParts) c.maxParts = np;
    }
    return c;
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
      o.pain *= 0.9;
      o.flags = o.pain > 0.3 ? 2 : 0;

      // питание из среды
      let gain = 0;
      let light = 0;
      if (inWater) {
        const N = nutr[gi];
        if (g.cellArea > 0) gain += BAL.osmo * g.cellArea * N / (N + BAL.osmoK);
        light = this.sun * w.lightF[gi] * this._seasonLight(w.lat[(gi / GRID) | 0]);
        if (g.leafArea > 0 && light > 0) {
          const share = load[gi] > BAL.leafCap ? BAL.leafCap / load[gi] : 1;
          gain += BAL.photo * g.leafArea * light * share * N / (N + BAL.photoK);
        }
        if (gain > N * 0.5) gain = N * 0.5;
        nutr[gi] -= gain;
        o.e += gain;
        o.inSun += gain;
      }

      // мозг
      let turn = 0, thrust = 1, eat = true;
      const act = o.act;
      if (act) {
        const b = g.brain;
        if (b.conns.length > 0) {
          if (b.usesVision && (this.tick + o.id) % BAL.senseEvery === 0) this._sense(o);
          const full = g.buildCost * (1 + g.splitAt);
          act[IN.BIAS] = 1;
          act[IN.ENERGY] = Math.min(1, o.e / full);
          act[IN.HEALTH] = o.body / g.buildCost;
          act[IN.PAIN] = o.pain;
          act[IN.LIGHT] = this.sun;
          act[IN.NUTR] = Math.min(1, nutr[gi] / 2);
          act[IN.WATER] = inWater ? 1 : 0;
          evalBrain(b, act);
          turn = act[OUT.TURN];
          thrust = 1 + act[OUT.THRUST];
          eat = act[OUT.EAT] > -0.3;
        }
      }

      // укусы
      if (g.nMouth > 0 && eat && (this.tick + o.id) % 2 === 0) {
        this._eat(o);
        if (o.dead) continue;
      }

      // поддержание (дыхание возвращает материю в среду)
      let pay = g.upkeep * (inWater ? 1 : BAL.landUpkeepMul);
      if (g.nFlag > 0) pay += BAL.moveCost * g.nFlag * thrust * thrust * 0.5;
      if (pay > o.e) pay = o.e;
      o.e -= pay;
      nutr[gi] += pay;
      // заживление за счёт запаса
      if (o.body < g.buildCost && o.e > 0) {
        const heal = Math.min(BAL.regen * g.buildCost, o.e * 0.5, g.buildCost - o.body);
        o.body += heal; o.e -= heal;
      }
      if (o.e <= 1e-6 || o.age > o.maxAge) { this._kill(o); continue; }

      // движение
      if (g.nFlag > 0 && inWater) {
        const ca = Math.cos(o.a), sa = Math.sin(o.a);
        const kf = BAL.thrust * thrust / g.mass;
        o.vx += (g.tx * ca - g.ty * sa) * kf;
        o.vy += (g.tx * sa + g.ty * ca) * kf;
        o.va += g.torque * BAL.torque * thrust / g.inertia + turn * BAL.turn;
      }
      o.va += (rng.float() - 0.5) * g.wander;
      o.va *= 0.8;
      o.a = wrapAngle(o.a + o.va);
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
      if (o.age > BAL.minDivideAge && o.e >= g.buildCost * (1 + g.splitAt) && o.body >= g.buildCost * 0.9) {
        this._divide(o);
      }
    }

    // убрать мёртвых
    let j = 0;
    for (let k = 0; k < orgs.length; k++) {
      if (!orgs[k].dead) orgs[j++] = orgs[k];
    }
    orgs.length = j;

    if (orgs.length === 0) this._spawnFirst(true);
    this._collide(); // заодно строит хеш для следующего тика
    if (this.tick % 150 === 0) this._checkMilestones();
    if (orgs.length >= 100) this._milestone('pop100', 'Сотня живых существ');
    if (orgs.length >= 1000) this._milestone('pop1000', 'Тысяча живых существ');
  }

  // Чувства: ближайший «чужой» и ближайший «свой».
  // Вблизи — чутьё во все стороны (без глаз), дальше — только в конусах глаз.
  _sense(o) {
    const g = o.g, act = o.act;
    const S2 = BAL.smellRange * BAL.smellRange;
    const R = Math.max(BAL.smellRange, g.eyeRange), R2 = R * R;
    const orgs = this.orgs, start = this.hashStart, items = this.hashItems;
    let bestO = null, bestOD = R2, bestOA = 0;
    let bestK = null, bestKD = R2, bestKA = 0;
    let crowd = 0;
    const half = BAL.eyeFov / 2;
    const hx0 = Math.max(0, ((o.x - R) / HCELL) | 0), hx1 = Math.min(HB - 1, ((o.x + R) / HCELL) | 0);
    const hy0 = Math.max(0, ((o.y - R) / HCELL) | 0), hy1 = Math.min(HB - 1, ((o.y + R) / HCELL) | 0);
    for (let hy = hy0; hy <= hy1; hy++) {
      for (let hx = hx0; hx <= hx1; hx++) {
        const c = hy * HB + hx;
        for (let m = start[c]; m < start[c + 1]; m++) {
          const b = orgs[items[m]];
          if (!b || b === o || b.dead) continue;
          const dx = b.x - o.x, dy = b.y - o.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > R2) continue;
          const rel = wrapAngle(Math.atan2(dy, dx) - o.a);
          let seen = d2 < S2;
          if (!seen) for (const e of g.eyes) {
            if (d2 < e.range * e.range && Math.abs(wrapAngle(rel - e.a)) < half) { seen = true; break; }
          }
          if (!seen) continue;
          crowd++;
          if (isKin(g, b.g)) {
            if (d2 < bestKD) { bestKD = d2; bestK = b; bestKA = rel; }
          } else if (d2 < bestOD) { bestOD = d2; bestO = b; bestOA = rel; }
        }
      }
    }
    if (bestO) {
      act[IN.O_ANGLE] = wrapAngle(bestOA - g.heading) / PI;
      act[IN.O_CLOSE] = 1 - Math.sqrt(bestOD) / R;
      act[IN.O_SIZE] = Math.max(-1, Math.min(1, Math.log2(bestO.g.mass / g.mass) / 2));
      act[IN.O_PLANT] = bestO.g.plantness;
      act[IN.O_MOUTH] = bestO.g.nMouth > 0 ? 1 : 0;
    } else {
      act[IN.O_ANGLE] = 0; act[IN.O_CLOSE] = 0; act[IN.O_SIZE] = 0; act[IN.O_PLANT] = 0; act[IN.O_MOUTH] = 0;
    }
    if (bestK) {
      act[IN.K_ANGLE] = wrapAngle(bestKA - g.heading) / PI;
      act[IN.K_CLOSE] = 1 - Math.sqrt(bestKD) / R;
    } else {
      act[IN.K_ANGLE] = 0; act[IN.K_CLOSE] = 0;
    }
    act[IN.CROWD] = Math.min(1, crowd / 8);
  }

  // Укус: каждый рот кусает одного касающегося «чужого»
  _eat(o) {
    const g = o.g, w = this.world;
    const ca = Math.cos(o.a), sa = Math.sin(o.a);
    const orgs = this.orgs, start = this.hashStart, items = this.hashItems;
    let bit = false;
    for (const mo of g.mouths) {
      const mx = o.x + mo.x * ca - mo.y * sa, my = o.y + mo.x * sa + mo.y * ca;
      let hx = (mx / HCELL) | 0, hy = (my / HCELL) | 0;
      let target = null;
      for (let yy = Math.max(0, hy - 1); yy <= Math.min(HB - 1, hy + 1) && !target; yy++) {
        for (let xx = Math.max(0, hx - 1); xx <= Math.min(HB - 1, hx + 1) && !target; xx++) {
          const c = yy * HB + xx;
          for (let m = start[c]; m < start[c + 1]; m++) {
            const b = orgs[items[m]];
            if (!b || b === o || b.dead || b.g === g) continue;
            const dx = b.x - mx, dy = b.y - my, rr = mo.r + b.g.hitR;
            if (dx * dx + dy * dy > rr * rr) continue;
            if (isKin(g, b.g)) continue;
            target = b;
            break;
          }
        }
      }
      if (!target) continue;
      const b = target;
      // напор даёт движение: сидячий рот кусает слабо
      const push = g.nFlag > 0 ? 1 : BAL.sessileBite;
      const bite = 2 * BAL.bite * push * mo.r * mo.r / (1 + BAL.spikeBlock * b.g.spikeLevel);
      const bx = b.x, by = b.y;
      const taken = this._damage(b, bite);
      const p = b.g.plantness;
      const match = (1 - g.diet) * p + g.diet * (1 - p);
      const eff = BAL.eatEffMin + (BAL.eatEffMax - BAL.eatEffMin) * match;
      o.e += taken * eff;
      w.nutr[w.cellAt(bx, by)] += taken * (1 - eff);
      if (p > 0.3) o.inPlant += taken * eff; else o.inMeat += taken * eff;
      bit = true;
      if (b.g.spikeLevel > 0) {
        const hurt = this._damage(o, BAL.spikeDamage * b.g.spikeLevel);
        w.nutr[w.cellAt(o.x, o.y)] += hurt;
        if (o.dead) return;
      }
    }
    // попытка укуса стоит сил
    const cost = Math.min(o.e, 2 * BAL.biteCost * g.nMouth);
    o.e -= cost;
    w.nutr[w.cellAt(o.x, o.y)] += cost;
    if (bit) o.flags |= 1;
  }

  _divide(o) {
    const g = o.g, rng = this.rng;
    const cg = rng.chance(g.mutRate) ? mutate(g, rng, this.nextGenomeId++) : g;
    const cost = cg.buildCost;
    if (o.e <= cost * 1.05) return;
    for (let t = 0; t < 4; t++) {
      const ang = rng.range(-PI, PI);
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

  // Мягкое расталкивание через пространственный хеш (сортировка подсчётом).
  // Хеш остаётся до следующего тика — им пользуются зрение и укусы.
  _collide() {
    const orgs = this.orgs, n = orgs.length;
    if (this.hashItems.length < n) {
      this.hashItems = new Int32Array(n * 2);
      this.hashCell = new Int32Array(n * 2);
    }
    const start = this.hashStart, items = this.hashItems, cellOf = this.hashCell, fill = this.hashFill;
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
    fill.set(start.subarray(0, HB * HB));
    for (let k = 0; k < n; k++) items[fill[cellOf[k]]++] = k;
    this.hashN = n;

    // плоские массивы — без обращений к объектам во внутреннем цикле
    if (!this.px || this.px.length < n) {
      const cap = Math.max(1024, n * 2);
      this.px = new Float64Array(cap); this.py = new Float64Array(cap);
      this.pr = new Float64Array(cap); this.pm = new Float64Array(cap);
    }
    const px = this.px, py = this.py, pr = this.pr, pm = this.pm;
    for (let k = 0; k < n; k++) {
      const o = orgs[k];
      px[k] = o.x; py[k] = o.y; pr[k] = o.g.hitR; pm[k] = o.g.mass;
    }
    const water = this.world.water;
    const isWater = (x, y) => {
      if (x < 0 || y < 0 || x >= WORLD_SIZE || y >= WORLD_SIZE) return false;
      return water[((y / CELL) | 0) * GRID + ((x / CELL) | 0)] === 1;
    };
    for (let k = 0; k < n; k++) {
      const c = cellOf[k];
      const hx = c % HB, hy = (c / HB) | 0;
      const ar = pr[k];
      for (let f = 0; f < 5; f++) {
        const xx = hx + FWD_X[f], yy = hy + FWD_Y[f];
        if (xx < 0 || xx >= HB || yy >= HB) continue;
        const cc = yy * HB + xx;
        for (let m = start[cc]; m < start[cc + 1]; m++) {
          const idx = items[m];
          if (f === 0 && idx <= k) continue;
          const ddx = px[idx] - px[k], ddy = py[idx] - py[k];
          const minD = ar + pr[idx];
          const d2 = ddx * ddx + ddy * ddy;
          if (d2 >= minD * minD || d2 < 1e-8) continue;
          const d = Math.sqrt(d2);
          const push = (minD - d) * 0.25 / d;
          const ma = pm[k], mb = pm[idx], tot = ma + mb;
          const pa = push * mb / tot * 2, pb = push * ma / tot * 2;
          const ax = px[k] - ddx * pa, ay = py[k] - ddy * pa;
          const bx = px[idx] + ddx * pb, by = py[idx] + ddy * pb;
          if (isWater(ax, ay)) { px[k] = ax; py[k] = ay; }
          if (isWater(bx, by)) { px[idx] = bx; py[idx] = by; }
        }
      }
    }
    for (let k = 0; k < n; k++) { orgs[k].x = px[k]; orgs[k].y = py[k]; }
  }

  // --- данные наружу -----------------------------------------------------
  stats() {
    const c = this._census();
    let orgMatter = 0;
    for (const o of this.orgs) orgMatter += o.body + o.e;
    let envMatter = 0;
    for (let i = 0; i < this.world.nutr.length; i++) envMatter += this.world.nutr[i];
    const n = this.orgs.length;
    return {
      tick: this.tick, pop: n, genomes: this.genomes.size,
      ...c,
      avgParts: n ? c.parts / n : 0,
      births: this.births, deaths: this.deaths, kills: this.kills,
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
      buf[b + 6] = o.flags;
    }
    return buf;
  }

  takeGenomeChanges() {
    // геном мог родиться и умереть между снимками — не отправляем его вовсе
    const born = [];
    const bornIds = new Set();
    for (const g of this.newGenomes) {
      bornIds.add(g.id);
      if (g.count > 0) born.push(describeGenome(g));
    }
    const dead = this.deadGenomes.filter((id) => !bornIds.has(id));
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
      health: o.body / o.g.buildCost,
      age: o.age, maxAge: o.maxAge, children: o.children,
      relatives: o.g.count, x: o.x, y: o.y,
      speed: Math.hypot(o.vx, o.vy) * 30,
      inSun: o.inSun, inPlant: o.inPlant, inMeat: o.inMeat,
      role: roleOf(o),
      act: o.act ? Array.from(o.act) : null,
    };
  }

  takeEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }
}

// «Свой/чужой» с кэшем на геноме: проверка частая, а пары повторяются
export function isKin(a, b) {
  if (a === b) return true;
  let c = a.kin;
  if (!c) c = a.kin = new Map();
  let v = c.get(b.id);
  if (v === undefined) {
    if (c.size > 256) c.clear();
    v = geneticDistance(a, b) < BAL.kinDistance;
    c.set(b.id, v);
  }
  return v;
}

// Роль по тому, откуда существо реально получило пищу
export function roleOf(o) {
  const total = o.inSun + o.inPlant + o.inMeat;
  if (total < 0.3) return 'none';
  if (o.inMeat > total * 0.5) return 'predator';
  if (o.inPlant > total * 0.5) return 'grazer';
  if (o.inMeat + o.inPlant > total * 0.5) return 'omnivore';
  return 'producer';
}
