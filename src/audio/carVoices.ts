import { TICK_SECONDS } from '../game/clock.ts';
import type { Car } from '../game/car.ts';
import { DRIFT_SLIDE_SPEED, slideSpeed } from '../render/drift.ts';
import {
  buildEngine,
  driveEngine,
  engineSound,
  engineSpeed,
  engineTargets,
  LEVEL_SECONDS,
  retuneEngine,
  SILENCE_SECONDS,
  type EngineGraph,
  type EngineInput,
  type VoiceSpread,
} from './engine.ts';
import { buildScreech, driveScreech, retuneScreech, screechSound, screechTargets, type ScreechGraph, type ScreechInput } from './tyres.ts';
import type { Audio, ContextLike, GainLike, ListenerLike, NodeLike, OscillatorLike, PannerLike, ParamLike } from './audio.ts';
import type { AudioTuning, CarVoiceTuning } from './tuning.ts';

// The other players' cars in a lobby, heard from where they are: each gets the engine and tyre voices of the player's
// own car, through one PannerNode at the car's drawn position, on a bus of their own. The listener is the camera.
//   engine + screech -> panner (equal power, inverse distance) -> gate (the distance cut-off) -> the cars bus
// A voice exists while its car does. Positions and speeds are drawn state, guarded so no non-finite value reaches an
// AudioParam (that throws).

export const BUS = 'cars';
export const POSITION_SECONDS = 0.02; // time constant of the panners' and the listener's glides
const LEAVE_SECONDS = 0.5; // a voice of a car that is gone fades out this long before its nodes are disconnected
const QUIET_SECONDS = 1; // the gate's glide to 0 is over by then (time constant 0.12 s at most)
const NODES_PER_VOICE = 26; // 14 engine, 10 screech, the panner and the gate
// Per slot, so cars built in the same frame at the same note don't add in phase (the own car has none of it): slot s
// starts (s + 1) steps late, its noise (s + 1) steps into the buffers (2 s long), its notes CENTS_STEP apart.
const START_STEP_SECONDS = 0.0025; // 8 slots spread over one period of the 50 Hz idle note
const NOISE_STEP_SECONDS = 0.22;
const CENTS_STEP = 4;

export function voiceSpread(slot: number, time: number): VoiceSpread {
  const step = Math.floor(slot / 2) + 1;
  return {
    startAt: time + (slot + 1) * START_STEP_SECONDS,
    noiseOffset: (slot + 1) * NOISE_STEP_SECONDS,
    cents: (slot % 2 === 0 ? 1 : -1) * step * CENTS_STEP,
  };
}

export interface CarVoiceFrame {
  slot: number;
  x: number; // m, the drawn position
  z: number;
  speed: number; // m/s, signed (negative tail first)
  throttle: number; // 0 to 1
  slide: number; // m/s sideways
}

export interface ListenerPose {
  x: number;
  y: number;
  z: number;
  forwardX: number;
  forwardY: number;
  forwardZ: number;
  upX: number;
  upY: number;
  upZ: number;
}

export function listenerPose(camera: { position: readonly [number, number, number]; yaw: number; pitch: number }): ListenerPose {
  const cosPitch = Math.cos(camera.pitch);
  const sinPitch = Math.sin(camera.pitch);
  const [x, y, z] = camera.position;
  return {
    x,
    y,
    z,
    forwardX: -Math.sin(camera.yaw) * cosPitch,
    forwardY: sinPitch,
    forwardZ: -Math.cos(camera.yaw) * cosPitch,
    upX: Math.sin(camera.yaw) * sinPitch,
    upY: cosPitch,
    upZ: Math.cos(camera.yaw) * sinPitch,
  };
}

const finite = (value: number) => Number.isFinite(value);
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

function poseIsFinite(pose: ListenerPose): boolean {
  return Object.values(pose).every(finite);
}

// How much of the sound a car at this distance keeps after the panner's model: 1 up to maxDistance - fadeMeters,
// falling to 0 at maxDistance.
export function distanceCut(distance: number, tuning: CarVoiceTuning): number {
  if (!finite(distance)) return 0;
  const fade = Math.max(0.001, tuning.fadeMeters);
  return clamp((tuning.maxDistance - distance) / fade, 0, 1);
}

// The panner's inverse model, for tests and the report: gain at a distance before the cut.
export function inverseGain(distance: number, tuning: CarVoiceTuning): number {
  const near = Math.max(0.001, tuning.refDistance);
  const away = clamp(distance, near, Math.max(near, tuning.maxDistance));
  return near / (near + tuning.rolloff * (away - near));
}

