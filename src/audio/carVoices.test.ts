import { describe, expect, it } from 'vitest';
import { createCar, DEFAULT_CAR_SETTINGS, stepCar, type Car } from '../game/car.ts';
import { NO_INPUT, type CarInput } from '../game/carInput.ts';
import { TICKS_PER_SECOND } from '../game/clock.ts';
import { createAudio } from './audio.ts';
import { viewMatrix, type Camera } from '../render/camera.ts';
import { BUS, createCarVoices, distanceCut, inferThrottle, inverseGain, listenerPose, voiceFrame, voiceSpread, type CarVoiceFrame, type ListenerPose } from './carVoices.ts';
import { createEngine, engineSound, engineSpeed } from './engine.ts';
import { createScreech } from './tyres.ts';
import { FakeContext, MethodListener } from './fakeContext.ts';
import { createAudioTuning, DEFAULT_CAR_VOICE_TUNING } from './tuning.ts';

const tuning = DEFAULT_CAR_VOICE_TUNING;
const TOP = 32;

function car(over: Partial<Car> = {}): Car {
  return { ...createCar(0, 0, 0), ...over };
}
function frame(slot: number, x: number, z: number, over: Partial<CarVoiceFrame> = {}): CarVoiceFrame {
  return { slot, x, z, speed: 10, throttle: 1, slide: 0, ...over };
}
const origin = listenerPose({ position: [0, 1.5, 0], yaw: 0, pitch: 0 });

function setup() {
  const context = new FakeContext();
  const audioTuning = createAudioTuning();
  const audio = createAudio(() => context, audioTuning);
  audio.setLevels(8, false);
  const voices = createCarVoices(audio, audioTuning);
  return { context, audio, voices, audioTuning };
}

describe('listenerPose', () => {
  it('looks down -Z at yaw 0, turns left with yaw and up with pitch', () => {
    const straight = listenerPose({ position: [1, 2, 3], yaw: 0, pitch: 0 });
    expect([straight.x, straight.y, straight.z]).toEqual([1, 2, 3]);
    expect(straight.forwardX).toBeCloseTo(0);
    expect(straight.forwardZ).toBeCloseTo(-1);
    const left = listenerPose({ position: [0, 0, 0], yaw: Math.PI / 2, pitch: 0 });
    expect(left.forwardX).toBeCloseTo(-1);
    expect(left.forwardZ).toBeCloseTo(0);
    const up = listenerPose({ position: [0, 0, 0], yaw: 0.7, pitch: 0.4 });
    expect(up.forwardY).toBeCloseTo(Math.sin(0.4));
    expect(up.forwardX * up.upX + up.forwardY * up.upY + up.forwardZ * up.upZ).toBeCloseTo(0);
    expect(Math.hypot(up.upX, up.upY, up.upZ)).toBeCloseTo(1);
  });
});

describe('distance', () => {
  it('is full up to the reference distance, falls with distance and is cut to 0 at the maximum', () => {
    expect(inverseGain(1, tuning)).toBe(1);
    expect(inverseGain(tuning.refDistance, tuning)).toBe(1);
    expect(inverseGain(50, tuning)).toBeCloseTo(tuning.refDistance / 50);
    expect(inverseGain(50, tuning)).toBeLessThan(inverseGain(20, tuning));
    expect(distanceCut(tuning.maxDistance - tuning.fadeMeters, tuning)).toBe(1);
    expect(distanceCut(tuning.maxDistance, tuning)).toBe(0);
    expect(distanceCut(tuning.maxDistance + 500, tuning)).toBe(0);
    expect(distanceCut(tuning.maxDistance - tuning.fadeMeters / 2, tuning)).toBeCloseTo(0.5);
    expect(distanceCut(Number.NaN, tuning)).toBe(0);
  });
});

