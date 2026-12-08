# driftle

![The driftle main menu: the title and the menu entries in text characters over a night city made of glyphs](public/preview.png)

driftle is a timed race through a generated city at night. Every frame is 3D, drawn on the GPU and turned into text characters by a shader: darkness is empty space, and street lamps, windows, neon and headlights are the only light.

Each day there is one route, the same for everyone, and you get one try. When it is done you see where your time landed among everyone else's, and you can share it. Around the daily there are unlimited races, private lobbies of up to 8 players and a garage for your car.

It runs in desktop browsers with a keyboard. There are no accounts.

**Play it: https://alexnajy.github.io/ASCII-Racer/**

The repository's working name is ASCII Racer.

## How to play

Drive to the lit gate, then the next one, until you cross the finish. Only the next gate is lit. The HUD shows your speed, the timer, how many gates you have passed, a minimap of the route and what comes next: the next turn (`LEFT`, `RIGHT` or `TURN BACK`) with its distance, the distance to the gate when it is straight on, or a `TO GATE` arrow when you are off the route. Traffic lights and stop signs are scenery. The walls are solid.

The menu has six entries.

### daily

One race a day, the same city and route for everyone, and a new one at 00:00 UTC. You get one try. A screen shows the day and the route first. The try is used the moment the countdown starts. If you close the tab, reload or give up (`Esc`, then `Enter`), the race counts as did not finish. After that the entry shows your result and a countdown to the next daily.

When you finish, the results show your time, your rank, what share of players you beat, a curve of everyone's times with your place marked, and the top times with nicknames. `share` copies a short text with the day, your time, the share of players you beat, a one-line curve and the link to the clipboard. It does not show the route. Without a connection to the game's server the daily still plays, but the board says it is unavailable.

### unlimited

A new random city and route every time, as many races as you want. Nothing is sent anywhere and there is no board. After the finish you pick `again` (the same route), `next` (a new city and route) or `menu`.

### join lobby

Type the six-character code the host gives you (letters and digits, any case) and press `Enter`. You land in the host's city and drive around freely with the others. If there is no lobby with that code, it is full or the host runs another version of the game, the screen says so.

### create lobby

Pick the seed (random unless you type one), the size of the city, how far downtown reaches, how many avenues it has and the route length. Then `create` builds the city and opens the lobby with its code. Up to 8 players can be in it. Everyone drives freely, sees the others with their garage cars and nicknames, and cars collide with each other.

The host starts and ends races. `Enter` starts a race on a random route: everyone present is put on a start grid, there is a countdown, and a results board follows. During a race `Enter` asks to end it and a second `Enter` does. A player who joins during a race drives freely and takes part in the next one. `L` opens the settings again; `apply` with changed settings ends a running race and rebuilds the city for everyone, `Esc` goes back to the lobby. If the host leaves, the lobby closes. Lobby races are not checked by a server and have no global board.

### garage

Choose a body shape (coupe, hatchback, pickup, van, wedge) and one of twelve colours. The car turns on a lit spot while you choose. It is saved in the browser and used in every mode. It only changes how the car looks, never how it drives.

### settings

Nickname (3 to 12 letters, digits or spaces; shown on the board and over your car in lobbies), volume and mute, glyph size and fullscreen. It also lists the keys. Everything but fullscreen is saved in the browser.

## Keys

Driving:

| Key | What it does |
| --- | --- |
| `W` or `Up` | throttle |
| `S` or `Down` | brake, then reverse |
| `A` `D` or `Left` `Right` | steer |
| `Space` | drift |
| `H` | headlights on and off |
| `F` | fullscreen on and off |
| Click | capture the mouse |
| Mouse | look around |
| `Esc` | release the mouse and go back to the menu |

In the daily race `Esc` first asks whether to give up the try: `Enter` gives up, `Esc` keeps driving. In a lobby the host's `Esc` closes the lobby for everyone (while the end-race question is up it only drops the question).

Menus and screens:

