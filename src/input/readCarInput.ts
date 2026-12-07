import type { CarInput } from '../game/carInput.ts';
import { isKeyDown } from './input.ts';

export function readCarInput(): CarInput {
  const key = (...codes: string[]) => (codes.some(isKeyDown) ? 1 : 0);
  return {
    throttle: key('KeyW', 'ArrowUp'),
    brake: key('KeyS', 'ArrowDown'),
    steer: key('KeyA', 'ArrowLeft') - key('KeyD', 'ArrowRight'),
    drift: key('Space'),
  };
}
