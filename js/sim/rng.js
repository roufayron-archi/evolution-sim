// Детерминированный генератор случайных чисел (mulberry32) — мир повторяется по seed.

export function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export class RNG {
  constructor(seed) {
    this.s = (seed >>> 0) || 1;
  }
  float() {
    let t = (this.s = (this.s + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a, b) { return a + (b - a) * this.float(); }
  int(n) { return Math.floor(this.float() * n); }
  chance(p) { return this.float() < p; }
  gauss() {
    // приближение нормального распределения (сумма равномерных)
    return (this.float() + this.float() + this.float() + this.float() - 2) * 1.7320508;
  }
  pick(arr) { return arr[Math.floor(this.float() * arr.length)]; }
}
