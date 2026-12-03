# SKY DUEL

Arcade aerial PvP that runs in the browser. Third-person mouse-aim flight, throttle on **W / S**, free-for-all deathmatch against real players and AI aces, and a persistent hangar where kills earn XP and credits that unlock new aircraft.

Live build: **https://sky-duel.zuraregan.workers.dev**

![Sky Duel](docs/screenshot.jpg)

## Features

- **Mouse-aim flight** — the fighter's nose follows the crosshair, the camera sits behind and rolls with the aircraft, and throttle is on `W`/`S`.
- **True multiplayer** — WebSocket free-for-all hosted on a Cloudflare Durable Object. One shared arena, 12 pilot slots, server-side hit validation, kill attribution and assists.
- **AI aces** — up to four bots fill the arena so there is always a dogfight, even solo.
- **Progression** — every kill gives **+300 XP** and **+$220**; assists pay **+120 XP / +$60**. Eight aircraft unlock at levels 1–20 and are bought with credits. Everything persists per pilot id.
- **Arcade-sim feel** — thrust/drag/gravity coupling, energy loss in climbs, stall behaviour, banked turns and a lagging chase camera.
- **Polished HUD** — speed, altitude, throttle, hull, cannons/reload, tactical minimap, kill feed, scoreboard (`TAB`), damage vignette, hit markers and procedural sound.
- **No external art assets** — every aircraft, island, cloud and effect is generated at runtime.

## Controls

| Input | Action |
| --- | --- |
| Mouse | Aim / steer |
| `W` / `S` | Throttle up / down |
| Left mouse / `Space` | Cannons |
| `R` | Reload |
| `TAB` | Scoreboard |
| `H` | Hangar (on the menu or while down) |
| `M` | Mute |
| `Esc` | Close overlays |

## Aircraft

| Level | Aircraft | Price | Role |
| --- | --- | --- | --- |
| 1 | Falcon T-1 | free | trainer |
| 2 | Hornet F-2 | $600 | light interceptor |
| 4 | Viper F-4 | $1,600 | knife-fighter |
| 6 | Spectre F-6 | $3,500 | twin-cannon gunship |
| 9 | Sabre X | $7,000 | high-altitude predator |
| 12 | Raptor V | $12,000 | air superiority |
| 16 | Nighthawk | $20,000 | stealth gunship |
| 20 | Tempest Zero | $35,000 | apex fighter |

Each airframe trades top speed, turn rate, hull and cannon DPS differently.

## Stack

- **Client:** TypeScript, Three.js, Vite, hand-written CSS HUD.
- **Server:** Cloudflare Worker + Durable Object (`Arena`), static assets served by the same Worker.
- **Persistence:** Durable Object storage (pilot profiles). No accounts — a random pilot id lives in `localStorage`.
- **Tests:** Node script that drives two WebSocket clients through join, combat, economy, purchase, persistence and crash flows.

## Local development

```bash
npm install
npm run dev        # Vite on :5173, arena on :8787 (WebSocket proxied)
```

Open http://localhost:5173.

For a production-like run:

```bash
npm run build
npx wrangler dev --port 8787
```

Open http://127.0.0.1:8787.

## Tests

```bash
npx wrangler dev --port 8787   # in one terminal
npm run smoke                  # in another
```

The smoke test asserts kill XP/credits, level-up, level-gated purchases, persistence across reconnect and crash deaths.

## Deploy

```bash
npm run deploy     # vite build + wrangler deploy
```

`wrangler.jsonc` binds the `Arena` Durable Object and serves `dist/` as static assets from the same Worker, so the game and its WebSocket share one origin.

## Project layout

```
shared/          math, aircraft catalogue, progression, protocol types
worker/          Cloudflare Worker entry + Arena Durable Object
src/             game client (flight, rendering, HUD, net, audio)
src/scene/       procedural world and aircraft meshes
scripts/smoke.mjs end-to-end arena test
```
