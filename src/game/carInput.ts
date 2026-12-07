export interface CarInput {
  throttle: number; // 0 to 1
  brake: number; // 0 to 1
  steer: number; // -1 (right) to 1 (left)
  drift: number; // 0 or 1
}

export const NO_INPUT: CarInput = { throttle: 0, brake: 0, steer: 0, drift: 0 };
