# Performance

How fast the game runs and loads, how to measure it, the budgets, what was changed for them and what is left for the owner.

One sentence per line inside a note, so edits show as small diffs.

## Measuring: `npm run perf`

- `scripts/perf.mjs` builds into `node_modules/.perf-dist` (with a placeholder backend address, so the bundle and startup are the deployed ones; nothing on the menu calls it), serves it gzipped as GitHub Pages does (cross-origin isolated, so `performance.now()` is precise to microseconds instead of 0.1 ms) and drives Chrome (`playwright-core`, the installed Chrome) on this machine's GPU.
  On this Mac new-headless Chrome already renders with ANGLE on Metal on the M3, not SwiftShader; the report's first line prints the WebGL renderer string so every run says which GPU ran.
  Headless frames come at 60 Hz; `--headed` opens real windows (120 Hz on this ProMotion screen).
- Situations (`SITUATIONS`), each at every `--sizes` (default `1440x900@2,1920x1080@1`: 2880 × 1800 canvas px, 240 × 85 cells, scene target 720 × 258; and 1920 × 1080, 320 × 98 cells, 960 × 297) and every `--throttle` (default 1 and 4, `Emulation.setCPUThrottlingRate` on the measured page), 2 s warm-up then `--seconds` (default 20; 5 for the screens):
  `menu` (the menu's flight, seed 1), `drive` (free driving, `race=0`: 9 s of throttle up the road north of the middle junction into the outer wall, back off, then drifting circles, so debris and drift sparks fly), `race` (unlimited on seed 1's route, `autodrive=1`), `daily` (today's daily through the real menu, pre-race screen and countdown, `autodrive=1`), `lobby-8` (the held 8-player lobby race sample, `state=lobby&members=8&lobbyrace=racing&tick=1500`: drawing 8 cars, names and the lobby HUD, no simulation), `settings`, `garage`.
- `--lobby` adds a real lobby on the local stack (`npm run backend:start` first; the script reads `supabase status`): a host and 7 guests created and joined through the menus with real keys, every car driving round near the others, the other pages changing keys every 0.4 s so a guest's prediction is rewound and replayed; the measured page (`lobby-host`, then `lobby-guest`) at the size measured, the 7 others at 480 × 300, pixel ratio 0.5 and `nocity=1`.
  The run waits until the measured page has all 8 cars and measures again once if one is lost.
- Per situation: frame intervals from `requestAnimationFrame` (mean, p50, p95, p99, worst; share over 16.7 and 33.3 ms, counted with 20 % tolerance so vsync jitter is not a missed frame), the frame callback's JavaScript time by part from the probe (`perf=1`, `dev/perfProbe.ts`: lobby pump, simulation steps, camera and particles, audio, text layer, dev menu info, scene submission, name labels, the ASCII passes with the text upload), GPU time per pass (`EXT_disjoint_timer_query_webgl2`: scene, resolve, ASCII), draw calls, vertices, buffer and texture uploads per frame (counted by wrapping `WebGL2RenderingContext` in the page, so the game is untouched), bytes allocated per frame (`performance.memory` with `--enable-precise-memory-info`), GC pauses and the main thread's busy share (from a `devtools.timeline`/`v8`/`toplevel` trace), long tasks, and for the daily the worst interval from Enter on the pre-race screen until the car runs (first-use stalls).
- First load (`--no-load` skips it, `--load-only` does only it): a new browser per load (nothing cached, shader cache included), 1440 × 900 at ratio 2, three times each for no throttling, 4× CPU, 4G (9 Mbit/s, 170 ms), fast 3G (1.44 Mbit/s, 562 ms, DevTools' preset) and fast 3G with 4× CPU, the median shown: files and bytes transferred, the first draw call (the loading line), first contentful paint, the usable menu (the first frame after one that drew the city), long tasks, and from the trace's screenshots which frame the browser presented while the city was built (`--trace-dir DIR` writes that picture and the frame traces).
  The built site's files are listed raw, gzip and brotli.
- `--profile` builds without minifying and prints the functions with the most self time and the most bytes allocated per frame (sampled CPU profile and allocation sampling); it skips the load part.
  `--query 'nocity=1'` adds URL parameters to every situation; `--json FILE` writes everything.
- Reading it: under `Emulation.setCPUThrottlingRate` Chrome suspends the renderer in slices, so a frame's own JavaScript time (and the busy share) hardly grows; a 4× run is judged by its frame intervals and the load's long tasks (the city build takes 3.3× as long), not by the JS columns.
  Unthrottled, macOS runs this light load on efficiency cores, so the 1× JS numbers are on the slow side.
  GPU timer queries on Apple's tile-based GPU attribute work to passes loosely (the garage's 2 000-vertex scene shows 0.8–1.3 ms); the per-frame total is the reliable number.
  The lobby rig puts 8 Chrome pages and the local stack on one 8 GB machine: with memory short (two Supabase stacks running) the whole browser fell to a steady 30 fps in some runs, with the fixes and without them, so lobby frame rates are only meaningful in runs that held 60.

## Budgets

Open numbers, the script's constants: unthrottled, no situation with more than 1 % of frames over 16.7 ms and JavaScript under 4 ms a frame at p95 (`JS_BUDGET_MS`); at 4× CPU, single player holds 60 fps (under 1 % over 16.7 ms), a lobby page under 1 % over 33 ms; first load, a usable menu within 3 s unthrottled on a cold cache (`MENU_BUDGET_MS`), the loading line within 1 s (`LOADING_LINE_BUDGET_MS`).

## Results (2026-11-30, MacBook Pro M3, 8 GB, Chrome 158 new headless, ANGLE Metal on the M3 GPU)

Every budget is met.
Single player held 60 fps in every situation, size and throttle: no frame over 16.7 ms in 20 s of any of them, JavaScript p95 0.8–1.8 ms a frame (worst single frame 7.2 ms), GPU p95 2.7–12.2 ms, no long tasks, and no hitch from the pre-race screen through the countdown to go (worst interval 16.7 ms, unthrottled and at 4×).

After the fixes, 1440 × 900 at ratio 2 (2880 × 1800 px):

| situation | CPU | over 16.7 / 33 ms | JS mean / p95 ms | GPU total p95 ms | draw calls, vertices | KB allocated a frame | GC pauses in 20 s (total, longest ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| menu | 1× | 0 / 0 | 0.75 / 1.09 | 8.2 | 12, 806k | 48 | 3 (14, 7.9) |
| drive | 1× | 0 / 0 | 0.95 / 1.41 | 8.7 | 13, 807k | 65 | 4 (24, 6.6) |
| race | 1× | 0 / 0 | 1.20 / 1.69 | 9.5 | 14, 808k | 83 (49 with the collider grid, below) | 5 (16, 4.6) |
| daily | 1× | 0 / 0 | 1.15 / 1.76 | 12.2 | 14, 970k | 84 | 5 (18, 4.2) |
| lobby-8 (sample) | 1× | 0 / 0 | 1.20 / 1.63 | 7.7 | 21, 813k | 97 | 6 (16, 3.8) |
| settings | 1× | 0 / 0 | 0.90 / 1.25 | 7.9 | 12, 806k | 65 | 2 (8, 6.5) |
| garage | 1× | 0 / 0 | 0.79 / 0.98 | 5.6 | 5, 2k | 49 | 2 (8, 5.7) |
| menu, drive, race, daily, lobby-8, settings, garage | 4× | 0 / 0 in all | (see reading it) | 6.2–10.1 | same | same | longest 12.1 |
| lobby-host (real, 8 cars) | 1× | 0 / 0 | 0.52 / 1.03 | 13.6 | 21, 996k | 231 (122-142 with the grid) | 18 (46, 11.6) |
| lobby-guest (real, 8 cars) | 1× | 0 / 0 | 0.58 / 1.39 | 14.1 | 21, 894k | 379 (141-191 with the grid) | 18 (59, 17.0) |
| lobby-host | 4× | 2.1 % / 0.5 % | 2.23 / 5.47 | 13.3 | | 223 (117-133 with the grid) | 20 (129, 59.8) |
| lobby-guest | 4× | 0 / 0 | 3.36 / 6.25 | 9.5 | | 387 (190-197 with the grid) | 11 (40, 11.2) |

At 1920 × 1080 ratio 1 the same picture: single player 0 frames over 16.7 ms at 1× and 4×, JS p95 0.8–1.7 ms, GPU p95 2.7–9.1 ms; the real lobby host 0 / 0 and guest 0.1 % over 16.7 ms at 1× (JS p95 1.65 and 0.97 ms), 0.2 % and 0.1 % at 4×, nothing over 33 ms.
A lobby guest did 2.2–3.0 rewinds, 14–21 replayed ticks and 70–80 predicted steps a second, at most 14 steps a call (28 once).
Uploads per frame: the signal texture (0.3 KB) always, the text layer (80 KB at 240 × 85 cells, 123 KB at 320 × 98) only when it changed: every frame while racing (the timer), now and then on the menu; buffers only for particles (up to 2.5 KB) and, in a lobby, other cars (up to 32 KB).

GPU against canvas size (race and menu, unthrottled, total p95 / ASCII pass mean): 1440 × 900 at ratio 1 (1.3 Mpx) 7.5 / 0.9–2.6 ms, at ratio 2 (5.2 Mpx) 10.3 / 2.3–3.9 ms, 1920 × 1080 at ratio 2 (8.3 Mpx) 12.6 / 3.8–5.8 ms.
The scene pass (720 × 258 samples) costs about 2.7 ms whatever the canvas, and with `nocity=1` 1.4 ms: the city's 806 000 vertices, all drawn every frame, are about 1.3 ms of it.
The ASCII pass grows with the pixels and with how many cells hold a glyph (empty cells leave early).
So on this M3 the frame's GPU work is 8–14 ms at p95 at 2880 × 1800: within 16.7 ms, but with less than 2× headroom.
There is no slower GPU here to measure on; a laptop GPU half as fast as the M3's would sit at the edge at ratio 2 and be fine at ratio 1 (about 7.5 ms here).

First load, cold cache, 1440 × 900 at ratio 2 (median of 3; menus of the three runs in brackets):

| network, CPU | transferred | loading line drawn | usable menu | city build (long task) | frame presented during the build |
| --- | --- | --- | --- | --- | --- |
| none, 1× | 128 KB, 4 files | 72 ms | 682 ms (632, 682, 721) | 607 ms | the loading line, 8 ms in |
| none, 4× | 128 KB | 180 ms | 2211 ms | 2016 ms | the loading line, 18 ms in |
| 4G | 128 KB | 536 ms | 1085 ms | 536 ms | the loading line, 8 ms in |
| fast 3G, 1× | 128 KB | 1945 ms | 2530 ms | 572 ms | the loading line, 10 ms in |
| fast 3G, 4× | 128 KB | 2014 ms | 4127 ms | 2089 ms | the loading line, 7 ms in |

The browser presents the loading line's frame while the main thread is blocked by the build (it was drawn before the `setTimeout` that the build waits for) and nothing else until the menu, so the line is on screen for the whole build.
The site: `index.html` 1.9 KB (0.7 gzip), the game `assets/index-*.js` 364 KB (128 KB gzip, 111 KB brotli), css 0.6 KB, favicon 0.2 KB; supabase-js (`assets/dist-*.js`, 216 KB, 55 KB gzip) is a separate chunk that loads only when the daily's board or a lobby first needs it, never on the first load; `preview.png` (114 KB) is only for link cards.
Unthrottled, the page is black for the first 70–180 ms (the module loading and compiling the shaders), well under 1 s; on fast 3G it is black for about 1.9 s while the 128 KB script arrives.

## What was changed

Measured first (`npm run perf`, then `--profile`); everything else was already inside the budgets, so only garbage was worth fixing.
Before → after, 1440 × 900 at ratio 2, unthrottled (before = the same tree with the four changes reverted):

| | KB allocated a frame | GC pauses in 20 s | JS mean / p95 ms |
| --- | --- | --- | --- |
| race | 244 → 83 | 12 → 5 | 1.39 / 2.19 → 1.20 / 1.69 |
| daily | 250 → 84 | 12 → 5 | 1.50 / 2.30 → 1.15 / 1.76 |
| drive | 178 → 65 | 10 → 4 | 1.02 / 1.47 → 0.95 / 1.41 |
| lobby-8 sample | 379 → 97 | 17 → 6 | 1.37 / 2.00 → 1.20 / 1.63 |
| real lobby host | 424 → 231 | 27 → 18 | 0.86 / 1.72 → 0.52 / 1.03 |
| real lobby guest | 1330 → 379 (at 30 → 60 fps: 40 → 23 MB a second) | 29 → 18 | 1.24 / 2.26 → 0.58 / 1.39 |
| real lobby guest, 4× CPU | 2291 → 387 (at 30 → 60 fps: 69 → 23 MB a second) | 51 → 11 | worst frame 27 → 13 ms, a 107 ms long task → none |

Three of the four real-lobby before runs fell to 30 fps (see Measuring: the rig, not the code), and the lobby simulation steps per tick, so at 30 fps a frame carries two ticks' garbage: per second the host went from 25 to 14 MB, the guest from 40 to 23 MB.

- `segmentHit` (`game/collision.ts`, the chase camera's and the name labels' line of sight, run against every collider every frame): built two arrays per collider; now reads the box's faces directly and skips boxes wholly to one side of the segment (the slab test would reject them too).
  It was 133 KB of the race's 244 KB a frame and its largest self time.
  Not simulation: only the camera and the labels call it.
- `collideCar` (`game/car.ts`): the colliders near the move were picked with `filter` and a callback that recomputed the move's bounds per collider; now the bounds are computed once and a loop pushes the same colliders in the same order.
  Same result bit for bit (the reference tests pass unchanged), and it was most of a lobby page's garbage (every car, every step and every replayed step).
- Race HUD panels (`hud/raceHud.ts`): the timer, guidance and banner built a new grid of cell objects every frame; now one grid per panel size is kept and filled afresh.
- `particleVertices` (`render/particles.ts`): wrote each particle through a spread array; now writes the seven floats directly.

All 80 `npm run shots` pictures are byte-identical to before, `npm test` (reference hashes included) unchanged.

### The collider grid (2026-12-03)

Every tick and every frame scanned every collider (1 463 in the default city, 2 364 in a large lobby city): `collideCar`, `nearbyColliders` (`carContact.ts`) and `segmentHit` (the chase camera, the name labels); in an 8-car lobby step that was about 82 % of the time, and `collideCar`'s new `nearby` array per car and step was the largest garbage left.
Now a 16 m grid per frozen collider list answers the same queries with the same colliders in the same order (`docs/simulation.md`, Collisions; every hash unchanged, all 87 shots byte-identical), and `collideCar` refills one array.
In Node (scratch script, same machine): single player tick 7.7 → 1.4 µs, 8 lobby cars 68 → 13 µs (medium) and 142 → 26 µs (large), a 90-tick restore and replay 8.7 → 2.4 and 12.3 → 2.3 ms, a camera-like `segmentHit` 6.0 → 0.2 µs, the server's whole-daily replay 258 → 97 ms.
`npm run perf -- race --lobby --sizes 1440x900@2 --no-load`, two runs before (the round 2 scout's, the tree before) and two after:

| | KB allocated a frame | GC pauses in 20 s (total, longest ms) | over 16.7 / 33 ms | JS mean / p95 ms |
| --- | --- | --- | --- | --- |
| race, 1× | 85, 85 → 49, 49 | 5 (19, 4.4), 5 (21, 4.8) → 4 (23, 8.6), 4 (13, 5.3) | 0 / 0 in all | 1.12 / 1.70, 1.21 / 1.82 → 1.00 / 1.45, 0.98 / 1.35 |
| lobby host, 1× | 294, 287 → 142, 122 | 23 (21, 2.4), 13 (30, 7.5) → 10 (36, 7.5), 7 (39, 12.0) | 0 / 0 in all | 0.44 / 0.76, 0.47 / 0.82 → 0.59 / 1.36, 0.55 / 1.68 |
| lobby guest, 1× | 472, 410 → 141, 191 | 22 (24, 2.6), 12 (22, 3.0) → 7 (24, 7.1), 9 (21, 3.7) | 0 / 0 in all | 0.69 / 1.52, 0.46 / 0.79 → 0.61 / 1.81, 0.44 / 0.83 |
| lobby host, 4× | 248, 250 → 117, 133 | 20 (160, 67.8), 24 (82, 11.3) → 8 (49, 9.9), 8 (31, 10.8) | 4.9 % / 2.2 %, 0.8 % / 0.7 % → 0.2 % / 0.1 %, 0 / 0 | worst frame 283, 133 → 50, 17 ms; long tasks 4 (91 ms), 0 → 0, 0 |
| lobby guest, 4× | 596, 591 → 197, 190 | 27 (40, 7.2), 28 (196, 19.1) → 9 (21, 4.3), 6 (31, 8.0) | 0.9 % / 0.3 %, 0.1 % / 0 → 0 / 0, 0.1 % / 0.1 % | worst frame 67, 33 → 17, 50 ms |

The host at 4× failed its budget (1 % over 33 ms) in one of the two runs before and in none after; with GC pauses down to a third and the longest under 11 ms, the remaining slow frames are the rig's (8 pages on 8 GB).
The JS columns at 1× move within the runs' noise (the rig, see Measuring); the lobby's own step time is too small to show in them.

### The city build, the heap and other cars' looks (2026-12-04)

The shapes (`render/shapes.ts`) spread arrays into `push` for every vertex and `combine` (`render/models/model.ts`) copied every model number by number, nested several times over (about 30 % of a build); `models.vertices` (a plain `number[]` of doubles, 7.4 million numbers in the default city, 11.9 million in a large one) stayed on the page after the upload though nothing reads it; a lobby's other cars built their meshes in the first frame that drew them, all at once, and `carHeight` built each shape a second time.
Now a shape writes each vertex with one `push` of plain numbers (`vertex()`), `combine` concatenates whole arrays (`concat`, at most `COMBINE_CHUNK` 4 096 models a call), `buildCityMeshes` empties `models.vertices` after the upload, and a member's look is built from the frame it appears in the lobby view, one a frame, its shape's height taken from that same build (`docs/lobbies.md`).
The same vertices to the bit (doubles and the uploaded floats) and the same colliders in the same order for 32 cities (the default, 13 other seeds, 6 small, 6 medium and 6 large lobby cities; scratch script), and in the reviewer's wider script every car look, the garage floor, the street furniture, ponds, markings and gates as well (73 lines); all 87 shots byte-identical. `render/shapes.test.ts` now pins what a shape writes into a vertex, component by component, and one car's vertices by hash.
The reviewer's own runs: Node build 305–317 → 204–217 ms (default), 327 → 240–250 ms (seed 7919, 24 to 27 %), 482–485 → 342–359 ms (large); heap 83.7 → 4.2 MB. The lobby join rows are the builder's alone.

| | before | after |
| --- | --- | --- |
| city build in Node, default seed (median of 7, three processes) | 323 ms | 203 ms |
| city build in Node, seed 7919 | 347 ms | 238 ms |
| city build in Node, large lobby city | 528 ms | 362 ms |
| heap after a forced GC on the menu (production build, Chrome, 3 runs) | 85.5 MB | 6.1 MB |
| the city build's long task on first load, 1440 × 900 @ 2 | 594–701 ms | 444–470 ms |
| a guest joining 7 cars of other looks, worst frame, 1× | 16.6 ms (7 meshes, 301 KB, in one frame) | 4.0 ms (one mesh a frame) |
| the same at 4× CPU | 64.9 ms | 16.0 ms (a frame with no mesh built) |
| the same, the join's city build (long task), 1× / 4× | 712 / 3 273 ms | 459 / 1 849 ms |

The join was measured with 7 small pages driving in a lobby on the local stack and the measured page (1440 × 900 @ 2) joining last through the menus, frames from its Enter on the code until 9.5 s after its meshes were made; the looks are now built about 0.8 s before the first frame that draws their cars.
What is left of the build is mostly the models' own array literals (`[...a, ...b]`) and `flatMap`s, in shops and mid-rises the most.

## Tried and dropped

- Picking each cell's glyph once per cell (a pass at the cell grid's size writing atlas row and column to an integer texture, the ASCII pass only drawing it): byte-identical pictures, but the frame's GPU time did not move (race at 2880 × 1800: total p95 10.29 → 10.29 ms; the ASCII pass 3.9 → 3.4 ms plus 0.4 ms for the new pass).
  The ASCII pass is bound by filling 5 million pixels, not by the per-cell work it repeats; not worth a fourth pass.

## Not measured

- A slower GPU: there is none here; the headroom is above (8–14 ms of 16.7 at 2880 × 1800 on the M3, about 25 % less at ratio 1).
- A real slower CPU: 4× throttling stands in for it, with the caveat under Measuring.
- Other browsers and operating systems; 120 Hz in headless mode (`--headed` measures it).
- The lobby's frame rate on a machine with more memory: the rig's 8 pages share 8 GB here.

## Options that need the owner (they change the picture)

- Draw the ASCII pass at CSS pixels on high-density screens instead of device pixels: GPU total p95 about 10.3 → 7.5 ms at 1440 × 900 (race); glyphs would be drawn at half the resolution and scaled, so softer edges on a Retina screen.
- A text loading line in `index.html` before the script arrives: on slow networks (fast 3G) the page is black for about 1.9 s; the line would show at once.
  It is HTML rather than the glyph grid, and would differ a little from the drawn one.

## Not done, could be

- The city is drawn whole every frame (806 000 vertices, about 1.3 ms of GPU on the M3); splitting its meshes into tiles and skipping those outside the view would not change the picture if the draw order within each mesh is kept (shots would prove it), and would save up to that much.
- A lobby page still allocates 120–200 KB a frame (after the collider grid), much of it in the simulation's per-step helpers (`pushCarOut`, `nearestOnSegment`, `faceOf` and others returning small arrays), for 8 cars and the guest's replays; GC pauses stay under 13 ms in the runs measured.
  Making them allocation-free without changing a result is possible but touches the simulation's hot paths; the reference tests would guard it.
