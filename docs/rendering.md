# Rendering

How the picture is made today: startup and the frame loop, the vertex format, lighting, fog, cells, windows, glyph sets, the car model, the camera, runtime settings, gates and particles.

Moved out of `CLAUDE.md` on 2026-11-29, word for word. Where a note says "above", "below" or "see X" it may point at a note in another file: the table under "How it works" in `CLAUDE.md` says which file a topic is in. One sentence per line inside a note, so edits show as small diffs.

- `main.ts` holds setup and the frame loop: pass 1 draws into the `scene` render target, the resolve pass into `cells`, the ASCII pass draws the full-screen triangle with `ascii.frag.glsl` (`asciiPasses`, the resolve and ASCII passes).
  Startup order: GL programs, glyph atlas, render targets and text grid, then one frame with the loading line on an empty scene (`drawLoadingFrame`, in a `requestAnimationFrame` callback), then a top-level `await` of a `setTimeout` so the browser presents that frame before the blocking `createWorld` and city meshes, then the state from the URL, the handlers and the frame loop.
  Measured with `npm run perf` (cold cache, M3 GPU, 2026-11-30): the loading line is drawn 0.07–0.18 s after navigation, the city build blocks the main thread 0.6 s (2.0 s at 4× CPU throttling), the compositor presents the loading line 7–18 ms into it and it stays on screen until the menu, which is usable at 0.63–0.72 s (2.2 s at 4×, 2.5 s on fast 3G); details in `docs/performance.md`.
  `index.html` has a black background, so nothing white shows before it.
- A page that can't draw says why in one plain HTML line (`app/deadPage.ts`, `showDeadPage`, centred, the menu's grey on black, Menlo; the second HTML exception beside the dev menu, for a dead page only), shown once, whatever fails after:
  no WebGL2 (`driftle needs WebGL2 and this browser has none. turn on graphics acceleration, or try another browser.`), any throw before the frame loop starts, caught by one `error` listener on window (`driftle couldn't start. try reloading, or another browser.`), and the context lost, `webglcontextlost` (`the graphics were lost. reload the page.`). A throw inside a frame is not one of them: it costs that frame and the loop carries on, as before.
  The listener only counts errors whose `filename` is on the page's origin (`isOwnScriptError`: the built chunks, the dev server's modules); a browser extension's script, another origin or the empty filename of a cross-origin `Script error.` does not end a healthy load. `deadReason` picks the line (a throw with the context lost counts as the loss). Dying also releases pointer lock, closes the audio context (`Audio.stop`) and leaves the lobby, each guarded.
  The page then stops for good: no more frames (so no simulation: a race's clock stops; the daily's try was used at the countdown and a reload reads as did not finish, as closing the tab does), a capture listener on window, registered first, swallows keys and the mouse so no screen acts unseen, the audio context is closed (`audio.stop()`, no gesture starts it again) and a lobby is left.
  A lost context is not restored (no `preventDefault`), see `docs/improvements.md`.
  The real error still reaches the console (the frame loop's is thrown again), so `npm run shots` and the other scripts still fail on it, and `data-ready` is never set.
  Shown in real Chrome with `--disable-3d-apis`, a stubbed shader compile, a throw after the loading frame, `WEBGL_lose_context` on the menu, in a race and with the tab hidden, and a throw in a frame.
- The scene shaders are still named `triangle.vert.glsl` / `triangle.frag.glsl`.
  Each vertex is `x, y, z, r, g, b, nx, ny, nz, emission, id, material, facade u, facade v, facade seed, facade style` (`render/shapes.ts`: `box()` for axis-aligned boxes, `beam()` for bars at any angle, `disc()` for upright regular polygons such as octagon signs and round lamps, `facingBox()` for boxes facing ±x or ±z, `pixelArt()` for flat pixel letters and symbols drawn as one quad per run).
  A shape writes each vertex with one `push` of plain numbers (`vertex()`, never spreading arrays into `push`: that was most of a city build), and `append()` adds a long array without spreading; `combine` (`render/models/model.ts`) merges models with `concat`, `COMBINE_CHUNK` models a call.
  The city's model vertices (`models.vertices`) are emptied once `buildCityMeshes` has uploaded them (nothing reads them later, and they were most of the page's heap); a city loaded again is generated again.
  `id` says which one a vertex belongs to, for things whose state changes: -1 for nothing special; `withId()` tags a shape, for now only traffic signal lamps.
  `material` (1–255) picks the glyph set; `withMaterial()` tags a shape.
  Materials are named in `render/materials.ts`, one glyph set (atlas row) each; a material's number is its place in the list plus 1.
  Matrices and fog are uniforms.
