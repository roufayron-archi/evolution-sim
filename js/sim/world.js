// Мир: рельеф, вода/суша, свет, вещества, течения.
import { makeNoise } from './noise.js';
import { BAL } from './balance.js';

export const WORLD_SIZE = 512;          // размер мира в условных единицах
export const GRID = 128;                // сетка среды
export const CELL = WORLD_SIZE / GRID;  // 4 единицы на клетку сетки
export const TER_RES = 512;             // разрешение картинки рельефа
export const LAND_FRACTION = 0.33;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class World {
  constructor(rng) {
    const n1 = makeNoise(rng), n2 = makeNoise(rng), n3 = makeNoise(rng);
    const R = TER_RES;
    const elev = new Float32Array(R * R);
    const ox = rng.range(0, 100), oy = rng.range(0, 100);
    const cx = rng.range(0.4, 0.6), cy = rng.range(0.4, 0.6);
    for (let y = 0; y < R; y++) {
      for (let x = 0; x < R; x++) {
        const u = x / R, v = y / R;
        let e = n1.fbm(u * 5 + ox, v * 5 + oy, 6);
        e += 0.35 * (n2.fbm(u * 1.6 + 20, v * 1.6 + 7, 3) - 0.5);
        const dx = u - cx, dy = v - cy;
        e -= 0.8 * (dx * dx + dy * dy);
        const edge = Math.min(u, v, 1 - u, 1 - v);
        if (edge < 0.1) e -= (0.1 - edge) * 2.5;
        elev[y * R + x] = e;
      }
    }
    const sorted = Float32Array.from(elev).sort();
    this.sea = sorted[Math.floor(sorted.length * (1 - LAND_FRACTION))];
    this.minE = sorted[0];
    this.maxE = sorted[sorted.length - 1];
    this.terrElev = elev;

    // Сетка среды
    const G = GRID, N = G * G;
    this.water = new Uint8Array(N);
    this.depth = new Float32Array(N);    // 0..1 для воды, 0 для суши
    this.height = new Float32Array(N);   // 0..1 для суши
    this.lightF = new Float32Array(N);   // доля солнца, доходящая до дна/поверхности
    this.nutr = new Float32Array(N);
    this.flowX = new Float32Array(N);
    this.flowY = new Float32Array(N);
    this.lat = new Float32Array(G);      // широта строки: -1 (север) .. 1 (юг)

    const step = R / G;
    for (let gy = 0; gy < G; gy++) {
      this.lat[gy] = ((gy + 0.5) / G) * 2 - 1;
      for (let gx = 0; gx < G; gx++) {
        const i = gy * G + gx;
        // среднее по блоку — берег совпадает с картинкой
        let sum = 0, wcount = 0;
        for (let sy = 0; sy < step; sy++) {
          for (let sx = 0; sx < step; sx++) {
            const e = elev[(gy * step + sy) * R + gx * step + sx];
            sum += e;
            if (e < this.sea) wcount++;
          }
        }
        const e = sum / (step * step);
        if (wcount * 2 >= step * step) {
          this.water[i] = 1;
          const d = clamp((this.sea - e) / (this.sea - this.minE), 0, 1);
          this.depth[i] = Math.pow(d, 0.8);
          this.lightF[i] = 0.95 * Math.exp(-4.2 * this.depth[i]);
        } else {
          this.height[i] = clamp((e - this.sea) / (this.maxE - this.sea), 0, 1);
          this.lightF[i] = 1;
        }
      }
    }

    // Вещества: в мелкой воде больше (апвеллинг), плюс пятна шума
    for (let gy = 0; gy < G; gy++) {
      for (let gx = 0; gx < G; gx++) {
        const i = gy * G + gx;
        const patch = 0.5 + n3.fbm(gx * 0.06, gy * 0.06, 3);
        if (this.water[i]) {
          const shallow = 1 - this.depth[i];
          this.nutr[i] = BAL.initWaterNutr * patch * (0.6 + 0.6 * shallow);
        } else {
          this.nutr[i] = BAL.initLandNutr * patch;
        }
      }
    }

    // Течения: ротор от низкочастотного шума (бездивергентное поле)
    const psi = (x, y) => n2.fbm(x * 0.035 + 50, y * 0.035 + 50, 3);
    let maxF = 1e-9;
    for (let gy = 0; gy < G; gy++) {
      for (let gx = 0; gx < G; gx++) {
        const i = gy * G + gx;
        if (!this.water[i]) continue;
        const fx = (psi(gx, gy + 0.5) - psi(gx, gy - 0.5));
        const fy = -(psi(gx + 0.5, gy) - psi(gx - 0.5, gy));
        const damp = Math.min(1, this.depth[i] * 5);
        this.flowX[i] = fx * damp;
        this.flowY[i] = fy * damp;
        maxF = Math.max(maxF, Math.hypot(fx, fy));
      }
    }
    const k = BAL.flowSpeed / maxF;
    for (let i = 0; i < N; i++) { this.flowX[i] *= k; this.flowY[i] *= k; }

    this._delta = new Float32Array(N);
  }

  cellAt(x, y) {
    let gx = (x / CELL) | 0, gy = (y / CELL) | 0;
    if (gx < 0) gx = 0; else if (gx >= GRID) gx = GRID - 1;
    if (gy < 0) gy = 0; else if (gy >= GRID) gy = GRID - 1;
    return gy * GRID + gx;
  }

  isWaterAt(x, y) {
    if (x < 0 || y < 0 || x >= WORLD_SIZE || y >= WORLD_SIZE) return false;
    return this.water[this.cellAt(x, y)] === 1;
  }

  // Консервативная диффузия веществ между соседними клетками воды
  diffuse() {
    const G = GRID, n = this.nutr, w = this.water, d = this._delta, k = BAL.diffusion;
    d.fill(0);
    for (let y = 0; y < G; y++) {
      for (let x = 0; x < G; x++) {
        const i = y * G + x;
        if (!w[i]) continue;
        if (x + 1 < G && w[i + 1]) {
          const f = k * (n[i] - n[i + 1]);
          d[i] -= f; d[i + 1] += f;
        }
        if (y + 1 < G && w[i + G]) {
          const f = k * (n[i] - n[i + G]);
          d[i] -= f; d[i + G] += f;
        }
      }
    }
    for (let i = 0; i < G * G; i++) n[i] += d[i];
  }

  // Картинка рельефа RGBA (TER_RES × TER_RES) с затенением склонов
  renderTerrain() {
    const R = TER_RES, e = this.terrElev, sea = this.sea;
    const img = new Uint8ClampedArray(R * R * 4);
    const span = this.maxE - sea, dspan = sea - this.minE;
    for (let y = 0; y < R; y++) {
      for (let x = 0; x < R; x++) {
        const i = y * R + x;
        const h = e[i];
        let r, g, b;
        const ex = e[y * R + Math.min(R - 1, x + 1)] - e[y * R + Math.max(0, x - 1)];
        const ey = e[Math.min(R - 1, y + 1) * R + x] - e[Math.max(0, y - 1) * R + x];
        if (h < sea) {
          const d = Math.pow(clamp((sea - h) / dspan, 0, 1), 0.8);
          const s = Math.pow(1 - d, 3);
          r = 8 + 40 * s; g = 26 + 135 * s; b = 62 + 110 * s;
          // лёгкая рябь у берега
          if (d < 0.05) { const t = 1 - d / 0.05; r += 50 * t; g += 50 * t; b += 30 * t; }
        } else {
          const t = (h - sea) / span;
          if (t < 0.03) { r = 214; g = 198; b = 140; }
          else if (t < 0.35) { const k = (t - 0.03) / 0.32; r = 72 + 30 * k; g = 138 - 20 * k; b = 62 - 10 * k; }
          else if (t < 0.65) { const k = (t - 0.35) / 0.3; r = 102 + 40 * k; g = 118 - 15 * k; b = 52 + 25 * k; }
          else if (t < 0.85) { const k = (t - 0.65) / 0.2; r = 142 + 20 * k; g = 103 + 50 * k; b = 77 + 70 * k; }
          else { r = 235; g = 238; b = 245; }
          const shade = clamp(1 + (-ex - ey) * 18, 0.6, 1.35);
          r *= shade; g *= shade; b *= shade;
        }
        img[i * 4] = r; img[i * 4 + 1] = g; img[i * 4 + 2] = b; img[i * 4 + 3] = 255;
      }
    }
    this.terrElev = null; // больше не нужно
    return img;
  }
}
