// One glyph set per material, each one atlas row: the brightness ramp (darkest to brightest), then the
// edge glyphs if it has any (dim edge, left edge, right edge).
// A material's number is its place in this list plus 1, because 0 in the scene alpha means empty.
export interface ScatterSettings {
  square: number; // m, size of one random square on a surface
  patch: number; // m, size of the patches the squares clump into
  patchiness: number; // 0 = every square on its own, 1 = patches only
  minCells: number; // further away squares double per axis until each covers at least this many cells
}

interface GlyphSet {
  ramp: string;
  edges?: string;
  animated?: boolean; // the glyph moves up and down the ramp over time and across cells
  scatter?: ScatterSettings; // the ramp is 10 variants picked at random by world position, not by brightness
  strokes?: boolean; // faces sloping on screen use the stroke set for their direction instead of this ramp
}

export const RAMP_LENGTH = 10;
const EDGE_GLYPHS = 3;

const SETS = {
  default: { ramp: ' .-:=+*%#@' },
  defaultBuilding: { ramp: ' .:!|I%&#H', edges: '|[]'},
  houseRoof: { ramp: ' .:!|I%&#H', edges: '|[]', strokes: true },
  defaultRoad: { ramp: ' ...,,,---' },
  defaultCurb: { ramp: ' :::--=*##' },
  defaultCurbSide: { ramp: ' :::==**##' },
  // Placeholders
  streetLightPole: { ramp: ' :|THH####' },
  streetLight: { ramp: ' .-:=+*%#@' },
  trafficLightPole: { ramp: ' .-:=+*%#@' },
  trafficLight: { ramp: ' .-:=+*%#@' },
  walkSign: { ramp: ' .-:o+*%#*' },
  stopSignPole: { ramp: ' .-:=+*%#@' },
  // Red is dim by brightness, so the plate is dense from level 2 up for the face to read as a solid octagon.
  stopSign: { ramp: ' .########' },
  roadMarkings: { ramp: ' .-:=+*%#@' },
  star: { ramp: ' ..\'\'+++**' },
  grass: { ramp: `.,.,''v"";`, scatter: { square: 0.3, patch: 4, patchiness: 0.5, minCells: 1.5 } },
  concrete: { ramp: `---==--===`, scatter: { square: 0.3, patch: 3, patchiness: 0.8, minCells: 2 } },
  water: { ramp: ' ~≈=oe*O6@', animated: true },
  brick: { ramp: `=-_=-=_-=~`, edges: '|[]', scatter: { square: 0.45, patch: 5, patchiness: 0.25, minCells: 4 } },
  stucco: { ramp: ` .:;:;:;:;`, edges: '|[]', scatter: { square: 0.3, patch: 6, patchiness: 0.6, minCells: 4 } },
  concreteWall: { ramp: ' .:!|I%&#H', edges: '|[]' },
  glassWall: { ramp: ' .:+=+=#=+', edges: '|[]' },
  metalWall: { ramp: ` -_=~-_=~=`, edges: '|[]', scatter: { square: 0.5, patch: 3, patchiness: 0.1, minCells: 4 } },
  windowLit: { ramp: ' .:-=+*#%@' },
  windowDark: { ramp: ' .,:;;;;;;' },
  neon: { ramp: ' .:-=+*#%@', animated: true },
  foliage: { ramp: `.,:;'"^*,.`, scatter: { square: 0.35, patch: 2, patchiness: 0.4, minCells: 1.5 } },
  awning: { ramp: ' .-~=~=~=~' },
  roofGravel: { ramp: ` .,.:.,.:.`, scatter: { square: 0.6, patch: 5, patchiness: 0.5, minCells: 1.5 } },
  carBody: { ramp: ' .:=+*%#&@', edges: '|[]' },
  debris: { ramp: ' .,:;+*%##' },
  driftSpark: { ramp: " .'`:+*#@@" },
  // Stroke sets, in the order the ASCII pass numbers the directions.
  strokeVertical: { ramp: ' .:!!|||||' },
  strokeBackslash: { ramp: ' .`\\\\\\\\\\\\\\' },
  strokeHorizontal: { ramp: ' .,=======' },
  strokeSlash: { ramp: ' .,///////' },
  // Race gates: steady, so they don't read as neon signs.
  gate: { ramp: ' .:-=#%@@@' },
  gateBeam: { ramp: ' .:!|H#@@@' },
  // The garage's lit spot: dots thickening to rings, so the car's own glyphs stand out on it.
  garageFloor: { ramp: ' .,:;oooOO' },
} satisfies Record<string, GlyphSet>;

export type Material = keyof typeof SETS;

const sets: GlyphSet[] = Object.values(SETS);
for (const { ramp, edges = ' '.repeat(EDGE_GLYPHS) } of sets) {
  if ([...ramp].length !== RAMP_LENGTH || [...edges].length !== EDGE_GLYPHS) {
    throw new Error(`Glyph set '${ramp}' needs ${RAMP_LENGTH} ramp and ${EDGE_GLYPHS} edge glyphs`);
  }
}

export const GLYPH_RAMPS: string[] = sets.map(({ ramp, edges = ' '.repeat(EDGE_GLYPHS) }) => ramp + edges);

export const MATERIAL = Object.fromEntries(Object.keys(SETS).map((name, i) => [name, i + 1])) as Record<Material, number>;

// Bit n is set when material n has edge glyphs. An int uniform has 32 bits, so only materials 1-31 can have edges.
export const EDGE_MATERIALS = sets.reduce((mask, { edges }, i) => (edges ? mask | (1 << (i + 1)) : mask), 0);

// Bit n is set when material n is animated. Same 1-31 limit as edges.
export const ANIMATED_MATERIALS = sets.reduce((mask, { animated }, i) => (animated ? mask | (1 << (i + 1)) : mask), 0);

// Bit n is set when material n is a scatter set. Same 1-31 limit as edges.
export const SCATTER_MATERIALS = sets.reduce((mask, { scatter }, i) => (scatter ? mask | (1 << (i + 1)) : mask), 0);

// Bit n is set when material n uses the stroke sets. Same 1-31 limit as edges.
export const STROKE_MATERIALS = sets.reduce((mask, { strokes }, i) => (strokes ? mask | (1 << (i + 1)) : mask), 0);

// Atlas row of the first stroke set; the other directions follow it.
export const STROKE_ROW = MATERIAL.strokeVertical - 1;
if (
  MATERIAL.strokeBackslash !== MATERIAL.strokeVertical + 1 ||
  MATERIAL.strokeHorizontal !== MATERIAL.strokeVertical + 2 ||
  MATERIAL.strokeSlash !== MATERIAL.strokeVertical + 3
) {
  throw new Error('Stroke sets must follow each other: vertical, backslash, horizontal, slash');
}

// Each scatter set's settings, by name. A copy of the defaults above, so the dev menu can change them.
export const SCATTER_SETTINGS = Object.fromEntries(
  Object.entries(SETS as Record<string, GlyphSet>).flatMap(([name, { scatter }]) => (scatter ? [[name, { ...scatter }]] : [])),
) as Partial<Record<Material, ScatterSettings>>;

// Square, patch, patchiness and smallest square in cells per material number, for the scene shader's u_scatterParams.
export function scatterParams(): Float32Array {
  const params = new Float32Array(32 * 4);
  for (const [name, scatter] of Object.entries(SCATTER_SETTINGS) as [Material, ScatterSettings][]) {
    params.set([scatter.square, scatter.patch, scatter.patchiness, scatter.minCells], MATERIAL[name] * 4);
  }
  return params;
}
