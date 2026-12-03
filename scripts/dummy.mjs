/** Stationary training dummy for live client integration tests. */
const url = process.env.ARENA_URL || 'wss://sky-duel.zuraregan.workers.dev/ws';
const [id, x, y, z, seconds] = process.argv.slice(2);
if (!id) {
  console.error('usage: node scripts/dummy.mjs <id> <x> <y> <z> [seconds]');
  process.exit(1);
}
const ws = new WebSocket(url);
let timer = null;
ws.addEventListener('open', () => {
  ws.send(JSON.stringify({ t: 'hello', id, name: 'DUMMY', plane: 'mustang' }));
});
ws.addEventListener('message', (e) => {
  const m = JSON.parse(String(e.data));
  if (m.t === 'welcome') {
    console.log(`dummy ${id} ready at ${x},${y},${z}`);
    const state = JSON.stringify({ t: 'state', p: [+x, +y, +z], q: [0, 0, 0, 1], s: 12, th: 0.1 });
    ws.send(state);
    timer = setInterval(() => ws.send(state), 250);
  }
  if (m.t === 'kill' && m.victim === id) {
    console.log(`dummy ${id} destroyed by ${m.killerName || m.reason}`);
  }
});
ws.addEventListener('error', (e) => console.error('dummy socket error', e.message || e));
setTimeout(() => {
  if (timer) clearInterval(timer);
  ws.close();
  process.exit(0);
}, (Number(seconds) || 15) * 1000);
