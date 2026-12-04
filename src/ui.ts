import { PLANES, PLANE_BY_ID, type PlaneSpec } from '../shared/planes';
import { levelInfo, MAX_LEVEL } from '../shared/progression';
import { LANDMARKS, coastlineRadius } from '../shared/terrain';
import type { Profile, RosterEntry, WeatherKind } from '../shared/protocol';
import { HangarPreview } from './scene/hangar';
import { applyTranslations, formatNumber, getLang, isLang, LANGUAGES, setLang, t, type Lang } from './i18n';

type ScreenName = 'menu' | 'hangar' | 'playing' | 'dead';

export interface FlightHud {
  speed: number;
  throttle: number;
  boost: number;
  boostActive: boolean;
  alt: number;
  hp: number;
  maxHp: number;
  ammo: number;
  maxAmmo: number;
  reloading: boolean;
  reloadPct: number;
  plane: string;
  gforce: number;
  stall: number;
  /** Angle of attack, degrees. */
  aoa: number;
  /** Vertical speed, m/s. */
  vsi: number;
  mach: number;
  /** Propeller RPM estimate (0 for jets). */
  rpm: number;
  /** Specific energy, metres. */
  energy: number;
  /** Speed above stall, km/h. */
  stallMargin: number;
  target: { name: string; dist: number; alt: number; closure: number } | null;
  missiles: number;
  missileAmmo: number;
  missileReload: number;
  lockPct: number;
  lockReady: boolean;
  lockName: string;
  lockReason: string;
}

const fmt = (n: number) => formatNumber(n);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function planeIcon(color: string, accent: string, prop: boolean) {
  const wing = prop
    ? 'M60 8 L64 30 L112 37 L112 45 L64 42 L62 58 L74 64 L74 68 L60 64 L46 68 L46 64 L58 58 L56 42 L8 45 L8 37 L56 30 Z'
    : 'M60 4 L66 30 L114 46 L114 52 L66 44 L64 60 L76 66 L76 70 L60 66 L44 70 L44 66 L56 60 L54 44 L6 52 L6 46 L54 30 Z';
  const propDisc = prop
    ? `<ellipse cx="60" cy="9" rx="14" ry="2.6" fill="none" stroke="${accent}" stroke-width="2" opacity="0.9"/><circle cx="60" cy="9" r="2" fill="${accent}"/>`
    : '';
  return `<svg viewBox="0 0 120 70" class="plane-icon" aria-hidden="true">
    <path d="${wing}" fill="${accent}" opacity="0.92"/>
    <path d="M60 12 L63 34 L60 58 L57 34 Z" fill="${color}"/>
    <circle cx="60" cy="34" r="3.4" fill="#06121b"/>
    ${propDisc}
  </svg>`;
}

