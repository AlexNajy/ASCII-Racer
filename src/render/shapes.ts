import type { Vec3 } from '../math/mat4.ts';
import { MATERIAL } from './materials.ts';

// Vertex layout: x, y, z, r, g, b, nx, ny, nz, emission, id, material, facade u, facade v, facade seed, facade style.
// Emission 1 shows the colour at full strength whatever the lighting, for things that glow.
// Id says which one a vertex belongs to, for things whose state changes: for now only traffic signal lamps
// (0 and up) and race gates (GATE_ID_BASE and down, models/gate.ts). NO_ID for everything else.
// Material (1-255, see materials.ts) picks the glyph set; the scene pass writes it into the colour target's alpha, 0 = empty.
// Facade (see models/facade.ts): u and v count window bays and rows across a wall, style 0 = no windows.
export const FLOATS_PER_VERTEX = 16;
export const NO_ID = -1;
export const BEACON_ID = -2; // shown only while u_beaconOn is set
export const BRAKE_ID = -3; // dimmed unless u_braking is set
const UP: Vec3 = [0, 1, 0];
const COLOR_OFFSET = 3;
const NORMAL_Y_OFFSET = 7;
const ID_OFFSET = 10;
const MATERIAL_OFFSET = 11;

let skipVertices = false;

// One vertex onto `vertices`, without spreading arrays into push (most of a city build went into that).
function vertex(
  vertices: number[],
  point: readonly number[],
  color: readonly number[],
  normal: readonly number[],
  emission: number,
  facadeU = 0,
  facadeV = 0,
  facadeSeed = 0,
  facadeStyle = 0,
): void {
  vertices.push(
    point[0], point[1], point[2], color[0], color[1], color[2], normal[0], normal[1], normal[2],
    emission, NO_ID, MATERIAL.default, facadeU, facadeV, facadeSeed, facadeStyle,
  );
}

// Adds `source` to the end of `target`, number by number: spreading a long array into push runs out of stack.
export function append(target: number[], source: readonly number[]): number[] {
  for (let i = 0; i < source.length; i++) target.push(source[i]);
  return target;
}

// Runs `build` with every shape giving no vertices. Models still make the same random calls and colliders,
// so code that only needs what is solid (the city tests) skips the slow part.
export function withoutVertices<T>(build: () => T): T {
  skipVertices = true;
  try {
    return build();
  } finally {
    skipVertices = false;
  }
}

// Marks every vertex with the given id.
export function withId(vertices: number[], id: number): number[] {
  for (let i = ID_OFFSET; i < vertices.length; i += FLOATS_PER_VERTEX) vertices[i] = id;
  return vertices;
}

// Marks every vertex with the given material.
export function withMaterial(vertices: number[], material: number): number[] {
  for (let i = MATERIAL_OFFSET; i < vertices.length; i += FLOATS_PER_VERTEX) vertices[i] = material;
  return vertices;
}

// Marks the vertices of vertical faces (normal with no y) with the given material, e.g. the sides of a curb.
export function withSideMaterial(vertices: number[], material: number): number[] {
  for (let i = 0; i < vertices.length; i += FLOATS_PER_VERTEX) {
    if (vertices[i + NORMAL_Y_OFFSET] === 0) vertices[i + MATERIAL_OFFSET] = material;
  }
  return vertices;
}

// Gives the vertices of vertical faces (normal with no y) the given colour, e.g. the sides of a curb.
export function withSideColor(vertices: number[], color: Vec3): number[] {
  for (let i = 0; i < vertices.length; i += FLOATS_PER_VERTEX) {
    if (vertices[i + NORMAL_Y_OFFSET] !== 0) continue;
    for (let c = 0; c < 3; c++) vertices[i + COLOR_OFFSET + c] = color[c];
  }
  return vertices;
}

