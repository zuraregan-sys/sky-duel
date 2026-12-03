/**
 * End-to-end smoke test for the Sky Duel arena.
 * Requires `wrangler dev --port 8787` running locally.
 */
const URL = process.env.ARENA_URL || 'ws://127.0.0.1:8787/ws';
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
    wait(pred, timeout = 6000) {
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

async function strike(attacker, targetId, hits = 14) {
  for (let i = 0; i < hits; i++) {
    attacker.send({ t: 'hit', target: targetId, dmg: 18 });
    await sleep(56);
  }
}

/** Line up behind a target from the latest snapshot and unload into it. */
async function engage(client, snap, targetId) {
  const node = snap.pl.find((p) => p[0] === targetId);
  if (!node) throw new Error('target not in snapshot');
  const [, x, y, z] = node;
  client.send({ t: 'state', p: [x, y, z + 240], q: [0, 0, 0, 1], s: 120, th: 0.8 });
  await sleep(120);
  await strike(client, targetId);
}

function botInFront(snap) {
  return snap.pl.find((p) => p[0].startsWith('bot-') && p[10] === 1);
}

async function main() {
  const run = Date.now().toString(36);
  const idA = `smoke${run}aa`;
  const idB = `smoke${run}bb`;
  const A = connect(idA, 'ALPHA');
  const B = connect(idB, 'BRAVO');
  await Promise.all([A.open, B.open]);
  A.send({ t: 'hello', id: idA, name: 'ALPHA', plane: 'falcon' });
  B.send({ t: 'hello', id: idB, name: 'BRAVO', plane: 'falcon' });

  at('welcome');
  const wa = await A.wait((m) => m.t === 'welcome');
  const wb = await B.wait((m) => m.t === 'welcome');
  check('both pilots receive welcome', !!wa.id && !!wb.id);
  check('roster is populated with bots', wa.roster.length >= 3, `${wa.roster.length} entities`);
  check('starting profile', wa.you.money === 500 && wa.you.owned.includes('falcon'), JSON.stringify({ money: wa.you.money, owned: wa.you.owned }));

  at('snapshots');
  await sleep(400);
  const snaps = A.msgs.filter((m) => m.t === 's');
  check('server broadcasts snapshots', snaps.length >= 2, `${snaps.length} snapshots`);
  check('snapshot contains bot entities', snaps.at(-1).pl.some((p) => p[0].startsWith('bot-')));

  at('first kill');
  const bot1 = botInFront(snaps.at(-1));
  check('found a live bot target', !!bot1, bot1 ? bot1[0] : 'none');
  await engage(A, snaps.at(-1), bot1[0]);
  const kill1 = await A.wait((m) => m.t === 'kill' && m.victim === bot1[0]);
  check('hit is validated and kill broadcast', kill1.killer === wa.id, `${kill1.killerName} -> ${kill1.victimName}`);
  const you1 = await A.wait((m) => m.t === 'you' && m.you.xp >= 300);
  check('kill awards XP', you1.you.xp === 300, `xp=${you1.you.xp}`);
  check('kill awards credits', you1.you.money === 720, `money=${you1.you.money}`);
  check('kill credited on profile', you1.you.kills === 1, `kills=${you1.you.kills}`);

  at('second kill');
  await sleep(300);
  const fresh = A.msgs.filter((m) => m.t === 's').at(-1);
  const bot2 = botInFront(fresh);
  check('found second bot target', !!bot2, bot2 ? bot2[0] : 'none');
  await engage(A, fresh, bot2[0]);
  await A.wait((m) => m.t === 'kill' && m.victim === bot2[0]);
  const you2 = await A.wait((m) => m.t === 'you' && m.you.xp >= 600);
  const lvl = levelOf(you2.you.xp);
  check('second kill reaches level 2', lvl === 2, `xp=${you2.you.xp} level=${lvl}`);
  const levelup = await A.wait((m) => m.t === 'levelup' && m.level === 2);
  check('level-up event unlocks Hornet', levelup.unlocked.includes('hornet'), JSON.stringify(levelup.unlocked));

  at('purchase');
  A.send({ t: 'buy', plane: 'hornet' });
  const buy = await A.wait((m) => m.t === 'buy' && m.plane === 'hornet');
  check('buying Hornet succeeds at level 2', buy.ok === true, buy.ok ? 'ok' : buy.error);
  const you3 = await A.wait((m) => m.t === 'you' && m.you.owned.includes('hornet'));
  check('profile owns Hornet after purchase', you3.you.owned.includes('hornet'));
  check('credits deducted', you3.you.money === 340, `money=${you3.you.money}`);

  at('persistence');
  await sleep(600);
  A.ws.close();
  const A2 = connect(idA, 'ALPHA');
  await A2.open;
  A2.send({ t: 'hello', id: idA, name: 'ALPHA', plane: 'hornet' });
  const wa2 = await A2.wait((m) => m.t === 'welcome');
  check('profile persists across reconnect', wa2.you.xp === 600 && wa2.you.owned.includes('hornet') && wa2.you.money === 340, JSON.stringify({ xp: wa2.you.xp, money: wa2.you.money }));
  check('selected plane persists', wa2.you.plane === 'hornet', wa2.you.plane);

  at('crash');
  B.send({ t: 'state', p: [10, 3, 10], q: [0, 0, 0, 1], s: 20, th: 0.2 });
  await sleep(100);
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
