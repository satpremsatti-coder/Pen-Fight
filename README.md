# INK CLASH — Desk Fighting Club

A pen-duelling game for the browser. Two pens, one stretch of classroom floor,
and whoever leaves the rug loses. Built with plain HTML, CSS and JavaScript on
top of a small canvas/physics engine and a Three.js presentation layer — no
build step, no backend, no API keys.

## Run it

The whole site is static. Any of these work:

```bash
python3 -m http.server 4173
# then open http://localhost:4173
```

The game is 3D only. three.js ships as a single classic script
(`vendor/three/three-bundle.js`), so it works over HTTP *and* when `index.html`
is opened straight from disk — no module loading, no build step.

There is no flat fallback: the classroom is the game. If a browser has no
WebGL, or a model fails to load, the board says why and offers **Try again**
instead of quietly switching to a 2D view.

Verified in a real browser (Chromium 158 with software WebGL), not just in
unit tests: the classroom renders ~77 draw calls / 40k triangles at ~1.4 ms of
per-frame CPU, and a full best-of-three match plays through to the victory
overlay with zero page errors.

## Online rooms

Choose **Online rooms** on the start screen. Up to **four people, one pen and
one team each**, fight for last pen standing.

- **Create a room** and you host it. Share the five-character code.
- **Password optional.** A room with no password is listed in the public
  lobby, with its code and how many of the four seats are taken. A room with a
  password is private and never appears in that list: only people you give the
  code *and* password to can join.
- The host starts the match once at least two teams are seated.
- Every team picks its own pen, and each gets its own colour on the desk.

### Running it

The room API needs a server, so run the bundled dev server:

```bash
node server/dev-server.js          # http://localhost:4173
```

That serves the game *and* `/api/rooms` from the same files Vercel runs.

On Vercel, deploy the repo as-is. **Functions are stateless**, so rooms need
shared storage to survive between requests. Set a Redis/Vercel-KV URL to get
that:

```bash
REDIS_URL=...        # Upstash / Vercel KV REST endpoint
REDIS_TOKEN=...
```

Without it the API falls back to an in-process store, which works for local
play and `vercel dev` but not across production invocations; `GET /api/rooms`
reports which backend is live under `storage`.

### How it stays in sync

The server is the only authority: it decides who may join, how many seats
exist, whose turn it is and what the world looks like. Clients poll
`GET /api/rooms/:code` (about twice a second during a match) and render what
they are told. A client can only ever aim its *own* team's pen.

### Tests

```bash
node tools/test-rooms.mjs          # room rules: passwords, seats, turns, expiry
```

## Controls

| Action | Mouse / touch | Player 1 keys | Player 2 keys |
| --- | --- | --- | --- |
| Aim | press your pen, drag | `W A S D` or arrow keys | `I J K L` |
| Charge | keep holding | `Space` (hold) | `Enter` (hold) |
| Launch | release | release `Space` | release `Enter` |
| Pause | `Esc` or the Pause button | `P` | `P` |

Keyboard aiming is angle-based: steer, hold to charge, release to fire.

## What is in the box

- Landing page with the reference site's spacing, type scale and asymmetry.
- Play flow: mode → fighter → arena → countdown → battle → victory → rematch.
- Four pens (Gel, Fountain, Mechanical Pencil, Stylus), two arenas
  (Classroom Floor, Notebook Arena), three AI difficulties, local 2P.
- Mouse/touch/keyboard aiming with charge-and-release power.
- Ink health, arena knockouts, best-of-three rounds, pause, restart, rematch.
- Web Audio sound effects, persisted settings and stats, full keyboard access.

## The 3D layer

`js/game/stage3d.js` renders the battle inside the supplied classroom. The
match itself stays a deterministic 2D simulation, and every design coordinate
is projected onto the floor with a fixed scale, so gameplay, tests and the
canvas fallback all agree with each other.

- Models: `assets/models/` — four pens plus the classroom environment.
- Runtime: `vendor/three/three-bundle.js` — three.js r160 + GLTFLoader, bundled
  into one classic script so no ES module loading is needed at runtime (MIT).
- The duel is played on a real desk in the classroom (the 2.7 x 1.2 m front
  desk top), with pens at true collision size.
- Pointer aiming is projected through the live camera onto the desk, so the
  shot goes exactly where you click.
- Until the classroom is ready the board shows a loading card and pointer
  aiming stays inert; keyboard aiming still works. Nothing is drawn or hit
  tested against a substitute renderer.

### Testing the render path

Static unit tests are not enough here: the game once shipped a black board while
every offline assertion passed, because nothing ever ran a real frame. The
smoke test drives the actual game in Chromium and fails if the renderer stops
drawing, a pen loses its model, the aim arrow disappears, or a shot stops doing
damage.

```bash
npm install --no-save playwright-core
node tools/smoke-3d.mjs --url http://127.0.0.1:4173 --chrome /path/to/chrome
```

It checks that the stage reaches ready, that the renderer issues draw calls and
real geometry, that both pens map to a loaded model, that the aim arrow is
visible above the mat, that a launched shot damages the opponent, and that no
page errors were logged.

### Rebuilding the models

`tools/build-models.mjs` documents and reproduces the conversion from the
original GLB pack into the five served files (one pen isolated from the BIC
row, the classroom trimmed to the front of the room, every pen normalised to
one unit on +Z with the nose forward). It is an authoring tool only; the site
never runs it.

```bash
npm install --no-save three@0.160.1 @gltf-transform/cli
node tools/build-models.mjs /path/to/source-glb-folder
```

## Layout

```
index.html                 whole page
css/base.css               tokens, header, hero, footer, motion
css/intro.css              intro, modals, setup stepper
css/game.css               stage, board, HUD, overlays, 3D layer
js/core/util.js            helpers
js/core/store.js           localStorage with a memory fallback
js/core/audio.js           generated Web Audio SFX and music
js/data/content.js         pens, arenas, difficulties
js/game/physics.js         2D solver (capsule pens, rails, obstacles)
js/game/ai.js              opponent decision making
js/game/stage3d.js         Three.js classroom: models, camera, effects
js/game/arena.js           owns the one renderer, loading and retry
js/game/match.js           round/turn state machine and input
js/ui/ui.js                HUD, modals, setup, toasts
js/app.js                  bootstrap and wiring
assets/models/*.glb        the pen and classroom models
vendor/three/              bundled three.js r160 + GLTFLoader (MIT)
tools/build-models.mjs     asset pipeline documentation
```
