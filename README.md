# ACEWAKE

**ACEWAKE** (formerly Sky Duel) is arcade-sim aerial PvP in the browser. Mouse-aim dogfighting with a real energy model, locational damage, a propeller-to-jet hangar and a persistent XP/credit progression.

Live build: **https://sky-duel.zuraregan.workers.dev** · short link: **https://sky.zuraregan.workers.dev**  
Repo: **https://github.com/zuraregan-sys/sky-duel**

![ACEWAKE](docs/screenshot.jpg)

## Flight model

The plane has weight and energy, not just a camera:

- **Energy** — thrust, parasitic drag, induced drag from hard turns, and gravity along the nose. Climb and the airspeed falls; dive and it builds. A sustained vertical climb bleeds down through the stall, drops the nose and forces a recovery dive.
- **Stall** — below the wing's stall speed lift collapses: control authority drops hard, the nose wanders down, the airframe sinks, the screen buffets, a stall horn sounds and the **STALL** warning flashes. A short stall-hold keeps the recovery readable.
- **Turn rate** - full stick at low speed gives the tightest radius (roughly `V/ω`); high speed stiffens the controls. Throttle has spool-up lag, velocity lags the nose, and a 3/4 chase camera keeps the horizon readable while the aircraft's pitch, yaw and barrel rolls stay visible. **A/D** rolls the airframe and adds a sideways slip for breaking out of a firing line. **Holding SHIFT** lights the afterburner: a draining reserve adds thrust and raises the speed cap, with harder vibration, brighter exhaust, denser border airflow streaks and a dedicated HUD gauge; it recharges in cruise and locks out briefly when drained.
- **Mouse capture** — starting a flight captures the pointer: the system cursor is hidden and stays inside the window, so it can't drift onto a second monitor and click the desktop. **Esc** releases it and pauses the game. Steering with the cursor also pitches, yaws and rolls the airframe itself — the nose and wings visibly lead the turn even without **A/D** input.
- **G loading** — turning at speed pulls G; high-G turns bleed energy faster and shake the camera. The HUD shows live G.
- **Damage consequences** - a damaged airframe changes how it flies, not just its HP.
- **Engine kill / dead stick:** a third engine hit destroys the powerplant. The propeller vanishes or the jet flames and engine audio cut out, thrust drops to zero and the afterburner locks out. The aircraft glides on momentum with reduced drag until it hits the sea or terrain, and that crash is credited as a kill to the pilot who destroyed the engine. Bots suffer the same and nose down into the ground. An `ENGINE DESTROYED` toast warns the pilot that there is no thrust left.

## Gun reticle and lead prediction

The mouse is the **steering cursor**, not the gun sight. The guns are fixed to the airframe, and a separate **GUNS** reticle shows the true firing line. When an enemy is near the cursor:

- a bracket with the pilot name, range and relative altitude appears on the target,
- a **LEAD** pip shows where the nose must point so a bullet meets the target, using the target's velocity, your own velocity and the cannon's muzzle velocity,
- a dashed line connects the gun reticle to the lead pip; when the nose is on the solution the pip turns green and **FIRE** appears,
- off-screen or edge-of-screen targets are clamped to the screen edge with a direction chevron,
- the current target is latched with hysteresis so two enemies close together do not make the reticle flicker.

![Gun reticle and lead pip](docs/reticle.jpg)

## Locational damage

Impacts are classified in the target's local frame, validated server-side:

| Zone | Effect |
| --- | --- |
| **Cockpit** | instant pilot kill |
| **Wing** | loss of lift, roll drift, reduced turn rate, wing smoke; the third wing hit shears the wing off and destroys the aircraft |
| **Engine** | thrust/power loss, black smoke and fire |
| **Tail** | reduced pitch/turn authority |
| **Fuselage** | hull damage |

The HUD **SYSTEMS** panel tracks ENG / WING / TAIL damage. Every impact punches a visible hole and scorch into the airframe; each hole also leaks a thin smoke wisp, so a damaged aircraft trails smoke from where it was actually hit. **Cosmetic parts physically break off**: ailerons/flaps, pitot tube, fin/stabilizer tips, exhaust stacks, antenna and radiator housings can be torn away and tumble behind the aircraft. Losing a wing, fin or propeller is visible on the model itself. Damaged engines add heavier smoke (and fire at critical damage).

![Battle damage](docs/damage.jpg)

## Guided missiles

Only the F-4 Phantom and F-22 Raptor carry two guided missiles. Lock and launch are deliberately restricted:

- The target must be held inside the seeker cone and within 140–1,750 m.
- The Phantom's AIM-9 is **rear-aspect only**; the Raptor's AIM-9X is all-aspect but needs a long 3.2 s lock from the front.
- Rear-aspect locks are faster than front-aspect locks.
- Firing below 250 m launches an unarmed dud; pulling more than 7.5 G tears the missile off the rail.
- Missiles boost for 3.6 s, then coast and bleed energy in hard turns. Beaming makes them stall; proportional lead pursuit means they can be dragged into mountains.
- The missile is a real world-space object: 3D body, exhaust plume, glowing motor, dense smoke trail and a launch flash. A recorded rocket-fire report plays at launch and a looping motor roars through the boost phase; both are spatialised, delayed by distance and fade as the missile runs out of energy.
- **Both sides hear the lock:** the attacker's seeker and the target's cockpit warning use accelerating beeps that are time-scaled to the real lock timer, followed by a steady lock tone. The target also gets a `MISSILE INBOUND` alarm and toast when a missile actually leaves the rail.
- The HUD missile panel shows remaining rounds, lock progress, lock state and the `F` prompt. Empty racks produce no lock tone or seeker cue, and an enemy with no missiles left cannot warn a target. Phantom and Raptor bots use the same seeker geometry and launch their own missiles, with a longer lock hold and cooldown.
- **Automatic missile reload:** once the last missile leaves the rail, the empty racks reload on their own after 20 seconds — no `R` press needed. The missile panel turns amber, shows `RELOADING` and fills a reload bar while the aircraft is defenceless; ammo returns to the full rack automatically. Bots use the same timer.
- **Leaving for the hangar mid-flight is a forfeit:** it counts as a death, credits the pilot who did the most damage, and still applies the respawn timer. The hangar cannot be used as a free repair or to dodge an incoming missile.

## Radar

The north-up tactical radar shows more than bearing:

- Each contact has an **altitude spike**: cyan pointing up when the enemy is above you, amber pointing down when below. The selected contact also prints its exact relative altitude (for example `+650m`).
- The current gun target gets a pulsing selection ring.
- Enemies within 700 m get a soft threat halo.
- Off-range contacts are clamped to the rim with an outward chevron.
- Compass ticks and N/E/S/W cardinals, plus a live nearest-enemy range under the scope.

## Aircraft-specific HUD

The instrument panel changes with the airframe instead of always showing the same six values:

- **Tier 1 props** show the clean basic panel: speed, throttle, altitude, G, airframe and systems.
- **Tier 2–3 props** add vertical speed, angle of attack and estimated propeller RPM, plus a brighter mechanical accent colour from the aircraft's livery.
- **Tier 4–5 jets** switch to the digital panel and add Mach, specific energy, speed above stall and a target readout with range, relative altitude and closure rate. The target panel appears while a gun target is selected.
- Each airframe supplies its own accent colour, era, short name and armament label (`6 x .50 CAL`, `2 x 20MM + 4 x .303`, etc.).

## Aircraft (propellers → jets)

All silhouettes are procedural, with the cues of their real counterparts: smooth lofted fuselages, tapered airfoil wings, elliptical Spitfire wings, the Corsair's gull wing, swept Sabre and MiG wings, the Phantom's twin tails and the Raptor's delta planform. Panel seams, rivets, exhaust/oil streaks, canopies, exhaust stacks, belly scoop, pitot tubes and era-specific markings are modelled into the airframes. Recent accuracy pass: solid radomes and side intakes on the F-4/F-22 instead of the old nose intakes, Spitfire under-wing radiator housings, USAF star insignia on the Corsair/Sabre/Phantom, and correct 3/4-blade propeller counts. Decals use depth-write-off surface offsets so they do not z-fight.

| Level | Aircraft | Price | Class |
| --- | --- | --- | --- |
| 1 | P-51 Mustang | free | bare-metal prop fighter |
| 2 | Spitfire Mk IX | $600 | elliptical-wing turner |
| 4 | A6M Zero | $1,600 | featherweight turn fighter |
| 6 | F4U Corsair | $3,500 | gull-wing heavy fighter |
| 9 | F-86 Sabre | $7,000 | first-generation jet |
| 12 | MiG-15 | $12,000 | swept-wing jet |
| 16 | F-4 Phantom II | $20,000 | twin-engine heavyweight |
| 20 | F-22 Raptor | $35,000 | apex stealth fighter |

Kills pay **+300 XP and +$220**; assists pay **+120 XP / +$60**. Money, XP, owned aircraft and the selected airframe persist per pilot. The pause menu (**Esc**) has a two-step **RESET PROGRESS** button that wipes XP, credits, kills, deaths and owned aircraft back to the free Mustang.

