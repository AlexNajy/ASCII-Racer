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
| Mouse | point at an entry to choose it, click to pick it; the `<` `>` arrows and the volume bar can be clicked |

In the daily's pre-race screen `Enter` starts the countdown and `Esc` goes back without using the try. On its results screen `Up` `Down` choose between `share` and `menu`. In the lobby's host: `Enter` starts or ends a race, `L` opens the lobby settings. On the join screen every key types the code and `Backspace` deletes.

## For developers

driftle is written in TypeScript with WebGL2 and GLSL, built with Vite. There are no 3D libraries: the renderer is from scratch. Each frame has three GPU passes: the scene is drawn small, a resolve pass turns each cell's samples into one pixel, and a full-screen shader picks a glyph per cell from a font atlas. The simulation is deterministic and runs at a fixed 60 ticks a second, so the server can replay a run and check its time. A Supabase backend (`supabase/`) holds the daily board and signals lobbies; the game itself is a static site and the only runtime dependency is `@supabase/supabase-js`.

`CLAUDE.md` has the conventions and how the project is built, `SPEC.md` describes the finished game and the decisions made on the way, and `docs/` has notes on how each part works.

```
npm install
npm run dev            # dev server at http://localhost:5173
npm run build          # type check, then production build into dist/
npm run preview        # serve the production build locally
npm test               # run the tests once
npm run check          # type check, tests and build; what CI runs
npm run shots          # glyph mode pictures from fixed camera spots into shots/ (needs Google Chrome)
npm run preview-image  # remake the social preview image public/preview.png from the real menu (needs Chrome)
npm run perf           # measure frame times and first load in Chrome on this machine's GPU
npm run drive          # drive the test driver through many routes and print how it went
npm run backend:start  # local Supabase stack: database, auth, Edge Functions (needs Docker)
npm run backend:test   # everything backend: database and function tests, lobby presence, and a lobby race and the daily in real browsers
npm run backend:stop   # stop the local stack
```

Merges to `main` deploy the backend first and then the site to GitHub Pages. The details are in `docs/backend.md`.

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
