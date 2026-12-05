import { describe, expect, it } from 'vitest';
import { GLYPH_RAMPS, MATERIAL, RAMP_LENGTH } from '../../materials.ts';
import { FLOATS_PER_VERTEX } from '../../shapes.ts';
import { stopSignVertices } from './stopSign.ts';

// main.ts's default ambient light: all a face turned away from the moonlight gets.
const AMBIENT = 0.5;

describe('stop sign', () => {
  const vertices = stopSignVertices({ x: 0, z: 0, facingX: 0, facingZ: 1 });
  const glowing: number[][] = [];
  for (let i = 0; i < vertices.length; i += FLOATS_PER_VERTEX) {
    const vertex = vertices.slice(i, i + FLOATS_PER_VERTEX);
    if (vertex[9] > 0) glowing.push(vertex);
  }

  it('only the red face glows, less than a signal lamp (emission 1)', () => {
    expect(glowing.length).toBeGreaterThan(0);
    for (const [, , , r, g, b, , , , emission, , material] of glowing) {
      expect(material).toBe(MATERIAL.stopSign);
      expect(emission).toBeLessThan(1);
      expect(r).toBeGreaterThan(4 * Math.max(g, b));
    }
  });

  it('draws its face in the densest glyph of its set even facing away from the moonlight', () => {
    const [, , , r, g, b, , , , emission] = glowing[0];
    const shown = [r, g, b].map((channel) => channel * AMBIENT + (channel - channel * AMBIENT) * emission);
    // The ASCII pass's brightness and level.
    const brightness = 0.299 * shown[0] + 0.587 * shown[1] + 0.114 * shown[2];
    const level = Math.min(Math.floor(brightness * RAMP_LENGTH), RAMP_LENGTH - 1);
    const ramp = [...GLYPH_RAMPS[MATERIAL.stopSign - 1]];
    expect(ramp[level]).toBe(ramp[RAMP_LENGTH - 1]);
  });
});
