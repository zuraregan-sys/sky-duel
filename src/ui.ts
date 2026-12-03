import { PLANES, PLANE_BY_ID, type PlaneSpec } from '../shared/planes';
import { levelInfo, MAX_LEVEL } from '../shared/progression';
import type { Profile, RosterEntry } from '../shared/protocol';

type ScreenName = 'menu' | 'hangar' | 'playing' | 'dead';

export interface FlightHud {
  speed: number;
  throttle: number;
  alt: number;
  hp: number;
  maxHp: number;
  ammo: number;
  maxAmmo: number;
  reloading: boolean;
  reloadPct: number;
  plane: string;
  gforce: number;
}

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function planeIcon(color: string, accent: string) {
  return `<svg viewBox="0 0 120 70" class="plane-icon" aria-hidden="true">
    <path d="M60 4 L66 30 L114 46 L114 52 L66 44 L64 60 L76 66 L76 70 L60 66 L44 70 L44 66 L56 60 L54 44 L6 52 L6 46 L54 30 Z" fill="${accent}" opacity="0.92"/>
    <path d="M60 12 L63 34 L60 58 L57 34 Z" fill="${color}"/>
    <circle cx="60" cy="34" r="3.4" fill="#06121b"/>
  </svg>`;
}

function statBars(spec: PlaneSpec) {
  const bars: Array<[string, number, string]> = [
    ['SPD', (spec.speed - 140) / 95, `${spec.speed} m/s`],
    ['AGI', (spec.turn - 1.4) / 0.4, spec.turn.toFixed(2)],
    ['GUN', (spec.dmg * spec.fireRate) / 155, `${spec.dmg} dmg`],
    ['HULL', spec.hp / 160, `${spec.hp} hp`],
  ];
  return bars
    .map(
      ([label, v, val]) => `<div class="statline"><span>${label}</span><div class="mini"><i style="width:${Math.max(8, Math.min(100, v * 100))}%"></i></div><em>${val}</em></div>`,
    )
    .join('');
}

export class UI {
  root: HTMLElement;
  profile: Profile | null = null;
  private screen: ScreenName = 'menu';
  private el: Record<string, HTMLElement> = {};
  private minimap: HTMLCanvasElement;
  private mmCtx: CanvasRenderingContext2D;
  private roster: RosterEntry[] = [];
  private hangarReturn: ScreenName = 'menu';

  onPlay: () => void = () => {};
  onBuy: (plane: string) => void = () => {};
  onSelect: (plane: string) => void = () => {};
  onRedeploy: () => void = () => {};
  onToggleMute: () => void = () => {};
  onLeave: () => void = () => {};