## Combat

- WebSocket free-for-all on a Cloudflare Durable Object, 16 pilot slots, server-side hit validation and cockpit/pilot checks.
- **A full twelve-aircraft battle:** bots fill every open slot, so a solo pilot faces eleven AI opponents while two or three humans still share the sky with nine or ten bots. They pick targets independently, penalise crowded targets and frequently fight each other, so the player is no longer the permanent 2v1 focus.
- **Readable, imperfect AI:** each bot has its own aggression, human-hunting preference, speed bias and reaction error. They extend straight and level in unpredictable windows, break or run when someone is on their six, and make delayed turn corrections. That creates real rear-aspect windows for heat-seekers instead of an endlessly perfect turn fight. Bots flying the Phantom and Raptor also hold a seeker lock and launch their two missiles at range, with a long employment cooldown so missile spam stays rare.
- Kill feed, scoreboard (`TAB`), assists, hit markers, tactical minimap, damage vignette and respawn flow.
- **Kill-cam:** when an enemy shoots you down, the full-screen death card is replaced by a compact top bar and the camera cuts to a slow chase of the killer, orbiting behind their aircraft and following it until you redeploy. The flight HUD is hidden for the duration; the killer's name and the live respawn countdown stay on screen with the redeploy and hangar buttons.
- **Armament counts matter visually and acoustically:** each airframe fires the correct salvo size (Mustang and Corsair 6 x .50 cal, Spitfire 2 x 20 mm + 4 x .303, Zero 4 guns, MiG-15 3 cannon, Phantom/Raptor single Vulcan) at its own rate. Five recorded weapon families - a dedicated .50 calibre report, light revolver crack, medium AK report, heavy sniper boom and punchy automatic rifle - are layered with per-aircraft pitch, filtering, low-end body, tracer colour and muzzle-flash tint. A MiG-15's slow 37 mm thump is unmistakable from a Raptor's fast Vulcan buzz. Muzzle flashes and tracers spawn from each barrel without multiplying damage.
- **Voxel-style break-up:** a destroyed airframe keeps flying as a burning wreck. The victim's airframe is cloned, set on fire and left to tumble and spiral down with a thick smoke column, shedding debris and secondary explosions, then explodes or splashes where it hits the ground. Kill feedback still pops immediately at the hit point, but the full breakup is a cinematic fall instead of an instant puff of boxes.
- **Directional damage feedback:** taking fire kicks the camera away from the impact and jolts the airframe, flashes a red directional arrow toward the attacker, scales the damage vignette with the hit, plays a metallic hit or explosion depending on severity, vibrates on touch devices and pulses a red edge warning below 40% hull.
- **Water impacts:** crashing into the sea raises a spray plume, mist, an expanding surface ripple and a dedicated splash sound instead of the explosion effect.
- **Critical hull fire:** at 30% hull or below the airframe catches fire - attached flame sprites plus a trailing fire/smoke plume, and a pulsing ember ring on the radar - so opponents can see it is nearly dead.
- **Ammo per airframe:** light machine guns, medium autocannons and heavy cannon use realistic rates from 3.4 to 18 rounds per second. Ammo is scaled so each plane still has roughly 10-15 seconds of continuous fire, then a 2.8-second reload with the HUD warning below 25%.
- **Living battlefield ambience:** a low, looping distant-fire bed sits under the engine mix, and occasional far-off missile-destruction booms are panned randomly across the horizon, so the arena feels like one sector of a larger war.
- **Rotating weather:** the arena cycles clear, overcast, rain and thunderstorm every five minutes. Sky, fog, water, cloud shading and light intensities cross-fade rather than switching, and a weather tag in the HUD reports the current front.
- **Thunderstorms:** a front rolls in over roughly twenty seconds — the cumulus field swells, a second high overcast layer grows across the sky until it is fully covered, then rain, sky flashes and procedurally branched lightning begin. Strikes land near the fight and can hit an aircraft for damage (a small chance per bolt); thunder is distance-delayed, low-passed and panned, and close strikes shake the camera.
- **Recorded audio with a synthesised fallback:** CC0 recordings of a propeller loop, an F-22 turbine idle, five weapon families (including a dedicated .50 calibre report), an M60 reload, an accelerating missile-lock warning, a missile alarm, rocket fire and a rocket motor, a distant war loop, distant missile destruction, an explosion and a metal impact are bundled under `public/audio` (see [CREDITS.md](CREDITS.md)). The engine is pitched by RPM in real time; distant gunfire and explosions are delayed by the speed of sound, panned by direction and lose their highs over distance. The reload recording is time-stretched to end with the reload timer, and the lock beeps are time-stretched to end with the lock timer. Synthetic layers remain as a fallback if any file cannot load, and wind, buffet, stall horn, damage alarm and level-up complete the mix. Engine, wind and gun levels are deliberately mixed far below explosions: the wind is a low-pass rumble rather than a hissing static layer.

