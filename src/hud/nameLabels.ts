import { segmentHit, type Collider } from '../game/collision.ts';
import type { Vec3 } from '../math/mat4.ts';
import type { Rect } from './hud.ts';
import type { TextGrid } from './textGrid.ts';

// Other players' nicknames over their cars, in the text layer. Each frame the label's anchor (above the car's roof) is
// projected to a cell of the scene's grid, which the text grid shares; a label is shown only in front of the camera,
// close enough, in sight and clear of the HUD's panels, and where two would touch the nearer car's wins.

export const NAME_MAX_DISTANCE = 90; // m from the camera; further away a car is a few cells and its name noise
export const NAME_LIFT = 0.3; // m over the car's roof; the name is at least one row above the roof
export const SIGHT_HEIGHT = 1.2; // m, where the line of sight meets the car
export const OCCLUDER_MIN_SIZE = 1; // m: colliders whose footprint is smaller both ways (poles) don't hide a name
export const LABEL_GAP = 1; // blank columns kept between two labels on a row
const WHITE_MIX = 0.25; // share of white in a name's colour, so dark paints still read

export interface NameTag {
  slot: number;
  text: string;
  color: number; // 0xRRGGBB
  x: number; // the car's position, m
  z: number;
  height: number; // m, its roof
}

export interface LabelView {
  viewProjection: ArrayLike<number>; // projection × view, column-major
  camera: Vec3;
  sceneColumns: number; // the scene's cells, the top row and right column partial
  sceneRows: number;
  columns: number; // the text grid's, whole cells only, row 0 the highest whole row
  rows: number;
}

export interface PlacedLabel {
  slot: number;
  text: string; // clipped to the grid
  column: number; // its first character
  row: number;
  color: number;
  distance: number; // m from the camera
}

// A car paint as a name's colour: brightened until its strongest channel is full, then a little towards white.
export function tagColor(body: Vec3): number {
  const top = Math.max(body[0], body[1], body[2], 1e-6);
  const channel = (value: number) => Math.round(255 * ((value / top) * (1 - WHITE_MIX) + WHITE_MIX));
  return (channel(body[0]) << 16) | (channel(body[1]) << 8) | channel(body[2]);
}

// The colliders that can hide a name, kept per collider list.
const occluderCache = new WeakMap<readonly Collider[], Collider[]>();
export function nameOccluders(colliders: readonly Collider[]): Collider[] {
  let occluders = occluderCache.get(colliders);
  if (!occluders) {
    // Frozen, so segmentHit keeps a grid for it.
    occluders = Object.freeze(colliders.filter(({ rect }) => Math.max(rect.maxX - rect.minX, rect.maxZ - rect.minZ) >= OCCLUDER_MIN_SIZE)) as Collider[];
    occluderCache.set(colliders, occluders);
  }
  return occluders;
}

// The text cell a world point falls in, or null behind the camera (or on its plane).
export function projectToCell(view: LabelView, point: Vec3): { column: number; row: number } | null {
  const m = view.viewProjection;
  const [x, y, z] = point;
  const clipX = m[0] * x + m[4] * y + m[8] * z + m[12];
  const clipY = m[1] * x + m[5] * y + m[9] * z + m[13];
  const clipW = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (!(clipW > 0)) return null;
  const column = Math.floor(((clipX / clipW + 1) / 2) * view.sceneColumns);
  const fromBottom = Math.floor(((clipY / clipW + 1) / 2) * view.sceneRows);
  return { column, row: view.rows - 1 - fromBottom };
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
}

// Where each shown name goes, nearest first.
export function placeLabels(tags: readonly NameTag[], view: LabelView, occluders: readonly Collider[], panels: readonly Rect[]): PlacedLabel[] {
  const [cameraX, cameraY, cameraZ] = view.camera;
  const near = tags
    .map((tag) => ({ tag, distance: Math.hypot(tag.x - cameraX, SIGHT_HEIGHT - cameraY, tag.z - cameraZ) }))
    .filter(({ tag, distance }) => tag.text.length > 0 && distance <= NAME_MAX_DISTANCE)
    .sort((a, b) => a.distance - b.distance || a.tag.slot - b.tag.slot);
  const placed: PlacedLabel[] = [];
  const taken: Rect[] = [];
  for (const { tag, distance } of near) {
    const roof = projectToCell(view, [tag.x, tag.height, tag.z]);
    const lifted = projectToCell(view, [tag.x, tag.height + NAME_LIFT, tag.z]);
    if (!roof || !lifted) continue;
    const anchor = { column: lifted.column, row: Math.min(lifted.row, roof.row - 1) };
    if (anchor.row < 0 || anchor.row >= view.rows || anchor.column < 0 || anchor.column >= view.columns) continue;
    const start = anchor.column - Math.floor((tag.text.length - 1) / 2);
    const first = Math.max(0, start);
    const last = Math.min(view.columns - 1, start + tag.text.length - 1);
    const rect = { left: first, top: anchor.row, width: last - first + 1, height: 1 };
    if (panels.some((panel) => overlaps(rect, panel))) continue;
    const spaced = { ...rect, left: rect.left - LABEL_GAP, width: rect.width + 2 * LABEL_GAP };
    if (taken.some((other) => overlaps(spaced, other))) continue;
    if (segmentHit(view.camera, [tag.x, SIGHT_HEIGHT, tag.z], occluders as Collider[]) < 1) continue;
    taken.push(rect);
    placed.push({ slot: tag.slot, text: tag.text.slice(first - start, last - start + 1), column: first, row: anchor.row, color: tag.color, distance });
  }
  return placed;
}

// The labels on a text grid: a frame writes the labels' cells and blanks the cells the last frame's labels had that
// no label has now, except where the HUD's panels are now (they may have moved over them). A label that stays where
// it was writes nothing new. A resized grid is a new one: nothing of the old is restored.
export class NameLabels {
  private cells = new Map<number, { code: number; color: number }>();
  private columns = -1;
  private rows = -1;

  draw(grid: TextGrid, labels: readonly PlacedLabel[], panels: readonly Rect[] = []): void {
    if (grid.columns !== this.columns || grid.rows !== this.rows) this.forget();
    this.columns = grid.columns;
    this.rows = grid.rows;
    const next = new Map<number, { code: number; color: number }>();
    for (const { text, column, row, color } of labels) {
      for (let i = 0; i < text.length; i++) next.set(row * grid.columns + column + i, { code: text.charCodeAt(i), color });
    }
    const inPanel = (x: number, y: number) => panels.some((p) => x >= p.left && x < p.left + p.width && y >= p.top && y < p.top + p.height);
    for (const i of this.cells.keys()) {
      const x = i % grid.columns;
      const y = Math.floor(i / grid.columns);
      if (!next.has(i) && !inPanel(x, y)) grid.put(x, y, ' ');
    }
    for (const [i, { code, color }] of next) grid.put(i % grid.columns, Math.floor(i / grid.columns), String.fromCharCode(code), color);
    this.cells = next;
  }

  // After the grid was cleared by its owner: nothing of the last labels is on it any more.
  forget(): void {
    this.cells.clear();
  }
}