describe('inferThrottle', () => {
  const settings = DEFAULT_CAR_SETTINGS;
  const FULL: CarInput = { ...NO_INPUT, throttle: 1 };
  // Steps the real car and reads it as another player's car would be read; returns every tick's reading.
  function drive(car: Car, ticks: number, input: CarInput, last = 0): number[] {
    const readings: number[] = [];
    for (let i = 0; i < ticks; i++) {
      const before = { ...car };
      stepCar(car, input, settings);
      last = inferThrottle(before, car, last, tuning);
      readings.push(last);
    }
    return readings;
  }
  const flatOut = () => {
    const car = createCar(0, 0, 0);
    drive(car, 40 * TICKS_PER_SECOND, FULL);
    return car;
  };

  it('reads a car flat out from standstill to its top speed and held there as on the throttle, every tick', () => {
    const car = createCar(0, 0, 0);
    const readings = drive(car, 40 * TICKS_PER_SECOND, FULL);
    expect(engineSpeed(car)).toBeGreaterThan(0.999 * settings.topSpeed);
    expect(readings.every((reading) => reading === 1)).toBe(true);
    expect(drive(car, 3 * TICKS_PER_SECOND, { ...FULL, steer: 0.5 }, 1).every((reading) => reading === 1)).toBe(true);
  });

  it('reads lifting off as off the throttle from the first tick, down to standing', () => {
    const car = flatOut();
    const readings = drive(car, 15 * TICKS_PER_SECOND, NO_INPUT, 1);
    expect(engineSpeed(car)).toBe(0);
    expect(readings.every((reading) => reading === 0)).toBe(true);
    const slow = createCar(0, 0, 0);
    drive(slow, 2 * TICKS_PER_SECOND, FULL);
    expect(drive(slow, 1, NO_INPUT, 1)).toEqual([0]);
  });

  it('reads braking as off the throttle', () => {
    const car = flatOut();
    const readings: number[] = [];
    while (engineSpeed(car) > 1) readings.push(...drive(car, 1, { ...NO_INPUT, brake: 1 }, 1));
    expect(readings.length).toBeGreaterThan(10);
    expect(readings.every((reading) => reading === 0)).toBe(true);
  });

  it('keeps the pedal a car went into a drift with until it grips again', () => {
    const drift: CarInput = { ...FULL, steer: 1, drift: 1 };
    const car = flatOut();
    expect(drive(car, 2 * TICKS_PER_SECOND, drift, 1).every((reading) => reading === 1)).toBe(true);
    expect(drive(car, 2 * TICKS_PER_SECOND, FULL, 1).every((reading) => reading === 1)).toBe(true);
    const coasting = flatOut();
    drive(coasting, 1, NO_INPUT, 1);
    expect(drive(coasting, 2 * TICKS_PER_SECOND, { ...NO_INPUT, steer: 1, drift: 1 }, 0).every((reading) => reading === 0)).toBe(true);
  });

  it('keeps the last reading across a snapshot (no tick between the two cars) and reads a standing car as off', () => {
    const car = flatOut();
    expect(inferThrottle(car, { ...car }, 1, tuning)).toBe(1);
    expect(inferThrottle(car, { ...car }, 0, tuning)).toBe(0);
    const standing = createCar(3, 4, 1);
    expect(inferThrottle(standing, { ...standing }, 1, tuning)).toBe(0);
  });

  it('is 0 or 1 for any cars', () => {
    const along = (speed: number) => car({ velocityZ: -speed });
    expect(inferThrottle(along(Number.NaN), along(3), 1, tuning)).toBe(0);
    expect(inferThrottle(along(3), car({ velocityX: Infinity }), 1, tuning)).toBe(0);
    expect(inferThrottle(along(3), along(3), Number.NaN, tuning)).toBe(0);
  });
});

describe('voiceFrame', () => {
  it('takes the drawn position, the signed speed and the sideways slide', () => {
    const drawn = car({ x: 4, z: -7, heading: 0, velocityX: 3, velocityZ: -4 });
    const out = voiceFrame(2, drawn, 0.5);
    expect(out).toMatchObject({ slot: 2, x: 4, z: -7, throttle: 0.5 });
    expect(out.speed).toBeCloseTo(5);
    expect(out.slide).toBeCloseTo(3);
  });
});

