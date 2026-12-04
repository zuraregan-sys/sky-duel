/**
 * End-to-end smoke test for the Sky Duel arena.
 * Requires `wrangler dev --port 8788` running locally, or ARENA_URL pointing at a deployment.
 */
const URL = process.env.ARENA_URL || 'ws://127.0.0.1:8788/ws';
const results = [];
let failures = 0;
let step = 'start';

function check(name, cond, detail = '') {
  results.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!cond) failures++;
}

function at(name) {
  step = name;
  console.log(`[smoke] ${name}`);
}

function connect(id, name) {
  const ws = new WebSocket(URL);
  const msgs = [];
  const waiters = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data));
    msgs.push(m);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred(m)) {
        waiters[i].resolve(m);
        waiters.splice(i, 1);
      }
    }
  });
  const open = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  return {
    ws,
    msgs,
    open,
    send: (o) => ws.send(JSON.stringify(o)),
    wait(pred, timeout = 7000) {
      const existing = msgs.find(pred);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => {
          const i = waiters.indexOf(w);
          if (i >= 0) waiters.splice(i, 1);
          const recent = msgs.slice(-8).map((m) => m.t).join(',');
          reject(new Error(`timeout during "${step}" (recent: ${recent || 'none'})`));
        }, timeout);
      });
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const levelOf = (xp) => {
  let l = 1;
  while (l < 30 && xp >= Math.round(400 * Math.pow(l, 1.25))) l++;
  return l;
};

const place = (client, pos) => client.send({ t: 'state', p: pos, q: [0, 0, 0, 1], s: 80, th: 0.3 });

const latestRow = (client, id) =>
  client.msgs
    .filter((m) => m.t === 's')
    .at(-1)
    ?.pl.find((r) => r[0] === id);

/** Live arenas can contain other pilots; respawn if a test pilot was shot down. */
async function ensureAlive(client, id) {
  const row = latestRow(client, id);
  if (row && row[10] === 1) return false;
  for (let i = 0; i < 12; i++) {
    client.send({ t: 'respawn' });
    await sleep(500);
    const next = latestRow(client, id);
    if (next && next[10] === 1) return true;
  }
  return false;
}