// What the pedal would be, read from the car before and after the last tick: a moving car whose speed doesn't fall
// faster than `liftDecel` is on the throttle (coasting and braking lose speed), a standing one isn't. A slide loses
// speed whatever the pedal, so while the car slides the reading stays `last`, the pedal it went in with; so do two
// equal cars, which are no tick (a snapshot, a car just placed).
export function inferThrottle(previous: Car, current: Car, last: number, tuning: CarVoiceTuning): number {
  const now = Math.abs(engineSpeed(current));
  const before = Math.abs(engineSpeed(previous));
  if (!finite(now) || !finite(before) || now < tuning.standingSpeed) return 0;
  const noTick =
    previous.x === current.x &&
    previous.z === current.z &&
    previous.heading === current.heading &&
    previous.velocityX === current.velocityX &&
    previous.velocityZ === current.velocityZ;
  if (noTick || slideSpeed(current) >= DRIFT_SLIDE_SPEED) return last === 1 ? 1 : 0;
  return (now - before) / TICK_SECONDS >= -tuning.liftDecel ? 1 : 0;
}

// The frame of a drawn car for the voices.
export function voiceFrame(slot: number, drawn: Car, throttle: number): CarVoiceFrame {
  return { slot, x: drawn.x, z: drawn.z, speed: engineSpeed(drawn), throttle, slide: slideSpeed(drawn) };
}

interface Voice {
  engine: EngineGraph;
  screech: ScreechGraph;
  panner: PannerLike;
  gate: GainLike;
  cents: number;
  engineTargets: ReturnType<typeof engineTargets>;
  screechTargets: ReturnType<typeof screechTargets>;
  level: number; // the screech level last sent
  gateSent: number;
  until: number; // audio time after which a leaving voice is disposed
  quietAt: number; // audio time from which a voice with its gate shut is no longer driven
}

export interface CarVoices {
  // Once per frame: the cars drawn now (all of them, by slot), the camera's pose, the car's top speed and whether the
  // world is heard. Voices appear and go with the cars; does nothing to the sound while the context isn't running.
  update(cars: readonly CarVoiceFrame[], listener: ListenerPose, topSpeed: number, heard: boolean): void;
  slots(): number[]; // slots with a voice, leaving ones not counted
  gate(slot: number): number; // the gate's last target, -1 without a voice
  leaving(): number;
  describe(): { slot: number; gate: number; x: number; z: number; engineLevel: number; screechLevel: number }[]; // audio=debug
  retune(): void; // every voice takes the tuning again: the engine's, the tyres' and the panners' numbers
  clear(): void; // disposes everything at once
}

// Puts the listener at the pose, gliding unless `jump`. Firefox has no listener params, only the two methods, which
// can't glide.
function placeListener(listener: ListenerLike, pose: ListenerPose, jump: boolean, time: number) {
  const { positionX, positionY, positionZ, forwardX, forwardY, forwardZ, upX, upY, upZ } = listener;
  if (positionX && positionY && positionZ && forwardX && forwardY && forwardZ && upX && upY && upZ) {
    const at = (param: ParamLike, value: number) => (jump ? (param.value = value) : param.setTargetAtTime(value, time, POSITION_SECONDS));
    at(positionX, pose.x);
    at(positionY, pose.y);
    at(positionZ, pose.z);
    at(forwardX, pose.forwardX);
    at(forwardY, pose.forwardY);
    at(forwardZ, pose.forwardZ);
    at(upX, pose.upX);
    at(upY, pose.upY);
    at(upZ, pose.upZ);
    return;
  }
  listener.setPosition?.(pose.x, pose.y, pose.z);
  listener.setOrientation?.(pose.forwardX, pose.forwardY, pose.forwardZ, pose.upX, pose.upY, pose.upZ);
}