export function box(min: Vec3, max: Vec3, color: Vec3, emission = 0): number[] {
  if (skipVertices) return [];
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const faces: [Vec3, Vec3, Vec3, Vec3, Vec3][] = [
    [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], [0, 1, 0]], // top
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]], // front
    [[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], [1, 0, 0]], // right
    [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0]], // left
    [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [0, 0, -1]], // back
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]], // bottom
  ];
  const vertices: number[] = [];
  for (const [a, b, c, d, normal] of faces) {
    for (const corner of [a, b, c, a, c, d]) vertex(vertices, corner, color, normal, emission);
  }
  return vertices;
}

// Four corners counter-clockwise or clockwise, one normal. `uvs` (with seed and style) are for facades.
export function quad(
  corners: readonly [Vec3, Vec3, Vec3, Vec3],
  normal: Vec3,
  color: Vec3,
  emission = 0,
  uvs?: readonly [[number, number], [number, number], [number, number], [number, number]],
  seed = 0,
  style = 0,
): number[] {
  if (skipVertices) return [];
  const vertices: number[] = [];
  for (const i of [0, 1, 2, 0, 2, 3]) {
    vertex(vertices, corners[i], color, normal, emission, uvs?.[i][0] ?? 0, uvs?.[i][1] ?? 0, seed, style);
  }
  return vertices;
}

function triangle(a: Vec3, b: Vec3, c: Vec3, outside: Vec3, color: Vec3, emission: number): number[] {
  const u: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n = cross(u, v);
  const length = Math.hypot(...n);
  // A hip roof over a square has no ridge, so two of its triangles have no area.
  if (length === 0) return [];
  const flip = n[0] * outside[0] + n[1] * outside[1] + n[2] * outside[2] < 0 ? -1 : 1;
  const normal: Vec3 = [(flip * n[0]) / length, (flip * n[1]) / length, (flip * n[2]) / length];
  const vertices: number[] = [];
  for (const point of [a, b, c]) vertex(vertices, point, color, normal, emission);
  return vertices;
}

// A flat convex polygon, corners in order, as a fan of triangles from the first corner.
export function polygon(corners: readonly Vec3[], normal: Vec3, color: Vec3, emission = 0): number[] {
  if (skipVertices) return [];
  const vertices: number[] = [];
  for (let i = 1; i + 1 < corners.length; i++) {
    for (const point of [corners[0], corners[i], corners[i + 1]]) {
      vertex(vertices, point, color, normal, emission);
    }
  }
  return vertices;
}

// A roof over a rectangle rising to a ridge `inset` shorter than its long side at each end; half its short side makes
// a pyramid. Four sloped faces.
export function hipRoof(x0: number, z0: number, x1: number, z1: number, bottom: number, height: number, inset: number, color: Vec3, emission = 0): number[] {
  if (skipVertices) return [];
  const alongX = x1 - x0 >= z1 - z0;
  const [a0, a1, b0, b1] = alongX ? [x0, x1, z0, z1] : [z0, z1, x0, x1];
  const point = (a: number, y: number, b: number): Vec3 => (alongX ? [a, y, b] : [b, y, a]);
  const top = bottom + height;
  const mid = (b0 + b1) / 2;
  const middle = point((a0 + a1) / 2, bottom, mid);
  const corners = [point(a0, bottom, b0), point(a1, bottom, b0), point(a1, bottom, b1), point(a0, bottom, b1)];
  const ridgeA = point(a0 + inset, top, mid);
  const ridgeB = point(a1 - inset, top, mid);
  const outward = (p: Vec3): Vec3 => [p[0] - middle[0], 0, p[2] - middle[2]];
  return [
    ...triangle(corners[0], corners[1], ridgeB, outward(point((a0 + a1) / 2, 0, b0)), color, emission),
    ...triangle(corners[0], ridgeB, ridgeA, outward(point((a0 + a1) / 2, 0, b0)), color, emission),
    ...triangle(corners[3], corners[2], ridgeB, outward(point((a0 + a1) / 2, 0, b1)), color, emission),
    ...triangle(corners[3], ridgeB, ridgeA, outward(point((a0 + a1) / 2, 0, b1)), color, emission),
    ...triangle(corners[0], corners[3], ridgeA, outward(point(a0, 0, mid)), color, emission),
    ...triangle(corners[1], corners[2], ridgeB, outward(point(a1, 0, mid)), color, emission),
  ];
}

