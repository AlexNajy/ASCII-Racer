import { describe, expect, it } from 'vitest';
import { CURB_HEIGHT } from '../game/city.ts';
import { createGround } from './ground.ts';
import { createParticles, MAX_PARTICLES, updateParticles, type ParticleKind } from './particles.ts';

const DEBRIS: ParticleKind = { color: [1, 1, 1], material: 1, life: 100, spread: 0, gravity: 1, drag: 0 };

describe('ground', () => {
  const ground = createGround([{ minX: 0, minZ: 0, maxX: 20, maxZ: 20 }, { minX: 40, minZ: 0, maxX: 50, maxZ: 5 }]);

  it('is the pavement top over a rect and 0 elsewhere, edges included', () => {
    expect(ground.heightAt(10, 10)).toBe(CURB_HEIGHT);
    expect(ground.heightAt(20, 20)).toBe(CURB_HEIGHT);
    expect(ground.heightAt(45, 3)).toBe(CURB_HEIGHT);
    expect(ground.heightAt(30, 10)).toBe(0);
    expect(ground.heightAt(45, 8)).toBe(0);
    expect(ground.heightAt(-500, 10)).toBe(0);
    expect(ground.heightAt(NaN, 10)).toBe(0);
  });

  it('stops a falling particle on the pavement and lets one over the road down to 0', () => {
    const particles = createParticles();
    for (const x of [10, 30]) {
      particles.list.push({ kind: DEBRIS, position: [x, 0.5, 10], velocity: [0, 0, 0], age: 0, life: 100 });
    }
    for (let i = 0; i < 120; i++) updateParticles(particles, 1 / 60, ground);
    expect(particles.list[0]!.position[1]).toBeGreaterThanOrEqual(CURB_HEIGHT);
    expect(particles.list[0]!.position[1]).toBeLessThan(CURB_HEIGHT + 0.02);
    expect(particles.list[1]!.position[1]).toBeGreaterThanOrEqual(0);
    expect(particles.list[1]!.position[1]).toBeLessThan(0.02);
    expect(particles.list.length).toBeLessThan(MAX_PARTICLES);
  });

  it('is flat road without a ground', () => {
    const particles = createParticles();
    particles.list.push({ kind: DEBRIS, position: [10, 0.5, 10], velocity: [0, 0, 0], age: 0, life: 100 });
    for (let i = 0; i < 120; i++) updateParticles(particles, 1 / 60);
    expect(particles.list[0]!.position[1]).toBeLessThan(0.02);
  });
});