- Lighting is a dim ambient plus one directional "moonlight" on the per-vertex normals, so faces at different angles read as different brightnesses. Things that glow (bulbs, later windows and neon) use emission: at 1 the colour shows at full strength whatever the lighting. Glowing things don't light anything around them; per-light lighting for every lamp and window looked bad and doesn't scale. Only headlights (step 9) will be real lights.
- The ASCII pass draws each glyph in the cell's true colour, so dark surfaces get both sparser and darker glyphs.
- The scene pass clears with alpha 0 and objects write their material as alpha (`material / 255`, read back as `round(a * 255)`), so the ASCII pass can tell empty cells (drawn as solid background, no glyph) from objects and pick the material's atlas row.
- Fog uses the true distance to the camera (length of the view-space position, per pixel), so it is a circle around the camera. It is clear up to `fogStart`, then fades linearly to the background colour at the view distance, which is also the far plane (the fog circle always fits inside it). The background is black for now. The vertex shader takes `u_modelView` and `u_projection` separately so view space is available.
- Cells are `settings.cellWidth` CSS px wide and 1.75× as tall, times `devicePixelRatio`, rounded to whole device pixels; the canvas is its CSS size times the ratio, floored (`render/cellGrid.ts`, `cellGrid`).
  Only where no browser zoom reaches on common GPUs is the cell made smaller or larger than that, so the atlas fits the largest texture and the scene's samples the largest renderbuffer.
  The ratio is read again in `resize()`, on every window resize (a browser zoom is one) and when a `matchMedia('(resolution: Ndppx)')` list for the current ratio changes (a move between screens of the same CSS size fires no resize; one list at a time, made again after each change): the canvas, the atlas (rebuilt when the cell size changed), the render targets, the text grid and the mouse mapping follow, so a changed ratio draws exactly what a fresh load at it draws (checked byte for byte in real Chrome for 1 → 2, 2 → 1, 1 → 1.5, 2 → 0.5 and zooms, menu and held race, glyph sizes 6 and 16).
  Nothing is read per frame. The `cells` target has one pixel per cell (the `scene` target `supersample`² samples; `fwidth` in the scene shader is per sample, so it is scaled by `u_supersample` to get cells). Points (stars, particles) snap to cell centres and are `supersample` samples wide, so each is exactly one glyph, and the glyph atlas cells are exactly the cell size, so changing the cell size rebuilds the atlas.
- Windows (`render/models/facade.ts`, `facade()` in `triangle.frag.glsl`) aren't geometry.
  A wall is one quad whose corners count window bays and rows (`windowWall`, `glassStrip`), plus a seed and a `WindowStyle` (bay width, window size, lit share, `run` of bays lit together, sent as `u_windowStyles`), so a tower costs the same as a box.
  The scene shader picks wall, dark glass or lit window per cell and writes the `windowLit` / `windowDark` material over the wall's.
  Per axis, a window too small for wall around it fills its bay, and further away windows group into 2, 4, 8... so each group covers a cell (a street at a shallow angle keeps its rows).
  Dark glass turns back into wall once both axes are solid.
  Things that glow shine through part of the fog (`GLOW_THROUGH_FOG`), so the far skyline keeps its lights.
