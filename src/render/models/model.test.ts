import { describe, expect, it } from 'vitest';
import { append } from '../shapes.ts';
import { COMBINE_CHUNK, combine, solid, type Model } from './model.ts';

function naive(models: Model[]): Model {
  const vertices: number[] = [];
  const colliders: Model['colliders'] = [];
  for (const model of models) {
    for (const value of model.vertices) vertices.push(value);
    for (const collider of model.colliders) colliders.push(collider);
  }
  return { vertices, colliders };
}

function models(count: number, length: (index: number) => number): Model[] {
  return Array.from({ length: count }, (_, index) => ({
    vertices: Array.from({ length: length(index) }, (_, i) => index + i / 7),
    colliders: index % 3 === 0 ? [solid({ minX: index, minZ: 0, maxX: index + 1, maxZ: 1 }, index)] : [],
  }));
}

describe('combine', () => {
  it('gives the same vertices and colliders, in order, as copying one by one', () => {
    const input = models(50, (index) => (index * 13) % 40);
    const combined = combine(input);
    expect(combined).toEqual(naive(input));
    expect(combined.colliders[1]).toBe(input[3].colliders[0]);
  });

  it('holds more models than one concat takes, and more than spreading into a call allows', () => {
    const input = models(3 * COMBINE_CHUNK + 5, (index) => index % 3);
    expect(combine(input)).toEqual(naive(input));
    const many = models(200_000, () => 1);
    expect(combine(many).vertices).toEqual(naive(many).vertices);
  });

  it('copies a model longer than the argument limit and an empty list', () => {
    const input = models(3, (index) => (index === 1 ? 500_000 : 10));
    expect(combine(input).vertices).toEqual(naive(input).vertices);
    expect(combine([])).toEqual({ vertices: [], colliders: [] });
  });
});

describe('append', () => {
  it('adds a source longer than the argument limit, in order', () => {
    const source = Array.from({ length: 300_000 }, (_, i) => i * 0.5);
    expect(append([1, 2], source)).toEqual([1, 2, ...source]);
  });
});