| Key | What it does |
| --- | --- |
| `Up` `Down` or `W` `S` | choose an entry or row (wraps round) |
| `Left` `Right` or `A` `D` | change the chosen value: volume, glyph size, garage shape and colour, lobby settings |
| `Enter` | pick the entry; on the settings screen switch mute and fullscreen or type a nickname; on a seed row type digits (`Enter` saves, `Esc` cancels) |
| `Esc` | back to the menu (from the host's lobby settings, back to the lobby) |
| `Cmd+V` or `Ctrl+V` | while a lobby code (join screen), a nickname or a seed is being typed: paste it; letters and digits the field doesn't take are dropped as when typing |
| Mouse | point at an entry to choose it, click to pick it; the `<` `>` arrows and the volume bar can be clicked |

In the daily's pre-race screen `Enter` starts the countdown and `Esc` goes back without using the try. On its results screen `Up` `Down` choose between `share` and `menu`. In the lobby's host: `Enter` starts or ends a race, `L` opens the lobby settings. On the join screen every key types the code and `Backspace` deletes. The keypad's `Enter` does what `Enter` does. `Enter` and a click act only on a screen that has been drawn: pressed again while a city is being built, they do nothing on the screen that follows.

## For developers

driftle is written in TypeScript with WebGL2 and GLSL, built with Vite. There are no 3D libraries: the renderer is from scratch. Each frame has three GPU passes: the scene is drawn small, a resolve pass turns each cell's samples into one pixel, and a full-screen shader picks a glyph per cell from a font atlas. The simulation is deterministic and runs at a fixed 60 ticks a second, so the server can replay a run and check its time. A Supabase backend (`supabase/`) holds the daily board and signals lobbies; the game itself is a static site and the only runtime dependency is `@supabase/supabase-js`.

`CLAUDE.md` has the conventions and how the project is built, `SPEC.md` describes the finished game and the decisions made on the way, and `docs/` has notes on how each part works.

```
npm install
npm run dev            # dev server at http://localhost:5173
npm run build          # type check, then production build into dist/
npm run preview        # serve the production build locally
npm test               # run the tests once
npm run check          # type check (site, scripts, Edge Functions), Edge Function and other tests, and build; what CI runs. Needs Node 22.18 or later (`.nvmrc`), no Docker
npm run shots          # glyph mode pictures from fixed camera spots into shots/ (needs Google Chrome)
npm run preview-image  # remake the social preview image public/preview.png from the real menu (needs Chrome)
npm run perf           # measure frame times and first load in Chrome on this machine's GPU
npm run drive          # drive the test driver through many routes and print how it went
npm run backend:start  # local Supabase stack: database, auth, Edge Functions (needs Docker)
npm run backend:test   # everything backend: database and function tests, lobby presence, and a lobby race and the daily in real browsers
npm run backend:stop   # stop the local stack
```

Merges to `main` check and build the site first, then deploy the backend, then publish the site to GitHub Pages only if the backend succeeded. The details are in `docs/backend.md`.

### Developer tools

These are not part of playing the game.

- `` ` `` (backtick) opens the dev menu, which frees the mouse while open: camera position, field of view, cell size, view distance, fog start, samples per cell, render mode and movement. The city and building sliders are on their own pages. URL parameters for developers are in `docs/dev.md`.
- The fly camera is switched on in the dev menu (View page, Movement), and works on every screen:
  - `W` `S`: fly forward and back along the view direction
  - `A` `D`: fly left and right
  - `Space` `Shift`: fly up and down
  - `Q` (hold): 5 times faster
  - `E` (hold): 10 times faster

## Roadmap

- [x] **1. Game window**: full-screen WebGL2 canvas with a game loop that clears the screen every frame
- [x] **2. First triangle**: vertex and fragment shaders, vertex data, first draw call
  - [x] Write the vertex and fragment shaders
  - [x] Compile and link the shaders from TypeScript
  - [x] Upload the triangle's vertices to the GPU
  - [x] Draw it every frame
- [x] **3. 3D camera**: perspective projection and a ground plane
  - [x] Matrix maths: a small `mat4` helper (multiply, perspective, look-at)
  - [x] Uniforms: send a matrix from TypeScript to the vertex shader
  - [x] 3D positions: corners get a z coordinate
  - [x] Perspective: far things get smaller, and the stretching on resize goes away
  - [x] Camera: a view matrix that sets where we look from and where we look at
  - [x] Ground plane: a large grid of lines stretching to the horizon
- [x] **4. ASCII pass**: render to an offscreen framebuffer, then convert it to glyphs with a font atlas
  - [x] Framebuffer: draw the scene into a small hidden image instead of the screen
  - [x] Full-screen pass: a second program that shows that image on screen (blocky at first)
  - [x] Character cells: one scene pixel per cell, sized to fit the screen in characters
  - [x] Brightness: turn each cell's colour into a brightness value and a position on the glyph ramp
  - [x] Font atlas: draw the ramp's characters into a texture once at startup
  - [x] Glyphs: each cell copies its character's shape from the atlas, coloured by the scene
- [x] **5. Fly camera**: move freely through the scene with the keyboard and look around with the mouse
  - [x] Dev menu: a panel toggled with the backtick key to change FOV, cell size, view distance and render mode (glyphs, grey levels, blocky scene, full resolution)
  - [x] Keyboard input: keep track of which keys are held down
  - [x] Camera state: a position plus yaw (left/right) and pitch (up/down) angles, replacing the fixed look-at
  - [x] Movement: WASD moves along the view direction, Space/Shift up and down, at the same speed at any frame rate
  - [x] Mouse look: lock the pointer on click, mouse movement turns the camera, pitch limited so it can't flip over
  - [x] Speed boost and camera info: a key to fly faster, and the camera's position shown in the dev menu
- [x] **6. City**: street grid, zoning and an outer wall, as plain seeded data
  - [x] Seeded random: a small number generator that gives the same "random" numbers for the same seed
  - [x] City layout: block and road rectangles as plain data, separate from rendering
  - [x] Ground: black roads with dashed centre lines, raised pavement blocks
  - [x] Zoning: each block is randomly high or low density, shown as a pavement tint
  - [x] Neighbour rules: mid density blocks with enough mid density neighbours become high-rise, low density blocks surrounded by low density become houses
  - [x] Special blocks: a park and a supermarket replace low density blocks, a parking lot replaces a mid density block
  - [x] Outer wall: a continuous ring of blocks around the city that streets dead-end into
- [x] **7. Buildings**: placeholder boxes on every block, batched into one mesh, with collisions
  - [x] Per-block random: each block gets its own generator from the city seed and its index
  - [x] Buildings per zone: a simple box shape for each zone type, heights from the seed, one draw call each
  - [x] Outer wall pieces: each side cut into fixed 21, 28 and 35 m pieces plus one 7–13 m flex alley, in a seeded shuffled order, set back behind a pavement, one mid-rise height building per piece
  - [x] Vertex colour: colour stored per vertex instead of per draw call
  - [x] Batching: all buildings merged into one mesh
  - [x] City sliders: seed, block size, road width, density, building heights and lot chances on City and Buildings pages of the dev menu, regenerated live
  - [x] View distance and cleanup: remove the test shapes, set the far plane and fog for city scale
  - [x] Collisions: circle-vs-rectangle push-out for the fly camera, with a noclip toggle
- [x] **8. Lighting**: a dim moonlight base that shapes buildings, and things that glow (emission) instead of real lights
  - [x] Normals: per-vertex normals in `box()` (x, y, z, r, g, b, nx, ny, nz) and a second scene render target holding them, for lighting and later for orientation glyph sets (vertical ramp on walls, horizontal on ground and roofs)
  - [x] Street lights on low density, mid density and high-rise pavements, placed per road segment by spacing, staggered when both sides are lit
  - [x] Emission: a per-vertex emission value, so bulbs, windows and neon glow at full brightness without lighting anything; glyphs drawn in the cell's true colour
  - [x] Road widths: a width per road line, with seeded 4-lane avenues weighted towards downtown, lane markings per road type and a street light pattern per road type
  - [x] Intersections: traffic lights on avenues, all-way or two-way stop signs on streets depending on how many corner blocks are busy, and crosswalks
  - [x] Signal phases: a fixed 60 Hz world tick, a deterministic phase cycle (green, yellow, all red, walk and flashing hand), seeded offsets with green waves along avenues, switched on the GPU from a per-frame signal texture
  - [x] Pole collisions: street lights, traffic lights and stop signs collide like buildings
- [x] **9. Drivable car**: keyboard input, arcade acceleration, steering and drift, headlights (the only real lights: a few cones that light what they hit)
  - [x] Car state: position, heading and velocity as plain data, stepped once per 60 Hz tick
  - [x] Car model: the collision box drawn from the car state (a real model later)
  - [x] Chase camera: in Car movement mode the camera follows behind the car at driving height
  - [x] Driving input: throttle, brake, steering and drift read once per tick into an input record, so every tick gets exactly one input at any frame rate
  - [x] Acceleration and braking: acceleration fading towards top speed, coasting, the opposite pedal brakes then reverses
  - [x] Steering: arcade style, A/D turn the nose and the velocity catches up with it
  - [x] Drift: holding Space turns harder while the velocity lags behind (Mario Kart style), sliding scrubs speed, traction blends back once the slide dies down
  - [x] Dynamic chase camera: lags behind the car's turns, follows the slide while drifting, pulls back and widens the FOV with speed, tunable on a Camera page in the dev menu
  - [x] Camera out of walls: a ray from the car to the camera pulls it in front of anything in the way, snapping in and easing back out
  - [x] Car collisions: the car (a row of circles) is pushed out of buildings and poles, loses its speed into the wall and bounces back a little
  - [x] Smoothing between ticks: the car and camera are drawn between the last two ticks, so they don't jerk on screens faster than 60 Hz
  - [x] Deterministic maths: own sin and cos for the simulation, so every browser drives the same
  - [x] Car page in the dev menu: sliders for acceleration, steering and drift
  - [x] Headlights: a cone that lights what it hits in the scene shader
- [x] **10. Per-material glyph sets**: each material gets its own characters, settled before building models are tuned against them
  - [x] Material IDs: a material float in each vertex (separate from `id`), the scene pass writes it into the colour target's alpha (0 = empty, 1–255 = material), and the ASCII pass reads it per cell
  - [x] Glyph sets per material: one atlas row per set (building, road, curb); a set can repeat characters to force them. Buildings get `[` / `]` edge glyphs on the left and right of each face, skipped behind objects in front
  - [x] Animated sets: glyph picked from time and cell position as well as brightness, so things like fire flicker between `(` and `)` on their own. First case: a test pond in the park with a shimmering water set, with splashes on its shore
  - [x] Scatter sets: glyph picked by a random value from the surface's world position instead of brightness (grass, concrete), each set with its own pattern and settings
  - [x] Screen direction glyphs: strokes follow a surface's slope as seen on screen, derived from the normal in the ASCII pass (no tangents in the vertex data): a stroke set per direction (`|`, `\`, `-`, `/`) that materials opt into, sloped roofs `\` → `|` → `/` as you move around them; flat surfaces keep their ramp. First case: test gable roofs on the houses
- [x] **11. Building models**: real shapes in place of the boxes, with seeded spawning rules for which model goes where
  - [x] Floors: height = base + floors × floor height, from a few discrete options per zone
  - [x] House shapes: square or wide houses, square garages, neighbours joining into big houses
  - [x] Fences: a cross between house lots and along the sidewalk, open on each lot's entrance side
  - [x] Driveways: from the garage or front door to the entrance street
  - [x] Lot context: each lot knows which of its sides face a street (corner, middle, inner), so models can choose how much of it to fill
  - [x] Lot fillers: zone builders split into reusable building types (tower, mid-rise, shop, mall, open space), open lots kept as data
  - [x] High-rise layouts: weighted block layouts (one big building, a tower plus fillers, two towers with an alley)
  - [x] Merges: mid-rises joining neighbours, merged buildings getting more floors
  - [x] Model interface: a model gives geometry plus its own colliders from a lot; the first one is a box that fills it
  - [x] Parametric styles: several shape functions per zone (setbacks, roofs, shopfronts), each a function of footprint and height
  - [x] Prefabs: fixed-size models (houses, kiosks, dumpsters) placed and rotated by the seed
  - [x] Spawn rules: which styles and prefabs each zone, lot and neighbourhood can get, and how often
  - [x] Colour palettes: a hand-picked palette per style, one colour per building from the seed
  - [x] Lit windows and neon: emissive faces in the models, seeded per building
- [x] **12. Visual identity**: flicker-free glyphs at speed, particles
  - [x] Particles: GL points of size 1 in the one-pixel-per-cell scene target, so each particle is exactly one glyph (crash debris as flying `#`); visual only, so they don't need to be deterministic
  - [x] Flicker-free glyphs: glyphs stay stable while driving instead of flickering cell to cell
  - [x] Car model: body, cabin with glass, wheels, glowing headlights and tail lights that brighten while braking, on the same collision box
  - [x] Drift particles: bursts from the bottom of the rear tyres while sliding, like crash debris
- [x] **13. Checks**: what the loop uses to know a change works, see `SPEC.md` for the finished game
  - [x] Test runner: Vitest as a dev dependency, `npm test`, and `npm run check` running type check, tests and build
  - [x] Headless world: setup and the per-tick step moved out of `main.ts` into `game/world.ts` (no WebGL, no DOM), so Node can build a city and drive a car in it
  - [x] Determinism tests: the same seed and inputs give the same car state after thousands of ticks, and a stored hash of a reference run that only changes on purpose
  - [x] City tests over 200 seeds: nothing solid on a road, every junction reachable, no way out of the city, no props inside buildings
  - [x] Screenshots: `npm run shots` builds the game and saves glyph mode pictures from fixed camera spots with headless Chrome (URL parameters for seed, camera and mode), for looking at changes
  - [x] CI: a GitHub Action running `npm run check` on every pull request
  - [x] Deploy: a GitHub Action publishing `dist/` to GitHub Pages on every merge to `main`
- [x] **14. HUD**: drawn in the glyph grid, not as HTML
  - [x] Text layer: a full printable-character row in the atlas and a per-cell HUD texture (character + colour) written from TypeScript like a terminal, uploaded when it changes and drawn over the scene by the ASCII pass
  - [x] Speedometer
  - [x] Minimap: roads and the car, in a corner
- [x] **15. Routes**: a race from a seed
  - [x] Road graph: junctions and the segments between them as plain data from the city
  - [x] Route generator: start, ordered checkpoints and finish from a seed, by target length, no segment twice, with turns
  - [x] Route tests over 1000 seeds: every route valid, connected and inside the length range
  - [x] Race state in the simulation: countdown, running, finished, checkpoints crossed in order and direction, time in ticks
  - [x] Gates: glowing checkpoint and finish gates across the road, only the next one lit
  - [x] Race HUD: timer, checkpoint count, the route on the minimap, arrow to the next gate
  - [x] Test driver: a simple waypoint follower that finishes any route headless, used by the tests to prove routes can be driven and to tune `ROUTE_LENGTH`
  - [x] Pinned car: a fast sideways slide onto the pavement can leave a street-light pole inside the car's outline against the building, holding it for half a minute or more; the car must never end up wedged
  - [x] Wall seams: where two building rectangles touch along a flat wall, the seam acts like a corner and turns a sideways slide into speed along the wall; a flat wall made of several colliders must behave like one
- [x] **16. Menu and unlimited**
  - [x] Game states: menu, pre-race, race, results, with the dev fly camera kept behind the dev menu
  - [x] Main menu on the text layer over a camera flight through the city
  - [x] Unlimited: random city and route, finish screen with again, next and menu
  - [x] Settings: nickname, volume, glyph size, fullscreen, key list, saved in the browser
  - [x] Garage: body shapes on the same collision box, colour list, turning preview, saved in the browser
  - [x] Loading line while a city builds
- [x] **17. Daily**: the main mode
  - [x] Day number from the UTC date, city seed and route from the day number
  - [x] Input recording: one input per tick packed into a compact log, and a headless replay that gives the same finish tick
  - [x] Name: the game is called driftle wherever a player sees it (menu title, page title, README heading; one constant for the share text and the release step to use)
  - [x] Simulation version constant, bumped by any change to simulation or generation (a test fails when the reference run changes without it)
  - [x] Daily flow without a backend: pre-race screen, one try kept in the browser, results with time, countdown to the next day
  - [x] Supabase project files: migrations for attempts and runs with row level security, anonymous sign-ins, local config
  - [x] Edge Functions: start an attempt, check a run by replaying its inputs with the game's own simulation, tested with Deno
  - [x] Deploy action for migrations and functions, skipped when the secrets are missing
  - [x] Client: sign in, start attempt, send run, handle offline and errors
  - [x] Results data: one database function giving a day's count, the player's rank, the top times and the histogram, only to a player whose try is used
  - [x] Results screen: rank, percentile, top times, bell curve histogram in glyphs with the player marked
  - [x] Share text copied to the clipboard
- [x] **18. Sound**: Web Audio API, no libraries, no sound files; reads the simulation state, never feeds back into it
  - [x] Audio setup: audio context started on the first click or keypress, master volume and mute
  - [x] Engine: a looped sound with pitch and volume from speed and throttle
  - [x] Tires and impacts: a screech that fades in with drift, thuds by collision speed
  - [x] Ambience: a low city hum
  - [x] Race sounds: countdown, checkpoint, finish
- [x] **19. Lobbies**
  - [x] Minimap scale for large cities: a smaller cell count per block when the map would cover more than about a third of the screen height (10×10 cities on laptop screens)
  - [x] Create lobby screen: settings, generated city, lobby code
  - [x] Join lobby screen and lobby presence over Supabase Realtime
  - [x] WebRTC data channels between players, signalled through the lobby
  - [x] Lobby world: a simulation with a car per player slot, stepped from one input per car, with snapshots, a binary form and a state hash; a car alone in it drives exactly as in single player
  - [x] Lobby simulation over the links: the host makes one frame of everyone's inputs per tick and sends it to the guests, who send it their inputs and simulate the frames in order; joins and leaves ride in the frames, a joiner starts from a snapshot, a state hash catches a desync
  - [x] Other players' cars on screen: garage look, nickname over the car, markers on the minimap
  - [x] Car against car collisions in the simulation
  - [x] Rollback: late inputs rewind and replay the simulation, tested headless with simulated delay and loss
  - [x] Lobby race in the lobby world: a race as part of the lobby simulation (route from a seed, everyone on a start grid, countdown, gates and a finish tick per car, an end, then free driving with the results kept), in the snapshots, the binary form and the hash
  - [x] Lobby race over the links: the host's race start and end ride in the frames like joins, a joiner's snapshot carries the race, the prediction steps it
  - [x] Lobby race on screen: the host starts a route (and another, or changes the settings), gates, race HUD, route on the minimap, countdown and race sounds, a results board at the end, then free driving
  - [x] Positional sound for other cars (`PannerNode`)
- [ ] **20. Release**
  - [x] Page title, description, social preview image, favicon
  - [x] Performance pass: 60 fps at default settings, first load size and time
  - [x] Narrow gaps: a car steering in a gap barely wider than itself sinks into the buildings beside it and can come out the other side (collisions never turn the car); a car must never end up inside a building. Single-player physics: needs a simulation version bump and new reference values, deployed with the server
  - [x] Alley locks (after Narrow gaps): two cars meeting in a 4 m alley or alley crossing of a mid-density block can end up to 1 m inside each other for 20 s and jammed so that one can't drive away; a car must always be able to drive away and cars stay out of each other in alleys too. The diagnosis and what was tried are in `docs/lobbies.md`. Lobby simulation: a `LOBBY_VERSION` bump
  - [ ] Crash effects on predicted ticks: a guest's debris and thuds at the moment its screen shows the crash, instead of late by the prediction horizon (0.15 s on a near link, 0.4 s at 150 ms one way)
    - blocked: built twice and failed review twice (hits a replay found were lost, then a guessed hit and the real one were both thrown; guessed hits that never happen can't be taken back: 252 against 125 real ones in random play at 250 ms). Effects come from the confirmed steps instead. For the owner: is the late thud good enough, or should this be tried again another way
  - [x] A guest just joined: a guest that has just joined a lobby can be left with an input lead of 2 that lands almost none of its inputs for its first seconds (183 of 188 replaced by the host in one dump, its car standing while its keys are held; 2 to 3 runs in 10 of the mesh browser test at 60 frames a second in a Linux container, with the netcode before the slow-page fixes too). The lead to follow is in `docs/lobbies.md`. Netcode timing only: no `LOBBY_VERSION` bump expected
  - [x] Play through every mode from the built site and fix what breaks
  - [x] README: what the game is, how to play, the link
- [x] **21. Improvements 1**: what the first improvement round found (scouts through every area, each finding checked by the lead; what was not taken is in `docs/improvements.md`)
  - [x] Tests that fail with nothing wrong: `src/hud/resultsBoard.test.ts` ("fits inside the grid…") took 55.9 s on the last CI run against the 60 s test timeout and has grown with every run (it calls `expect` with a built message once per written cell over 259 grid sizes × 8 screens); a few tests assert a wall-clock maximum from a single sample (`lobbyRace.test.ts` slowest step under 20 ms and worst route under 100 ms with the cold first call, `carContact.test.ts` worst tick under 200 ms, `lobbyNet.test.ts` 3 s of network in under 5 s); and the city rules (`cityRules.test.ts`) are only tested on the default 8 × 8 city though lobbies race on 6 × 6, 10 × 10 and the downtown and avenue extremes. Done: the board test checks the same things in a few seconds, the timing assertions can't fail from one slow sample on a loaded runner, the five city rules run on every lobby size and on the setting extremes, and the whole suite takes no longer than before
  - [x] Enter on a screen nobody has seen: a second Enter pressed while the daily's city builds (after an unlimited race or a lobby, after midnight) arrives when the pre-race screen is already the state, so the countdown starts and the one try is used before the screen that says "one try" was ever drawn; the same queued Enter picks `play` on the daily results and starts a race in a lobby just created. And NumpadEnter works on the settings and lobby screens but not on the menu, pre-race, finish and results screens, in the lobby or on the give-up question. Done: Enter (and a click) acts on a screen only after a frame has shown that screen, as the give-up question already does, and NumpadEnter does what Enter does everywhere; tested without a browser where the rule lives, and shown with real keys in the production build
  - [x] The countdown and the finish banner go missing: the minimap is placed first at its largest scale and the banner is dropped when it no longer fits under the timer, so `3`, `2`, `1`, `GO` and `FINISH` are not shown at 800 × 500 with the default glyph size, at 1024 × 640 from glyph 8 and at 1280 × 720 to 1440 × 900 from glyph 10, in single player and for lobby racers; at 800 × 500 the daily's pre-race screen also loses "closing the page or giving up counts as did not finish". Done: wherever the timer is shown the banner is shown too, in a smaller form if the large one has no room (as the results board and the questions have), the pre-race screen keeps its warning at every size it draws at, a test walks the grid sizes, and the existing shots stay byte-identical
  - [x] Other players' identities are readable: a signed-in player with an attempt can read every run of that day straight from the `runs` table through PostgREST (`user_id`, `created_at` to the microsecond, nickname, time), day after day, though the results come from `daily_results` so that no identities or timestamps leave the database. Done: a migration takes `select` on `runs` from the browser's role, `daily_results` still answers exactly as before (its tests unchanged in what they expect), the access tests pin that a player can read no row of `runs` or `run_logs` and only its own attempts, and `npm run backend:test` passes
  - [x] A run the server never heard the start of is lost: when `start-attempt` could not reach the server at the countdown (offline, a server error) and the run is sent the next day, the server answers `dayOver` for the attempt and then `noAttempt` for the run, a final refusal, though a run can be sent on its day or the day after "so a dropped connection still counts". Also the client takes any positive number of ticks in a `stored` answer (the timer's maximum is not checked, so a broken answer draws as `2.7e+296:40.328`), and the board's request never renews the sign-in after a 401 as sending a run does. Done: a run sent within its window by a verified sign-in without an attempt is replayed and stored like any other (the attempt made then), a stored answer outside 1 to 35 999 ticks is a bad answer that is tried again, the board renews the sign-in once on a 401; handler, client and end-to-end tests cover each, and the decision is in `SPEC.md`
  - [x] Lobby links that don't come back: one forged `rtc-offer` broadcast with the host's id and a huge epoch makes a guest drop its link and ignore every honest offer of the host from then on (`peerMesh.ts`, `takeOffer` never forgets the epoch it took), though honest reconnects must always work; two guests taking the last place at the same moment can both seat themselves (nine `joined`), and the one the host doesn't show sits on `no link to host` instead of `lobby full` (the existing test passes only because its fake server is synchronous); and a guest whose loading ends while its view has no host for a moment never starts its lobby simulation (`startLobbyNet` returns and is not called again). Done: after a forged offer the host's next honest offer is taken and the link reopens, the last-place race ends with exactly one of the two refused as `lobby full` on a fake server that delivers out of order, a guest gets its simulation as soon as the host is in view again (reproduced in a test first; if it can't happen, the notes say why), no `LOBBY_VERSION` change
  - [x] The picture after a zoom, and a page that can't draw: the device pixel ratio is read once at startup, so after a browser zoom or a move between a high-density screen and a normal one the canvas has the wrong number of pixels and the glyphs are rescaled (blurred, or four times the fill work); and without WebGL2, on any error at startup (a shader that doesn't compile, an incomplete framebuffer) or after the WebGL context is lost the page is black with no word, the race clock running on unseen. Done: the canvas, the atlas and the mouse follow the ratio as it changes (a fresh load and a changed ratio give the same picture), a page that can't draw says why in one plain HTML line with what to do (another browser, reload), the decision is in `SPEC.md`, and the existing shots stay byte-identical
  - [x] Sound that isn't as decided: in a lobby the thud of a crash that happened while the tab was hidden plays when the player comes back ("no sound is ever played late"); the city hum's three noise loops start in phase, so the hum is about 4.8 dB too loud for its first 7.7 s, steps down, and swells again every quarter of an hour; every car voice makes its own copy of the same engine and tyre noise, 14 to 21 ms of script in the frame a guest joins a full lobby; and `docs/sound.md` gives node counts that are no longer true while `CarVoices.clear()` is never called. Done: a hidden tab's impacts are dropped like its race sounds, the hum's level over its first 30 s rendered offline stays within 1 dB of its long-run level, engine and tyre noise are made once per context and shared, the notes' numbers are measured again, with tests for each rule
- [x] **22. Improvements 2**: what the second improvement round found (scouts through every area again, on the game as step 21 left it; each finding checked by the lead; what was not taken is in `docs/improvements.md`)
  - [x] One member's presence can freeze every page of a lobby: a presence meta with very many keys costs each page 578 to 657 ms per presence message (50 000 keys; `smallMeta` in `lobbyChannelBrowser.ts` only looks at a meta after the Realtime library has copied it), though everything from the channel is untrusted and checked with bounds; and the host tracks its presence again on every settings change while the server takes only about 5 tracks from one client in a short window (the 6th times out for over a minute and the guests close after the 8 s grace). Done: an oversized or malformed meta is dropped before the library works on it, shown by a test and by a real browser in which a 50 000-key meta from another member costs a page no long task while honest lobbies behave as before; a host's settings changes within a few seconds become one track with the latest settings, with a test against a fake server that refuses the 6th track; `npm run backend:test` green.
  - [x] A lobby after a network drop: a guest whose network was away 20 s or more waits about 18 s longer for its link to the host, because a description sent while the channel was down is never sent again (`sendDescription`, `peerMesh.ts`); a rejoining guest asks for two resyncs for one snapshot; a guest whose own connection has been gone 30 s reads `lobby closed` (`GUEST_LOST_MS`, `lobbySession.ts`), which is not what happened; and one scout saw a 6 s cut of only a guest's Realtime websocket take its car within about a second while another saw an 8 s outage keep it, against the 5 s the spec gives a silent player. Done: the link is back within a few seconds of the channel, one resync request per snapshot, the guest's own loss has its own words, and the websocket cut is reproduced and either follows the 5 s rule or is explained in `docs/lobbies.md`; each with a test that fails on today's code, and `npm run backend:test` green.
  - [x] Short dropouts use up a guest's snapshots: frames repeat 8 deep, so 9 or more lost packets in a row (about 150 ms) cost a full snapshot, and at one such dropout every 3 to 5 s the 11th request of the minute is refused: the guest is held up to about 30 s with status `running` and no text, its car not answering (150 ms every 3 s: over 1 s behind the host for 55.7 of 120 s). Done: the host fills a gap from the frames it keeps (`FRAME_HISTORY`) instead of sending a snapshot (`LOBBY_NET_VERSION` changes, `LOBBY_VERSION` does not), a held guest reads `syncing...`, and the round 1 probe's schedule (150 ms every 3 s for 120 s) leaves the guest within a few ticks of the host with no refused request.
  - [x] Screens that don't do what the player did: a lobby's results board drops to one line where the whole board would fit lower down (only the top centre is tried, `hud.ts`; 1280 × 720 at glyph 10, 12 and 13); the second click of a double-click acts on the screen the first click opened; holding `F` flips fullscreen at the keyboard's repeat rate; a lobby code or a nickname can't be pasted; on the join screen Enter with fewer than 6 characters does and says nothing, and a nickname drops letters outside A to Z silently. Done: the board takes the first place it fits whole before falling back, a click with `detail` above 1 does nothing on a screen it didn't open, `F` acts once per press, a paste goes through the same character rules as typing (`ABC DEF` and `abc-def` give the code), a short code and a dropped letter each get a line of text; tests for each and shots of the new texts.
  - [x] Every tick and every frame scans every collider: `collideCar` (`car.ts`), `nearbyColliders` (`carContact.ts`) and `segmentHit` (`collision.ts`, the camera and every name label) go through the whole list (1 463 colliders in the default city, 2 364 in a large one): 82 % of an 8-car lobby step, and the two largest sources of garbage in a frame (a real lobby guest allocates 410 to 595 KB a frame, with GC pauses up to 68 ms on the host at 4× CPU). Done: a 16 m grid built once per collider list answers the same queries with the same colliders in the same order (every hash unchanged, no version bump; a test compares grid and full scan over fuzzed boxes and segments in several cities, the edges of cells and colliders included), nothing of the simulation reads a clock or the environment, and `npm run perf -- --lobby` shows the garbage and the 4× lobby frames better than `docs/performance.md` has them.
  - [x] The city build copies more than it builds, keeps what nothing reads, and guests' cars are built in the frame they appear: `combine` (`render/models/model.ts`) pushes number by number and the shapes in `render/shapes.ts` spread arrays into `push` (about 30 % of a 313 ms build in Node, 511 ms in the browser); `models.vertices` (about 80 MB of heap, 120 MB in a large city) stays after the upload though nothing reads it; a lobby filling with seven different looks costs one frame 11 to 45 ms (58 ms at 4× CPU), `carHeight` building each shape a second time. Done: the vertices of 32 cities hash the same as before and the 83 shots are byte-identical, the build is at least a quarter faster in Node, the heap after a forced GC is under 15 MB on the menu, and a member's mesh and height are made when it appears in the lobby view, each shape built once; `docs/performance.md` has the new numbers.
  - [x] Walls shimmer at speed and stop signs don't read: on scatter materials (stucco, brick, concrete, grass) 10 to 15 % of a moving wall's cells change glyph and change back from one frame to the next, because the random squares are grown only until one covers a cell (`scatter`, `triangle.frag.glsl`), so a cell's centre lands on another square with every small camera move (measured: squares of at least 2 cells 4.9 %, 4 cells 2.4 %); and a stop sign's face (`[0.8, 0.08, 0.08]`, luminance 0.295) draws as dim dashes that vanish against a lit wall, though signs are meant to be big and readable. Done: the smallest square in cells is a named constant with the flicker measured before and after on the same camera path and under 5 % on every scatter material, the sign's face reads in glyph mode at 15, 30 and 60 m in before and after pictures, the shots that change are looked at one by one, and the tie rule of the resolve pass is described in `docs/rendering.md` as it is (to the centre only at supersample 3).
  - [x] The daily against a full disk, a slow start and a stale server: with `localStorage` nearly full every sign-in makes a new anonymous user (10 sign-ups in 5 minutes, no run ever sent), since the session can't be stored; the client still waits for `start-attempt` before sending a run although the server has taken a run without an attempt since step 21; `endpoint` (`supabase/functions/_shared/http.ts`) reads and parses the whole body before it looks for a token; the browser test never checks that the countdown's `start-attempt` arrived, and the test for another player's token doesn't check where a store would go; `npm run backend:start` reuses a running Edge Runtime whose file mounts went stale when git replaced a file, and the functions then answer 503 `BOOT_ERROR`. Done: a session that can't be stored is kept in memory for the page's life (one sign-up, the run sent), a finished run is sent without waiting for the start, a request without a token is refused before its body is read, the two tests assert the attempt row and the stored row's owner, the backend script restarts the runtime so the functions always run the checked-out files; `npm run backend:test` green.
- [ ] **23. Improvements 3**: what the third improvement round found (scouts through every area but performance, which was not scouted: the Mac ran on a draining battery; each finding checked by the lead; what was not taken is in `docs/improvements.md`)
  - [x] The daily's board stays away, and an answer can break the results screen: a try that doesn't finish sends `start-attempt` once, at the countdown, and if that fails (a network blip, a 5xx) nothing sends it again (`open()` in `app/dailyBackend.ts` only sends runs), so after a give-up the results read `leaderboard unavailable` all day though a did-not-finish gets the board; `attemptDone` also takes a gateway's 404, 408 or 429 as final. A stored sign-in the server no longer knows whose access token has not expired gets 401 on every send and is never replaced (the library keeps a session after a failed refresh; `token()` in `app/dailyBackendBrowser.ts`), so the run and the board wait up to an hour. `parseDailyResults` takes a `count` up to 2^53, and a 16-digit one makes `framed` (`hud/resultsBoard.ts`) throw on every frame of the results and puts `[undefined]` into the share text. And the board says `the first to finish today` for a day that is not today (results left open over midnight). Done: a used try of a day the server still takes whose start has not got through is started when the daily is opened and again on the retry waits while it is open, and only the function's own refusals end that; a refresh the auth server refuses drops the session on the page so the next send signs in afresh, while a network failure keeps it as today; `count` is bounded to 2^31 − 1 and no board the parser accepts throws or draws `undefined` at any grid size (a test walks the sizes); the line reads `the first to finish`; a test for each that fails on today's code, and `npm run backend:test` green.
  - [x] What the park and a crash show: the park's two paths run through the pond 1 cm above the water and cut it into four with false shores (`park()`, `render/models/props/openLots.ts`; its comment says they end at the pond); crash debris starts on the car's centre line (1.35 m behind the nose in a head-on hit; `crashDebris`, `main.ts`) and particles take y = 0 for the ground though every wall stands on 0.15 m of pavement (`updateParticles`, `render/particles.ts`), so under a tenth of a head-on burst is ever seen (62 % of its particle-frames under the pavement, 29 % inside the car); drift sparks keep their own axle and track (`render/drift.ts`: 1.35 and 0.65 m) beside the model's (1.45 and 0.76); and in a window taller than wide the garage cuts the car off at both ends (800 × 1000: nose and tail gone), though the car is to stay clear in the middle. Done: the paths end at the pond's edge and the pond is whole in `park` and seen from above; debris starts where the car touched (the end of the car nearer the wall) and lands on the pavement where there is pavement, shown by a count of visible particle-frames before and after and by pictures of a crash; the sparks take the wheels' place from the model; the garage keeps the whole car in view down to a window half as wide as tall (for the garage only: the race's view in a tall window is the owner's), with a shot of it; no simulation value changes, `park` is the only existing shot that changes and two runs of the shots are byte-identical.
  - [x] A lobby after Back, on a dead page, a settings change mid-track and a host out of seat tokens: a page restored from the back/forward cache (Back, then Forward) is in the lobby it left on `pagehide`: the panel reads `offline`, the host's world steps on alone, and nothing handles `pageshow`. A dead page (a lost context) leaves the lobby but its simulation's timer keeps stepping (`stopGame` in `main.ts` never calls `stopLobbyNet`), though a dead page stops the lobby too. A settings change made while the host's connect or reconnect track is in flight is never tracked (`setSettings`, `app/lobbySession.ts`), so guests stay on the old city until the next change. And a host out of seat tokens sends a changed seat list only with the next 5 s beat (`hostPresence`), so the fourth quick joiner waits 4.8 s on `joining...`. Done: a page restored from the cache is on the menu (host) or on the join screen saying the lobby closed (guest), never in a lobby without a session; a dead page's lobby simulation is stopped; a settings change made while a track is in flight is tracked after it; a changed seat list goes out when the next token is back; a test for each that fails on the code before, no `LOBBY_VERSION` or `LOBBY_NET_VERSION` change, `npm run backend:test` green.
  - [ ] A guest left on the old city by the host's apply: a guest whose copy of the host's new settings arrives late (its connection to the lobby server down for a moment while its link holds) throws away every snapshot as another city's and still asks for one every 0.5 s (`check()`, `game/lobbyNet.ts`); the host counts those against that link's 10 a minute, so once the guest has the right city its join is refused until the minute is over: 44 s without a car under `syncing...` after 16 s on the old city, and four applies 1.9 s apart with no network trouble already use 9 of the 10. Done: a guest that was sent another city's snapshot does not spend the host's allowance while it waits (16 s on the old city, then its car within a few seconds of the right one, the host refusing nothing), is not stuck and can drive when the host goes A, B, A while it never left A, a test for each that fails on today's code, no `LOBBY_VERSION` or `LOBBY_NET_VERSION` change, `npm run backend:test` green.
    - blocked: built and failed review twice. First the guest took its own city's next snapshot whatever its tick and got a car it could not drive after A, B, A (its input and effect counters stayed at the old simulation's ticks: 300 of 300 inputs replaced by the host). The repair (the guest starts afresh as a newly made one, asks once in 15 s) passed everything but one thing: `lobbyResults` in `main.ts` is not reset by the fresh start, so an old race's results board comes back when the new simulation's tick reaches the old end tick. That work is kept on branch `improvements-3-stale-city` (not merged; its reviewer called the repair sound). For the owner: one more brief (reset what `main.ts` keys to the confirmed tick when a guest starts afresh, with a test), or another way
  - [x] Tests that pass with the rule broken, and tests that fail with nothing wrong: with `visitCells` (`game/collision.ts`) always answering "scan the whole list" all 19 grid and collision tests pass, so the grid could stop being used unnoticed (a tick 1.4 → 7.7 µs, the server's replay 97 → 258 ms), and `buildGrid` has no cap on its cells; `simulationFingerprint` (`game/version.test.ts`) hashes results only, so `GATE_SPAN_MARGIN` 2 m narrower and `SEAM_GAP` at 2 cm pass every reference test and nothing asks for a version bump, where the lobby fingerprint pins its constants by name; `math/deterministic.ts`, which browser independence rests on, has no test of its own; `LobbyHost.fill` without `link.fillBytes = 0` (8 KB of fills for a link's life instead of per window) passes all of `lobbyNet.test.ts`; `screenOf` without the lobby's `' settings'` (`app/shownScreen.ts`: an Enter queued on the host's settings screen would start a race on a panel nobody has seen) passes every test, and so does `fallbackStorage.getItem` reading storage before memory. Four tests assert a wall-clock maximum from one sample (`carContact.test.ts`, `lobbyMember.test.ts`, `lobbySession.test.ts`, `presenceFrames.test.ts`) and ten set a timeout of 30 s under the global 60 (`cityRules`, `daily`, `driver`, `lobbyWorld`, `replay`, `route`). Done: each of the six mutations fails a test (a query's count of visited colliders, not a clock, for the grid; a test of pinned rule constants apart from the stored fingerprint, which stays as it is; accuracy against `Math` over the range the simulation uses and the `atan2` edges for the maths; a guest served past 8 KB over several windows; the settings screen and the panel as two screens; a storage that refuses a write but still answers reads), a grid past a cell cap falls back to the whole scan, no test judges one clock sample or sets a timeout under the global one, no hash, reference value or version changes, and the suite takes no longer than before.
  - [x] `npm run check` and CI miss part of the code: `check` runs neither the Edge Functions' unit tests (29 tests, 1.2 s, no Docker) nor any type check of `submit-run/index.ts`, `start-attempt/index.ts` and `_shared/store.ts` (a broken `bearerToken` and a type error pass it; only CI's `backend` job, or nothing, catches them), nothing type-checks `scripts/*.ts` (31 errors, all from the missing Node types), `ci.yml`'s `check` and `backend` and `deploy.yml`'s `build` and `deploy` have no `timeout-minutes` (GitHub's default is 6 hours), Vite 8.3.1 has high-severity advisories for its dev server (8.4.1 is in range), and nothing says which Node the scripts need (22.18 or later, for running `.ts` files). Done: `check` runs `deno check` on both functions and their unit tests with `supabase/functions/deno.json`, and `tsc` on the scripts through a `tsconfig.scripts.json` (`@types/node` as a dev dependency, no `DOM`), each job has a time limit, Vite is at a version `npm audit` passes, `package.json` has `engines` and there is an `.nvmrc`; `check` still passes without Docker and takes at most a few seconds longer, the notes (`CLAUDE.md`'s command list is the owner's: `docs/backend.md`, `README.md`) say what `check` covers, and the README's keys mention paste.
  - [x] The deploy updates the server before the site is checked: `deploy.yml` runs `backend`, then `build` with `npm run check`, then `deploy`, so a failed check or Pages step leaves the server newer than the site, and `docs/backend.md` has no word on a deploy that fails half way. Done: the site is checked, built and uploaded as an artifact first, then the backend deploys, then Pages publishes the artifact, so a failing check deploys nothing and the site is still never newer than its server (the site's build still gets the project's address and key; without the secrets the backend steps still skip and the site deploys); the workflow's own tests (`scripts/deploy-backend.test.mjs`) pass, the note says what ran when a deploy stops at each step and how to run it again, and the step's own merge is the proof.
  - [x] Nothing enforces the rules for `src/game/` and `src/math/`: `game/input.ts` (window, document), `game/chaseCamera.ts` and `game/flyCamera.ts` (`Math.sin` and friends, frame time, `render/camera.ts`) and `math/mat4.ts` live there, `carInput.ts` imports `input.ts`, so the Edge Functions load DOM code and `supabase/functions/deno.json` type-checks them with the `dom` lib. Done: the browser-only files are out of `game/` (moved, not rewritten: every shot byte-identical), `dom` is out of `deno.json` and the functions still type-check and pass `npm run backend:test`, and a test scans both folders for `Math.` trig and its like, `Date`, `performance`, `window`, `document` and imports from `app/`, `hud/`, `audio/`, `dev/`, `gl/`, with a short named allow list (`world.ts` → `render/models` is by design); no hash, reference value or version changes.
  - [x] One identity can make the server replay without end: a run that doesn't finish stores nothing and may be sent again, so an 11-character log (`AZ-ZAuWXmQI`, throttle held) costs the function a full 35 999-tick replay (0.4 to 0.8 s) as often as it is sent. Done: refused replays are counted per identity and day in the database (a migration; only the service role writes it, no browser role reads it) and after a few (a named constant) `submit-run` refuses before replaying, with a reason the page shows as it shows a final refusal; an honest player's retries of a real run are never refused (a stored run answers `alreadyStored` before the count is looked at); tests in the functions' suite and the database's, the decision in `SPEC.md`, `npm run backend:test` green.
