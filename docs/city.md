# City generation (`game/city.ts`)

The city is plain data (rectangles and zones) with no WebGL in it. The renderer, collisions and a future server all read the same data. Units are metres.

Moved out of `CLAUDE.md` on 2026-11-29, word for word. Where a note says "above", "below" or "see X" it may point at a note in another file: the table under "How it works" in `CLAUDE.md` says which file a topic is in. One sentence per line inside a note, so edits show as small diffs.

- **Grid**: 8×8 blocks of 60 m, 12 m roads, a road around the outside too. Centred on the origin; the middle junction is only exactly on it when the avenues are spread evenly. The 60 m block size is fixed: low and mid density lots are shares of the block, so a different size would stretch every building and break models designed for the lots.
- **Avenues**: some road lines are 20 m, 4-lane avenues: one through downtown each way, plus extra avenues with `avenueDensity`, less likely by `AVENUE_FALLOFF` per road line further out. Never the outer ring. Streets get a dashed centre line; avenues a solid centre line and a dashed divider in each half.
- **Junctions** (`city.junctions`, row by row): each has a `control`, and per leg (the road leading in) whether its traffic `stops` and whether it has a crosswalk.
  Lights where an avenue crosses; nothing at the ring's corners; two-way stops where streets meet the ring (the ring drives through); all-way stops where 2+ corner blocks are busy (mid density, high-rise, plaza, supermarket); other street crossings are two-way stops where the road nearer a downtown avenue drives through.
  Crosswalks only on legs that stop, and only at lights or with a busy corner.
- **Ground**: roads are dark grey, so they show as dim glyphs and the white dashed centre lines stand out. Lines are 0.4 m wide (real paint is ~0.12 m) so they cover a cell at a distance, and dashes stop short of junctions. Pavements are raised 0.15 m so curbs give each block an outline.
- **Zoning**, in this order:
  1. Downtown gradient: a seeded centre near the middle (`DOWNTOWN_OFFSET`); each block's mid density chance slides from 0.9 at the centre to 0.1 at `DOWNTOWN_RADIUS`. Distances are in blocks, not metres.
  2. Neighbour rules (N/E/S/W only, edge blocks have fewer): mid density with 3+ mid density neighbours becomes high-rise; then low density with 3+ low density neighbours becomes houses, unless it shares a side with a high-rise (diagonals across a crossing are fine); those stay shops as a buffer. These read a copy of the original zones so the order blocks are checked in doesn't matter.
  3. Plaza: at most one, a random high-rise whose 4 neighbours are all high-rises. Breaks up walls of towers.
  4. Specials: 1 park and the supermarket replace random low density blocks, the parking lot a random mid density block. Skipped if no candidate exists.
- **What zones mean**: low density = shops and low-rise, mid density = mid-rise, high-rise = towers, houses = 4 per block, set in towards the block centre with their yards facing the street, separated by fences (`game/fences.ts`, darkest area at night). Park, plaza and parking lot are open ground.
- **Outer wall**: a continuous ring of buildings one block deep around the outer road, so every street dead-ends at a building and the city seems to carry on. It is the boundary; `bounds` is the drivable area inside it.
  - Set back 3 m (`WALL_SETBACK`) behind a pavement ring (`wallPavement`), like the blocks. Corners are the remaining squares (57×57 m).
  - Each side (594 m by default) is made of fixed-width pieces so prefab designs fit: 21, 28 and 35 m (3, 4 and 5 units of `WALL_UNIT` = 7 m), plus one flex piece that takes the remainder.
  - Counts: units = floor(side / 7), minus one if the remainder is under `FLEX_MIN_WIDTH` (7 m), so the flex piece is always 7–13 m. Equal sets of the three widths (12 units each), then `WALL_EXTRAS` fills the leftover units (1 and 2 borrow a set). Works for any side of at least 84 m. Default: 7×21, 8×28, 6×35 and a 13 m flex.
  - Every side uses the same pieces in its own shuffled order (`shuffle`, Fisher-Yates, seeded with `blockSeed(seed, blocks + side)`), so the wall doesn't mirror the street grid. The flex piece is shuffled in like the others.
  - The flex piece stays open as an alley, gated at its mouth (see Flex alleys).
