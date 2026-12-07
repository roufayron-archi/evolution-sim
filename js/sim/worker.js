// Web Worker: держит симуляцию и собственный темп, по запросу отдаёт снимок.
import { Simulation } from './sim.js';
import { BASE_TPS } from './balance.js';
import { WORLD_SIZE, GRID, TER_RES } from './world.js';

let sim = null;
let speed = 1;
let pending = false;
let selected = 0;
let wantNutr = false;
let nutrCountdown = 0;
let carry = 0;
let last = performance.now();
let tickWindow = [];   // [время, тиков] для подсчёта реальной скорости
const BUDGET_MS = 14;

self.onmessage = (e) => {
  const m = e.data;
  switch (m.type) {
    case 'init': {
      sim = new Simulation(m.seed);
      carry = 0;
      tickWindow = [];
      const img = sim.world.renderTerrain();
      self.postMessage({
        type: 'world', seed: sim.seed, worldSize: WORLD_SIZE, grid: GRID,
        terrRes: TER_RES, terrain: img, water: sim.world.water.slice(),
      }, [img.buffer]);
      break;
    }
    case 'speed': speed = m.speed; carry = 0; break;
    case 'req': pending = true; break;
    case 'select': selected = m.id || 0; break;
    case 'nutr': wantNutr = !!m.on; nutrCountdown = 0; break;
  }
};

function loop() {
  const now = performance.now();
  const dt = Math.min(0.25, (now - last) / 1000);
  last = now;
  if (sim && speed > 0) {
    carry += dt * speed * BASE_TPS;
    let done = 0;
    while (carry >= 1) {
      sim.step();
      carry -= 1;
      done++;
      if ((done & 3) === 0 && performance.now() - now > BUDGET_MS) break;
    }
    // не копим долг, если не успеваем — честно идём медленнее
    if (carry > 2) carry = 0;
    tickWindow.push([now, done]);
  }
  while (tickWindow.length && now - tickWindow[0][0] > 1000) tickWindow.shift();
  if (pending && sim) {
    pending = false;
    send(now);
  }
  setTimeout(loop, 4);
}

function send(now) {
  let ticks = 0;
  for (const [, d] of tickWindow) ticks += d;
  const span = tickWindow.length ? Math.max(250, now - tickWindow[0][0]) : 1000;
  const realSpeed = ticks / (span / 1000) / BASE_TPS;
  const orgs = sim.packOrgs();
  const { born, dead } = sim.takeGenomeChanges();
  const msg = {
    type: 'snap', orgs, born, dead,
    stats: sim.stats(), realSpeed,
    events: sim.takeEvents(),
    selected: selected ? sim.orgDetails(selected) : null,
  };
  const transfer = [orgs.buffer];
  if (wantNutr && --nutrCountdown <= 0) {
    nutrCountdown = 10;
    msg.nutr = sim.world.nutr.slice();
    transfer.push(msg.nutr.buffer);
  }
  self.postMessage(msg, transfer);
}

loop();
