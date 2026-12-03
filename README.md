# SKY DUEL

Arcade-sim aerial PvP in the browser. Mouse-aim dogfighting with a real energy model, locational damage, a propeller-to-jet hangar and a persistent XP/credit progression.

Live build: **https://sky-duel.zuraregan.workers.dev**  
Repo: **https://github.com/zuraregan-sys/sky-duel**

![Sky Duel](docs/screenshot.jpg)

## Flight model

The plane has weight and energy, not just a camera:

- **Energy** — thrust, parasitic drag, induced drag from hard turns, and gravity along the nose. Climb and the airspeed falls; dive and it builds. A sustained vertical climb bleeds down through the stall, drops the nose and forces a recovery dive.
- **Stall** — below the wing's stall speed lift collapses: control authority drops hard, the nose wanders down, the airframe sinks, the screen buffets, a stall horn sounds and the **STALL** warning flashes. A short stall-hold keeps the recovery readable.
- **Turn rate** — full stick at low speed gives the tightest radius (roughly `V/ω`); high speed stiffens the controls. Throttle has spool-up lag, velocity lags the nose, and the chase camera rolls and trails the aircraft.
- **G loading** — turning at speed pulls G; high-G turns bleed energy faster and shake the camera. The HUD shows live G.
- **Damage consequences** — a damaged airframe changes how it flies, not just its HP.

## Locational damage

Impacts are classified in the target's local frame, validated server-side:

| Zone | Effect |
| --- | --- |
| **Cockpit** | instant pilot kill |
| **Wing** | stability loss, roll drift, reduced turn rate, wing smoke |
| **Engine** | thrust/power loss, black smoke and fire |
| **Tail** | reduced pitch/turn authority |
| **Fuselage** | hull damage |

The HUD **SYSTEMS** panel tracks ENG / WING / TAIL damage. Hits show a **WING / ENGINE / TAIL / PILOT** marker at the crosshair, and damaged planes trail smoke (and fire at critical engine damage).

## Aircraft (propellers → jets)

All silhouettes are procedural, with the cues of their real counterparts: elliptical Spitfire wings, the Corsair's gull wing, swept Sabre and MiG wings, the Phantom's twin tails and the Raptor's delta planform.

| Level | Aircraft | Price | Class |
| --- | --- | --- | --- |
| 1 | P-51 Mustang | free | bare-metal prop fighter |
| 2 | Spitfire Mk IX | $600 | elliptical-wing turner |
| 4 | A6M Zero | $1,600 | ultra-agile, fragile |
| 6 | F4U Corsair | $3,500 | gull-wing heavy fighter |
| 9 | F-86 Sabre | $7,000 | first-generation jet |
| 12 | MiG-15 | $12,000 | swept-wing jet |
| 16 | F-4 Phantom II | $20,000 | twin-engine heavyweight |
| 20 | F-22 Raptor | $35,000 | apex stealth fighter |

Kills pay **+300 XP and +$220**; assists pay **+120 XP / +$60**. Money, XP, owned aircraft and the selected airframe persist per pilot.

## Combat

- WebSocket free-for-all on a Cloudflare Durable Object, 12 pilot slots, server-side hit validation and cockpit/pilot checks.
- Three AI aces fill the arena. They fly slower than a player, make aim errors, miss often, break defensively when you get on their six, and sometimes dogfight each other.
- Kill feed, scoreboard (`TAB`), assists, hit markers, tactical minimap, damage vignette and respawn flow.
- Procedural audio: separate prop and turbine engine layers, wind, cannon with punch, explosions through a convolution reverb, hit pings, stall horn, damage alarm and level-up sting.

## Controls

| Input | Action |
| --- | --- |
| Mouse | Aim / steer |
| `W` / `S` | Throttle up / down |
| Left mouse / `Space` | Cannons |
| `R` | Reload |
| `TAB` | Scoreboard |
| `H` | Hangar (menu or while down) |
| `M` | Mute |
| `Esc` | Close overlays |

## Stack

- **Client:** TypeScript, Three.js, Vite, hand-written CSS HUD, WebAudio synthesis.
- **Server:** Cloudflare Worker + Durable Object (`Arena`), static assets served by the same Worker.
- **Persistence:** Durable Object storage (pilot profiles).
- **Tests:** Node WebSocket harness covering economy, unlocks, persistence and locational damage.

## Local development

```bash
npm install
npm run dev        # Vite on :5173, arena on :8787 (WebSocket proxied)
```

Open http://localhost:5173.

Production-like run:

```bash
npm run build
npx wrangler dev --port 8787
```

## Tests

```bash
npx wrangler dev --port 8788   # in one terminal
$env:ARENA_URL="ws://127.0.0.1:8788/ws"; npm run smoke
```

The 19-check smoke test verifies: two-client join, bot fill, kill XP/credits, wing-zone detection and systems tracking, cockpit instant kills, level 2 unlock, level-gated purchase, persistence across reconnect and crash deaths.

## Deploy

```bash
npm run deploy     # vite build + wrangler deploy
```

`wrangler.jsonc` binds the `Arena` Durable Object and serves `dist/` as static assets from the same Worker, so the game and its WebSocket share one origin.

## Project layout

```
shared/          math, aircraft catalogue, progression, damage model, protocol
worker/          Cloudflare Worker entry + Arena Durable Object
src/             game client (flight, rendering, HUD, net, audio)
src/scene/       procedural world and aircraft meshes
scripts/         arena smoke test and target harness
```
