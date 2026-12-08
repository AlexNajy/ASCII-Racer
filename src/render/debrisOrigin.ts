import { COLLISION_RADIUS, COLLISION_REACH, type Car, type Impact } from '../game/car.ts';

// How far across the nose-to-tail line a wall's direction can lean before the contact is at one end: a hit
// closer to square-on than this has its contact at that end of the car, a scrape along the side stays in the middle.
const END_CONTACT_LEAN = 0.3;

// Where the car touched the wall, from its pose and the impact's normal (pointing from the wall to the car): the
// end of the capsule nearer the wall, sliding back to the middle as the wall turns parallel to the car.
export function debrisOrigin(car: Car, { normalX, normalZ }: Impact): [number, number] {
  const forwardX = -Math.sin(car.heading);
  const forwardZ = -Math.cos(car.heading);
  const towardWall = -(normalX * forwardX + normalZ * forwardZ);
  const along = Math.max(-1, Math.min(1, towardWall / END_CONTACT_LEAN)) * COLLISION_REACH;
  return [
    car.x + forwardX * along - normalX * COLLISION_RADIUS,
    car.z + forwardZ * along - normalZ * COLLISION_RADIUS,
  ];
}