// A cone standing on the ground plane at `base`, faceted.
export function cone(base: Vec3, radius: number, height: number, sides: number, color: Vec3): number[] {
  if (skipVertices) return [];
  const rim = (corner: number): Vec3 => {
    const angle = (2 * Math.PI * corner) / sides;
    return [base[0] + Math.cos(angle) * radius, base[1], base[2] + Math.sin(angle) * radius];
  };
  const tip: Vec3 = [base[0], base[1] + height, base[2]];
  const vertices: number[] = [];
  for (let corner = 0; corner < sides; corner++) {
    const a = rim(corner);
    const b = rim(corner + 1);
    append(vertices, triangle(a, b, tip, [(a[0] + b[0]) / 2 - base[0], 0, (a[2] + b[2]) / 2 - base[2]], color, 0));
  }
  return vertices;
}

// An upright polygon column (water tanks), its side faces and a top.
export function column(base: Vec3, radius: number, height: number, sides: number, color: Vec3): number[] {
  if (skipVertices) return [];
  const at = (corner: number, y: number): Vec3 => {
    const angle = (2 * Math.PI * corner) / sides;
    return [base[0] + Math.cos(angle) * radius, y, base[2] + Math.sin(angle) * radius];
  };
  const top = base[1] + height;
  const vertices: number[] = [];
  for (let corner = 0; corner < sides; corner++) {
    const middle = (2 * Math.PI * (corner + 0.5)) / sides;
    const corners = [at(corner, base[1]), at(corner + 1, base[1]), at(corner + 1, top), at(corner, top)] as const;
    append(vertices, quad(corners, [Math.cos(middle), 0, Math.sin(middle)], color));
    append(vertices, triangle([base[0], top, base[2]], at(corner, top), at(corner + 1, top), [0, 1, 0], color, 0));
  }
  return vertices;
}

// A pitched roof over the rectangle from (x0, z0) to (x1, z1): two slopes meeting at a ridge along the longer side,
// closed by triangular gable ends.
export function gableRoof(x0: number, z0: number, x1: number, z1: number, bottom: number, height: number, color: Vec3): number[] {
  if (skipVertices) return [];
  const alongX = x1 - x0 >= z1 - z0;
  // Built with the ridge along x; for a ridge along z, x and z swap.
  const [a0, a1, b0, b1] = alongX ? [x0, x1, z0, z1] : [z0, z1, x0, x1];
  const point = (a: number, y: number, b: number): Vec3 => (alongX ? [a, y, b] : [b, y, a]);
  const top = bottom + height;
  const mid = (b0 + b1) / 2;
  const half = (b1 - b0) / 2;
  const slope = Math.hypot(half, height);
  const triangles: [Vec3, Vec3, Vec3, Vec3][] = [
    [point(a0, bottom, b0), point(a1, bottom, b0), point(a1, top, mid), point(0, half / slope, -height / slope)],
    [point(a0, bottom, b0), point(a1, top, mid), point(a0, top, mid), point(0, half / slope, -height / slope)],
    [point(a0, bottom, b1), point(a1, bottom, b1), point(a1, top, mid), point(0, half / slope, height / slope)],
    [point(a0, bottom, b1), point(a1, top, mid), point(a0, top, mid), point(0, half / slope, height / slope)],
    [point(a0, bottom, b0), point(a0, bottom, b1), point(a0, top, mid), point(-1, 0, 0)],
    [point(a1, bottom, b0), point(a1, bottom, b1), point(a1, top, mid), point(1, 0, 0)],
  ];
  const vertices: number[] = [];
  for (const [a, b, c, normal] of triangles) {
    for (const corner of [a, b, c]) vertex(vertices, corner, color, normal, 0);
  }
  return vertices;
}

