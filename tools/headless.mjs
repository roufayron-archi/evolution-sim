// Прогон симуляции без браузера: темп эволюции, баланс, сохранение материи, скорость.
// node tools/headless.mjs [seed] [минут при ×20] [seed2 ...]
import { Simulation } from '../js/sim/sim.js';
import { BASE_TPS } from '../js/sim/balance.js';

const args = process.argv.slice(2);
const minutes = Number(args[1] ?? 15);
const seeds = [args[0] ?? '1', ...args.slice(2)].map((s) => Number(s) || 1);
const SPEED = 20; // считаем «минуты игры» при ×20
const ticks = minutes * 60 * BASE_TPS * SPEED;

for (const seed of seeds) {
  const sim = new Simulation(seed);
  const s0 = sim.stats();
  const total0 = s0.orgMatter + s0.envMatter;
  console.log(`\n=== seed ${seed}: ${minutes} мин при ×${SPEED} = ${ticks} тиков ===`);
  const t0 = performance.now();
  let lastT = t0;
  const every = 60 * BASE_TPS * SPEED; // раз в минуту игры
  for (let t = 1; t <= ticks; t++) {
    sim.step();
    for (const ev of sim.takeEvents()) {
      console.log(`  [${(sim.tick / BASE_TPS / SPEED / 60).toFixed(1)} мин] ${ev.text}`);
    }
    if (t % every === 0) {
      const s = sim.stats();
      const now = performance.now();
      const msPerTick = (now - lastT) / every;
      lastT = now;
      const drift = (s.orgMatter + s.envMatter - total0) / total0;
      console.log(
        `${String(t / every).padStart(3)} мин | ${String(s.pop).padStart(5)} особ | ${String(s.genomes).padStart(4)} ген ` +
        `| лист ${pct(s.leafy, s.pop)} жгут ${pct(s.motile, s.pop)} рот ${pct(s.mouths, s.pop)} глаз ${pct(s.eyes, s.pop)} шип ${pct(s.spikes, s.pop)} ` +
        `| трав ${s.grazers} хищ ${s.predators} мозг ${s.brains} чуют ${s.smelling} зрячих ${s.seeing} скрыт ${s.hidden} память ${s.memory} ` +
        `| частей ${s.avgParts.toFixed(1)}/${s.maxParts} | убийств ${s.kills} | ${msPerTick.toFixed(3)} мс/тик | материя ${(drift * 100).toFixed(3)}%`
      );
    }
  }
  console.log(`итого ${((performance.now() - t0) / 1000).toFixed(1)} с`);
}

function pct(a, b) { return (b ? Math.round((a / b) * 100) : 0).toString().padStart(3) + '%'; }
