import { describe, expect, it } from 'vitest';
import { FULL_TEXT, ownCarShown, SYNCING_TEXT, WATCH_LOOK_HEIGHT, watchCamera, watchText } from './lobbyWatch.ts';

describe('the player without a car', () => {
  it('has a car outside lobbies, and in one only with a slot', () => {
    expect(ownCarShown(false, -1)).toBe(true);
    expect(ownCarShown(true, 0)).toBe(true);
    expect(ownCarShown(true, 5)).toBe(true);
    expect(ownCarShown(true, -1)).toBe(false);
  });

  it('says why it watches: syncing until its car is in, full when every slot is taken', () => {
    const some = ['a', null, 'b', null, null, null, null, null];
    const full = Array.from({ length: 8 }, (_, i) => String(i));
    expect(watchText(true, 2, some)).toBeNull();
    expect(watchText(false, -1, some)).toBe(SYNCING_TEXT);
    expect(watchText(true, -1, some)).toBe(SYNCING_TEXT);
    expect(watchText(false, -1, full)).toBe(SYNCING_TEXT);
    expect(watchText(true, -1, full)).toBe(FULL_TEXT);
  });

  it('watches from a fixed pose south of the junction, looking north at it', () => {
    const camera = watchCamera({ x: 4, z: 4 });
    expect(camera.yaw).toBe(0);
    expect(camera.position[0]).toBe(4);
    expect(camera.position[2]).toBeGreaterThan(4);
    const [, y, z] = camera.position;
    expect(y + Math.tan(camera.pitch) * (z - 4)).toBeCloseTo(WATCH_LOOK_HEIGHT);
  });
});