function statBars(spec: PlaneSpec) {
  const bars: Array<[string, number, string]> = [
    [t('stat.spd'), (spec.speed - 140) / 65, `${spec.speed} m/s`],
    [t('stat.agi'), (spec.turn - 1.4) / 0.3, spec.turn.toFixed(2)],
    [t('stat.gun'), (spec.dmg * spec.fireRate) / 110, `${Number.isInteger(spec.fireRate) ? spec.fireRate : spec.fireRate.toFixed(1)} rps`],
    [t('stat.hull'), (spec.hp - 80) / 65, `${spec.hp} hp`],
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
  reticleCanvas: HTMLCanvasElement;
  private roster: RosterEntry[] = [];
  private hangarReturn: ScreenName = 'menu';
  private preview: HangarPreview;
  private inspecting = false;
  private inspectTimer: number | undefined;
  private hudPlaneId = '';

  onPlay: () => void = () => {};
  onLaunch: () => void = () => {};
  onCloseHangar: () => void = () => {};
  onBuy: (plane: string) => void = () => {};
  onSelect: (plane: string) => void = () => {};
  onRedeploy: () => void = () => {};
  onToggleMute: () => void = () => {};
  onLeave: () => void = () => {};
  onResume: () => void = () => {};
  onPauseHangar: () => void = () => {};
  onResetProgress: () => void = () => {};
  onTouchSteer: (x: number, y: number) => void = () => {};
  onTouchSteerEnd: () => void = () => {};
  onTouchFire: (down: boolean) => void = () => {};
  onTouchMissile: () => void = () => {};
  onTouchReload: () => void = () => {};
  onTouchLook: (down: boolean) => void = () => {};
  onTouchThrottle: (dir: number, down: boolean) => void = () => {};
  onTouchBoost: (down: boolean) => void = () => {};
  onTouchPause: () => void = () => {};
  onTouchScore: () => void = () => {};
  private touchMode = false;
  private resetArmed = false;
  private resetTimer: number | undefined;
  private lastWeather: WeatherKind = 'clear';
  private myId = '';
  private showScoreVisible = false;

  constructor(root: HTMLElement) {
    this.root = root;
    this.root.innerHTML = this.template();
    for (const node of this.root.querySelectorAll<HTMLElement>('[data-el]')) {
      this.el[node.dataset.el!] = node;
    }
    applyTranslations(this.root);
    this.minimap = this.el['minimap'] as HTMLCanvasElement;
    this.mmCtx = this.minimap.getContext('2d')!;
    this.reticleCanvas = this.el['reticle'] as HTMLCanvasElement;
    this.preview = new HangarPreview(this.el['hangar-canvas'] as HTMLCanvasElement);
    this.touchMode = window.matchMedia('(pointer: coarse)').matches;
    if (this.touchMode) document.documentElement.classList.add('touch-ui');

    this.el['play-btn'].addEventListener('click', () => this.onPlay());
    this.el['hangar-btn'].addEventListener('click', () => this.showHangar(this.profile));
    this.el['share-btn'].addEventListener('click', () => void this.shareGame());
    this.el['hangar-close'].addEventListener('click', () => this.onCloseHangar());
    this.el['hangar-launch'].addEventListener('click', () => this.onLaunch());
    this.el['inspect-open'].addEventListener('click', () => this.openInspect());
    this.el['inspect-back'].addEventListener('click', () => this.closeInspect());
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape' || !this.inspecting) return;
        e.preventDefault();
        e.stopPropagation();
        this.closeInspect();
      },
      true,
    );
    this.el['redeploy'].addEventListener('click', () => this.onRedeploy());
    this.el['death-hangar'].addEventListener('click', () => this.showHangar(this.profile));
    this.el['mute-btn'].addEventListener('click', () => this.onToggleMute());
    this.el['pause-resume'].addEventListener('click', () => this.onResume());
    this.el['pause-hangar'].addEventListener('click', () => this.onPauseHangar());
    this.el['pause-reset'].addEventListener('click', () => {
      const btn = this.el['pause-reset'];
      if (btn.classList.contains('disabled')) return;
      if (!this.resetArmed) {
        this.resetArmed = true;
        btn.textContent = t('pause.confirmReset');
        btn.classList.add('danger');
        if (this.resetTimer) window.clearTimeout(this.resetTimer);
        this.resetTimer = window.setTimeout(() => this.disarmReset(), 4500);
        return;
      }
      this.disarmReset();
      this.onResetProgress();
    });
    this.el['plane-grid'].addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const card = target.closest<HTMLElement>('[data-plane-id]');
      if (card) this.inspectPlane(card.dataset.planeId!, false);
      const btn = target.closest<HTMLElement>('[data-action]');
      if (!btn) return;
      const plane = btn.dataset.plane!;
      if (btn.dataset.action === 'inspect') {
        this.openInspect(plane);
        return;
      }
      if (btn.dataset.disabled === '1') return;
      if (btn.dataset.action === 'buy') this.onBuy(plane);
      else if (btn.dataset.action === 'select') this.onSelect(plane);
    });
    this.el['plane-grid'].addEventListener('pointerover', (e) => {
      const card = (e.target as HTMLElement).closest<HTMLElement>('[data-plane-id]');
      if (card) this.inspectPlane(card.dataset.planeId!, true);
    });
    this.el['plane-grid'].addEventListener('pointerleave', () => {
      if (this.profile) this.inspectPlane(this.profile.plane, false);
    });
    this.el['name-input'].addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter') this.onPlay();
    });
    this.el['score-close'].addEventListener('click', () => this.onTouchScore());
    const onLangChange = (e: Event) => {
      const value = (e.target as HTMLSelectElement).value;
      if (isLang(value)) this.changeLanguage(value);
    };
    this.el['lang-select'].addEventListener('change', onLangChange);
    this.el['lang-select-hangar'].addEventListener('change', onLangChange);
    this.bindTouchControls();
    this.applyScreen();
  }

  private langOptions(): string {
    const current = getLang();
    return LANGUAGES.map(
      (l) => `<option value="${l.id}"${l.id === current ? ' selected' : ''}>${l.label}</option>`,
    ).join('');
  }

  private changeLanguage(lang: Lang) {
    setLang(lang);
    this.applyLanguage();
  }

  /** Re-render everything that is generated at runtime after a language switch. */
  private applyLanguage() {
    applyTranslations(this.root);
    this.syncLangSelects();
    if (this.profile) this.renderProfile(this.profile);
    if (this.screen === 'hangar') this.renderHangar();
    this.setWeather(this.lastWeather);
    if (this.showScoreVisible) this.showScore(true, this.roster, this.myId);
  }

  private syncLangSelects() {
    const lang = getLang();
    for (const id of ['lang-select', 'lang-select-hangar']) {
      const el = this.el[id] as HTMLSelectElement | undefined;
      if (el) el.value = lang;
    }
  }

  private template() {
    return `
<div class="screen menu" id="menu">
  <div class="menu-inner">
    <div class="brand">
      <div class="brand-kicker" data-i18n="menu.kicker">AERIAL COMBAT PROTOCOL</div>
      <h1>ACE<span>WAKE</span></h1>
      <p class="brand-sub" data-i18n="menu.sub">FREE-FOR-ALL ARCADE DOGFIGHTING</p>
    </div>
    <div class="menu-card">
      <label class="field">
        <span data-i18n="menu.callsign">CALLSIGN</span>
        <input data-el="name-input" id="name-input" maxlength="14" autocomplete="off" spellcheck="false" data-i18n-placeholder="menu.callsignPlaceholder" placeholder="PILOT" />
      </label>
      <button class="btn primary" data-el="play-btn" id="play-btn"><span data-i18n="menu.launch">LAUNCH</span><kbd>ENTER</kbd></button>
      <button class="btn ghost" data-el="hangar-btn" id="hangar-btn" data-i18n="menu.hangar">HANGAR &amp; AIRCRAFT</button>
      <button class="btn ghost" data-el="share-btn" id="share-btn" data-i18n="menu.share">SHARE ACEWAKE</button>
      <label class="lang-select">
        <span data-i18n="menu.language">LANGUAGE</span>
        <select data-el="lang-select" id="lang-select">${this.langOptions()}</select>
      </label>
      <div class="menu-stats">
        <div><span data-i18n="menu.level">LEVEL</span><b data-el="menu-level">1</b></div>
        <div><span data-i18n="menu.credits">CREDITS</span><b data-el="menu-money">$0</b></div>
        <div><span data-i18n="menu.kills">KILLS</span><b data-el="menu-kills">0</b></div>
        <div><span data-i18n="menu.aircraft">AIRCRAFT</span><b>8</b></div>
      </div>
    </div>
    <div class="controls">
      <div><kbd>MOUSE</kbd><span data-i18n="controls.aim">aim &amp; fly</span></div>
      <div><kbd>W</kbd><span>/</span><kbd>S</kbd><span data-i18n="controls.throttle">throttle</span></div>
      <div><kbd>SHIFT</kbd><span data-i18n="controls.afterburner">afterburner</span></div>
      <div><kbd>A</kbd><span>/</span><kbd>D</kbd><span data-i18n="controls.roll">roll / dodge</span></div>
      <div><kbd>LMB</kbd><span data-i18n="controls.cannons">cannons</span></div>
      <div><kbd>F</kbd><span data-i18n="controls.missile">missile</span></div>
      <div><kbd>R</kbd><span data-i18n="controls.reload">reload</span></div>
      <div><kbd>TAB</kbd><span data-i18n="controls.scoreboard">scoreboard</span></div>
      <div><kbd>H</kbd><span data-i18n="controls.hangar">hangar / forfeit</span></div>
      <div><kbd>C</kbd><span data-i18n="controls.lookBack">look back</span></div>
      <div><kbd>ESC</kbd><span data-i18n="controls.pause">pause</span></div>
    </div>
    <div class="touch-hint" data-i18n="menu.touchHint">DRAG THE LEFT STICK TO STEER · FIRE SHOOTS · MSL LAUNCHES</div>
    <div class="foot" data-i18n-html="menu.foot">EVERY KILL EARNS <b>+300 XP</b> &amp; <b>+$220</b> · 8 AIRCRAFT · 30 LEVELS</div>
  </div>
</div>

<div class="screen hangar hidden" id="hangar" data-el="hangar">
  <div class="hangar-head">
    <div class="hangar-title">
      <h2 data-i18n="hangar.title">HANGAR</h2>
      <p data-i18n="hangar.sub">Earn XP and credits in combat. Unlock by level, then buy with credits.</p>
    </div>
    <div class="hangar-wallet">
      <div><span data-i18n="menu.level">LEVEL</span><b data-el="h-level">1</b></div>
      <div><span data-i18n="menu.credits">CREDITS</span><b data-el="h-money">$0</b></div>
      <button class="btn primary small" data-el="hangar-launch" id="hangar-launch" data-i18n="menu.launch">LAUNCH</button>
      <button class="btn ghost small" data-el="hangar-close" id="hangar-close" data-i18n="score.close">CLOSE</button>
      <label class="lang-select mini">
        <span data-i18n="menu.language">LANGUAGE</span>
        <select data-el="lang-select-hangar" id="lang-select-hangar">${this.langOptions()}</select>
      </label>
    </div>
  </div>
  <div class="hangar-body">
    <div class="hangar-stage" data-el="hangar-stage">
      <canvas data-el="hangar-canvas" id="hangar-canvas"></canvas>
      <div class="stage-labels">
        <span class="stage-kicker" data-i18n="hangar.inspection">AIRCRAFT INSPECTION</span>
        <b data-el="stage-name">P-51 MUSTANG</b>
        <em data-el="stage-era">1944 · USA</em>
        <p data-el="stage-tag">Bare-metal legend.</p>
      </div>
      <div class="stage-hint" data-i18n="hangar.hint">HOVER AN AIRCRAFT TO INSPECT · CLICK TO SPIN FASTER</div>
      <button class="btn ghost small stage-inspect" data-el="inspect-open" id="inspect-open" data-i18n="hangar.inspect">INSPECT</button>
      <button class="btn ghost small inspect-back hidden" data-el="inspect-back" id="inspect-back" data-i18n="hangar.inspectBack">BACK TO HANGAR</button>
      <div class="inspect-hint hidden" data-el="inspect-hint" id="inspect-hint" data-i18n="hangar.inspectHint">DRAG TO ROTATE · SCROLL TO ZOOM</div>
    </div>
    <div class="plane-grid" data-el="plane-grid" id="plane-grid"></div>
  </div>
</div>

<div class="screen hud hidden" id="hud">
  <div class="hud-topleft panel">
    <div class="pilot-row"><i class="online-dot"></i><b data-el="hud-name">PILOT</b><span class="lvl" data-el="hud-level">LV 1</span></div>
    <div class="xp-row"><div class="xpbar"><i data-el="hud-xp"></i></div><span data-el="hud-xptext">0 / 400</span></div>
    <div class="credit-row"><span data-i18n="menu.credits">CREDITS</span><b data-el="hud-money">0</b></div>
  </div>
  <div class="hud-topright">
    <div class="top-stats panel">
      <div><span data-i18n="hud.kills">KILLS</span><b data-el="hud-kills">0</b></div>
      <div><span data-i18n="hud.deaths">DEATHS</span><b data-el="hud-deaths">0</b></div>
      <div><span data-i18n="hud.ping">PING</span><b data-el="hud-ping">--</b></div>
      <button class="icon-btn" data-el="mute-btn" id="mute-btn" data-i18n-title="hud.mute" title="Mute (M)">♪</button>
    </div>
    <div class="killfeed" data-el="killfeed" id="killfeed"></div>
  </div>
  <div class="weather-tag" data-el="weather-tag"><span data-i18n="hud.weather">WEATHER</span><b>CLEAR</b></div>
  <div class="hud-left">
    <div class="speedo panel">
      <div class="speed"><b data-el="hud-speed">0</b><span data-i18n="hud.kmh">KM/H</span></div>
      <div class="throttle">
        <div class="thr-head"><span data-i18n="hud.throttle">THROTTLE</span><b data-el="hud-throttle-num">75%</b></div>
        <div class="thrbar"><i data-el="hud-throttle"></i></div>
        <div class="thr-keys"><kbd>S</kbd><span data-i18n="hud.dec">DEC</span><kbd>W</kbd><span data-i18n="hud.inc">INC</span></div>
      </div>
      <div class="boost">
        <div class="thr-head"><span data-i18n="hud.afterburner">AFTERBURNER</span><b data-el="hud-boost-num">100%</b></div>
        <div class="boostbar"><i data-el="hud-boost"></i></div>
        <div class="thr-keys"><kbd>SHIFT</kbd><span data-i18n="controls.afterburner">afterburner</span></div>
      </div>
    </div>
    <div class="alt panel"><span data-i18n="hud.alt">ALT</span><b data-el="hud-alt">0</b><em data-i18n="hud.m">M</em></div>
    <div class="alt panel"><span data-i18n="hud.gload">G LOAD</span><b data-el="hud-g">1.0</b><em data-i18n="hud.g">G</em></div>
    <div class="alt panel"><span data-i18n="hud.airframe">AIRFRAME</span><b data-el="hud-plane">MUSTANG</b><em data-el="hud-era">1944</em></div>
    <div class="airframe-meta" data-el="hud-gun">6 x .50 CAL</div>
    <div class="systems panel">
      <div class="sys-head"><span data-i18n="hud.systems">SYSTEMS</span><b data-el="sys-status">NOMINAL</b></div>
      <div class="sys-row" data-el="sys-engine"><span data-i18n="hud.eng">ENG</span><div class="segs"><i></i><i></i><i></i></div></div>
      <div class="sys-row" data-el="sys-wing"><span data-i18n="hud.wing">WING</span><div class="segs"><i></i><i></i><i></i></div></div>
      <div class="sys-row" data-el="sys-tail"><span data-i18n="hud.tail">TAIL</span><div class="segs"><i></i><i></i><i></i></div></div>
    </div>
  </div>
  <div class="hud-left-extra" data-el="hud-left-extra">
    <div class="hud-data panel" data-el="hud-data">
      <div class="data-row basic"><span data-i18n="hud.vs">V/S</span><b data-el="hud-vsi">0</b><em>M/S</em></div>
      <div class="data-row basic"><span data-i18n="hud.aoa">AOA</span><b data-el="hud-aoa">0</b><em>°</em></div>
      <div class="data-row basic hud-rpm"><span data-i18n="hud.rpm">RPM</span><b data-el="hud-rpm">0</b></div>
      <div class="data-row adv"><span data-i18n="hud.mach">MACH</span><b data-el="hud-mach">0.00</b></div>
      <div class="data-row adv"><span data-i18n="hud.energy">ENERGY</span><b data-el="hud-energy">0</b><em data-i18n="hud.m">M</em></div>
      <div class="data-row adv"><span data-i18n="hud.margin">MARGIN</span><b data-el="hud-margin">0</b><em data-i18n="hud.kmh">KM/H</em></div>
    </div>
    <div class="target-panel panel hidden" data-el="target-panel">
      <div class="target-head"><span data-i18n="hud.target">TARGET</span><b data-el="tgt-name">—</b></div>
      <div class="target-row"><span data-i18n="hud.rng">RNG</span><b data-el="tgt-range">—</b><span data-i18n="hud.alt">ALT</span><b data-el="tgt-alt">—</b></div>
      <div class="target-row"><span data-i18n="hud.vc">Vc</span><b data-el="tgt-closure">—</b><em>M/S</em></div>
    </div>
    <div class="missile-panel panel hidden" id="missile-panel" data-el="missile-panel">
      <div class="msl-head"><span data-i18n="hud.missiles">MISSILES</span><b data-el="hud-missiles">2</b></div>
      <div class="msl-lockbar"><i data-el="hud-lockbar"></i></div>
      <div class="msl-reloadbar hidden" data-el="msl-reloadbar"><i data-el="hud-msl-reload"></i></div>
      <div class="msl-status" data-el="hud-lock-status">NO LOCK</div>
    </div>
  </div>
  <div class="hud-bottom">
    <div class="hull panel">
      <div class="hull-head"><span data-i18n="hud.hull">HULL INTEGRITY</span><b data-el="hud-hpnum">100</b></div>
      <div class="hullbar"><i data-el="hud-hp"></i></div>
    </div>
    <div class="ammo panel">
      <div class="ammo-head"><span data-i18n="hud.cannons">CANNONS</span><b data-el="hud-ammo">90</b></div>
      <div class="ammobar"><i data-el="hud-ammo-fill"></i></div>
      <div class="reload hidden" data-el="hud-reload"><span data-i18n="hud.reloading">RELOADING</span> <i></i></div>
    </div>
    <div class="minimap-wrap panel">
      <canvas data-el="minimap" id="minimap" width="180" height="180"></canvas>
      <span class="mm-label" data-el="mm-label">TACTICAL</span>
    </div>
  </div>
  <div class="mobile-controls" data-el="mobile-controls">
    <div class="touch-stick" data-el="touch-stick" data-i18n-aria="hud.ariaSteer" aria-label="Steering">
      <div class="touch-knob" data-el="touch-knob"></div>
    </div>
    <div class="touch-actions">
      <button class="touch-btn msl" data-el="touch-msl" data-i18n-aria="hud.ariaMsl" aria-label="Launch missile">MSL</button>
      <button class="touch-btn small" data-el="touch-reload" data-i18n-aria="hud.ariaReload" aria-label="Reload">R</button>
      <button class="touch-btn small" data-el="touch-look" data-i18n-aria="hud.ariaLook" aria-label="Look back">C</button>
      <button class="touch-btn small" data-el="touch-score" data-i18n-aria="hud.ariaScore" aria-label="Scoreboard">TAB</button>
      <button class="touch-btn small" data-el="touch-pause" data-i18n-aria="hud.ariaPause" aria-label="Pause">II</button>
      <button class="touch-btn small" data-el="touch-fullscreen" data-i18n-aria="hud.ariaFullscreen" aria-label="Fullscreen">⛶</button>
      <div class="touch-throttle">
        <button class="touch-btn small" data-el="touch-thr-up" data-i18n-aria="hud.ariaUp" aria-label="Throttle up">▲</button>
        <button class="touch-btn small" data-el="touch-thr-down" data-i18n-aria="hud.ariaDown" aria-label="Throttle down">▼</button>
        <button class="touch-btn small ab" data-el="touch-boost" data-i18n-aria="hud.afterburner" aria-label="Afterburner">AB</button>
      </div>
      <button class="touch-btn fire" data-el="touch-fire" data-i18n-aria="hud.ariaFire" aria-label="Fire">FIRE</button>
    </div>
  </div>
  <canvas class="reticle-canvas" data-el="reticle" aria-hidden="true"></canvas>
  <div class="crosshair" data-el="crosshair" id="crosshair">
    <svg viewBox="0 0 80 80" width="80" height="80">
      <circle cx="40" cy="40" r="13" fill="none" stroke="rgba(94,224,255,0.42)" stroke-width="1"/>
      <path d="M40 8 v5 M40 67 v5 M8 40 h5 M67 40 h5" stroke="rgba(94,224,255,0.55)" stroke-width="1.1"/>
      <circle cx="40" cy="40" r="1.8" fill="rgba(94,224,255,0.8)"/>
    </svg>
    <div class="hitmark" data-el="hitmark"></div>
  </div>
  <div class="stall hidden" data-el="stall" data-i18n="hud.stall">STALL</div>
  <div class="hit-zone" data-el="hit-zone"></div>
  <div class="vignette" data-el="vignette"></div>
  <div class="health-warn" data-el="health-warn"></div>
  <div class="hit-dir" data-el="hit-dir"><i></i></div>
  <div class="sun-flare" data-el="sun-flare">
    <i class="sun-core"></i>
    <i class="sun-ghost" style="--gf: 0.5"></i>
    <i class="sun-ghost" style="--gf: 0.82"></i>
    <i class="sun-ghost" style="--gf: 1.12"></i>
  </div>
  <div class="lightning-flash" data-el="lightning-flash"></div>
  <div class="alerts" data-el="alerts"></div>
  <div class="crosshair-msg hidden" data-el="crosshair-msg" data-i18n="hud.returnArea">RETURN TO COMBAT AREA</div>
</div>

<div class="screen overlay death hidden" id="death">
  <div class="death-card">
    <div class="death-kicker" data-i18n="death.signal">SIGNAL LOST</div>
    <h2 data-el="death-title">SHOT DOWN</h2>
    <p class="death-by"><span data-i18n="death.by">BY</span> <b data-el="death-by">UNKNOWN</b></p>
    <div class="death-spectate" data-el="death-spectate">
      <span data-i18n="death.spectating">SPECTATING</span> <b data-el="spectate-name">—</b>
    </div>
    <div class="death-detail" data-el="death-detail">AIRFRAME DESTROYED</div>
    <div class="death-respawn"><span data-i18n="death.redeployIn">REDEPLOY IN</span> <b data-el="death-count">4</b></div>
    <div class="death-btns">
      <button class="btn primary" data-el="redeploy" id="redeploy" data-i18n="death.redeployNow">REDEPLOY NOW</button>
      <button class="btn ghost" data-el="death-hangar" id="death-hangar" data-i18n="death.hangar">HANGAR</button>
    </div>
  </div>
</div>

<div class="screen overlay scorebox hidden" id="score">
  <h2 data-i18n="score.title">SCOREBOARD</h2>
  <p class="score-summary" data-el="score-summary"></p>
  <div class="score-table" data-el="score-rows"></div>
  <button class="btn ghost small score-close" data-el="score-close" id="score-close" data-i18n="score.close">CLOSE</button>
</div>

<div class="screen overlay pause hidden" id="pause">
  <div class="pause-card">
    <span class="pause-kicker" data-i18n="pause.kicker">SORTIE SUSPENDED</span>
    <h2 data-i18n="pause.title">PAUSED</h2>
    <p data-i18n="pause.body">Local controls are paused. The arena keeps running.</p>
    <div class="pause-actions">
      <button class="btn primary" data-el="pause-resume" id="pause-resume" data-i18n="pause.resume">RESUME</button>
      <button class="btn ghost" data-el="pause-hangar" id="pause-hangar" data-i18n="pause.hangar">HANGAR</button>
      <button class="btn ghost" data-el="pause-reset" id="pause-reset" data-i18n="pause.reset">RESET PROGRESS</button>
    </div>
    <span class="pause-note" data-i18n="pause.resetNote">RESET CLEARS XP, CREDITS, KILLS AND OWNED AIRCRAFT</span>
  </div>
</div>

<div class="screen overlay connecting hidden" id="connecting">
  <div class="connect-card">
    <div class="spinner"></div>
    <h3 data-el="connect-text" data-i18n="connect.title">CONNECTING TO ARENA</h3>
    <p data-i18n="connect.sub">Establishing uplink…</p>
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
    if (this.inspecting) this.closeInspect(true);
    this.hidePause();
    document.getElementById('hangar')?.classList.add('hidden');
    this.screen = 'menu';
    this.applyScreen();
  }

  showHud() {
    if (this.inspecting) this.closeInspect(true);
    this.hidePause();
    this.screen = 'playing';
    document.getElementById('hangar')?.classList.add('hidden');
    this.applyScreen();
  }

  showPause(profile: Profile | null) {
    if (profile) this.profile = profile;
    this.disarmReset();
    document.getElementById('pause')?.classList.remove('hidden');
  }

  hidePause() {
    this.disarmReset();
    document.getElementById('pause')?.classList.add('hidden');
  }

  private disarmReset() {
    this.resetArmed = false;
    if (this.resetTimer) {
      window.clearTimeout(this.resetTimer);
      this.resetTimer = undefined;
    }
    const btn = this.el['pause-reset'];
    if (btn) {
      btn.textContent = t('pause.reset');
      btn.classList.remove('danger');
    }
  }

  setPauseBusy(text: string) {
    const btn = this.el['pause-reset'];
    if (!btn) return;
    btn.textContent = text;
    btn.classList.add('disabled');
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
    this.el['hud-level'].textContent = t('hud.level', { level: info.level });
    this.el['hud-money'].textContent = fmt(profile.money);
    this.el['hud-kills'].textContent = String(profile.kills);
    this.el['hud-deaths'].textContent = String(profile.deaths);
    this.el['hud-name'].textContent = profile.name.toUpperCase();
    const pct = Math.round(info.pct * 100);
    this.el['hud-xp'].style.width = `${pct}%`;
    this.el['hud-xptext'].textContent =
      info.level >= MAX_LEVEL ? t('hud.maxLevel') : `${fmt(info.into)} / ${fmt(info.need)} XP`;
    const nameInput = this.el['name-input'] as HTMLInputElement;
    if (nameInput && !nameInput.matches(':focus')) nameInput.value = profile.name;
    if (this.screen === 'hangar') this.renderHangar();
  }

  showHangar(profile: Profile | null) {
    if (this.inspecting) this.closeInspect(true);
    this.hidePause();
    if (profile) this.profile = profile;
    if (this.screen !== 'hangar') this.hangarReturn = this.screen;
    this.screen = 'hangar';
    this.el['toasts'].textContent = '';
    this.el['alerts'].textContent = '';
    this.preview.setPlane(profile?.plane || 'mustang', false);
    this.renderHangar();
    this.applyScreen();
    window.dispatchEvent(new CustomEvent('skyduel:hangar', { detail: true }));
  }

  closeHangar() {
    if (this.screen !== 'hangar') return;
    this.closeInspect(true);
    if (this.profile) this.renderProfile(this.profile);
    this.screen = this.hangarReturn;
    this.applyScreen();
    window.dispatchEvent(new CustomEvent('skyduel:hangar', { detail: false }));
  }

  private openInspect(plane?: string) {
    const id = plane || this.preview.current || this.profile?.plane || 'mustang';
    if (this.inspectTimer) {
      window.clearTimeout(this.inspectTimer);
      this.inspectTimer = undefined;
    }
    this.inspecting = true;
    this.inspectPlane(id, false);
    this.el['hangar'].classList.add('inspecting');
    this.el['inspect-back'].classList.remove('hidden');
    this.el['inspect-hint'].classList.remove('hidden');
    this.preview.setInspect(true);
    this.el['inspect-back'].focus();
  }

  private closeInspect(immediate = false) {
    if (!this.inspecting) return;
    this.inspecting = false;
    this.preview.setInspect(false);
    this.el['inspect-back'].classList.add('hidden');
    this.el['inspect-hint'].classList.add('hidden');
    if (this.inspectTimer) window.clearTimeout(this.inspectTimer);
    const finish = () => {
      this.el['hangar'].classList.remove('inspecting');
      this.inspectTimer = undefined;
    };
    if (immediate) finish();
    else this.inspectTimer = window.setTimeout(finish, 650);
  }

  get isInspecting() {
    return this.inspecting;
  }

  private renderHangar() {
    const p = this.profile;
    if (!p) return;
    const info = levelInfo(p.xp);
    this.el['h-level'].textContent = String(info.level);
    this.el['h-money'].textContent = `$${fmt(p.money)}`;
    const shots = this.preview.thumbnails();
    const grid = this.el['plane-grid'];
    grid.innerHTML = PLANES.map((spec) => {
      const owned = p.owned.includes(spec.id);
      const selected = p.plane === spec.id;
      const levelOk = info.level >= spec.level;
      const afford = p.money >= spec.price;
      let action = 'buy';
      let label = t('hangar.buy', { price: `$${fmt(spec.price)}` });
      let disabled = false;
      if (owned && selected) {
        action = 'select';
        label = t('hangar.active');
        disabled = true;
      } else if (owned) {
        action = 'select';
        label = t('hangar.equip');
      } else if (!levelOk) {
        action = 'buy';
        label = t('hangar.levelReq', { level: spec.level });
        disabled = true;
      } else if (!afford) {
        action = 'buy';
        label = t('hangar.need', { price: `$${fmt(spec.price - p.money)}` });
        disabled = true;
      }
      const cls = [
        'plane-card',
        owned ? 'owned' : 'locked',
        selected ? 'selected' : '',
        levelOk ? 'level-ok' : '',
      ].join(' ');
      const shot = shots.get(spec.id);
      return `<article class="${cls}" data-plane-id="${spec.id}" style="--accent:${spec.accent};--body:${spec.body}">
        <div class="card-top">
          <span class="tier">${t('hangar.tier', { tier: spec.tier })}</span>
          <span class="req ${levelOk ? 'ok' : 'no'}">${t('hangar.lvl', { level: spec.level })}</span>
        </div>
        <div class="card-visual">${shot ? `<img class="plane-shot" src="${shot}" alt="${spec.name}" />` : planeIcon(spec.body, spec.accent, spec.model.kind === 'prop')}</div>
        <div class="card-era">${spec.era} <em>${t(spec.model.kind === 'jet' ? 'plane.jet' : 'plane.prop')}</em></div>
        <h3>${spec.name}</h3>
        <p class="card-tag">${this.planeTagline(spec.id)}</p>
        <div class="card-guns">${spec.gunLabel}${spec.missileLabel ? ` · ${spec.missileLabel}` : ''}</div>
        <div class="card-stats">${statBars(spec)}</div>
        <div class="card-foot">
          <div class="card-price">${owned ? `<span class="owned-tag">${t('hangar.owned')}</span>` : `$${fmt(spec.price)}`}</div>
          <div class="card-actions">
            <button class="btn ghost small inspect-btn" data-plane="${spec.id}" data-action="inspect">${t('hangar.inspect')}</button>
            <button class="btn ${disabled ? 'disabled' : selected ? 'active' : 'ghost'} small" data-plane="${spec.id}" data-action="${action}" data-disabled="${disabled ? 1 : 0}">${label}</button>
          </div>
        </div>
      </article>`;
    }).join('');
    this.inspectPlane(this.preview.current || p.plane, false);
  }

  private planeTagline(id: string): string {
    if (!PLANE_BY_ID[id]) return '';
    return t(`plane.${id}` as Parameters<typeof t>[0]);
  }

  private inspectPlane(id: string, hover: boolean) {
    const spec = this.preview.setPlane(id, hover);
    if (!spec) return;
    this.el['stage-name'].textContent = spec.name;
    this.el['stage-era'].textContent = `${spec.era} · ${t('hangar.tier', { tier: spec.tier })}`;
    this.el['stage-tag'].textContent = this.planeTagline(spec.id);
  }

  updateHangar(dt: number) {
    if (this.screen === 'hangar') this.preview.update(dt);
  }

  updateFlight(f: FlightHud) {
    const spec = PLANE_BY_ID[f.plane];
    if (spec) this.applyHudTheme(spec);
    this.el['hud-speed'].textContent = fmt(f.speed * 3.6);
    this.el['hud-alt'].textContent = fmt(f.alt);
    this.el['hud-throttle'].style.width = `${Math.round(f.throttle * 100)}%`;
    this.el['hud-throttle-num'].textContent = `${Math.round(f.throttle * 100)}%`;
    this.el['hud-boost'].style.width = `${Math.round(f.boost * 100)}%`;
    this.el['hud-boost-num'].textContent = `${Math.round(f.boost * 100)}%`;
    this.el['hud-boost'].classList.toggle('active', f.boostActive);
    this.el['hud-boost'].classList.toggle('low', f.boost < 0.22);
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
    this.el['hud-plane'].textContent = PLANE_BY_ID[f.plane]?.short || f.plane.toUpperCase();
    this.el['hud-ammo'].classList.toggle('low', f.ammo <= Math.max(8, f.maxAmmo * 0.25));
    this.el['hud-speed'].classList.toggle('stalling', f.stall > 0.12);
    this.el['hud-g'].textContent = f.gforce.toFixed(1);
    this.el['hud-g'].classList.toggle('high', f.gforce > 7.5);

    this.el['hud-vsi'].textContent = `${f.vsi >= 0 ? '+' : ''}${f.vsi.toFixed(0)}`;
    this.el['hud-vsi'].classList.toggle('down', f.vsi < -1);
    this.el['hud-aoa'].textContent = String(Math.round(f.aoa));
    this.el['hud-aoa'].classList.toggle('high', f.aoa > 14);
    this.el['hud-rpm'].textContent = f.rpm > 0 ? String(Math.round(f.rpm)) : '--';
    this.el['hud-mach'].textContent = f.mach.toFixed(2);
    this.el['hud-energy'].textContent = fmt(f.energy);
    this.el['hud-margin'].textContent = String(Math.round(f.stallMargin));
    this.el['hud-margin'].classList.toggle('low', f.stallMargin < 40);

    const target = f.target;
    const advanced = (PLANE_BY_ID[f.plane]?.tier ?? 1) >= 4;
    const tgtPanel = this.el['target-panel'];
    tgtPanel.classList.toggle('hidden', !advanced || !target);
    if (target) {
      this.el['tgt-name'].textContent = target.name.toUpperCase();
      this.el['tgt-range'].textContent = `${Math.round(target.dist)}M`;
      this.el['tgt-alt'].textContent = `${target.alt >= 0 ? '▲' : '▼'}${Math.abs(Math.round(target.alt))}M`;
      this.el['tgt-closure'].textContent = `${target.closure >= 0 ? '+' : ''}${Math.round(target.closure)}`;
    }

    const missilePanel = this.el['missile-panel'];
    const hasMissiles = (spec?.missiles ?? 0) > 0;
    missilePanel.classList.toggle('hidden', !hasMissiles);
    this.el['touch-msl']?.classList.toggle('hidden', !hasMissiles);
    if (hasMissiles) {
      this.el['hud-missiles'].textContent = String(Math.max(0, f.missileAmmo));
      const reloading = f.missileAmmo <= 0;
      this.el['msl-reloadbar'].classList.toggle('hidden', !reloading);
      this.el['hud-msl-reload'].style.width = `${Math.round(f.missileReload * 100)}%`;
      this.el['hud-lockbar'].style.width = `${Math.round(f.lockPct * 100)}%`;
      this.el['hud-lockbar'].classList.toggle('ready', f.lockReady);
      let status = t('hud.noLock');
      if (reloading) status = t('hud.reloading');
      else if (f.lockReady) status = `${t('hud.locked')} · ${f.lockName || t('hud.targetFallback')} · F`;
      else if (f.lockPct > 0) status = t('hud.locking', { pct: Math.round(f.lockPct * 100) });
      else if (f.lockReason) status = f.lockReason;
      this.el['hud-lock-status'].textContent = status;
      this.el['hud-lock-status'].classList.toggle('ready', f.lockReady && !reloading);
    }
    this.setStall(f.stall);
  }

  private applyHudTheme(spec: PlaneSpec) {
    if (this.hudPlaneId === spec.id) return;
    this.hudPlaneId = spec.id;
    const hud = document.getElementById('hud');
    if (!hud) return;
    hud.classList.remove(
      'hud-prop',
      'hud-jet',
      'hud-tier-1',
      'hud-tier-2',
      'hud-tier-3',
      'hud-tier-4',
      'hud-tier-5',
      'hud-advanced',
    );
    hud.classList.add(spec.model.kind === 'jet' ? 'hud-jet' : 'hud-prop');
    const tier = Math.min(5, Math.max(1, spec.tier));
    hud.classList.add(`hud-tier-${tier}`);
    if (tier >= 4) hud.classList.add('hud-advanced');
    hud.style.setProperty('--hud-accent', spec.accent);
    this.el['hud-era'].textContent = spec.era.split('·')[0].trim();
    this.el['hud-gun'].textContent = spec.gunLabel;
  }

  setSystems(sys: { engine: number; wingL: number; wingR: number; tail: number }) {
    const apply = (key: string, value: number) => {
      const row = this.el[`sys-${key}`];
      if (!row) return;
      row.querySelectorAll('i').forEach((seg, i) => seg.classList.toggle('on', i < value));
      row.classList.toggle('warn', value > 0 && value < 3);
      row.classList.toggle('crit', value >= 3);
    };
    apply('engine', sys.engine);
    apply('wing', Math.max(sys.wingL, sys.wingR));
    apply('tail', sys.tail);
    const worst = Math.max(sys.engine, sys.wingL, sys.wingR, sys.tail);
    const status = this.el['sys-status'];
    status.textContent = worst >= 3 ? t('hud.critical') : worst > 0 ? t('hud.damaged') : t('hud.nominal');
    status.classList.toggle('warn', worst > 0 && worst < 3);
    status.classList.toggle('crit', worst >= 3);
  }

  setStall(amount: number) {
    const el = this.el['stall'];
    const active = amount > 0.22;
    el.classList.toggle('hidden', !active);
    el.style.opacity = String(Math.min(1, 0.35 + amount));
    el.style.transform = `translateX(-50%) scale(${1 + Math.min(0.25, amount * 0.3)})`;
  }

  updateG(g: number) {
    const el = this.el['hud-g'];
    el.textContent = g.toFixed(1);
    el.classList.toggle('high', g > 7.5);
  }

  hitZone(label: string, zone: string, x: number, y: number) {
    const el = this.el['hit-zone'];
    el.textContent = label;
    el.className = `hit-zone zone-${zone}`;
    el.style.left = `${x}px`;
    el.style.top = `${y - 56}px`;
    void el.offsetWidth;
    el.classList.add('on');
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

  damageFlash(strength = 1) {
    const v = this.el['vignette'];
    v.style.setProperty('--hurt', String(Math.min(1, 0.5 + strength * 0.4)));
    v.classList.remove('on');
    void v.offsetWidth;
    v.classList.add('on');
  }

  hitDirection(angle: number, strength = 1) {
    const el = this.el['hit-dir'];
    if (!el) return;
    el.style.setProperty('--hit-angle', `${angle}rad`);
    el.style.setProperty('--hit-alpha', String(Math.min(1, 0.35 + strength * 0.65)));
    el.classList.remove('on');
    void el.offsetWidth;
    el.classList.add('on');
  }

  setHealthWarn(pct: number) {
    const el = this.el['health-warn'];
    if (!el) return;
    const on = pct < 0.4;
    el.classList.toggle('on', on);
    if (on) el.style.setProperty('--warn', String(Math.min(0.85, (0.4 - pct) * 2.4)));
  }

  setSunFlare(x: number, y: number, opacity: number) {
    const el = this.el['sun-flare'];
    if (!el) return;
    el.style.opacity = String(Math.max(0, Math.min(1, opacity)));
    if (opacity <= 0.01) return;
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    const core = el.querySelector('.sun-core') as HTMLElement | null;
    if (core) {
      core.style.left = `${x}px`;
      core.style.top = `${y}px`;
    }
    el.querySelectorAll<HTMLElement>('.sun-ghost').forEach((ghost) => {
      const f = Number(ghost.style.getPropertyValue('--gf') || '0.6');
      ghost.style.left = `${x + (cx - x) * f}px`;
      ghost.style.top = `${y + (cy - y) * f}px`;
    });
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

  showConnecting(text = t('connect.title')) {
    this.el['connect-text'].textContent = text;
    document.getElementById('connecting')?.classList.remove('hidden');
  }

  hideConnecting() {
    document.getElementById('connecting')?.classList.add('hidden');
  }

  showDeath(killer: string, plane: string, detail = t('death.destroyed'), title = t('death.shotDown')) {
    this.screen = 'dead';
    this.hangarReturn = 'dead';
    document.getElementById('death')?.classList.remove('spectating');
    document.getElementById('hud')?.classList.remove('spectating');
    this.el['death-title'].textContent = title;
    this.el['death-by'].textContent = killer ? killer.toUpperCase() : t('death.theSea');
    this.el['death-detail'].textContent = detail;
    this.applyScreen();
    this.setCrosshairMsg(null);
    void plane;
  }

  /** Switch the death overlay into the compact kill-cam bar for a named enemy. */
  setSpectate(name: string | null) {
    const panel = document.getElementById('death');
    if (!panel) return;
    panel.classList.toggle('spectating', !!name);
    document.getElementById('hud')?.classList.toggle('spectating', !!name);
    const label = this.el['spectate-name'];
    if (label) label.textContent = name ? name.toUpperCase() : '—';
  }

  updateRespawn(n: number) {
    this.el['death-count'].textContent = String(Math.max(0, Math.ceil(n)));
  }

  hideDeath() {
    document.getElementById('death')?.classList.remove('spectating');
    document.getElementById('hud')?.classList.remove('spectating');
    this.screen = 'playing';
    this.applyScreen();
  }

  showScore(show: boolean, roster: RosterEntry[], myId: string) {
    const box = document.getElementById('score');
    if (!box) return;
    this.showScoreVisible = show;
    this.myId = myId;
    box.classList.toggle('hidden', !show);
    if (!show) return;
    const rows = [...roster].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
    const humans = rows.filter((r) => !r.bot).length;
    const bots = rows.length - humans;
    this.el['score-summary'].textContent = t('score.summary', { players: humans, bots });
    this.el['score-rows'].innerHTML = `<div class="score-row head"><span>#</span><span>${t('score.pilot')}</span><span>${t('score.lvl')}</span><span>${t('score.kills')}</span><span>${t('score.deaths')}</span></div>${rows
      .map(
        (r, i) => `<div class="score-row ${r.id === myId ? 'me' : ''}"><span>${i + 1}</span><span>${esc(r.name)} <em class="${r.bot ? 'bot-tag' : 'player-tag'}">${r.bot ? t('score.bot') : t('score.player')}</em></span><span>${r.level}</span><span>${r.kills}</span><span>${r.deaths}</span></div>`,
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

  drawMinimap(pos: [number, number, number], forward: [number, number, number], contacts: Array<{ x: number; y: number; z: number; f: [number, number, number]; bot: boolean; id: string; burning: boolean }>, myId: string, selectedId = '') {
    const ctx = this.mmCtx;
    const w = this.minimap.width;
    const h = this.minimap.height;
    const cx = w / 2;
    const cy = h / 2;
    const range = 2600;
    const scale = (w / 2 - 8) / range;
    const now = performance.now();
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, w / 2 - 4, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = 'rgba(5, 16, 24, 0.62)';
    ctx.fillRect(0, 0, w, h);

    // Island silhouettes under the contacts.
    for (const land of LANDMARKS) {
      const dx = (land.x - pos[0]) * scale;
      const dz = (land.z - pos[2]) * scale;
      const r = land.radius * scale;
      if (Math.hypot(dx, dz) - r > w / 2) continue;
      ctx.beginPath();
      for (let i = 0; i <= 24; i++) {
        const ang = (i / 24) * Math.PI * 2;
        const rr = coastlineRadius(land, ang) * scale;
        const x = cx + dx + Math.cos(ang) * rr;
        const y = cy + dz + Math.sin(ang) * rr;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = land.kind === 'mountain' ? 'rgba(150, 162, 156, 0.26)' : 'rgba(84, 146, 92, 0.3)';
      ctx.fill();
      ctx.strokeStyle = land.kind === 'mountain' ? 'rgba(196, 210, 205, 0.38)' : 'rgba(126, 216, 156, 0.4)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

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

    // compass ticks and cardinals
    ctx.strokeStyle = 'rgba(94,224,255,0.28)';
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const outer = w / 2 - 6;
      const inner = outer - (i % 3 === 0 ? 7 : 3);
      ctx.beginPath();
      ctx.moveTo(cx + Math.sin(a) * inner, cy - Math.cos(a) * inner);
      ctx.lineTo(cx + Math.sin(a) * outer, cy - Math.cos(a) * outer);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(94,224,255,0.5)';
    ctx.font = '600 9.5px JetBrains Mono, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const labels: Array<[string, number, number]> = [
      ['N', cx, 14],
      ['E', w - 13, cy],
      ['S', cx, h - 14],
      ['W', 13, cy],
    ];
    for (const [label, x, y] of labels) ctx.fillText(label, x, y);

    // contacts
    let nearest = Infinity;
    for (const c of contacts) {
      if (c.id === myId) continue;
      const worldDist = Math.hypot(c.x - pos[0], c.z - pos[2]);
      nearest = Math.min(nearest, Math.hypot(c.x - pos[0], c.y - pos[1], c.z - pos[2]));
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
      const alt = c.y - pos[1];
      const selected = c.id === selectedId;
      const baseColor = c.bot ? '#ffb347' : '#ff5f5f';

      // Vertical altitude spike: up = above you, down = below you.
      if (Math.abs(alt) > 35) {
        const above = alt > 0;
        const len = Math.min(10, 3 + Math.abs(alt) / 130);
        const tip = py + (above ? -(7 + len) : 7 + len);
        ctx.strokeStyle = above ? 'rgba(124,241,255,0.9)' : 'rgba(255,179,71,0.92)';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(px, py + (above ? -5 : 5));
        ctx.lineTo(px, tip);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(px - 2.6, tip + (above ? 3 : -3));
        ctx.lineTo(px, tip);
        ctx.lineTo(px + 2.6, tip + (above ? 3 : -3));
        ctx.stroke();
        if (selected) {
          ctx.fillStyle = above ? 'rgba(170,247,255,0.95)' : 'rgba(255,205,140,0.95)';
          ctx.font = '600 9px JetBrains Mono, monospace';
          ctx.textAlign = 'left';
          ctx.fillText(`${above ? '+' : '-'}${Math.round(Math.abs(alt) / 10) * 10}m`, px + 6, tip + (above ? -2 : 2));
        }
      }

      // Blip
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(Math.atan2(c.f[0], -c.f[2]));
      ctx.fillStyle = edge ? `${baseColor}88` : baseColor;
      ctx.beginPath();
      ctx.moveTo(0, -5);
      ctx.lineTo(3.6, 4);
      ctx.lineTo(-3.6, 4);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Close-range halo
      if (worldDist < 700 && !edge) {
        ctx.strokeStyle = `rgba(255,110,110,${0.18 + 0.18 * Math.sin(now * 0.008)})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(px, py, 8, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Burning airframe: a pulsing ember halo marks an easy kill.
      if (c.burning) {
        const glow = 0.45 + 0.35 * Math.sin(now * 0.014 + px);
        ctx.strokeStyle = `rgba(255,132,36,${glow})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(px, py, 10.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = `rgba(255,180,80,${0.55 + glow * 0.4})`;
        ctx.beginPath();
        ctx.arc(px, py - 11, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }

      // Selected contact ring
      if (selected) {
        ctx.strokeStyle = `rgba(94,224,255,${0.55 + 0.3 * Math.sin(now * 0.01)})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(px, py, 9, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Out-of-range chevron pointing outward
      if (edge) {
        const ux = dx / max;
        const uy = dy / max;
        const bx = px + ux * 8;
        const by = py + uy * 8;
        ctx.strokeStyle = 'rgba(255,120,120,0.7)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(bx - ux * 3 - uy * 3, by - uy * 3 + ux * 3);
        ctx.lineTo(bx, by);
        ctx.lineTo(bx - ux * 3 + uy * 3, by - uy * 3 - ux * 3);
        ctx.stroke();
      }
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

    const nm = this.el['mm-label'];
    if (nm) {
      nm.textContent = Number.isFinite(nearest)
        ? `${t('hud.tactical')} · ${Math.round(nearest / 10) * 10}M`
        : t('hud.tactical');
    }
  }

  setMuted(muted: boolean) {
    const b = this.el['mute-btn'];
    b.textContent = muted ? '✕' : '♪';
    b.classList.toggle('muted', muted);
  }

  setWeather(kind: WeatherKind) {
    this.lastWeather = kind;
    const tag = this.el['weather-tag'];
    if (!tag) return;
    const label =
      kind === 'cloudy'
        ? t('weather.cloudy')
        : kind === 'storm'
          ? t('weather.storm')
          : kind === 'rain'
            ? t('weather.rain')
            : t('weather.clear');
    const b = tag.querySelector('b');
    if (b) b.textContent = label;
    tag.classList.remove('clear', 'cloudy', 'rain', 'storm');
    tag.classList.add(kind);
  }

  lightningFlash() {
    const el = this.el['lightning-flash'];
    if (!el) return;
    el.classList.remove('flash');
    // Restart the CSS animation even when strikes are close together.
    void el.offsetWidth;
    el.classList.add('flash');
    window.setTimeout(() => el.classList.remove('flash'), 700);
  }

  private async shareGame() {
    const url = 'https://sky.zuraregan.workers.dev/';
    const text = t('share.text');
    if (navigator.share) {
      try {
        await navigator.share({ title: 'ACEWAKE', text, url });
      } catch {
        // Native share cancelled or unavailable; do not double-prompt.
      }
      return;
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(`${text}\n${url}`);
        this.toast(t('share.copied'), t('share.copiedSub'), 'good');
        return;
      }
    } catch {
      // Fall back to a manual copy box.
    }
    window.prompt(t('share.prompt'), url);
  }

  private bindTouchControls() {
    const stick = this.el['touch-stick'];
    const knob = this.el['touch-knob'];
    let stickId = -1;
    let stickActive = false;
    const moveStick = (e: PointerEvent) => {
      const r = stick.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      let dx = e.clientX - cx;
      let dy = e.clientY - cy;
      const max = Math.max(28, r.width * 0.32);
      const len = Math.hypot(dx, dy);
      if (len > max) {
        dx *= max / len;
        dy *= max / len;
      }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      this.onTouchSteer(dx / max, -dy / max);
    };
    const endStick = () => {
      if (!stickActive) return;
      stickActive = false;
      stickId = -1;
      knob.style.transform = 'translate(0, 0)';
      this.onTouchSteerEnd();
    };
    stick.addEventListener('pointerdown', (e) => {
      stickActive = true;
      stickId = e.pointerId;
      try {
        stick.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      moveStick(e);
      e.preventDefault();
    });
    stick.addEventListener('pointermove', (e) => {
      if (!stickActive || e.pointerId !== stickId) return;
      moveStick(e);
      e.preventDefault();
    });
    stick.addEventListener('pointerup', (e) => {
      if (e.pointerId === stickId) endStick();
    });
    stick.addEventListener('pointercancel', endStick);
    stick.addEventListener('lostpointercapture', endStick);

    const hold = (el: HTMLElement, down: () => void, up: () => void) => {
      let pointerId = -1;
      const start = (e: PointerEvent) => {
        pointerId = e.pointerId;
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        el.classList.add('active');
        down();
        e.preventDefault();
      };
      const end = (e: PointerEvent) => {
        if (pointerId !== -1 && e.pointerId !== pointerId) return;
        pointerId = -1;
        el.classList.remove('active');
        up();
      };
      el.addEventListener('pointerdown', start);
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
      el.addEventListener('lostpointercapture', end);
    };

    const tap = (el: HTMLElement, action: () => void) => {
      el.addEventListener('pointerdown', (e) => {
        el.classList.add('active');
        action();
        window.setTimeout(() => el.classList.remove('active'), 130);
        e.preventDefault();
      });
    };

    hold(
      this.el['touch-fire'],
      () => this.onTouchFire(true),
      () => this.onTouchFire(false),
    );
    hold(
      this.el['touch-look'],
      () => this.onTouchLook(true),
      () => this.onTouchLook(false),
    );
    hold(
      this.el['touch-thr-up'],
      () => this.onTouchThrottle(1, true),
      () => this.onTouchThrottle(1, false),
    );
    hold(
      this.el['touch-thr-down'],
      () => this.onTouchThrottle(-1, true),
      () => this.onTouchThrottle(-1, false),
    );
    hold(
      this.el['touch-boost'],
      () => this.onTouchBoost(true),
      () => this.onTouchBoost(false),
    );
    tap(this.el['touch-msl'], () => this.onTouchMissile());
    tap(this.el['touch-reload'], () => this.onTouchReload());
    tap(this.el['touch-pause'], () => this.onTouchPause());
    tap(this.el['touch-score'], () => this.onTouchScore());

    const fullscreen = this.el['touch-fullscreen'];
    fullscreen.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      fullscreen.classList.add('active');
      window.setTimeout(() => fullscreen.classList.remove('active'), 130);
      const root = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void>;
      };
      if (document.fullscreenElement) {
        const exit = document.exitFullscreen;
        if (exit) void exit.call(document).catch(() => {});
      } else if (root.requestFullscreen) {
        void root.requestFullscreen().catch(() => {});
      } else if (root.webkitRequestFullscreen) {
        void root.webkitRequestFullscreen().catch(() => {});
      }
    });

    window.addEventListener('blur', () => {
      for (const el of this.root.querySelectorAll<HTMLElement>('.touch-btn.active')) el.classList.remove('active');
      this.onTouchSteerEnd();
      this.onTouchFire(false);
      this.onTouchLook(false);
      this.onTouchThrottle(1, false);
      this.onTouchThrottle(-1, false);
      this.onTouchBoost(false);
    });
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
