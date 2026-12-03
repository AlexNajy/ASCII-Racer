import type {
  AnalyserLike,
  BufferLike,
  BufferSourceLike,
  CompressorLike,
  ContextLike,
  FilterLike,
  GainLike,
  NodeLike,
  PannerLike,
  ListenerLike,
  OscillatorLike,
  ParamLike,
} from './audio.ts';

// A stand-in AudioContext for tests: params jump straight to their targets, nodes remember what they connect to.
// Like a real AudioParam, a param throws on a value or a time that isn't finite.

function finiteOrThrow(...values: number[]) {
  for (const value of values) if (!Number.isFinite(value)) throw new TypeError(`non-finite value ${value} for an AudioParam`);
}

export function param(): ParamLike {
  let current = 0;
  const self: ParamLike = {
    get value() {
      return current;
    },
    set value(next: number) {
      finiteOrThrow(next);
      current = next;
    },
    setTargetAtTime(target, time, constant) {
      finiteOrThrow(target, time, constant);
      current = target;
    },
    setValueAtTime(value, time) {
      finiteOrThrow(value, time);
      current = value;
    },
    linearRampToValueAtTime(value, time) {
      finiteOrThrow(value, time);
      current = value;
    },
    exponentialRampToValueAtTime(value, time) {
      finiteOrThrow(value, time);
      current = value;
    },
  };
  return self;
}

// A listener as Chrome and Safari have it (params), and as Firefox has it (only the two methods).
export function paramListener(): ListenerLike {
  return {
    positionX: param(),
    positionY: param(),
    positionZ: param(),
    forwardX: param(),
    forwardY: param(),
    forwardZ: param(),
    upX: param(),
    upY: param(),
    upZ: param(),
  };
}

export class MethodListener implements ListenerLike {
  position = [0, 0, 0];
  orientation = [0, 0, -1, 0, 1, 0];
  setPosition(x: number, y: number, z: number) {
    finiteOrThrow(x, y, z);
    this.position = [x, y, z];
  }
  setOrientation(forwardX: number, forwardY: number, forwardZ: number, upX: number, upY: number, upZ: number) {
    finiteOrThrow(forwardX, forwardY, forwardZ, upX, upY, upZ);
    this.orientation = [forwardX, forwardY, forwardZ, upX, upY, upZ];
  }
}

export class FakeNode implements NodeLike {
  connections: (NodeLike | ParamLike)[] = [];
  disconnected = false;
  connect(destination: NodeLike | ParamLike) {
    this.connections.push(destination);
  }
  disconnect() {
    this.disconnected = true;
  }
}

export class FakeContext implements ContextLike {
  state = 'running';
  time = 1;
  held = false; // a clock that has not started: reads 0 whatever `time` is
  get currentTime() {
    return this.held ? 0 : this.time;
  }
  set currentTime(value: number) {
    this.time = value;
  }
  sampleRate = 48000;
  resumes = 0;
  destination = new FakeNode();
  listener: ListenerLike = paramListener();
  panners: (FakeNode & PannerLike)[] = [];
  oscillators: (FakeNode & OscillatorLike & { startedAt: number })[] = [];
  gains: (FakeNode & GainLike)[] = [];
  filters: (FakeNode & FilterLike)[] = [];
  sources: (FakeNode & BufferSourceLike & { started: boolean; stopped: boolean; offset: number; startedAt: number })[] = [];
  resume() {
    this.resumes++;
    this.state = 'running';
    return Promise.resolve();
  }
  close() {
    this.state = 'closed';
    return Promise.resolve();
  }
  createGain() {
    const node = Object.assign(new FakeNode(), { gain: param() });
    this.gains.push(node);
    return node;
  }
  createDynamicsCompressor(): CompressorLike {
    return Object.assign(new FakeNode(), { threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() });
  }
  createAnalyser(): AnalyserLike {
    return Object.assign(new FakeNode(), { fftSize: 0, getFloatTimeDomainData: () => {} });
  }
  createOscillator() {
    const node = Object.assign(new FakeNode(), {
      type: '',
      frequency: param(),
      detune: param(),
      onended: null as (() => void) | null,
      started: false,
      startedAt: -1,
      start: (when: number) => {
        finiteOrThrow(when);
        node.started = true;
        node.startedAt = when;
      },
      stop: () => {},
    });
    this.oscillators.push(node);
    return node;
  }
  createBiquadFilter() {
    const node = Object.assign(new FakeNode(), { type: '', frequency: param(), detune: param(), Q: param() });
    this.filters.push(node);
    return node;
  }
  createPanner() {
    const node = Object.assign(new FakeNode(), {
      panningModel: 'equalpower',
      distanceModel: 'inverse',
      refDistance: 1,
      maxDistance: 10000,
      rolloffFactor: 1,
      positionX: param(),
      positionY: param(),
      positionZ: param(),
    });
    this.panners.push(node);
    return node;
  }
  createBuffer(channels: number, length: number): BufferLike {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return { getChannelData: (channel) => data[channel] };
  }
  createBufferSource() {
    const node = Object.assign(new FakeNode(), {
      buffer: null as BufferLike | null,
      loop: false,
      loopStart: 0,
      loopEnd: 0,
      started: false,
      stopped: false,
      offset: 0,
      startedAt: -1,
      start: (when: number, offset = 0) => {
        finiteOrThrow(when, offset);
        node.started = true;
        node.startedAt = when;
        node.offset = offset;
      },
      stop: () => {
        node.stopped = true;
      },
    });
    this.sources.push(node);
    return node;
  }
}