describe('createCarVoices', () => {
  it('makes nothing before the context runs, and no bus', () => {
    const { audio, voices, context } = setup();
    voices.update([frame(1, 5, 0)], origin, TOP, true);
    expect(voices.slots()).toEqual([]);
    audio.start();
    context.held = true;
    voices.update([frame(1, 5, 0)], origin, TOP, true);
    expect(voices.slots()).toEqual([]);
  });

  it('adds no node to the graph while no other car exists', () => {
    const { audio, voices, context } = setup();
    audio.start();
    const nodes = audio.stats().nodes;
    voices.update([], origin, TOP, true);
    expect(audio.stats().nodes).toBe(nodes);
    expect(context.panners).toHaveLength(0);
  });

  it('gives each other car one voice through one equal power panner on the cars bus, and drops it when the car goes', () => {
    const { audio, voices, context } = setup();
    audio.start();
    const base = audio.stats().nodes;
    voices.update([frame(1, 10, -5), frame(3, -8, -20)], origin, TOP, true);
    expect(voices.slots()).toEqual([1, 3]);
    expect(context.panners).toHaveLength(2);
    const [panner] = context.panners;
    expect(panner.panningModel).toBe('equalpower');
    expect(panner.distanceModel).toBe('inverse');
    expect(panner.refDistance).toBe(tuning.refDistance);
    expect(panner.maxDistance).toBe(tuning.maxDistance);
    expect(panner.positionX.value).toBe(10);
    expect(panner.positionY.value).toBe(tuning.sourceHeight);
    expect(panner.positionZ.value).toBe(-5);
    const gate = panner.connections[0] as unknown as { connections: unknown[] };
    expect(gate.connections).toEqual([audio.bus(BUS)]);
    for (const p of context.panners) {
      // The engine's and the tyres' last node, each a high-pass, go into this car's panner and nowhere else.
      const into = context.filters.filter((filter) => filter.connections.includes(p));
      expect(into.map((filter) => filter.type)).toEqual(['highpass', 'highpass']);
      expect(into.every((filter) => filter.connections.length === 1)).toBe(true);
    }
    expect(context.filters.filter((filter) => filter.connections.includes(audio.bus(BUS)!))).toEqual([]);
    const nodes = audio.stats().nodes;
    expect(nodes).toBeGreaterThan(base);
    for (let i = 0; i < 100; i++) voices.update([frame(1, 10 + i, -5), frame(3, -8, -20)], origin, TOP, true);
    expect(audio.stats().nodes).toBe(nodes);
    expect(context.panners).toHaveLength(2);

    voices.update([frame(3, -8, -20)], origin, TOP, true);
    expect(voices.slots()).toEqual([3]);
    expect(voices.leaving()).toBe(1);
    expect(panner.disconnected).toBe(false);
    context.time += 1;
    voices.update([frame(3, -8, -20)], origin, TOP, true);
    expect(voices.leaving()).toBe(0);
    expect(panner.disconnected).toBe(true);
    expect(audio.stats().nodes).toBe(nodes - 26);
    const started = context.oscillators.filter((osc) => (osc as unknown as { started: boolean }).started);
    expect(started.length).toBeGreaterThan(0);
  });

  it('frees every node when the lobby ends, and a new lobby starts clean', () => {
    const { audio, voices, context } = setup();
    audio.start();
    const base = audio.stats().nodes;
    voices.update([frame(1, 10, 0), frame(2, 12, 0), frame(5, 14, 0)], origin, TOP, true);
    voices.update([], origin, TOP, true);
    context.time += 1;
    voices.update([], origin, TOP, true);
    expect(audio.stats().nodes).toBe(base + 1); // the cars bus stays
    expect(voices.slots()).toEqual([]);
    voices.update([frame(1, 10, 0)], origin, TOP, true);
    expect(audio.stats().nodes).toBe(base + 1 + 26);
    voices.update([], origin, TOP, true);
    context.time += 1;
    voices.update([], origin, TOP, true);
    expect(voices.slots()).toEqual([]);
    expect(voices.leaving()).toBe(0);
    expect(audio.stats().nodes).toBe(base + 1);
  });

  it('drives the engine and the tyres from the car like the own car\'s, and keeps a car beyond the maximum silent', () => {
    const { audio, voices, audioTuning } = setup();
    audio.start();
    voices.update([frame(1, 6, 0, { speed: 20, throttle: 1, slide: 8 }), frame(2, 300, 0)], origin, TOP, true);
    const [near, far] = voices.describe();
    const expected = engineSound({ speed: 20, topSpeed: TOP, throttle: 1, brake: 0, previousGear: 0 }, audioTuning.engine);
    expect(near.engineLevel).toBeCloseTo(expected.level * audioTuning.engine.gain);
    expect(near.screechLevel).toBeGreaterThan(0);
    expect(near.gate).toBe(1);
    expect(far.gate).toBe(0);
    expect(voices.gate(2)).toBe(0);
  });

  it('shuts the gate of every voice when the world is not heard, and the gate of a car between the cut-off distances partly', () => {
    const { audio, voices } = setup();
    audio.start();
    voices.update([frame(1, 6, 0), frame(2, 105 + 0, 0)], origin, TOP, true);
    const mid = voices.gate(2);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    voices.update([frame(1, 6, 0), frame(2, 105, 0)], origin, TOP, false);
    expect(voices.gate(1)).toBe(0);
    expect(voices.slots()).toEqual([1, 2]);
  });

  it('follows the car with the panner and the camera with the listener', () => {
    const { audio, voices, context } = setup();
    audio.start();
    voices.update([frame(1, 6, 0)], listenerPose({ position: [3, 1.5, -2], yaw: 0.5, pitch: 0.1 }), TOP, true);
    expect(context.listener.positionX!.value).toBe(3);
    expect(context.listener.positionZ!.value).toBe(-2);
    expect(context.listener.forwardX!.value).toBeCloseTo(-Math.sin(0.5) * Math.cos(0.1));
    voices.update([frame(1, 9, 4)], listenerPose({ position: [4, 1.5, -3], yaw: 0.5, pitch: 0.1 }), TOP, true);
    expect(context.panners[0].positionX.value).toBe(9);
    expect(context.panners[0].positionZ.value).toBe(4);
    expect(context.listener.positionX!.value).toBe(4);
  });

  it('never gives a non-finite value to a param: a bad car is ignored, a bad camera changes nothing', () => {
    const { audio, voices, context } = setup();
    audio.start();
    const throwing = (value: number) => {
      if (!Number.isFinite(value)) throw new TypeError('non-finite');
    };
    const guard = (param: { value: number; setTargetAtTime(v: number, t: number, c: number): unknown }) => {
      const set = param.setTargetAtTime.bind(param);
      param.setTargetAtTime = (value, time, constant) => (throwing(value), set(value, time, constant));
    };
    voices.update([frame(1, 6, 0)], origin, TOP, true);
    for (const param of Object.values(context.listener)) guard(param);
    for (const param of [context.panners[0].positionX, context.panners[0].positionZ]) guard(param);
    const bad = Number.NaN;
    const badPose: ListenerPose = { ...origin, x: Infinity };
    expect(() => {
      voices.update([frame(1, bad, 0), frame(2, 4, Infinity)], origin, TOP, true);
      voices.update([frame(1, 7, 0, { speed: bad, throttle: Infinity, slide: -Infinity })], origin, bad, true);
      voices.update([frame(1, 7, 0)], badPose, TOP, true);
      voices.update([frame(1, 7, 0)], listenerPose({ position: [bad, 0, 0], yaw: bad, pitch: 0 }), TOP, true);
    }).not.toThrow();
    expect(context.listener.positionX!.value).toBe(0);
    expect(voices.slots()).toEqual([1]);
  });

  it('places a listener that has only setPosition and setOrientation (Firefox) with those', () => {
    const { audio, voices, context } = setup();
    const methods = new MethodListener();
    context.listener = methods;
    audio.start();
    const pose = listenerPose({ position: [3, 1.5, -2], yaw: 0.5, pitch: 0.1 });
    expect(() => voices.update([frame(1, 6, 0)], pose, TOP, true)).not.toThrow();
    expect(voices.slots()).toEqual([1]);
    expect(methods.position).toEqual([3, 1.5, -2]);
    expect(methods.orientation).toEqual([pose.forwardX, pose.forwardY, pose.forwardZ, pose.upX, pose.upY, pose.upZ]);
    voices.update([frame(1, 6, 0)], { ...pose, x: Number.NaN }, TOP, true);
    expect(methods.position).toEqual([3, 1.5, -2]);
  });

  it('spreads voices built in the same frame (start, noise offset, pitch) and leaves the own car as it was', () => {
    const { audio, voices, context, audioTuning } = setup();
    audio.start();
    const ownSources = context.sources.length;
    const ownOscillators = context.oscillators.length;
    createEngine(audio, audioTuning);
    createScreech(audio, audioTuning);
    const own = { sources: context.sources.slice(ownSources), oscillators: context.oscillators.slice(ownOscillators) };
    expect(own.sources.every((source) => source.startedAt === 0 && source.offset === 0)).toBe(true);
    expect(own.oscillators.every((osc) => osc.startedAt === 0)).toBe(true);
    const ownDetunes = own.oscillators.slice(0, 3).map((osc) => osc.detune.value);
    expect(ownDetunes).toEqual([audioTuning.engine.detuneCents, -audioTuning.engine.detuneCents, 0]);

    const sourcesBefore = context.sources.length;
    const slots = [0, 1, 2, 3, 4, 5, 6, 7];
    voices.update(slots.map((slot) => frame(slot, slot + 1, 0)), origin, TOP, true);
    const spreads = slots.map((slot) => voiceSpread(slot, context.currentTime));
    const offsets = context.sources.slice(sourcesBefore).map((source) => source.offset);
    expect(offsets).toHaveLength(2 * slots.length); // the engine's noise, then the tyres' (another buffer), per car
    expect(new Set(offsets.filter((_, i) => i % 2 === 0)).size).toBe(slots.length);
    expect(new Set(offsets.filter((_, i) => i % 2 === 1)).size).toBe(slots.length);
    expect(offsets.every((offset) => offset > 0 && offset < 2)).toBe(true);
    expect(new Set(spreads.map((spread) => spread.cents)).size).toBe(slots.length);
    expect(spreads.every((spread) => spread.cents !== 0 && Math.abs(spread.cents) <= 20)).toBe(true);
    expect(new Set(spreads.map((spread) => spread.startAt)).size).toBe(slots.length);
    expect(spreads.every((spread) => spread.startAt > context.currentTime)).toBe(true);
  });

  it('makes the engine noise and the tyre noise once per context for the own car and every voice, and not across contexts', () => {
    const { audio, voices, context, audioTuning } = setup();
    audio.start();
    createEngine(audio, audioTuning);
    createScreech(audio, audioTuning);
    voices.update([0, 1, 2, 3, 4, 5, 6].map((slot) => frame(slot, slot + 1, 0)), origin, TOP, true);
    const made = new Set(context.sources.map((source) => source.buffer));
    expect(context.sources).toHaveLength(2 * 8);
    expect(made.size).toBe(2); // the engine's and the tyres' (their seeds differ)
    const engineNoise = context.sources[0].buffer!;
    const tyreNoise = context.sources[1].buffer!;
    expect(engineNoise).not.toBe(tyreNoise);
    expect(context.sources.filter((source) => source.buffer === engineNoise)).toHaveLength(8);
    expect(context.sources.filter((source) => source.buffer === tyreNoise)).toHaveLength(8);

    const other = setup();
    other.audio.start();
    createEngine(other.audio, other.audioTuning);
    createScreech(other.audio, other.audioTuning);
    expect(other.context.sources[0].buffer).not.toBe(engineNoise);
    expect(other.context.sources[1].buffer).not.toBe(tyreNoise);
    expect(Array.from(other.context.sources[0].buffer!.getChannelData(0).slice(0, 64))).toEqual(Array.from(engineNoise.getChannelData(0).slice(0, 64)));
  });

  it('retunes the engine and the tyres of every voice, keeping its pitch spread', () => {
    const { audio, voices, context, audioTuning } = setup();
    audio.start();
    const before = context.oscillators.length;
    voices.update([frame(3, 6, 0)], origin, TOP, true);
    const [saw, square] = context.oscillators.slice(before);
    const filtersBefore = context.filters.length;
    const cents = voiceSpread(3, 0).cents;
    expect(saw.detune.value).toBe(audioTuning.engine.detuneCents + cents);
    audioTuning.engine.detuneCents = 11;
    audioTuning.engine.highpassHertz = 77;
    audioTuning.tyres.q = 7;
    audioTuning.tyres.highpassHertz = 333;
    voices.retune();
    expect(saw.detune.value).toBe(11 + cents);
    expect(square.detune.value).toBe(-11 + cents);
    const highpasses = context.filters.slice(0, filtersBefore).filter((filter) => filter.type === 'highpass').map((filter) => filter.frequency.value);
    expect(highpasses).toContain(77);
    expect(highpasses).toContain(333);
    expect(context.filters.some((filter) => filter.type === 'bandpass' && filter.Q.value === 7)).toBe(true);
  });
});

