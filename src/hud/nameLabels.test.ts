import { describe, expect, it } from 'vitest';
import type { Collider } from '../game/collision.ts';
import { multiply, perspective, type Vec3 } from '../math/mat4.ts';
import { viewMatrix } from '../render/camera.ts';
import { CAR_COLORS } from '../render/models/palettes.ts';
import {
  LABEL_GAP,
  NAME_MAX_DISTANCE,
  NameLabels,
  nameOccluders,
  placeLabels,
  projectToCell,
  tagColor,
  type LabelView,
  type NameTag,
  type PlacedLabel,
} from './nameLabels.ts';
import { TextGrid } from './textGrid.ts';

// A 1600 x 900 canvas of 6 x 10.5 px cells, the camera 2 m up at the origin looking north (-Z), level.
const COLUMNS = 266;
const ROWS = 85;
function view(camera: Vec3 = [0, 2, 0], yaw = 0): LabelView {
  const projection = perspective(Math.PI / 3, 1600 / 900, 0.5, 1000);
  return {
    viewProjection: multiply(projection, viewMatrix({ position: camera, yaw, pitch: 0 })),
    camera,
    sceneColumns: COLUMNS + 1,
    sceneRows: ROWS + 1,
    columns: COLUMNS,
    rows: ROWS,
  };
}

function tag(slot: number, x: number, z: number, text = `car${slot}`): NameTag {
  return { slot, text, color: 0xffffff, x, z, height: 1.4 };
}

const wall = (minX: number, minZ: number, maxX: number, maxZ: number, top = 10): Collider => ({ rect: { minX, minZ, maxX, maxZ }, top });

describe('projectToCell', () => {
  it('puts the point straight ahead in the middle and nothing behind the camera', () => {
    const v = view();
    const ahead = projectToCell(v, [0, 2, -30])!;
    expect(ahead.column).toBe(Math.floor((COLUMNS + 1) / 2));
    expect(projectToCell(v, [0, 2, 30])).toBeNull();
    expect(projectToCell(v, [0, 2, 0])).toBeNull();
  });

  it('puts higher points on rows nearer the top and points to the right on later columns', () => {
    const v = view();
    expect(projectToCell(v, [0, 4, -30])!.row).toBeLessThan(projectToCell(v, [0, 2, -30])!.row);
    expect(projectToCell(v, [3, 2, -30])!.column).toBeGreaterThan(projectToCell(v, [0, 2, -30])!.column);
  });

  it('counts rows down from the highest whole row, the scene having a partial one above it', () => {
    const v = view();
    // The top edge of the view is the top of the scene's partial row, one above the text grid's row 0.
    const top = projectToCell(v, [0, 2 + 30 * Math.tan(Math.PI / 6) * 0.999, -30])!;
    expect(top.row).toBe(-1);
  });
});

describe('placeLabels', () => {
  it('centres a name above its car, at least a row over the roof', () => {
    const v = view();
    const [label] = placeLabels([tag(1, 0, -20, 'nightowl')], v, [], []);
    const roof = projectToCell(v, [0, 1.4, -20])!;
    expect(label.text).toBe('nightowl');
    expect(label.row).toBeLessThan(roof.row);
    expect(label.column + Math.floor((label.text.length - 1) / 2)).toBe(roof.column);
  });

  it('shows no name behind the camera, past NAME_MAX_DISTANCE, unknown or outside the grid', () => {
    const v = view();
    expect(placeLabels([tag(1, 0, 20)], v, [], [])).toEqual([]);
    expect(placeLabels([tag(1, 0, -(NAME_MAX_DISTANCE + 1))], v, [], [])).toHaveLength(0);
    expect(placeLabels([tag(1, 0, -(NAME_MAX_DISTANCE - 5))], v, [], [])).toHaveLength(1);
    expect(placeLabels([tag(1, 0, -20, '')], v, [], [])).toEqual([]);
    expect(placeLabels([tag(1, 40, -20)], v, [], [])).toEqual([]);
  });

  it('clips a name whose car is at the edge of the grid', () => {
    const v = view();
    // Find a spot whose anchor is in the last column.
    let x = 0;
    while (projectToCell(v, [x + 0.05, 1.7, -20])!.column < COLUMNS) x += 0.05;
    const [label] = placeLabels([tag(1, x, -20, 'apexhunter')], v, [], []);
    expect(label.column + label.text.length).toBe(COLUMNS);
    expect(label.text.length).toBeLessThan('apexhunter'.length);
    expect('apexhunter'.startsWith(label.text)).toBe(true);
  });

  it('hides a name behind a building but not behind a pole', () => {
    const v = view();
    const building = wall(-5, -12, 5, -10);
    const pole = wall(-0.2, -12, 0.2, -11.6, 7);
    expect(placeLabels([tag(1, 0, -20)], v, nameOccluders([building]), [])).toEqual([]);
    expect(placeLabels([tag(1, 0, -20)], v, nameOccluders([pole]), [])).toHaveLength(1);
    // A low wall under the line of sight hides nothing.
    expect(placeLabels([tag(1, 0, -20)], v, nameOccluders([wall(-5, -12, 5, -10, 0.5)]), [])).toHaveLength(1);
  });

  it('never puts a name over a HUD panel', () => {
    const v = view();
    const [free] = placeLabels([tag(1, 0, -20)], v, [], []);
    const panel = { left: free.column + 2, top: free.row - 1, width: 5, height: 3 };
    expect(placeLabels([tag(1, 0, -20)], v, [], [panel])).toEqual([]);
    const beside = { left: free.column + free.text.length, top: free.row - 1, width: 5, height: 3 };
    expect(placeLabels([tag(1, 0, -20)], v, [], [beside])).toHaveLength(1);
  });

  it('keeps the nearer of two names that would touch, whatever their order', () => {
    const v = view();
    const near = tag(3, 0, -30, 'near');
    const far = tag(1, 0.6, -31, 'far one');
    for (const tags of [[near, far], [far, near]]) {
      const placed = placeLabels(tags, v, [], []);
      expect(placed.map(({ slot }) => slot)).toEqual([3]);
    }
    // Far enough apart, both show, at least LABEL_GAP apart.
    const placed = placeLabels([near, tag(1, 12, -30, 'far one')], v, [], []);
    expect(placed).toHaveLength(2);
    const [a, b] = placed.sort((p, q) => p.column - q.column);
    expect(b.column - (a.column + a.text.length)).toBeGreaterThanOrEqual(LABEL_GAP);
  });
});

