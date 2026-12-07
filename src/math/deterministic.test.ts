import { describe, expect, it } from 'vitest';
import { atan2, cos, hypot, sin } from './deterministic.ts';
import source from './deterministic.ts?raw';

// The simulation's angles stay within a few turns; the wide range is further than any run reaches, so the reduction
// of the argument is judged too.
const NEAR_RANGE = 8 * Math.PI; // rad
const NEAR_BOUND = 1e-14; // absolute; measured about 2e-15
const WIDE_RANGE = 1300; // rad
const WIDE_BOUND = 1e-12; // measured about 1.6e-13
const ATAN2_BOUND = 1e-14; // rad, measured about 9e-16
const SAMPLES = 20_000;

function worst(from: number, to: number, ours: (x: number) => number, reference: (x: number) => number): number {
  let most = 0;
  for (let i = 0; i <= SAMPLES; i++) {
    const x = from + ((to - from) * i) / SAMPLES;
    most = Math.max(most, Math.abs(ours(x) - reference(x)));
  }
  return most;
}

describe('sin and cos', () => {
  it('follow Math.sin and Math.cos within 1e-14 over ±8π', () => {
    expect(worst(-NEAR_RANGE, NEAR_RANGE, sin, Math.sin)).toBeLessThan(NEAR_BOUND);
    expect(worst(-NEAR_RANGE, NEAR_RANGE, cos, Math.cos)).toBeLessThan(NEAR_BOUND);
  });

  it('follow them within 1e-12 over ±1300 rad', () => {
    expect(worst(-WIDE_RANGE, WIDE_RANGE, sin, Math.sin)).toBeLessThan(WIDE_BOUND);
    expect(worst(-WIDE_RANGE, WIDE_RANGE, cos, Math.cos)).toBeLessThan(WIDE_BOUND);
  });

  it('are exact at zero and reach ±1 and 0 at the quarter turns', () => {
    expect(sin(0)).toBe(0);
    expect(cos(0)).toBe(1);
    for (let k = -16; k <= 16; k++) {
      const x = (k * Math.PI) / 2;
      expect(Math.abs(sin(x) - Math.round(Math.sin(x)))).toBeLessThan(NEAR_BOUND);
      expect(Math.abs(cos(x) - Math.round(Math.cos(x)))).toBeLessThan(NEAR_BOUND);
      expect(Math.abs(sin(x))).toBeLessThanOrEqual(1);
      expect(Math.abs(cos(x))).toBeLessThanOrEqual(1);
    }
  });

  it('are odd and even, exactly', () => {
    for (let i = 1; i <= 500; i++) {
      const x = i * 0.0731;
      expect(sin(-x)).toBe(-sin(x));
      expect(cos(-x)).toBe(cos(x));
    }
  });

  it('keep sin² + cos² at 1', () => {
    for (let i = -300; i <= 300; i++) {
      const x = i * 0.137;
      expect(Math.abs(sin(x) ** 2 + cos(x) ** 2 - 1)).toBeLessThan(1e-14);
    }
  });
});

describe('atan2', () => {
  it('follows Math.atan2 within 1e-14 round the circle and at every scale', () => {
    let most = 0;
    for (const scale of [1e-200, 1e-9, 1e-3, 1, 7.5, 1e4, 1e100]) {
      for (let i = 0; i < SAMPLES; i++) {
        const angle = ((i + 0.5) / SAMPLES) * 2 * Math.PI - Math.PI;
        const y = Math.sin(angle) * scale;
        const x = Math.cos(angle) * scale;
        most = Math.max(most, Math.abs(atan2(y, x) - Math.atan2(y, x)));
      }
    }
    expect(most).toBeLessThan(ATAN2_BOUND);
  });

  it('gives 0 for (0, 0), π along -x and the axes exactly as promised', () => {
    expect(atan2(0, 0)).toBe(0);
    expect(atan2(-0, 0)).toBe(0);
    expect(atan2(0, -0)).toBe(0);
    expect(atan2(0, -1)).toBe(Math.PI);
    expect(atan2(-0, -1)).toBe(Math.PI);
    expect(atan2(0, 1)).toBe(0);
    expect(atan2(1, 0)).toBe(Math.PI / 2);
    expect(atan2(-1, 0)).toBe(-Math.PI / 2);
    expect(atan2(1, 1)).toBeCloseTo(Math.PI / 4, 15);
  });

  it('gives -π, like Math.atan2, just below the -x axis', () => {
    expect(atan2(-1e-300, -1)).toBe(-Math.PI);
    expect(atan2(-1e-300, -1)).toBe(Math.atan2(-1e-300, -1));
    expect(atan2(1e-300, -1)).toBe(Math.PI);
  });

  it('is odd in y and stays within -π..π', () => {
    for (let i = 1; i <= 500; i++) {
      const y = Math.sin(i) * 3;
      const x = Math.cos(i * 1.7) * 3;
      expect(atan2(-y, x)).toBe(-atan2(y, x));
      expect(Math.abs(atan2(y, x))).toBeLessThanOrEqual(Math.PI);
    }
  });
});

describe('hypot', () => {
  it('is the square root of the sum of squares, within a rounding of Math.hypot', () => {
    expect(hypot(3, 4)).toBe(5);
    expect(hypot(0, 0)).toBe(0);
    for (let i = 1; i <= 500; i++) {
      const x = Math.sin(i) * 100;
      const y = Math.cos(i * 1.3) * 100;
      expect(Math.abs(hypot(x, y) - Math.hypot(x, y))).toBeLessThanOrEqual(1e-13);
    }
  });
});

describe('the source', () => {
  it('uses arithmetic and the exactly rounded Math functions only, the same on every engine', () => {
    const code = source.replace(/\/\/.*$/gm, '');
    const used = new Set([...code.matchAll(/\bMath\.(\w+)/g)].map((match) => match[1]));
    const allowed = new Set(['PI', 'sqrt', 'abs', 'round']);
    expect([...used].filter((name) => !allowed.has(name!))).toEqual([]);
    expect(code).not.toMatch(/\*\*|\bpow\b|\bglobalThis\b|\bNumber\.|\bparseFloat\b/);
  });
});