async function main() {
  const run = Date.now().toString(36);
  const idA = `smoke${run}aa`;
  const idB = `smoke${run}bb`;
  const A = connect(idA, 'ALPHA');
  const B = connect(idB, 'BRAVO');
  await Promise.all([A.open, B.open]);
  A.send({ t: 'hello', id: idA, name: 'ALPHA', plane: 'mustang' });
  B.send({ t: 'hello', id: idB, name: 'BRAVO', plane: 'mustang' });

  at('welcome');
  const wa = await A.wait((m) => m.t === 'welcome');
  const wb = await B.wait((m) => m.t === 'welcome');
  check('both pilots receive welcome', !!wa.id && !!wb.id);
  check('roster is populated', wa.roster.length >= 2, `${wa.roster.length} entities`);
  check('starting profile', wa.you.money === 500 && wa.you.owned.includes('mustang'), JSON.stringify({ money: wa.you.money, owned: wa.you.owned }));

  at('snapshots');
  await sleep(500);
  const snaps = A.msgs.filter((m) => m.t === 's');
  check('server broadcasts snapshots', snaps.length >= 2, `${snaps.length} snapshots`);
  const lastPl = snaps.at(-1).pl;
  const botCount = lastPl.filter((p) => p[0].startsWith('bot-')).length;
  const humanCount = lastPl.length - botCount;
  check(
    'bots fill empty slots only',
    botCount === Math.max(0, 3 - humanCount),
    `${botCount} bots / ${humanCount} players`,
  );

  at('line up');
  place(B, [0, 500, -180]);
  place(A, [0, 500, 0]);
  await sleep(2300);

  at('localised damage');
  A.send({ t: 'hit', target: wb.id, dmg: 18, local: [3.2, 0.1, 0] });
  const wingDmg = await A.wait((m) => m.t === 'dmg' && m.id === wb.id && m.zone === 'wing');
  check('wing hit is detected as a wing zone', wingDmg.zone === 'wing');
  const wingSys = await A.wait((m) => m.t === 'sys' && m.id === wb.id && m.sys.wingL + m.sys.wingR > 0);
  check('wing damage is tracked in the systems model', wingSys.sys.wingL + wingSys.sys.wingR > 0, JSON.stringify(wingSys.sys));

  await sleep(70);
  at('cockpit kill');
  A.send({ t: 'hit', target: wb.id, dmg: 18, local: [0, 0.65, -1] });
  const kill1 = await A.wait((m) => m.t === 'kill' && m.victim === wb.id);
  check('cockpit hit is an instant pilot kill', kill1.reason === 'pilot' && kill1.zone === 'pilot', `${kill1.reason}/${kill1.zone}`);
  const you1 = await A.wait((m) => m.t === 'you' && m.you.xp >= 300);
  check('kill awards XP', you1.you.xp === 300, `xp=${you1.you.xp}`);
  check('kill awards credits', you1.you.money === 720, `money=${you1.you.money}`);
  check('kill credited on profile', you1.you.kills === 1, `kills=${you1.you.kills}`);

  at('respawn target');
  await sleep(4400);
  B.send({ t: 'respawn' });
  place(B, [0, 500, -180]);
  place(A, [0, 500, 0]);
  await sleep(2300);

  // Live arenas can contain other pilots, so make sure both test aircraft are
  // still flying before the second kill. A respawned target needs its spawn
  // invulnerability to expire first.
  await ensureAlive(A, wa.id);
  const bRespawned = await ensureAlive(B, wb.id);
  place(B, [0, 500, -180]);
  place(A, [0, 500, 0]);
  await sleep(bRespawned ? 2300 : 250);

  at('second kill');
  A.send({ t: 'hit', target: wb.id, dmg: 18, local: [0, 0.65, -1] });
  await A.wait((m) => m.t === 'kill' && m.victim === wb.id);
  const you2 = await A.wait((m) => m.t === 'you' && m.you.xp >= 600);
  const lvl = levelOf(you2.you.xp);
  check('second kill reaches level 2', lvl === 2, `xp=${you2.you.xp} level=${lvl}`);
  const levelup = await A.wait((m) => m.t === 'levelup' && m.level === 2);
  check('level-up event unlocks Spitfire', levelup.unlocked.includes('spitfire'), JSON.stringify(levelup.unlocked));

  at('purchase');
  A.send({ t: 'buy', plane: 'spitfire' });
  const buy = await A.wait((m) => m.t === 'buy' && m.plane === 'spitfire');
  check('buying Spitfire succeeds at level 2', buy.ok === true, buy.ok ? 'ok' : buy.error);
  const you3 = await A.wait((m) => m.t === 'you' && m.you.owned.includes('spitfire'));
  check('profile owns Spitfire after purchase', you3.you.owned.includes('spitfire'));
  check('credits deducted', you3.you.money === 340, `money=${you3.you.money}`);

  at('persistence');
  await sleep(600);
  A.ws.close();
  const A2 = connect(idA, 'ALPHA');
  await A2.open;
  A2.send({ t: 'hello', id: idA, name: 'ALPHA', plane: 'spitfire' });
  const wa2 = await A2.wait((m) => m.t === 'welcome');
  check('profile persists across reconnect', wa2.you.xp === 600 && wa2.you.owned.includes('spitfire') && wa2.you.money === 340, JSON.stringify({ xp: wa2.you.xp, money: wa2.you.money }));
  check('selected plane persists', wa2.you.plane === 'spitfire', wa2.you.plane);

  at('crash');
  await sleep(4400);
  B.send({ t: 'respawn' });
  await B.wait((m) => m.t === 'spawn');
  place(B, [10, 3, 10]);
  await sleep(120);
  B.send({ t: 'crash' });
  const crashKill = await B.wait((m) => m.t === 'kill' && m.victim === wb.id && m.reason === 'crash');
  check('water crash registers a death', crashKill.reason === 'crash');

  A2.ws.close();
  B.ws.close();
  console.log('\n' + results.join('\n'));
  console.log(`\n${results.length - failures}/${results.length} checks passed`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error('SMOKE ERROR', e.message);
  console.log('\n' + results.join('\n'));
  process.exit(2);
});
