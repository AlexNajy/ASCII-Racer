# ASCII Racer

A real 3D multiplayer driving game set in a city at night. It runs in the browser and is rendered entirely in ASCII characters. The scene is rendered in 3D on the GPU, then a shader pass converts it into a grid of text glyphs.

The night setting is the core of the look: darkness becomes empty cells, light becomes dense glyphs. Glowing street lamps, lit windows and neon draw the city, plus headlights, the only real lights.

## Stack

- TypeScript (game logic, input, physics, game loop)
- WebGL2 + GLSL (all rendering, including the ASCII conversion)
- Vite (dev server and build)
- No 3D libraries. The renderer is written from scratch.

## Commands

- `npm run dev` — start the dev server (http://localhost:5173)
- `npm run build` — production build into `dist/`
- `npm run preview` — serve the production build locally
- `npm test` — run the tests once (Vitest, Node environment, `src/**/*.test.ts` next to the code, plus `scripts/**/*.test.mjs`)
- `npm run check` — type check (tests included), tests, then build; what CI runs
- `npm run backend:start` — start the local Supabase stack (Docker), serving the Edge Functions too. `npm run backend:test` — everything backend from a clean checkout: the database tests, the functions' tests, lobby presence over Realtime, the peer mesh, a lobby race and the daily in real browsers. `npm run backend:stop` — stop it. Not part of `check`; CI's `backend` job runs it on pull requests. Details in `docs/backend.md`.
- Merges to `main` go through `.github/workflows/deploy.yml`: the backend deploys first, then the site is built and published to GitHub Pages (https://alexnajy.github.io/ASCII-Racer/), only if the backend succeeded. Without the repository secrets the backend steps skip. `ci.yml` covers pull requests. Details in `docs/backend.md`.
- `npm run shots` — builds, serves `dist/` and saves glyph mode pictures from fixed spots to `shots/` (git-ignored) with headless Chrome. `npm run shots -- houses park` takes only those, `--seed N` another city. Not part of `check`. The spots and the URL parameters are in `docs/dev.md`.
- `npm run preview-image` — remakes the social preview image `public/preview.png` (checked in) from the real menu with headless Chrome. Not part of `check`. Details in `docs/dev.md`.
- `npm run perf` — measures frame times and first load in Chrome on this machine's GPU. Not part of `check`. Details in `docs/performance.md`.

## Architecture

Rendering happens in three GPU passes every frame:

1. **Scene pass**: draw the 3D world (streets, buildings, cars, lights) into a small offscreen framebuffer, `supersample` × `supersample` samples per cell. Outputs colour with the material ID in alpha, normals with the distance to the camera in alpha, and a scatter value (three render targets).
2. **Resolve pass** (`resolve.frag.glsl`): turns each cell's samples into one pixel per cell (`cells` target): the material covering most samples wins (ties to the centre), colour is the average of the covered samples dimmed by coverage (`coverageDimming`), normal, distance and scatter come from the winning sample. Thin and far things cover part of a cell instead of popping in and out.
3. **ASCII pass**: a full-screen fragment shader. Each screen pixel finds its character cell, samples the scene buffer at the cell center, picks a glyph from a ramp, and looks up that glyph's shape in a font atlas texture.

The ASCII conversion must stay on the GPU. Never read pixels back to JavaScript for per-frame work.

Planned layout (create folders as they are needed, not ahead of time):

```
src/
  main.ts          entry point, game loop
  app/             game states (menu, pre-race, race, results) and what changing them does
  gl/              WebGL2 helpers (shader compile, buffers, framebuffers)
  render/          scene pass, ASCII pass, camera
    models/street/ street furniture models (street light, traffic light, stop sign)
    models/buildings/ building styles per kind
    models/props/  prefabs and what goes on open lots
  shaders/         .glsl files
  game/            car physics, city layout, input
  math/            vec3, mat4 and other math helpers
  hud/             text layer (HUD and menus drawn in the glyph grid)
  audio/           Web Audio: context, buses, volume (sounds are made in code, no files)
  dev/             developer tools (dev menu)
```

### How it works

The notes on how each part works today (files, constants, measured numbers, what was tried and dropped) are in `docs/`, one file per area. They are not loaded automatically: read the files for the area you touch before changing it, and update them when how something works changes.

| File | What it covers |
| --- | --- |
| `docs/rendering.md` | startup and the frame loop in `main.ts`, the vertex format and `render/shapes.ts`, lighting, fog, cells and supersampling, windows (`facade`), materials and glyph sets (edges, animated, scatter, strokes), the car model, the camera, runtime settings and the dev menu, gates, particles; weather (tried and dropped) |
| `docs/simulation.md` | the world clock and ticks, `World` and `stepWorld`, collisions, the reference run, `SIMULATION_VERSION` and the procedure for changing it, the city rule tests, race state, the input log and replay, the test driver |
| `docs/city.md` | city generation: grid, avenues, junctions, zoning, the outer wall, buildings per zone, fences, building models and spawn rules, palettes, neon, open lots, street lights, intersections, signals, the road graph, routes, ground surfaces |
| `docs/screens.md` | the text layer (`TextGrid`), driving HUD, minimap, race HUD, game states and flow (`app/`), loading, the main menu and its flight, the finish screen, settings, the garage |
| `docs/sound.md` | all of `audio/`: the graph, volume, engine, tyres, impacts, ambience, race sounds |
| `docs/daily.md` | the day number and its seeds, the one try (`DailyRecord`), the pre-race and results screens, the results board, the backend client (sign-in, sending runs), share |
| `docs/backend.md` | `supabase/`: tables, row level security, database functions, Edge Functions and their tests; the local stack and `backend:*` commands; the deploy workflow and CI |
| `docs/lobbies.md` | lobby settings and codes, the create and join screens, presence (`LobbySession`), the peer mesh (WebRTC), the lobby world, car against car contact, `LOBBY_VERSION`, the lobby simulation over the links (`lobbyNet`), other players' cars on screen |
| `docs/dev.md` | URL parameters, `npm run shots` and its spots |
| `docs/improvements.md` | what improvement rounds found and did not build: left with the reason, waiting for a later round, waiting for the owner; what no round has been able to check |
| `docs/performance.md` | `npm run perf` (frames, GPU time, garbage, first load, a real lobby), the probe (`perf=1`) and `autodrive=1`, the budgets, measured numbers before and after, what was tried, what needs the owner |

This file is loaded into every session and every subagent and has a size limit (150 000 characters; it was over it on 2026-11-29, which is why the notes moved). Keep it under 30 000: a new subsystem gets a row in the table and its notes in a `docs/` file, never a paragraph here.

What holds everywhere:

- Simulation and generation code (`src/game/`, `src/math/`) runs without WebGL or DOM (Node, the server) and uses `math/deterministic.ts`, never `Math.sin`, `Math.hypot` and the like.
- Anything that changes over time in the simulation reads the world tick (60 per second), never frame time or the browser clock.
- A change to what a city seed, route seed and input log produce fails the reference tests on purpose: follow the simulation version procedure in `docs/simulation.md` (new reference values, a `SIMULATION_VERSION` bump, deployed together with the server). A change to the lobby simulation only bumps `LOBBY_VERSION` (`docs/lobbies.md`), never `SIMULATION_VERSION`.
- App flow (game states, menus, the daily's record, lobby sessions and links), drawing and sound are not simulation: nothing of them is in `World` or the hashes, and nothing in `game/` knows them.
- HUD and menus are text in the glyph grid (`hud/textGrid.ts`), not HTML; a screen writes the same cells every call, so an unchanged frame uploads nothing. The dev menu is the one HTML exception.
- Glowing things use emission and light nothing around them; only the player's headlights are real lights.
- Anything from outside (the lobby channel, peers, server answers, stored JSON, URL parameters) is untrusted: checked field by field with bounds, never a throw.
- Two runs of `npm run shots` give byte-identical PNGs, so a change that isn't meant to be seen leaves the old shots as they were.

### Known limits

- Anything thinner than a cell (lines, thin poles) can vanish or flicker. Prefer filled surfaces over `gl.LINES`, and make thin real-world things chunky (hedges instead of wire fences, thick poles, big sign faces).
- Flat details (markings, pixel letters, sign layers) sit 2 cm in front of their surface. With the 0.5 m near plane, depth precision is ~3 cm at 500 m, so they could fight beyond ~400 m, where they are smaller than a cell anyway.
- Headless Chrome (SwiftShader) drops lines that cross behind the camera; real GPUs draw them. Only matters for headless screenshots.

## Roadmap

The finished game is described in `SPEC.md`. The steps and their sub-steps are the checkboxes in `README.md`; that list is the task queue.

## Conventions

- Strict TypeScript. No `any` unless unavoidable and commented.
- Keep the simulation deterministic: fixed timestep for physics, separate from the render frame rate. Game state must be reproducible from inputs alone (needed for ghosts and rollback).
- Simulation code must give identical results in every browser. `Math.sin`, `Math.cos` etc. can differ between browsers, so the simulation will need its own deterministic versions before multiplayer. Rendering can use `Math` freely.
- The game client stays a static site (any static host works). Only multiplayer needs a server.
- Generation is seeded (`math/random.ts`, Mulberry32), never `Math.random()`. A seed is the city's ID: same seed, same city for every player. Results depend on the order of `random()` calls, so from roadmap step 7 on each block gets its own generator from the city seed and the block index (zoning uses one city-wide generator); adding a random call in one place then doesn't reshuffle the rest of the city.
- Open numbers (thresholds, sizes, counts) are named constants with a sensible default, tuned as we go; later exposed as dev menu sliders. Don't block on choosing them.
- Judge the look in glyph mode (and grey levels for whether shapes read), from driving height (~1.2 m). Full resolution mode is only for debugging geometry. Glyph choice follows brightness only and the glyph takes the cell's true colour, so brightness separates shapes.
- Detail smaller than ~1 m disappears beyond ~40 m (about 8 cells per metre at 20 m, 2 at 80 m). Buildings read by silhouette and height.
- Shaders live in `.glsl` files and are imported with Vite's `?raw` suffix.
- Keep comments to a minimal neccesary use
- Commit after each small working step, in the style of the existing history: `Topic: what changed`, no prefixes like `feat:`.
- One branch per roadmap step, named like the existing ones (`fly-camera`, `visual-identity`), merged into `main` with a pull request titled `Step N: Name`. Tick sub-steps in `README.md` as they are done.
- Dev dependencies are fine (Vitest, Playwright, the Supabase CLI). Runtime dependencies are not, except `@supabase/supabase-js`.

## Building with /go

The owner has made the creative decisions (`SPEC.md`) and is usually away. `/go` (`.claude/skills/go`) in a Claude Code session on the owner's Mac starts the build; the session's model is the lead and stays the lead until the owner says stop. State lives in the repository (`README.md` checkboxes, `PROGRESS.md`, git), so a new `/go` carries on where the last one ended.

### The lead

The lead plans, delegates, reviews and commits. It does not write features itself, so its own context stays small enough to run for hours.

For each sub-step, in roadmap order (first unticked, unblocked sub-step of the first unfinished step, on that step's branch):

1. Brief the `builder` subagent (`.claude/agents/builder.md` holds its standing rules). The brief stands alone: the sub-step, the part of `SPEC.md` it serves, the files and `docs/` notes to read first, what done means and how to prove it. It runs on `sonnet`; pass `model: opus` for the hard parts (simulation changes, shaders, netcode, anything a first try got wrong). Use `Explore` for searching. A sub-step too big for one brief is split in the README first.
2. One builder writes in the working tree at a time. Other subagents may run alongside only if they read (research, review, looking at screenshots).
3. When it reports back, have the `reviewer` subagent look at the uncommitted work; it has not seen how it was written. Then check yourself: `npm run check`, and for anything visible `npm run shots` and look at the pictures in glyph mode. A `fix` verdict or a failed check goes back to a builder with the findings. Twice failed: discard the changes and mark the sub-step blocked.
4. Tick the sub-step, update the notes in the matching `docs/` file if how something works changed (not in this file, which stays a short index), add the entry to `PROGRESS.md`, commit, push.
5. When every sub-step of a step is ticked: tick the step, open the pull request (`Step N: Name`, a few bullets of what was built and how it was checked), wait for CI, merge with a merge commit, keep the branch, start the next step's branch from `main`.

While `.claude/go.active` exists (made by `/go`, removed by `/stop`) a Stop hook (`.claude/hooks/keep-going.sh`) counts the unticked, unblocked sub-steps and sends you back to work if any remain; with none left it sends you into an improvement round (below), until a round finds nothing to build (`.claude/go.dry`). When you have to end a turn anyway (waiting for a background subagent, or the owner wants you to hold), `touch .claude/go.pause` first and remove it when you resume. After the context is summarised, another hook prints the end of `PROGRESS.md`.

Other rules:

- `main` only changes through pull requests with green CI.
- Stuck, or something only the owner can do (an account, a secret): add `  - blocked: reason` under the sub-step, note it in `PROGRESS.md`, go on with the next sub-step that doesn't depend on it.
- A decision the spec doesn't cover: pick the simplest thing, add a line to "Decisions made along the way" in `SPEC.md`.
- A bug found on the way: fix it if small, otherwise add a sub-step.
- Things tried and dropped are written down in the matching `docs/` file with the reason.
- When no unticked, unblocked sub-step is left: start an improvement round.

### Improvement rounds

With nothing left in the roadmap the lead does not stop: it has the game looked through, writes what is worth doing into the roadmap and builds it like any other step. One round:

1. Base: `main` checked out and pulled, tree clean, `npm run check` green, `npm run shots` taken so there are pictures to look at.
2. Scouts: one `scout` subagent (`.claude/agents/scout.md`, read-only) per area, in parallel, each with a standalone brief naming the area, its files and notes, and a scratchpad folder:
   - simulation and game logic (`src/game/`, `src/math/`)
   - rendering and the look in glyph mode (shaders, `src/render/`, the shots)
   - screens, text and flow (`src/app/`, `src/hud/`), played from the production build with real keys
   - lobbies and netcode
   - the backend and everything untrusted (`supabase/`, stored JSON, URL parameters, peers)
   - sound
   - code health (tests, dead code, duplication, `docs/` notes that are no longer true, scripts, CI)
   - performance and first load

   `dist/` and `shots/` are shared: scouts that have to build, play the game or take pictures get that permission in their brief and run one after another; the rest only read. Anything played uses the local stack, never the hosted project.
3. Triage: a scout's finding is a claim. The lead checks each one itself (reads the code, runs the probe, looks at the picture) and sorts it:
   - build: a defect against `SPEC.md` or the rules in this file, something a player stumbles on, or weak ground worth its cost;
   - leave, with the reason;
   - the owner's: a new feature, a change to a decision in `SPEC.md`, anything under "Not in the game", a matter of taste about the look or feel, a simulation change that isn't a bug a player can hit.

   Left and owner's findings go into `docs/improvements.md`, so the next round doesn't raise them again.
4. Roadmap: the findings to build become the next step in `README.md`, `**N. Improvements K**`, at most 8 sub-steps (`ROUND_SIZE`), most valuable first, each saying what is wrong and what done means. The rest wait in `docs/improvements.md` for the next round. Simulation changes of one round share one version bump. Branch `improvements-K` from `main`, then the usual loop: builder, reviewer, the lead's own check, tick, commit, push, pull request `Step N: Improvements K`, merge.
5. Then the next round. A round whose triage leaves nothing to build ends the loop: `touch .claude/go.dry`, say so in `PROGRESS.md`, stop and tell the owner. `/go` removes `go.dry`, so every `/go` looks at least once.

### When the owner speaks

Any message from the owner while building ("hey im back", a question, a change) gets answered first: what was finished since they left, what is running now, anything blocked or worth their eyes, from `PROGRESS.md` and the running subagents. A running subagent carries on unless the message means its work is wrong. Then do what they ask:

- A change to the game: edit `SPEC.md` and the roadmap first, then build it.
- Screenshots: `npm run shots` (or a one-off picture of what they name) and open them with `open`.
- "go" or nothing more: carry on.

### When the owner says stop

`/stop`, or "stop" in words: let a subagent that is nearly done finish and commit its work if it passes; stop the others and discard their half-done changes (say what was dropped in `PROGRESS.md`). Leave the tree clean and pushed, stop `caffeinate`, and give a short summary: done, in what state, next.