- Car model (`render/models/car.ts`): `carVertices(shape, color)` for the garage's `CAR_SHAPES` (`coupe`, `hatchback`, `pickup`, `van`, `wedge`; the ids are what is stored and later sent) and a `CarColor` (`render/models/palettes.ts`: `CAR_COLORS`, 12 named paints with an id, body and dark skirt, brightness 0.35–0.55; `carColor(id)` falls back to the first).
  Every shape is drawn from boxes, quads, `disc()` wheels and `prism()` (a convex side profile extruded across the car, a paint per rim face) inside the `CAR_WIDTH` × `CAR_LENGTH` collision box (light lenses stand `LIGHT_DEPTH` out of nose and tail), front towards -Z, at most `MAX_CAR_HEIGHT`, wheels at the same four spots (axles ±1.45 m) so `render/drift.ts`'s rear wheels fit every shape, the headlight origin (`render/headlights.ts`, middle of the nose) unchanged.
  The coupe with `ember` is the old car, vertex for vertex.
  Silhouettes, not details, tell them apart: coupe (hood, cabin, trunk), hatchback (short sloping hood, tall cabin to an upright hatch with a painted sill), pickup (tall cab, open bed with a dark floor between paint rails lower than the cab, bigger wheels), van (one tall box with a sloping windshield, cab and back-door windows), wedge (one slope from a thin nose to a high tail, small cabin, wing).
  Their cabins (`glassCabin`) are paint with the windows set in (`WINDOW_FRAME`, `PILLAR`), not all glass: glass facing away from the moonlight is nearly black, so an all-glass cabin left the roof floating over the body.
  The paint glows a little (`BODY_GLOW`) so the car reads from behind.
  Tail lights carry `BRAKE_ID` (-3) and are dimmed by the vertex shader unless `u_braking` (brake pedal held).
  Drawing only: nothing in `game/` knows the shape.
  `main.ts` rebuilds the car mesh whenever the stored choice changes (`updateCarMesh`).
- Beacons: `BEACON_ID` (-2) dims with `u_beaconOn`, which `main.ts` sets from the tick, so all rooftop masts blink together.
- Glyph sets (`render/materials.ts`): each is a 10-glyph brightness `ramp` (darkest first) plus optional `edges` (dim, left, right). An atlas row is ramp + edges, blanks when a set has none. `EDGE_MATERIALS` is a bitmask uniform of materials with edges (only materials 1–31 can have them).
- Edge glyphs: a cell whose left or right neighbour is empty or faces another way (normals more than ~25° apart) is the left or right edge of its face and gets `[` / `]` (dim cells `|`).
  Only from `EDGE_MIN_LEVEL` up, so fogged far buildings don't turn into rows of edges.
  The normals target's alpha holds `sqrt(distance / view distance)` (8 bits, finer up close); a neighbour more than `EDGE_DEPTH_STEPS` closer is in front (a pole before a wall) and doesn't make an edge.
  Top and bottom edges (`‾` / `_`) were tried and dropped: far buildings are only a few rows tall and turned into thin lines.
- Animated sets (`animated: true`, bitmask `ANIMATED_MATERIALS`): the ASCII pass moves the level up and down by two crossing sine waves of time and screen cell (`u_animationPhase` = tick within the loop, 0–1).
  Waves in world space were tried and dropped: too uniform.
  Shore cells (a neighbour is another material and not in front) splash to the top of the ramp, picked by a hash of cell and time slot.
  `u_tick` is sent as an int, which stays exact (the no-tick-on-the-GPU rule is about floats).
  Settings on the dev menu's Animation page.
- Scatter sets (`scatter: { square, patch, patchiness }`, bitmask `SCATTER_MATERIALS`): the glyph is picked by a random value instead of brightness; level 0 still stays empty and the glyph still takes the cell's colour.
  The scene pass computes it from the world position on the surface's own axes: a hash per grid square (squares double per axis further away until each covers a cell, so far ground doesn't reshuffle every frame) mixed with value noise patches, the material number in the hash so each set has its own pattern, settings per material in the `u_scatterParams` array.
  It goes to the ASCII pass in the third render target (R8).
  Defaults in `materials.ts`, edited on the dev menu's Scatter page.
  Tried and dropped: brightness picking a window of the scatter string.
- Stroke sets (`strokes: true`, bitmask `STROKE_MATERIALS`): on faces that slope on screen, the glyph comes from one of four stroke sets (`strokeVertical`, `strokeBackslash`, `strokeHorizontal`, `strokeSlash`, plain ramps that must stay in that order from `STROKE_ROW`) instead of the material's ramp.
  The ASCII pass rotates the face's fall line (straight downhill on the face, from the world normal) into view space with `u_viewRotation` and bins its on-screen angle (`STROKE_VERTICAL_RANGE`, `STROKE_HORIZONTAL_RANGE`).
  Flat faces (`FLAT_NORMAL_Y`) and fall lines pointing at the camera (`STROKE_MIN_LEAN`) keep the ramp; edge glyphs win.
  House roofs and the pointed tower tops (`houseRoof`) use it; tried on all building walls and dropped.
  The ScreenNormals render mode shows the view-space normal.