describe('the listener against the camera', () => {
  // Web Audio puts a source on the listener's right when it lies on the side of forward × up; the drawn picture puts
  // a point right of the middle when the camera's view matrix gives it a positive x.
  const viewed = (camera: Camera, point: [number, number, number]) => {
    const m = viewMatrix(camera);
    const [x, y, z] = point;
    return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
  };
  const heard = (pose: ListenerPose, point: [number, number, number]) => {
    const [dx, dy, dz] = [point[0] - pose.x, point[1] - pose.y, point[2] - pose.z];
    const rightX = pose.forwardY * pose.upZ - pose.forwardZ * pose.upY;
    const rightY = pose.forwardZ * pose.upX - pose.forwardX * pose.upZ;
    const rightZ = pose.forwardX * pose.upY - pose.forwardY * pose.upX;
    return {
      right: dx * rightX + dy * rightY + dz * rightZ,
      ahead: dx * pose.forwardX + dy * pose.forwardY + dz * pose.forwardZ,
      up: dx * pose.upX + dy * pose.upY + dz * pose.upZ,
    };
  };

  it('hears a car right of the picture on the right, ahead in front, for any yaw and a pitched camera', () => {
    for (const yaw of [0, 0.4, Math.PI / 2, 2.5, Math.PI, -Math.PI / 2, -1.2]) {
      for (const pitch of [0, 0.3, -0.25]) {
        const camera: Camera = { position: [4, 1.5, -7], yaw, pitch };
        const pose = listenerPose(camera);
        for (const point of [[10, 0.7, -7], [-3, 0.7, 2], [4, 0.7, -20], [9, 3, 5], [-6, 0.2, -12]] as [number, number, number][]) {
          const [x, y, z] = viewed(camera, point);
          const h = heard(pose, point);
          expect(h.right).toBeCloseTo(x, 4); // the view matrix is single precision
          expect(h.up).toBeCloseTo(y, 4);
          expect(h.ahead).toBeCloseTo(-z, 4);
        }
      }
    }
  });

  it('turned left a car straight ahead of the old view is on the right, turned right on the left', () => {
    const ahead: [number, number, number] = [0, 1.5, -10];
    expect(heard(listenerPose({ position: [0, 1.5, 0], yaw: Math.PI / 2, pitch: 0 }), ahead).right).toBeCloseTo(10);
    expect(heard(listenerPose({ position: [0, 1.5, 0], yaw: -Math.PI / 2, pitch: 0 }), ahead).right).toBeCloseTo(-10);
  });
});