- **Buildings** (`game/buildings.ts`, roadmap steps 7 and 11): `generateBuildings(city, settings)` turns each block into a list of `Building`s (footprint `rect`, `base`, `floors`, `floorHeight`, `height`), using a per-block generator (`blockSeed`).
  A `Record<Zone, BlockBuilder>` table picks the builder, so a new zone won't compile without one.
  Blocks are inset 3 m from the curb (`inset`), and `split` cuts them into lots, touching or with 4 m alleys (`ALLEY_WIDTH`) between columns and rows.
  Probabilities live in `CitySettings` so the dev menu can change them.
  Heights come from a `FloorPlan` per kind of building: `height = base + floors × floorHeight`, the floor height picked from a short list, whole floors from a range, `base` a raised ground floor (houses only).
  `storeys(plan, random)` rolls one.
  The dev menu's per-zone sliders scale the floor count (rounded, at least 1) and one ceiling slider scales every floor height, both after generation so the random calls don't change.
  Every roll happens whatever the outcome, so one result never shifts the next.
  - Low density: up to 8 touching shops (3×3 lots, centre lot empty as a back yard), floor heights 6/7/8 m, 1–2 floors (`SHOP`).
    Each lot is left empty with `lowDensityEmptyChance` (1 in 16), for a small car park later.
    Then a side's middle shop can merge with each of its corners (`lowDensityMergeChance`, 0.4) into one building, if both lots have a shop; each corner joins at most one side (sides checked in a fixed order), so merged shops stay rectangles.
    Merged shops are 1–3 floors (`MERGED_SHOP`).
    A block is a strip mall with `lowDensityStripMallChance` (0.1): a random corner and its two neighbouring lots (0-1-3, 1-2-5, 5-7-8 or 3-6-7) become its car park, the other shops are never left empty, and every shop is 1 floor (`STRIP_MALL_SHOP`).
  - Fillers: `Filler`s fill one lot and return a layout (`mall`, `midRise`, `lowRises`, `seating`, `towerIn`), so zones can mix them.
  - Mid density: 2×2 mid-rises, floor heights 3/3.5 m, 5–10 floors. Alleys north-south and east-west are rolled separately (`midDensityAlleyChance`, 0.5), so a block gets none, one direction or both. Touching neighbours merge with `midDensityMergeChance` (0.35) into one building of 8–14 floors (`MERGED_MID_RISE`); each lot joins at most one.
  - High-rise: floor heights 3.5/4 m, 15–40 floors. Weighted layouts (`HIGH_RISE_LAYOUTS`): one tower at 50–70% of the block; one big building with 5 m sidewalks; a tower on one quarter with fillers on the rest (`TOWER_NEIGHBOURS`); two towers on opposite corners with alleys between, seating on the other quarters.
  - Houses: 4, one per quarter (index 0 north-west, 1 north-east, 2 south-west, 3 south-east), each grown from the corner nearest the block centre with a 2 m gap to the centre lines (`HOUSE_FENCE_GAP`) for the fence.
    Floor heights 3.4/3.7/4 m on a 0.5–1.2 m base, 1 floor, 2 with `HOUSE_TWO_STOREY_CHANCE` (0.15).
    Houses have `kind: 'house'`, garages `kind: 'garage'` (only houses get pitched roofs), and both carry `entrance`: the street side (`Side`) the lot opens to and the garage door faces, for driveways.
    - Shape: the core is a 10–13 m square (`HOUSE_SIZE`); with `WIDE_HOUSE_CHANCE` (0.5) it is a wide house instead, 16–20 × 9–11 m along either street. A square house's entrance is either street, a wide house's the street along its long wall.
    - Garage: with `housesGarageChance` (0.5), a square box 6–7 m (`GARAGE_WIDTH`), 3.7 m tall, against the entrance wall (`attached()`) at one end or the middle (`GARAGE_SPOTS`).
    - Big house: two neighbours across a centre line (`HOUSE_PAIRS`, each with the street the pair shares) join with `housesBigHouseChance` (0.15) into one big house, the box around their two cores, always 2 floors, entrance on the shared street. Each house joins at most one. Garage with `BIG_HOUSE_GARAGE_CHANCE` (0.8), 8–9 m square, in one of 4 equal spots: on either end wall flush with the front, or on the front wall at either end.
  - Supermarket: one box (floor height 6/7/8 m, 1 floor) on the half of the block away from a random street; the other half is its car park.
  - Park, plaza, parking lot: none.
  - Wall pieces: one building filling the whole piece, so neighbours touch, floor heights 3/3.5 m, 3–10 floors (`WALL`, narrow pieces `NARROW_WALL` 5–9). Own plans, separate from the zones, so game modes can change them. Flex pieces get none.