// A box centred on `centre` whose front points along `facing`, which must be ±x or ±z.
// Width runs across the front, depth along `facing`.
export function facingBox(
  centre: Vec3,
  facing: Vec3,
  width: number,
  height: number,
  depth: number,
  color: Vec3,
  emission = 0,
): number[] {
  const halfX = (Math.abs(facing[2]) * width + Math.abs(facing[0]) * depth) / 2;
  const halfZ = (Math.abs(facing[0]) * width + Math.abs(facing[2]) * depth) / 2;
  const [x, y, z] = centre;
  return box([x - halfX, y - height / 2, z - halfZ], [x + halfX, y + height / 2, z + halfZ], color, emission);
}

// Pixel art from rows of '#' (top to bottom), centred on `centre` on a flat face and floating `offset` in front
// of it, so it never fights the face for depth. `facing` is the face's direction (±x or ±z).
// One flat rectangle per run of '#' in a row: only the front is ever seen, so no box sides.
export function pixelArt(
  rows: string[],
  centre: Vec3,
  facing: Vec3,
  pixel: number,
  offset: number,
  color: Vec3,
  emission = 0,
): number[] {
  if (skipVertices) return [];
  const [x, y, z] = centre;
  const [facingX, , facingZ] = facing;
  // Face space to world: u to the right as a viewer sees it, v up, w out of the face.
  const position = (u: number, v: number, w: number): Vec3 => [
    x + facingZ * u + facingX * w,
    y + v,
    z - facingX * u + facingZ * w,
  ];
  const left = -(Math.max(...rows.map((row) => row.length)) * pixel) / 2;
  const top = (rows.length * pixel) / 2;
  const vertices: number[] = [];
  rows.forEach((row, r) => {
    for (const run of row.matchAll(/#+/g)) {
      const u0 = left + run.index * pixel;
      const u1 = u0 + run[0].length * pixel;
      const v0 = top - (r + 1) * pixel;
      const v1 = top - r * pixel;
      const corners = [position(u0, v0, offset), position(u1, v0, offset), position(u1, v1, offset), position(u0, v1, offset)];
      for (const i of [0, 1, 2, 0, 2, 3]) vertex(vertices, corners[i], color, facing, emission);
    }
  });
  return vertices;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function along(origin: Vec3, ...steps: [Vec3, number][]): Vec3 {
  const point: Vec3 = [...origin];
  for (const [direction, distance] of steps) {
    for (let i = 0; i < 3; i++) point[i] += direction[i] * distance;
  }
  return point;
}

function back(direction: Vec3): Vec3 {
  return [-direction[0], -direction[1], -direction[2]];
}

// A flat regular polygon with some depth (octagon signs, round lamps), standing upright and facing a
// horizontal unit direction. The first corner is half a side's angle up, so an octagon has a flat top.
export function disc(
  centre: Vec3,
  facing: Vec3,
  radius: number,
  depth: number,
  sides: number,
  color: Vec3,
  emission = 0,
): number[] {
  if (skipVertices) return [];
  const right = cross(facing, [0, 1, 0]);
  const up: Vec3 = [0, 1, 0];
  const half = depth / 2;
  const angle = (corner: number) => (2 * Math.PI * (corner + 0.5)) / sides;
  const rim = (corner: number, offset: number) =>
    along(centre, [right, Math.cos(angle(corner)) * radius], [up, Math.sin(angle(corner)) * radius], [facing, offset]);
  const vertices: number[] = [];
  const triangle = (a: Vec3, b: Vec3, c: Vec3, normal: Vec3) => {
    for (const point of [a, b, c]) vertex(vertices, point, color, normal, emission);
  };
  for (let corner = 0; corner < sides; corner++) {
    triangle(along(centre, [facing, half]), rim(corner, half), rim(corner + 1, half), facing);
    triangle(along(centre, [facing, -half]), rim(corner, -half), rim(corner + 1, -half), back(facing));
    const middle = (angle(corner) + angle(corner + 1)) / 2;
    const outward = along([0, 0, 0], [right, Math.cos(middle)], [up, Math.sin(middle)]);
    triangle(rim(corner, -half), rim(corner + 1, -half), rim(corner + 1, half), outward);
    triangle(rim(corner, -half), rim(corner + 1, half), rim(corner, half), outward);
  }
  return vertices;
}

// A flat regular polygon lying on the ground and facing up (ponds), as a fan of triangles from the centre.
// With `rimColor` the colour fades from `color` in the middle to it at the edge.
export function flatDisc(centre: Vec3, radius: number, sides: number, color: Vec3, emission = 0, rimColor = color): number[] {
  if (skipVertices) return [];
  const rim = (corner: number): Vec3 => {
    const angle = (2 * Math.PI * corner) / sides;
    return along(centre, [[1, 0, 0], Math.cos(angle) * radius], [[0, 0, 1], -Math.sin(angle) * radius]);
  };
  const vertices: number[] = [];
  for (let corner = 0; corner < sides; corner++) {
    for (const [point, shade] of [[centre, color], [rim(corner), rimColor], [rim(corner + 1), rimColor]]) {
      vertex(vertices, point, shade, UP, emission);
    }
  }
  return vertices;
}

// A flat ring on the ground facing up, between `inner` and `outer` radius, fading from `innerColor` to `outerColor`.
export function flatRing(
  centre: Vec3,
  inner: number,
  outer: number,
  sides: number,
  innerColor: Vec3,
  outerColor: Vec3,
  emission = 0,
): number[] {
  if (skipVertices) return [];
  const at = (corner: number, radius: number): Vec3 => {
    const angle = (2 * Math.PI * corner) / sides;
    return along(centre, [[1, 0, 0], Math.cos(angle) * radius], [[0, 0, 1], -Math.sin(angle) * radius]);
  };
  const vertices: number[] = [];
  for (let corner = 0; corner < sides; corner++) {
    const a: [Vec3, Vec3] = [at(corner, inner), innerColor];
    const b: [Vec3, Vec3] = [at(corner, outer), outerColor];
    const c: [Vec3, Vec3] = [at(corner + 1, outer), outerColor];
    const d: [Vec3, Vec3] = [at(corner + 1, inner), innerColor];
    for (const [point, shade] of [a, b, c, a, c, d]) {
      vertex(vertices, point, shade, UP, emission);
    }
  }
  return vertices;
}

// A square bar between two points at any angle. Must not point straight up.
export function beam(from: Vec3, to: Vec3, thickness: number, color: Vec3, emission = 0): number[] {
  if (skipVertices) return [];
  const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  const forward: Vec3 = [(to[0] - from[0]) / length, (to[1] - from[1]) / length, (to[2] - from[2]) / length];
  const side = cross(forward, [0, 1, 0]);
  const sideLength = Math.hypot(...side);
  const right: Vec3 = [side[0] / sideLength, side[1] / sideLength, side[2] / sideLength];
  const up = cross(right, forward);
  const half = thickness / 2;
  const corner = (end: Vec3, r: number, u: number) => along(end, [right, r * half], [up, u * half]);
  const faces: [Vec3, Vec3, Vec3, Vec3, Vec3][] = [
    [corner(from, -1, 1), corner(from, 1, 1), corner(to, 1, 1), corner(to, -1, 1), up],
    [corner(from, -1, -1), corner(from, 1, -1), corner(to, 1, -1), corner(to, -1, -1), back(up)],
    [corner(from, 1, -1), corner(from, 1, 1), corner(to, 1, 1), corner(to, 1, -1), right],
    [corner(from, -1, -1), corner(from, -1, 1), corner(to, -1, 1), corner(to, -1, -1), back(right)],
    [corner(to, -1, -1), corner(to, 1, -1), corner(to, 1, 1), corner(to, -1, 1), forward],
    [corner(from, -1, -1), corner(from, 1, -1), corner(from, 1, 1), corner(from, -1, 1), back(forward)],
  ];
  const vertices: number[] = [];
  for (const [a, b, c, d, normal] of faces) {
    for (const point of [a, b, c, a, c, d]) vertex(vertices, point, color, normal, emission);
  }
  return vertices;
}
