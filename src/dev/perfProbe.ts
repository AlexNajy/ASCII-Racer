// perf=1: where each frame's JavaScript time goes and, with EXT_disjoint_timer_query_webgl2, each
// GPU pass's time, for `npm run perf`. Only created under the URL parameter, so a normal frame never touches it.

export const PERF_SECTIONS = ['lobby', 'simulation', 'update', 'audio', 'text', 'devInfo', 'scene', 'labels', 'ascii'] as const;
export type PerfSection = (typeof PERF_SECTIONS)[number];
export const GPU_PASSES = ['scene', 'resolve', 'ascii'] as const;
export type GpuPass = (typeof GPU_PASSES)[number];

const MAX_FRAMES = 8192; // kept between two takes; more frames than that are dropped
const MAX_QUERIES = 64; // GPU queries waiting for their results

export interface PerfTake {
  frames: number;
  sections: Record<PerfSection, number[]>; // ms per frame
  total: number[]; // ms per frame, the whole frame callback
  ticks: number[]; // simulation ticks stepped per frame
  gpu: Record<GpuPass, number[]> | null; // ms per frame and pass, null without the extension
  gpuDisjoint: number; // results thrown away because the GPU's clock jumped
}

interface TimerExtension {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

export class PerfProbe {
  private readonly sections = PERF_SECTIONS.map(() => new Float64Array(MAX_FRAMES));
  private readonly total = new Float64Array(MAX_FRAMES);
  private readonly ticks = new Uint16Array(MAX_FRAMES);
  private frames = 0;
  private frameStart = 0;
  private last = 0;
  private open = false;
  private readonly timer: TimerExtension | null;
  private readonly waiting: { query: WebGLQuery; pass: number }[] = [];
  private readonly free: WebGLQuery[] = [];
  private active: { query: WebGLQuery; pass: number } | null = null;
  private gpu: number[][] = GPU_PASSES.map(() => []);
  private gpuFrame = GPU_PASSES.map(() => 0);
  private gpuDisjoint = 0;

  private readonly gl: WebGL2RenderingContext;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExtension | null;
  }

  begin() {
    this.open = this.frames < MAX_FRAMES;
    this.frameStart = this.last = performance.now();
    this.collectGpu();
  }

  lap(section: PerfSection) {
    const now = performance.now();
    if (this.open) this.sections[PERF_SECTIONS.indexOf(section)][this.frames] += now - this.last;
    this.last = now;
  }

  tick() {
    if (this.open) this.ticks[this.frames]++;
  }

  end() {
    this.gpuPass(null);
    if (!this.open) return;
    this.total[this.frames] = performance.now() - this.frameStart;
    this.frames++;
  }

  // Ends the GPU pass being timed and starts `pass` (none with null); one query runs at a time.
  gpuPass(pass: GpuPass | null) {
    const { gl, timer } = this;
    if (!timer) return;
    if (this.active) {
      gl.endQuery(timer.TIME_ELAPSED_EXT);
      this.waiting.push(this.active);
      this.active = null;
    }
    if (pass === null || this.waiting.length >= MAX_QUERIES) return;
    const query = this.free.pop() ?? gl.createQuery();
    if (!query) return;
    gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
    this.active = { query, pass: GPU_PASSES.indexOf(pass) };
  }

  // Results arrive in order a few frames late; each frame's passes are summed once its scene pass comes back.
  private collectGpu() {
    const { gl, timer } = this;
    if (!timer) return;
    const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT) as boolean;
    while (this.waiting.length > 0) {
      const { query, pass } = this.waiting[0];
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break;
      this.waiting.shift();
      const ns = gl.getQueryParameter(query, gl.QUERY_RESULT) as number;
      this.free.push(query);
      if (disjoint) {
        this.gpuDisjoint++;
        continue;
      }
      if (pass === 0 && this.gpuFrame.some((ms) => ms > 0)) this.flushGpuFrame();
      this.gpuFrame[pass] += ns / 1e6;
    }
  }

  private flushGpuFrame() {
    this.gpuFrame.forEach((ms, pass) => this.gpu[pass].push(ms));
    this.gpuFrame = GPU_PASSES.map(() => 0);
  }

  take(): PerfTake {
    const n = this.frames;
    const take: PerfTake = {
      frames: n,
      sections: Object.fromEntries(PERF_SECTIONS.map((name, i) => [name, Array.from(this.sections[i].subarray(0, n))])) as Record<PerfSection, number[]>,
      total: Array.from(this.total.subarray(0, n)),
      ticks: Array.from(this.ticks.subarray(0, n)),
      gpu: this.timer ? (Object.fromEntries(GPU_PASSES.map((name, i) => [name, this.gpu[i]])) as Record<GpuPass, number[]>) : null,
      gpuDisjoint: this.gpuDisjoint,
    };
    for (const section of this.sections) section.fill(0);
    this.total.fill(0);
    this.ticks.fill(0);
    this.frames = 0;
    this.gpu = GPU_PASSES.map(() => []);
    this.gpuDisjoint = 0;
    return take;
  }
}