- **Fences** (`game/fences.ts`): `houseFences(city, buildings)` runs after the buildings, so it knows about big houses and entrances.
  Per houses block: a post at the centre and four arms out to the sidewalk between neighbouring lots; an arm that runs into a building (a big house) is left out.
  Each lot (its quarter, or half for a big house) is also fenced where grass meets sidewalk, except on its entrance side; edges stop at the arms so nothing overlaps. 0.3 m thick, 1.8 m tall (`FENCE_THICKNESS`, `FENCE_HEIGHT`), solid (`cityColliders`), one mesh.
- Batching: everything on the lots is one mesh built once with corners already in world position, drawn in a single call. Pavements and wall slabs are one mesh each too.
- Models (`render/models/`): a `BuildingModel` is a function of (building, random) giving a `Model`: vertices plus its own colliders, so a stepped tower is only solid where it stands.
  Models are plain numbers with no WebGL.
  `model.ts` has `faceOf`, one wall in its own coordinates (u along, y up, w out).
  `spawn.ts` holds the rules: `RULES` gives each `BuildingKind` weighted styles, where a weight is a function of the building (avenue frontage, neighbourhood, size; 0 = never), and `cityModels` builds everything.
  Each building, open lot, yard and flex alley has its own generator (seeds from `MODEL_SEED` etc.), so what is drawn never changes the layout.
  Styles: shops (`neonShop`, `sleepyShop`), mid-rises (`brickWalkup`, `concreteFlats`, `steppedFlats`, `hotel`, `wallBlock`), towers (`glassSlab`, `steppedDeco`, `podiumTower`, `twinSlab`), `mall`, `superstore`, `house`, `garage`.
- Colours (`render/models/palettes.ts`): a hand-picked palette per style; keep brightness similar within a palette so the glyphs stay the same. `neonFamily` gives a neighbourhood three neon colours in a row.
- Neighbourhoods: `Building.neighbourhood` (0–1) is shared by blocks in the same `NEIGHBOURHOOD_BLOCKS` square, so styles and neon cluster. `Building.avenues` lists the street sides that face an avenue.
- Neon (`render/models/neon.ts`): a 5×7 font drawn with `pixelArt` in the animated `neon` set; `neonText`, `neonStack` (blade signs) and `neonTube`. A sign's board glows faintly in its colour (`SIGN_GLOW`), so it still reads as a patch of colour where the letters are smaller than a cell. All sign words (`buildings/signs.ts`) are made up and use only letters the font has.
- Open lots: `generateBuildings` returns a `Layout`: `buildings` and `open` (`OpenLot`: use `yard`, `parking`, `seating`, `plaza`, `park` or `alley`).
  `props/openLots.ts` furnishes each use with the prefabs in `props/props.ts` (tree, bench, planter, bollard, dumpster, parked car, fountain, kiosk).
  Car parks: aisles run in from `entrance`, the middle one on the sidewalk's gap.
  Lots with an entrance are at road level, the others on the pavement.
  Yard trees keep clear of house and garage colliders (porches too), driveways and fences; park trees of paths, pond, kiosk and each other; an alley's dumpster stays out of the middle fifth, where a crossing alley may run.
