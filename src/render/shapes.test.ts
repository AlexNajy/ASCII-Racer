import { describe, expect, it } from 'vitest';
import { carVertices } from './models/car.ts';
import { carColor } from './models/palettes.ts';
import { MATERIAL } from './materials.ts';
import { box, column, flatDisc, FLOATS_PER_VERTEX, NO_ID, quad } from './shapes.ts';

// FNV-1a over the float bits.
function hash(values: Float32Array): string {
  let h = 0x811c9dc5;
  for (const word of new Uint32Array(values.buffer)) {
    h ^= word;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function vertexAt(vertices: readonly number[], index: number): number[] {
  return vertices.slice(index * FLOATS_PER_VERTEX, (index + 1) * FLOATS_PER_VERTEX);
}

describe('what a shape writes into a vertex', () => {
  // x, y, z, r, g, b, nx, ny, nz, emission, id, material, facade u, v, seed, style
  it('box: corner, colour, face normal, emission, no id, the default material, no facade', () => {
    const vertices = box([1, 2, 3], [4, 5, 6], [0.1, 0.2, 0.3], 0.7);
    expect(vertices).toHaveLength(36 * FLOATS_PER_VERTEX);
    expect(vertexAt(vertices, 0)).toEqual([1, 5, 3, 0.1, 0.2, 0.3, 0, 1, 0, 0.7, NO_ID, MATERIAL.default, 0, 0, 0, 0]);
    expect(vertexAt(vertices, 6)).toEqual([1, 2, 6, 0.1, 0.2, 0.3, 0, 0, 1, 0.7, NO_ID, MATERIAL.default, 0, 0, 0, 0]);
    expect(vertexAt(vertices, 12)).toEqual([4, 2, 3, 0.1, 0.2, 0.3, 1, 0, 0, 0.7, NO_ID, MATERIAL.default, 0, 0, 0, 0]);
  });

  it('quad: its corners in two triangles, with facade coordinates, seed and style', () => {
    const vertices = quad(
      [[1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12]],
      [0.11, 0.22, 0.33],
      [0.4, 0.5, 0.6],
      0.9,
      [[13, 14], [15, 16], [17, 18], [19, 20]],
      21,
      22,
    );
    expect(vertices).toHaveLength(6 * FLOATS_PER_VERTEX);
    expect(vertexAt(vertices, 2)).toEqual([7, 8, 9, 0.4, 0.5, 0.6, 0.11, 0.22, 0.33, 0.9, NO_ID, MATERIAL.default, 17, 18, 21, 22]);
    expect(vertexAt(vertices, 5)).toEqual([10, 11, 12, 0.4, 0.5, 0.6, 0.11, 0.22, 0.33, 0.9, NO_ID, MATERIAL.default, 19, 20, 21, 22]);
    expect(vertexAt(quad([[1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12]], [0, 1, 0], [0.4, 0.5, 0.6]), 0).slice(9)).toEqual([0, NO_ID, MATERIAL.default, 0, 0, 0, 0]);
  });

  it('flatDisc: facing up, the centre in its colour and the rim in the rim colour', () => {
    const vertices = flatDisc([1, 2, 3], 4, 6, [0.1, 0.2, 0.3], 0.5, [0.6, 0.7, 0.8]);
    expect(vertices).toHaveLength(6 * 3 * FLOATS_PER_VERTEX);
    expect(vertexAt(vertices, 0)).toEqual([1, 2, 3, 0.1, 0.2, 0.3, 0, 1, 0, 0.5, NO_ID, MATERIAL.default, 0, 0, 0, 0]);
    expect(vertexAt(vertices, 1)).toEqual([5, 2, 3, 0.6, 0.7, 0.8, 0, 1, 0, 0.5, NO_ID, MATERIAL.default, 0, 0, 0, 0]);
  });

  it('column: each side a quad then a top triangle, appended in order', () => {
    const vertices = column([1, 2, 3], 4, 5, 6, [0.1, 0.2, 0.3]);
    expect(vertices).toHaveLength(6 * 9 * FLOATS_PER_VERTEX);
    expect(vertexAt(vertices, 0)).toEqual([5, 2, 3, 0.1, 0.2, 0.3, 1, 0, 0, 0, NO_ID, MATERIAL.default, 0, 0, 0, 0].map((value, i) => (i === 6 ? Math.cos(Math.PI / 6) : i === 8 ? Math.sin(Math.PI / 6) : value)));
    expect(vertexAt(vertices, 6)).toEqual([1, 7, 3, 0.1, 0.2, 0.3, -0, 1, -0, 0, NO_ID, MATERIAL.default, 0, 0, 0, 0]);
  });

  it('a whole car model, as uploaded, is unchanged', () => {
    const vertices = new Float32Array(carVertices('van', carColor('teal')));
    expect(vertices).toHaveLength(10272);
    expect(hash(vertices)).toBe('6cc409ef');
  });
});