- Weather (rain and snow as a screen-space overlay in the ASCII pass, wet roads as an animated set) was tried and dropped: an overlay doesn't move with the camera and has no depth, so it never looked like it was in the world. A second try (drops on rings around the camera, hidden by nearer scene, leaning in a wind) was dropped too: rain looked like hyperspace and snow drew curved bands.
- The camera is a position plus yaw and pitch (`render/camera.ts`). `game/input.ts` tracks held keys (by `event.code`) and pointer-locked mouse movement; `game/flyCamera.ts` moves the camera each frame using the frame time `dt`. The fly camera is a dev tool, not simulation, so it does not use the fixed timestep.
- Runtime settings (FOV, cell width, view distance, fog start, render mode, ambient and directional light) live in a `DevSettings` object edited by the dev menu (`dev/menu.ts`, backtick key). The dev menu is plain HTML on top of the canvas; that is fine because it is developer UI, not the game picture.
- **Gates** (`render/models/gate.ts`): an arch per gate of the race's route: two glowing posts at the kerb side of the pavement (`POST_FROM_CURB` 0.8 m, about the street-light pole line, clear of awnings and canopies; a crossing still counts out to the building line) and a header 8.5–13.5 m up, above the street lights.
  Only the header's side facing the approaching car has a lit panel, so the gate shows the way; checkpoints are lime (`CHECKPOINT_COLOR`), the finish a white chequer (`FINISH_COLOR`).
  Lit parts use the steady `gate` set, not the animated `neon` one, so a gate doesn't read as a sign.
  Above the header a 6 m wide beam rises to `BEAM_TOP` (50 m) in the `gateBeam` set (the finish's pink-white, `FINISH_BEAM_COLOR`): the marker that finds the next gate down the road, about 4 columns × 9 rows at 250 m.
  The vertex shader fades it from `BEAM_NEAR_GLOW` inside `BEAM_FADE_NEAR` (60 m) to full beyond `BEAM_FADE_FAR` (150 m), so close up it is a faint column.
  The next gate's glow breathes between `GATE_PULSE_MIN` (0.7) and full over `GATE_PULSE_TICKS` (2 s), brightest on whole cycles, from `u_gatePulse` that `main.ts` derives from the tick (shots use tick 120).
  Not solid: no colliders, nothing in the simulation changes.
  All gates of a route are one mesh, rebuilt in `main.ts` whenever `world.race.route` changes (none in free driving); each gate's vertices carry `gateId(index)` = `GATE_ID_BASE` (-10) minus the index, its beam `beamId(index)`, `BEAM_ID_OFFSET` (1000) further down, and the vertex shader compares the index with `u_nextGate` (`race.nextGate`): passed gates are clipped away, the next glows with its beam, later ones are unlit (`UPCOMING_GATE_DIM`, no emission) and their beams clipped.
  After the finish `nextGate` is past the last gate, so all are gone.
  The URL parameter `gate=N` sets the race's next gate at startup, for screenshots.
  A street light can stand inside a finish gate's post (the finish is anywhere on its leg); its pole hides in the post and its arm comes out of it.
- Particles (`render/particles.ts`, `particle.*.glsl`): visual only, stepped with frame time and drawn as 1-pixel GL points after the car, so each is one glyph; they fade as they age, so the glyph walks down the `debris` ramp.
  One dynamic buffer sized for `MAX_PARTICLES`, overwritten with `bufferSubData` each frame.
  Each particle has a `ParticleKind` (colour, material, life, spread, gravity, drag); the material is in the vertex data.
  `collideCar` returns an `Impact` (speed into the wall, wall normal); hits above `DEBRIS_MIN_SPEED` throw debris off the wall (`crashDebris` in `main.ts`).
- Drift particles (`driftParticles` in `main.ts`, wheel positions and slide speed in `render/drift.ts`): while the car slides sideways faster than `DRIFT_SLIDE_SPEED`, each tick bursts `driftSpark` particles upwards from the bottom of each rear tyre, more and faster the harder the slide. Tire marks were tried and dropped: a persistent trail per car is too much to track for multiple players.