- Flex alleys: a barred gate across the mouth and a blank wall behind it, both solid, with a dumpster between.
- Glowing things still light nothing around them; only headlights do.
- Street sides: every block building carries `streets`, the sides that lie on the edge of the block's lot area (the block inset by `SETBACK`), found by geometry after the builder runs: 1 for a middle lot, 2 for a corner, 0 for set-in buildings (houses, towers). Wall side pieces face the city (`wallStreet`), corner pieces nothing (they only touch the pavement at a point). Models will pick their design from it.
- **Street lights** (`game/streetLights.ts`): placed per road segment (between two intersections), on the pavement 1 m from the curb, if the block beside it is low density, mid density or high-rise.
  Spaced by `streetLightSpacing` (25 m) between `CORNER_CLEARANCE` (8 m) at each end, kept free for traffic lights and stop signs; when both sides are lit they alternate sides.
  Each light is a position plus the direction its arm faces.
  The model (pole, slanted arm, head, glowing bulb) is in `render/models/street/streetLight.ts`, all lights in one mesh.
- **Intersections** (`game/intersections.ts`): traffic lights and stop signs from the junction data, as plain data.
  Corners are written as signs (±1 in x, ±1 in z); poles stand 1 m in from both curbs.
  Traffic lights stand on the far right corner of the leg they control (US style), so each corner serves one leg, with the arm reaching back over that traffic's lanes: 2 heads over the lane centres on an avenue, 1 over the centre line on a street.
  Crosswalk lights (Vancouver style: walking person and hand in one spot) go on the poles at both ends of each crosswalk, on a short pole where a corner has no traffic light.
  Stop signs stand on the near right corner, just before the crosswalk (`CROSSWALK_LENGTH` is shared with `city.ts`).
  A stop sign's position is its pole; the plate hangs in front.
  The model (`render/models/street/stopSign.ts`): a grey metal plate in the pole's material (`stopSignPole`), so seen from behind it is the pole's glyphs, and in front of it a white border, the red face and the white pixel letters in the `stopSign` set.
  Red is dim by brightness (the face's `[0.8, 0.08, 0.08]` is 0.295, a red signal lamp at full glow 0.36), so lit only by the ambient light and moonlight the face drew as a few dim dashes that vanished against a wall.
  Now the face glows a little (`FACE_GLOW` 0.5, retroreflective: 0.22–0.3 whichever way it faces, a red signal lamp's colour stays brighter) and the `stopSign` ramp is `#` from level 2 up, so the face draws as a solid red octagon of `#`: about 9 × 5 cells at 15 m, 4 × 2 at 30 m, two or three cells at 60 m.
  Tried and dropped: the face in its own material, which split the cell votes of border, letters and face at 60 m, so the wall behind won cells the sign had held.
- **Signals** (`game/signals.ts`): `signalPhase(tick, offset)` is a pure integer function: a 48 s cycle per junction (column road green with walking person then flashing hand, yellow, all red, then the same for the row road; the hand flashes 0.5 s on, 0.5 s off).
  `signalOffsets` gives each junction an offset: green waves along avenues at `WAVE_SPEED` (50 km/h) in a seeded direction with a seeded start (the column avenue wins where two cross), seeded random offsets elsewhere.
  Its generator is `blockSeed(seed, SIGNAL_SEED_INDEX)`, separate from the rest of the city.
- **Road graph** (`game/roadGraph.ts`, `world.roadGraph`): `roadGraph(city)` gives plain data for routes, built without randomness.
  Nodes are the junctions (index into `city.junctions`, row, column, x, z).
  Segments are the stretches between neighbouring junctions, ring included, numbered row by row (at each node the east one, then the south one); `a` is the west or north end, `b` the east or south end, with axis, length between centres, width and avenue flag (read from the blocks' gaps and the bounds, so it needs no settings), the centre line's ends and `clearStart`/`clearEnd`/`clearLength`, the stretch between the two junction squares.
  `links[node]` lists each node's segments with the node at the far end, always in north, east, south, west order (`LEG_ORDER`).
  Helpers: `otherEnd`, `directionFrom`, `pointAlong`, `turnBetween` (straight, left, right, uTurn through a shared node; Z grows south, so left from north is west).
  It is not part of `cityDigest`.
- **Routes** (`game/route.ts`): `generateRoute(graph, seed, { length })` gives plain data: `legs` (segment, from, to, direction, turn into it, ring and avenue flags), `junctions` passed, the `start` line, the car's `pose` (`START_POSE_BEHIND` behind the line, heading a whole number of quarter turns so `sin`/`cos` are exact), `gates` (checkpoints in order, the finish last: leg, segment, centre-line point, travel direction, road width, distance along the route), `length` and a `polyline` (start, every junction, finish).
  Its generator is `blockSeed(seed, ROUTE_SEED_INDEX + attempt)`, separate from the city's.
  The path is a depth-first walk from a random segment off the ring in a random direction: each junction's ways out are ordered by weighted draws (`STRAIGHT_WEIGHT` 8, `TURN_WEIGHT` 1 each side, times `RING_WEIGHT` on the ring, at most `MAX_RING_RUN` ring segments in a row; times `REPEAT_TURN_WEIGHT` 0.02 for a way that turns the same way as the junction before, now or unavoidably within `FORCED_DEPTH` junctions, as at a ring corner or the end of a ring run, so loops round a single block are occasional), a segment is never used twice (so no U-turns), junctions may repeat (the route may cross itself), and it backtracks when stuck or overshooting.
  It stops at the first leg on which start and finish fit strictly inside their ranges for the target length (start line with `START_GRID_LENGTH` of clear stretch behind it and `START_LINE_MARGIN` 20 m ahead, finish `FINISH_MARGIN` 20 m from the junction squares, so it isn't crossed still cornering; a segment too short for the finish range is only driven through); the start position is rolled within what hits the target exactly.
  A search runs out after `SEARCH_STEPS`, then a new attempt; only if no attempt hits the target strictly is the first attempt's best effort used (start and finish at the ends of their ranges, or the nearest length within `ROUTE_LENGTH_TOLERANCE` above); a city whose roads are too short or that never fits throws `RouteError`.
  Gates stand mid clear stretch on every leg turned into and on straights where the next gate spot would be more than `GATE_SPACING` away.
  Lengths: `ROUTE_LENGTHS` short 1250, medium 1800 (`ROUTE_LENGTH`), long 2500 m, tuned with the test driver (`npm run drive`): it takes medium routes in 70–94 s, a drifting player should be 10–20% faster.
  `route.test.ts` checks 1000 routes (250 cities × 4 seeds) plus 6×6 and 10×10 cities at every length, and stores digests of three routes (`REFERENCE_ROUTES`).
- **Signal rendering**: lamp and walk symbol vertices are built lit and tagged with `id = junction * 10 + road * 5 + lamp` (road 0 column, 1 row; lamps red, yellow, green, walking person, hand).
  Every frame `render/signalTexture.ts` uploads one RGBA8UI texel per junction (road lights and walk lights) and the scene vertex shader dims lamps that are off and clips the walk symbol that is off, so the mesh is never rebuilt.
  The tick itself never goes to the GPU (floats lose whole numbers past ~77 hours of ticks).
- Ground surfaces (`ZONE_SURFACES` in `main.ts`): each zone's material and colour.
  Concrete for shops, mid-rise, towers and plaza, grass for houses (inside a concrete sidewalk `SETBACK` wide) and park.
  Curb sides are concrete grey (`withSideColor`).
  Supermarket and parking lot are lots (`game/lots.ts`): only a sidewalk ring with an 11 m entrance gap is raised, plus the supermarket's store half; inside, the road slab shows at road level.
  Parking lot entrances face the city centre, supermarket entrances the car park side.
- A pond (`flatDisc` of `POND_SIDES` sides, animated `water` set) sits in the middle of the park; `POND_RADIUS` and `POND_SIDES` are in `game/park.ts`, so the trees keep clear of it.
  Four paths (`parkPaths` in `props/openLots.ts`, `PARK_PATH_WIDTH` wide, no colliders) run from the middle of each side and stop at the pond's shore (`PARK_PATH_END`: they overlap it slightly, 3 cm at their corners and about 23 cm in the middle of each end, since the pond has a corner on each axis, so no grass shows between path and pond); trees and lamps read their own clearances, not the paths' rectangles.