## Hangar and progression

The hangar shows a live 3D inspection stage: each card carries a rendered thumbnail of the actual airframe, hovering swaps the spinning model on the turntable, and **LAUNCH** redeploys without leaving the screen. Aircraft are ordered worst to best by level, price and overall stats (speed, agility, firepower and hull), with modest per-tier gains so a newer plane is an advantage rather than an auto-win.

Every aircraft card and the stage itself have an **INSPECT** button. It expands the stage into a full-screen inspection podium: the camera dollies in, the aircraft can be dragged to rotate and tilt, the mouse wheel zooms, and **BACK**/Esc returns to the hangar. The same model, materials and lighting are used in the cards, the podium and gameplay.

## World and effects

Rendering runs through an HDR post pipeline: the scene renders into a multisampled half-float target, an Unreal-style bloom picks up the sun, water glitter, snow highlights, explosions and tracers, ACES tone mapping is applied in an output pass, and a final grade adds cool shadows, warm highlights, saturation, a vignette and a whisper of grain. Touch devices use a lighter bloom and MSAA level so phones keep their frame rate.

Motion cues sell the speed: radial airflow streaks sweep in from the frame borders as airspeed climbs and thicken under afterburner, while the flying FOV stays fixed so the view never warps; a high-frequency vibration scales with speed, G and cannon fire; world-space airflow streaks rush past the canopy; wingtip vapour trails appear under sustained G; and a screen-space lens flare follows the sun. Aircraft materials add a Fresnel rim to separate them from sky and storms, and the terrain blends a close-range noise detail map so low passes keep surface texture.

Airframes are limited to a realistic 9 g. Approaching that limit bleeds energy and shakes the airframe, while the HUD shows live G; the view itself stays clean, with speed carried by border airflow streaks rather than a blurred vignette. The .50-calibre fighters fire a dedicated recorded 50 CAL sample. Roll is free: the aircraft holds whatever attitude it is rolled to, large rolls no longer snap upright, and the chase camera transitions onto the aircraft's own up axis so inverted flight stays stable instead of flipping the view. Combat effects lean on motion instead of blobs: sparks and shrapnel are pooled velocity-stretched needles, missile and engine smoke is a continuous triangle-strip ribbon, wreckage sheds thin tumbling sheet-metal shards, and the fire texture has hard, eroded flame tongues rather than soft radial glow.

Battle damage is layered onto the models themselves: hits punch ragged holes with torn rims, exposed ribs and soot/oil streaks running downstream, dent the skin through a vertex-shader displacement, and tear access panels loose so they flutter on their hinges in the slipstream. Impact points are jittered over a wide patch of skin and each hit also scatters an extra scar somewhere else on the airframe, so a burst from one direction leaves visible damage across the wings, spine and tail instead of a single hidden cluster. Damaged wings trail coolant mist, burning engines throw embers, and shredded tips arc sparks under load.

Sky, volumetric-style billboard clouds, islands and the animated sea are procedural and run in a single pass each. Water uses domain-warped multi-octave noise (no visible tiling), travelling multi-directional swell with drifting whitecaps and wind-streaked foam, fresnel sky reflection and animated sun glitter; clouds are instanced whole-cumulus billboards (a four-variant texture atlas with lobed rims, flattened bases, sun-side shading and silver linings) with distance haze. The sun casts tightened PCF shadows on the aircraft, and low flying adds a contact shadow on the sea.

The land layout is shared between renderer and server: islands have solid collision, and a large snow-capped mountain massif in the north-west provides terrain to fly around or hide behind. Terrain is generated from the same height field on both sides: irregular coastlines, shelved beaches, ridged mountain crests and secondary summits, with vertex colours for wet sand, grass, exposed rock and snow. Turquoise shallows with animated surf rings surround every island, groves of low-poly conifers and broadleaf trees cover the gentle slopes, and boulders sit on steep ground. The tactical minimap also draws the island silhouettes. Ramming land destroys the aircraft; bots steer to climb over terrain. Explosions use layered, multi-lobed fire and smoke puffs with rotation, swirl and buoyancy, a broken shockwave, sparks, secondary blasts and tumbling airframe chunks. Jet exhausts use gradient-faded core/plume cones that start at the nozzle exit and follow throttle and afterburner without intersecting the airframe. The fuselage, wings and tail bow subtly under G-load, with attached nozzles, fins, decals and fire following the same bend.