  constructor(root: HTMLElement) {
    this.root = root;
    this.root.innerHTML = this.template();
    for (const node of this.root.querySelectorAll<HTMLElement>('[data-el]')) {
      this.el[node.dataset.el!] = node;
    }
    this.minimap = this.el['minimap'] as HTMLCanvasElement;
    this.mmCtx = this.minimap.getContext('2d')!;

    this.el['play-btn'].addEventListener('click', () => this.onPlay());
    this.el['hangar-btn'].addEventListener('click', () => this.showHangar(this.profile));
    this.el['hangar-close'].addEventListener('click', () => this.closeHangar());
    this.el['redeploy'].addEventListener('click', () => this.onRedeploy());
    this.el['death-hangar'].addEventListener('click', () => this.showHangar(this.profile));
    this.el['mute-btn'].addEventListener('click', () => this.onToggleMute());
    this.el['plane-grid'].addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const btn = target.closest<HTMLElement>('[data-action]');
      if (!btn || btn.dataset.disabled === '1') return;
      const plane = btn.dataset.plane!;
      if (btn.dataset.action === 'buy') this.onBuy(plane);
      else if (btn.dataset.action === 'select') this.onSelect(plane);
    });
    this.el['name-input'].addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter') this.onPlay();
    });
    this.applyScreen();
  }

  private template() {
    return `
<div class="screen menu" id="menu">
  <div class="menu-inner">
    <div class="brand">
      <div class="brand-kicker">AERIAL COMBAT PROTOCOL</div>
      <h1>SKY<span>DUEL</span></h1>
      <p class="brand-sub">FREE-FOR-ALL ARCADE DOGFIGHTING</p>
    </div>
    <div class="menu-card">
      <label class="field">
        <span>CALLSIGN</span>
        <input data-el="name-input" id="name-input" maxlength="14" autocomplete="off" spellcheck="false" placeholder="PILOT" />
      </label>
      <button class="btn primary" data-el="play-btn" id="play-btn"><span>LAUNCH</span><kbd>ENTER</kbd></button>
      <button class="btn ghost" data-el="hangar-btn" id="hangar-btn">HANGAR &amp; AIRCRAFT</button>
      <div class="menu-stats">
        <div><span>LEVEL</span><b data-el="menu-level">1</b></div>
        <div><span>CREDITS</span><b data-el="menu-money">$0</b></div>
        <div><span>KILLS</span><b data-el="menu-kills">0</b></div>
        <div><span>AIRCRAFT</span><b>8</b></div>
      </div>
    </div>
    <div class="controls">
      <div><kbd>MOUSE</kbd><span>aim &amp; fly</span></div>
      <div><kbd>W</kbd><span>/</span><kbd>S</kbd><span>throttle</span></div>
      <div><kbd>LMB</kbd><span>cannons</span></div>
      <div><kbd>R</kbd><span>reload</span></div>
      <div><kbd>TAB</kbd><span>scoreboard</span></div>
      <div><kbd>H</kbd><span>hangar when down</span></div>
    </div>
    <div class="foot">EVERY KILL EARNS <b>+300 XP</b> &amp; <b>+$220</b> · 8 AIRCRAFT · 30 LEVELS</div>
  </div>
</div>

<div class="screen hangar hidden" id="hangar">
  <div class="hangar-head">
    <div class="hangar-title">
      <h2>HANGAR</h2>
      <p>Earn XP and credits in combat. Unlock by level, then buy with credits.</p>
    </div>
    <div class="hangar-wallet">
      <div><span>LEVEL</span><b data-el="h-level">1</b></div>
      <div><span>CREDITS</span><b data-el="h-money">$0</b></div>
      <button class="btn ghost small" data-el="hangar-close" id="hangar-close">CLOSE</button>
    </div>
  </div>
  <div class="plane-grid" data-el="plane-grid" id="plane-grid"></div>
</div>

<div class="screen hud hidden" id="hud">
  <div class="hud-topleft panel">
    <div class="pilot-row"><i class="online-dot"></i><b data-el="hud-name">PILOT</b><span class="lvl" data-el="hud-level">LV 1</span></div>
    <div class="xp-row"><div class="xpbar"><i data-el="hud-xp"></i></div><span data-el="hud-xptext">0 / 400</span></div>
    <div class="credit-row"><span>CREDITS</span><b data-el="hud-money">0</b></div>
  </div>
  <div class="hud-topright">
    <div class="top-stats panel">
      <div><span>KILLS</span><b data-el="hud-kills">0</b></div>
      <div><span>DEATHS</span><b data-el="hud-deaths">0</b></div>
      <div><span>PING</span><b data-el="hud-ping">--</b></div>
      <button class="icon-btn" data-el="mute-btn" id="mute-btn" title="Mute (M)">♪</button>
    </div>
    <div class="killfeed" data-el="killfeed" id="killfeed"></div>
  </div>
  <div class="hud-left">
    <div class="speedo panel">
      <div class="speed"><b data-el="hud-speed">0</b><span>KM/H</span></div>
      <div class="throttle">
        <div class="thr-head"><span>THROTTLE</span><b data-el="hud-throttle-num">75%</b></div>
        <div class="thrbar"><i data-el="hud-throttle"></i></div>
        <div class="thr-keys"><kbd>S</kbd><span>DEC</span><kbd>W</kbd><span>INC</span></div>
      </div>
    </div>
    <div class="alt panel"><span>ALT</span><b data-el="hud-alt">0</b><em>M</em></div>
    <div class="alt panel"><span>AIRFRAME</span><b data-el="hud-plane">FALCON</b></div>
  </div>
  <div class="hud-bottom">
    <div class="hull panel">
      <div class="hull-head"><span>HULL INTEGRITY</span><b data-el="hud-hpnum">100</b></div>
      <div class="hullbar"><i data-el="hud-hp"></i></div>
    </div>
    <div class="ammo panel">
      <div class="ammo-head"><span>CANNONS</span><b data-el="hud-ammo">240</b></div>
      <div class="ammobar"><i data-el="hud-ammo-fill"></i></div>
      <div class="reload hidden" data-el="hud-reload">RELOADING <i></i></div>
    </div>
    <div class="minimap-wrap panel">
      <canvas data-el="minimap" id="minimap" width="180" height="180"></canvas>
      <span class="mm-label">TACTICAL</span>
    </div>
  </div>
  <div class="crosshair" data-el="crosshair" id="crosshair">
    <svg viewBox="0 0 120 120" width="120" height="120">
      <circle cx="60" cy="60" r="30" fill="none" stroke="rgba(94,224,255,0.55)" stroke-width="1.5"/>
      <path d="M60 14 v18 M60 88 v18 M14 60 h18 M88 60 h18" stroke="rgba(94,224,255,0.9)" stroke-width="2.2"/>
      <circle cx="60" cy="60" r="2.4" fill="#5ee0ff"/>
      <path class="lead" d="M60 40 a20 20 0 0 1 0 40" fill="none" stroke="rgba(255,209,102,0.35)" stroke-width="1.2"/>
    </svg>
    <div class="hitmark" data-el="hitmark"></div>
  </div>
  <div class="vignette" data-el="vignette"></div>
  <div class="alerts" data-el="alerts"></div>
  <div class="crosshair-msg hidden" data-el="crosshair-msg">RETURN TO COMBAT AREA</div>
</div>

<div class="screen overlay death hidden" id="death">
  <div class="death-card">
    <div class="death-kicker">SIGNAL LOST</div>
    <h2>SHOT DOWN</h2>
    <p class="death-by">BY <b data-el="death-by">UNKNOWN</b></p>
    <div class="death-respawn">REDEPLOY IN <b data-el="death-count">4</b></div>
    <div class="death-btns">
      <button class="btn primary" data-el="redeploy" id="redeploy">REDEPLOY NOW</button>
      <button class="btn ghost" data-el="death-hangar" id="death-hangar">HANGAR</button>
    </div>
  </div>
</div>

<div class="screen overlay scorebox hidden" id="score">
  <h2>SCOREBOARD</h2>
  <div class="score-table" data-el="score-rows"></div>
</div>

<div class="screen overlay connecting hidden" id="connecting">
  <div class="connect-card">
    <div class="spinner"></div>
    <h3 data-el="connect-text">CONNECTING TO ARENA</h3>
    <p>Establishing uplink…</p>
  </div>
</div>

<div class="toasts" data-el="toasts"></div>
`;
  }

  private applyScreen() {
    const map: Record<ScreenName, string[]> = {
      menu: ['menu'],
      hangar: ['hangar'],
      playing: ['hud'],
      dead: ['hud'],
    };
    const visible = map[this.screen];
    for (const id of ['menu', 'hangar', 'hud']) {
      const node = document.getElementById(id);
      if (node) node.classList.toggle('hidden', !visible.includes(id));
    }
    document.getElementById('death')?.classList.toggle('hidden', this.screen !== 'dead');
  }

  setState(s: ScreenName) {
    this.screen = s;
    this.applyScreen();
  }

  get state() {
    return this.screen;
  }

  showMenu() {
    document.getElementById('hangar')?.classList.add('hidden');
    this.screen = 'menu';
    this.applyScreen();
  }

  showHud() {
    this.screen = 'playing';
    document.getElementById('hangar')?.classList.add('hidden');
    this.applyScreen();
  }

  setOnline(n: number) {
    const el = this.el['menu-online'];
    if (el) el.textContent = String(n);
  }

  renderProfile(profile: Profile | null) {
    this.profile = profile;
    if (!profile) return;
    const info = levelInfo(profile.xp);
    this.el['menu-level'].textContent = String(info.level);
    this.el['menu-money'].textContent = `$${fmt(profile.money)}`;
    this.el['menu-kills'].textContent = String(profile.kills);
    this.el['h-level'].textContent = String(info.level);
    this.el['h-money'].textContent = `$${fmt(profile.money)}`;
    this.el['hud-level'].textContent = `LV ${info.level}`;
    this.el['hud-money'].textContent = fmt(profile.money);
    this.el['hud-kills'].textContent = String(profile.kills);
    this.el['hud-deaths'].textContent = String(profile.deaths);
    this.el['hud-name'].textContent = profile.name.toUpperCase();
    const pct = Math.round(info.pct * 100);
    this.el['hud-xp'].style.width = `${pct}%`;
    this.el['hud-xptext'].textContent = info.level >= MAX_LEVEL ? 'MAX LEVEL' : `${fmt(info.into)} / ${fmt(info.need)} XP`;
    const nameInput = this.el['name-input'] as HTMLInputElement;
    if (nameInput && !nameInput.matches(':focus')) nameInput.value = profile.name;
    if (this.screen === 'hangar') this.renderHangar();
  }

  showHangar(profile: Profile | null) {
    if (profile) this.profile = profile;
    if (this.screen !== 'hangar') this.hangarReturn = this.screen;
    this.screen = 'hangar';
    this.renderHangar();
    this.applyScreen();
    window.dispatchEvent(new CustomEvent('skyduel:hangar', { detail: true }));
  }

  closeHangar() {
    if (this.screen !== 'hangar') return;
    if (this.profile) this.renderProfile(this.profile);
    this.screen = this.hangarReturn;
    this.applyScreen();
    window.dispatchEvent(new CustomEvent('skyduel:hangar', { detail: false }));
  }

  private renderHangar() {
    const p = this.profile;
    if (!p) return;
    const info = levelInfo(p.xp);
    this.el['h-level'].textContent = String(info.level);
    this.el['h-money'].textContent = `$${fmt(p.money)}`;
    const grid = this.el['plane-grid'];
    grid.innerHTML = PLANES.map((spec) => {
      const owned = p.owned.includes(spec.id);
      const selected = p.plane === spec.id;
      const levelOk = info.level >= spec.level;
      const afford = p.money >= spec.price;
      let action = 'buy';
      let label = `BUY $${fmt(spec.price)}`;
      let disabled = false;
      if (owned && selected) {
        action = 'select';
        label = 'ACTIVE';
        disabled = true;
      } else if (owned) {
        action = 'select';
        label = 'EQUIP';
      } else if (!levelOk) {
        action = 'buy';
        label = `LEVEL ${spec.level}`;
        disabled = true;
      } else if (!afford) {
        action = 'buy';
        label = `NEED $${fmt(spec.price - p.money)}`;
        disabled = true;
      }
      const cls = [
        'plane-card',
        owned ? 'owned' : 'locked',
        selected ? 'selected' : '',
        levelOk ? 'level-ok' : '',
      ].join(' ');
      return `<article class="${cls}" style="--accent:${spec.accent};--body:${spec.body}">
        <div class="card-top">
          <span class="tier">TIER ${spec.tier}</span>
          <span class="req ${levelOk ? 'ok' : 'no'}">LVL ${spec.level}</span>
        </div>
        <div class="card-visual">${planeIcon(spec.body, spec.accent)}</div>
        <h3>${spec.name}</h3>
        <p class="card-tag">${spec.tagline}</p>
        <div class="card-stats">${statBars(spec)}</div>
        <div class="card-foot">
          <div class="card-price">${owned ? '<span class="owned-tag">OWNED</span>' : `$${fmt(spec.price)}`}</div>
          <button class="btn ${disabled ? 'disabled' : selected ? 'active' : 'ghost'} small" data-plane="${spec.id}" data-action="${action}" data-disabled="${disabled ? 1 : 0}">${label}</button>
        </div>
      </article>`;
    }).join('');
  }

  updateFlight(f: FlightHud) {
    this.el['hud-speed'].textContent = fmt(f.speed * 3.6);
    this.el['hud-alt'].textContent = fmt(f.alt);
    this.el['hud-throttle'].style.width = `${Math.round(f.throttle * 100)}%`;
    this.el['hud-throttle-num'].textContent = `${Math.round(f.throttle * 100)}%`;
    const hpPct = Math.max(0, Math.min(1, f.hp / f.maxHp));
    this.el['hud-hp'].style.width = `${hpPct * 100}%`;
    this.el['hud-hp'].classList.toggle('low', hpPct < 0.3);
    this.el['hud-hpnum'].textContent = String(Math.max(0, Math.round(f.hp)));
    this.el['hud-ammo'].textContent = String(Math.max(0, Math.round(f.ammo)));
    const ammoFill = this.el['hud-ammo-fill'];
    if (ammoFill) ammoFill.style.width = `${(f.ammo / f.maxAmmo) * 100}%`;
    this.el['hud-reload'].classList.toggle('hidden', !f.reloading);
    const reloadBar = this.el['hud-reload'].querySelector('i') as HTMLElement | null;
    if (reloadBar) reloadBar.style.width = `${Math.round(f.reloadPct * 100)}%`;
    this.el['hud-plane'].textContent = PLANE_BY_ID[f.plane]?.name.split(' ')[0] || f.plane.toUpperCase();
    this.el['hud-ammo'].classList.toggle('low', f.ammo <= 40);
  }

  setCrosshair(x: number, y: number, visible: boolean) {
    const c = this.el['crosshair'];
    c.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
    c.classList.toggle('hidden', !visible);
  }

  setCrosshairMsg(text: string | null) {
    const el = this.el['crosshair-msg'];
    el.classList.toggle('hidden', !text);
    if (text) el.textContent = text;
  }

  setPing(ms: number) {
    this.el['hud-ping'].textContent = ms > 0 ? String(Math.round(ms)) : '--';
  }

  hitMarker(kill = false) {
    const hm = this.el['hitmark'];
    hm.classList.remove('on', 'kill');
    void hm.offsetWidth;
    hm.classList.add('on');
    if (kill) hm.classList.add('kill');
    window.setTimeout(() => hm.classList.remove('on', 'kill'), 180);
  }

  damageFlash() {
    const v = this.el['vignette'];
    v.classList.remove('on');
    void v.offsetWidth;
    v.classList.add('on');
  }

  killfeed(text: string, kind: 'normal' | 'you' | 'death' = 'normal') {
    const feed = this.el['killfeed'];
    const row = document.createElement('div');
    row.className = `kf ${kind}`;
    row.innerHTML = text;
    feed.prepend(row);
    while (feed.children.length > 6) feed.lastElementChild?.remove();
    window.setTimeout(() => row.classList.add('fade'), 6500);
    window.setTimeout(() => row.remove(), 7500);
  }

  clearKillfeed() {
    this.el['killfeed'].innerHTML = '';
  }

  toast(title: string, sub = '', kind = '') {
    const wrap = this.el['toasts'];
    const t = document.createElement('div');
    t.className = `toast ${kind}`;
    t.innerHTML = `<b>${esc(title)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}`;
    wrap.appendChild(t);
    window.setTimeout(() => t.classList.add('show'), 20);
    window.setTimeout(() => {
      t.classList.remove('show');
      window.setTimeout(() => t.remove(), 400);
    }, 4200);
  }

  alert(text: string) {
    const wrap = this.el['alerts'];
    const a = document.createElement('div');
    a.className = 'alert';
    a.textContent = text;
    wrap.appendChild(a);
    window.setTimeout(() => a.remove(), 3000);
  }

  showConnecting(text = 'CONNECTING TO ARENA') {
    this.el['connect-text'].textContent = text;
    document.getElementById('connecting')?.classList.remove('hidden');
  }

  hideConnecting() {
    document.getElementById('connecting')?.classList.add('hidden');
  }

  showDeath(killer: string, plane: string) {
    this.screen = 'dead';
    this.hangarReturn = 'dead';
    this.el['death-by'].textContent = killer ? killer.toUpperCase() : 'THE SEA';
    this.applyScreen();
    this.setCrosshairMsg(null);
    void plane;
  }

  updateRespawn(n: number) {
    this.el['death-count'].textContent = String(Math.max(0, Math.ceil(n)));
  }

  hideDeath() {
    this.screen = 'playing';
    this.applyScreen();
  }

  showScore(show: boolean, roster: RosterEntry[], myId: string) {
    const box = document.getElementById('score');
    if (!box) return;
    box.classList.toggle('hidden', !show);
    if (!show) return;
    const rows = [...roster].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
    this.el['score-rows'].innerHTML = `<div class="score-row head"><span>#</span><span>PILOT</span><span>LVL</span><span>KILLS</span><span>DEATHS</span></div>${rows
      .map(
        (r, i) => `<div class="score-row ${r.id === myId ? 'me' : ''}"><span>${i + 1}</span><span>${esc(r.name)}${r.bot ? ' <em>BOT</em>' : ''}</span><span>${r.level}</span><span>${r.kills}</span><span>${r.deaths}</span></div>`,
      )
      .join('')}`;
  }

  setRoster(roster: RosterEntry[]) {
    this.roster = roster;
    this.setOnline(roster.filter((r) => !r.bot).length);
  }

  getRoster() {
    return this.roster;
  }

  drawMinimap(pos: [number, number, number], forward: [number, number, number], contacts: Array<{ x: number; z: number; f: [number, number, number]; bot: boolean; id: string }>, myId: string) {
    const ctx = this.mmCtx;
    const w = this.minimap.width;
    const h = this.minimap.height;
    const cx = w / 2;
    const cy = h / 2;
    const range = 2600;
    const scale = (w / 2 - 8) / range;
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, w / 2 - 4, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = 'rgba(5, 16, 24, 0.62)';
    ctx.fillRect(0, 0, w, h);

    // rings + cross
    ctx.strokeStyle = 'rgba(94,224,255,0.12)';
    ctx.lineWidth = 1;
    for (let r = 600; r <= range; r += 600) {
      ctx.beginPath();
      ctx.arc(cx, cy, r * scale, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(cx, cy - 80);
    ctx.lineTo(cx, cy + 80);
    ctx.moveTo(cx - 80, cy);
    ctx.lineTo(cx + 80, cy);
    ctx.stroke();

    // contacts
    for (const c of contacts) {
      if (c.id === myId) continue;
      let dx = (c.x - pos[0]) * scale;
      let dy = (c.z - pos[2]) * scale;
      const d = Math.hypot(dx, dy);
      const max = w / 2 - 10;
      let edge = false;
      if (d > max) {
        dx = (dx / d) * max;
        dy = (dy / d) * max;
        edge = true;
      }
      const px = cx + dx;
      const py = cy + dy;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(Math.atan2(c.f[0], -c.f[2]));
      ctx.fillStyle = edge ? 'rgba(255,110,110,0.5)' : c.bot ? '#ffb347' : '#ff5f5f';
      ctx.beginPath();
      ctx.moveTo(0, -5);
      ctx.lineTo(3.6, 4);
      ctx.lineTo(-3.6, 4);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // own plane
    const ang = Math.atan2(forward[0], -forward[2]);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(ang);
    ctx.fillStyle = '#5ee0ff';
    ctx.shadowColor = '#5ee0ff';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.restore();

    // frame
    ctx.strokeStyle = 'rgba(94,224,255,0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, w / 2 - 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(94,224,255,0.5)';
    ctx.font = '600 9px JetBrains Mono, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('N', cx, 12);
  }

  setMuted(muted: boolean) {
    const b = this.el['mute-btn'];
    b.textContent = muted ? '✕' : '♪';
    b.classList.toggle('muted', muted);
  }

  focusName() {
    (this.el['name-input'] as HTMLInputElement | undefined)?.focus();
  }

  setNameValue(name: string) {
    const input = this.el['name-input'] as HTMLInputElement | undefined;
    if (input) input.value = name;
  }

  getName(): string {
    return (this.el['name-input'] as HTMLInputElement).value.trim();
  }
}