describe('tagColor', () => {
  it('is bright for every paint, the strongest channel full', () => {
    for (const { body } of CAR_COLORS) {
      const color = tagColor(body);
      expect(Math.max(color >> 16, (color >> 8) & 255, color & 255)).toBe(255);
      expect(Math.min(color >> 16, (color >> 8) & 255, color & 255)).toBeGreaterThanOrEqual(Math.round(255 * 0.25));
    }
  });
});

describe('NameLabels', () => {
  const label = (slot: number, column: number, row: number, text = 'Kat', color = 0xff80ff): PlacedLabel => ({ slot, text, column, row, color, distance: 10 });

  function textAt(grid: TextGrid, column: number, row: number, length: number): string {
    let text = '';
    for (let i = 0; i < length; i++) text += String.fromCharCode(grid.get(column + i, row)!.code || 32);
    return text;
  }

  it('writes nothing when a label stays where it was', () => {
    const grid = new TextGrid(40, 10);
    const labels = new NameLabels();
    labels.draw(grid, [label(1, 5, 3)]);
    expect(textAt(grid, 5, 3, 3)).toBe('Kat');
    expect(grid.get(5, 3)!.color).toBe(0xff80ff);
    expect(grid.get(5, 3)!.background).toBe(false);
    grid.dirty = false;
    labels.draw(grid, [label(1, 5, 3)]);
    expect(grid.dirty).toBe(false);
  });

  it('leaves no cell behind when a label moves or its car vanishes', () => {
    const grid = new TextGrid(40, 10);
    const labels = new NameLabels();
    labels.draw(grid, [label(1, 5, 3, 'nightowl'), label(2, 20, 6)]);
    labels.draw(grid, [label(1, 7, 4, 'nightowl')]);
    const fresh = new TextGrid(40, 10);
    new NameLabels().draw(fresh, [label(1, 7, 4, 'nightowl')]);
    for (let row = 0; row < 10; row++) expect(textAt(grid, 0, row, 40)).toBe(textAt(fresh, 0, row, 40));
    labels.draw(grid, []);
    for (let row = 0; row < 10; row++) expect(textAt(grid, 0, row, 40).trim()).toBe('');
  });

  it('never blanks a cell a HUD panel now covers, and forgets a resized grid', () => {
    const grid = new TextGrid(40, 10);
    const labels = new NameLabels();
    labels.draw(grid, [label(1, 5, 3)]);
    grid.write(4, 3, '+--+', { background: true });
    labels.draw(grid, [], [{ left: 4, top: 3, width: 4, height: 1 }]);
    expect(textAt(grid, 4, 3, 4)).toBe('+--+');
    labels.draw(grid, [label(1, 5, 6)]);
    grid.resize(30, 8);
    grid.write(5, 6, 'xyz');
    labels.draw(grid, []);
    expect(textAt(grid, 5, 6, 3)).toBe('xyz');
  });
});