export function createCarVoices(audio: Audio, tuning: AudioTuning): CarVoices {
  const voices = new Map<number, Voice>();
  const leaving: Voice[] = [];
  const input: EngineInput = { speed: 0, topSpeed: 0, throttle: 0, brake: 0, previousGear: 0 };
  const slideInput: ScreechInput = { slide: 0, speed: 0 };
  let made: ContextLike | null = null;
  audio.whenReady((_, context) => {
    made = context;
  });

  function build(context: ContextLike, out: GainLike, frame: CarVoiceFrame): Voice {
    const panner = audio.counted(context.createPanner());
    const gate = audio.counted(context.createGain());
    gate.gain.value = 0;
    panner.panningModel = 'equalpower';
    panner.distanceModel = 'inverse';
    applyPanner(panner);
    panner.positionX.value = frame.x;
    panner.positionY.value = tuning.cars.sourceHeight;
    panner.positionZ.value = frame.z;
    panner.connect(gate);
    gate.connect(out);
    const spread = voiceSpread(frame.slot, context.currentTime);
    return {
      engine: buildEngine(context, panner, audio.counted, tuning.engine, spread),
      screech: buildScreech(context, panner, audio.counted, tuning.tyres, spread),
      panner,
      gate,
      cents: spread.cents,
      engineTargets: engineTargets(),
      screechTargets: screechTargets(),
      level: 0,
      gateSent: 0,
      until: 0,
      quietAt: 0,
    };
  }

  function applyPanner(panner: PannerLike) {
    panner.refDistance = Math.max(0.001, tuning.cars.refDistance);
    panner.maxDistance = Math.max(panner.refDistance, tuning.cars.maxDistance);
    panner.rolloffFactor = Math.max(0, tuning.cars.rolloff);
  }

  function dispose(voice: Voice) {
    const nodes: NodeLike[] = [...Object.values(voice.engine), ...Object.values(voice.screech), voice.panner, voice.gate];
    for (const node of nodes) {
      if ('stop' in node) {
        try {
          (node as OscillatorLike).stop(0);
        } catch {
          // already stopped
        }
      }
      node.disconnect();
    }
    audio.released(NODES_PER_VOICE);
  }

  function drive(voice: Voice, frame: CarVoiceFrame, listener: ListenerPose, topSpeed: number, heard: boolean, context: ContextLike) {
    const time = context.currentTime;
    const distance = Math.hypot(frame.x - listener.x, tuning.cars.sourceHeight - listener.y, frame.z - listener.z);
    const target = heard ? distanceCut(distance, tuning.cars) : 0;
    if (target !== voice.gateSent) {
      voice.gate.gain.setTargetAtTime(target, time, heard ? LEVEL_SECONDS : SILENCE_SECONDS);
      voice.gateSent = target;
      voice.quietAt = time + QUIET_SECONDS;
    }
    // Out of range or not heard and faded: nothing to follow until it comes back.
    if (target === 0 && time > voice.quietAt) return;
    voice.panner.positionX.setTargetAtTime(frame.x, time, POSITION_SECONDS);
    voice.panner.positionZ.setTargetAtTime(frame.z, time, POSITION_SECONDS);
    input.speed = frame.speed;
    input.topSpeed = topSpeed;
    input.throttle = frame.throttle;
    input.brake = 0;
    input.previousGear = voice.engineTargets.gear;
    engineSound(input, tuning.engine, voice.engineTargets);
    driveEngine(voice.engine, voice.engineTargets, true, time, tuning.engine);
    slideInput.slide = frame.slide;
    slideInput.speed = Math.abs(frame.speed);
    screechSound(slideInput, tuning.tyres, voice.screechTargets);
    driveScreech(voice.screech, voice.screechTargets, true, voice.screechTargets.level > voice.level, time, tuning.tyres);
    voice.level = voice.screechTargets.level;
  }

  return {
    update(cars, listener, topSpeed, heard) {
      const wanted = new Set<number>();
      for (const frame of cars) if (finite(frame.x) && finite(frame.z)) wanted.add(frame.slot);
      const context = audio.context();
      for (const [slot, voice] of voices) {
        if (wanted.has(slot)) continue;
        voices.delete(slot);
        if (context) {
          voice.gate.gain.setTargetAtTime(0, context.currentTime, SILENCE_SECONDS);
          voice.until = context.currentTime + LEAVE_SECONDS;
          leaving.push(voice);
        } else dispose(voice);
      }
      if (context) {
        for (let i = leaving.length - 1; i >= 0; i--) {
          if (context.currentTime < leaving[i].until) continue;
          dispose(leaving[i]);
          leaving.splice(i, 1);
        }
      }
      if (!context || !made || wanted.size === 0 || !poseIsFinite(listener)) return;
      const out = audio.bus(BUS);
      if (!out) return;
      placeListener(context.listener, listener, voices.size === 0, context.currentTime);
      for (const frame of cars) {
        if (!wanted.has(frame.slot)) continue;
        let voice = voices.get(frame.slot);
        if (!voice) {
          voice = build(made, out, frame);
          voices.set(frame.slot, voice);
        }
        drive(voice, frame, listener, topSpeed, heard, context);
      }
    },
    slots: () => [...voices.keys()],
    gate: (slot) => voices.get(slot)?.gateSent ?? -1,
    leaving: () => leaving.length,
    describe: () =>
      [...voices].map(([slot, voice]) => ({
        slot,
        gate: voice.gate.gain.value,
        x: voice.panner.positionX.value,
        z: voice.panner.positionZ.value,
        engineLevel: voice.engine.level.gain.value,
        screechLevel: voice.screech.level.gain.value,
      })),
    retune() {
      const context = audio.context();
      for (const voice of voices.values()) {
        applyPanner(voice.panner);
        if (!context) continue;
        retuneEngine(voice.engine, tuning.engine, context.currentTime, voice.cents);
        retuneScreech(voice.screech, tuning.tyres, context.currentTime);
      }
    },
    clear() {
      for (const voice of voices.values()) dispose(voice);
      voices.clear();
      for (const voice of leaving.splice(0)) dispose(voice);
    },
  };
}