Each of the eight airframes keeps its own identity inside the shared generator: the Mustang carries four blades, a belly scoop and black/white invasion stripes; the Spitfire and Zero use rounded elliptical fins and their national roundels; the Corsair keeps its inverted gull wing and fold line; the Sabre and MiG-15 read from their nose intakes, swept wings and (for the MiG) wing fences; the Phantom and Raptor use twin canted fins, side intakes, anhedral tailplanes and pointed radomes. Finishes vary from bare metal and matte camouflage to gloss sea blue and radar-absorbent grey, all driven by a shared procedural roughness/weathering map. Propeller tips, anti-glare panels, panel seams and insignia are part of the model, not a screen overlay. Static livery, panel lines, gun barrels and prop blades are merged by material/order into a few draw calls; remote aircraft use a lower damage-detail budget, while the player and hangar keep the full damage stack.

## Languages

ACEWAKE ships with English, Spanish, French, German, Italian, Portuguese (Brazil), Russian, Japanese and Simplified Chinese. The first visit picks the language from the browser (`navigator.languages`) and falls back to English; the choice is stored in `localStorage` and can be changed from the selector in the menu or the hangar. Switching re-renders the menu, hangar cards and aircraft descriptions, HUD labels, scoreboard, pause/death screens, weather tag and all live toasts without a reload. The server sends stable notice and lock-reason keys, so gameplay messages are translated on the client rather than in the arena.

## Controls

| Input | Action |
| --- | --- |
| Mouse | Aim / steer |
| `W` / `S` | Throttle up / down |
| `SHIFT` | Afterburner (drain / recharge) |
| `A` / `D` | Roll / break-turn dodge |
| Left mouse / `Space` | Cannons |
| `F` | Launch guided missile (Phantom / Raptor) |
| `R` | Reload |
| `TAB` | Scoreboard |
| `H` | Hangar / forfeit in combat |
| `C` | Look back |
| `M` | Mute |
| `Esc` | Pause / close overlays |

### Mobile

On touch devices the HUD switches to a landscape layout with a left virtual stick, a large **FIRE** button, **MSL**, reload, look-back, scoreboard, pause, throttle, afterburner and fullscreen buttons. Drag the stick to steer, hold fire to shoot, and tap the screen-side buttons for the rest. The game renders at a reduced pixel ratio and shadow-map size on touch hardware, and asks the player to rotate to landscape. A fullscreen button is provided for browsers that support it.

## Stack

- **Client:** TypeScript, Three.js, Vite, hand-written CSS HUD, CC0 samples + layered WebAudio processing.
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

`npm run test:geometry` builds all eight production aircraft through Vite and audits the generated meshes: custom-builder winding, cap orientation, degenerate triangles, mirrored geometry/normals with no negative scaling, aircraft-local rest transforms, zero/positive/negative flex symmetry, attachment follow-through and raycasting on both wings.

## Deploy

```bash
npm run deploy     # vite build + wrangler deploy
```

Audio samples live in `public/audio` and are copied into `dist/audio` by Vite. They are
CC0; see [CREDITS.md](CREDITS.md) before replacing them.

`wrangler.jsonc` binds the `Arena` Durable Object and serves `dist/` as static assets from the same Worker, so the game and its WebSocket share one origin.

## Web, sharing and search

The Worker serves `dist/` as static assets and only invokes the Worker for `/ws` and `/api/*`. Static asset requests are free and unlimited; a normal page load (HTML, JS, CSS, audio, icons) does not consume the Workers request quota.

- `public/robots.txt` and `public/sitemap.xml` are real files, not SPA fallbacks.
- `public/manifest.webmanifest` plus `public/icons/*` make the game installable as a PWA.
- `public/og.jpg` is the 1200×630 social preview image.
- `index.html` carries canonical, Open Graph, Twitter card and `VideoGame` JSON-LD metadata.
- `public/_headers` sets immutable caching for hashed assets, a one-week cache for audio/icons and basic security headers.
- The menu has a **SHARE ACEWAKE** button: it uses the native share sheet where available and copies the short link otherwise.
- The Durable Object applies a per-socket message budget (120-token bucket, 80 messages/sec refill) and throttles `state` to ~28 Hz. A socket that ignores the limit is closed with code `4008`.

## Project layout

```
shared/          math, aircraft catalogue, progression, damage model, protocol
worker/          Cloudflare Worker entry + Arena Durable Object
src/             game client (flight, rendering, HUD, net, audio)
src/scene/       procedural world and aircraft meshes
scripts/         arena smoke test and target harness
```
