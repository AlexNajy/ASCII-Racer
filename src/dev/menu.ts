import type { CarSettings } from '../game/car.ts';
import type { ChaseCameraSettings } from '../render/chaseCamera.ts';
import type { CitySettings } from '../game/city.ts';
import type { AudioStats } from '../audio/audio.ts';
import { RACE_SOUND_KINDS, type RaceSoundKind } from '../audio/raceSounds.ts';
import type { AudioTuning } from '../audio/tuning.ts';
import type { ScatterSettings } from '../render/materials.ts';
import type { SkySettings } from '../render/sky.ts';

// CSS px.
export const CELL_WIDTH_MIN = 4;
export const CELL_WIDTH_MAX = 16;
export const DEFAULT_CELL_WIDTH = 6;
const SOUND_REFRESH_MS = 100;

export const RenderMode = {
  Glyphs: 0,
  Brightness: 1,
  Scene: 2,
  FullResolution: 3,
  Normals: 4,
  NormalTexture: 5,
  CrtScene: 6,
  CrtGlyphs: 7,
  ScreenNormals: 8,
} as const;
export type RenderMode = (typeof RenderMode)[keyof typeof RenderMode];

// What the movement keys and mouse control.
export const Movement = {
  FlyCamera: 0,
  Car: 1,
} as const;
export type Movement = (typeof Movement)[keyof typeof Movement];


export interface DevSettings {
  fovDegrees: number;
  cellWidth: number; // in CSS pixels; the height follows from the character shape
  viewDistance: number; // fog is complete here, and the far plane
  fogStart: number; // fog begins here
  renderMode: RenderMode;
  movement: Movement;
  noclip: boolean; 
  ambient: number; // light every surface gets, from 0 (black) to 1
  lightIntensity: number; // strength of the directional light
  glyphShade: number; // how much of the cell's shade goes into the glyph colour, 0 to 1
  headlightAngle: number; // degrees, the cone's full width
  headlightRange: number; // m
  headlightIntensity: number;
  animationLevels: number; // how many ramp levels animated glyphs move up and down
  animationSeconds: number; // one animation loop
  waveScale: number; // how tightly packed the waves are across cells
  splashChance: number; // share of shore cells splashing at any moment, 0 to 1
  splashSeconds: number; // how long one splash lasts
  supersample: number; // scene samples per cell along each axis, 1 to 4
  coverageDimming: number; // how much a partly covered cell dims by the share covered, 0 to 1
}

export type NumberSetting =
  | 'fovDegrees'
  | 'cellWidth'
  | 'viewDistance'
  | 'fogStart'
  | 'ambient'
  | 'lightIntensity'
  | 'glyphShade'
  | 'headlightAngle'
  | 'headlightRange'
  | 'headlightIntensity'
  | 'animationLevels'
  | 'animationSeconds'
  | 'waveScale'
  | 'splashChance'
  | 'splashSeconds'
  | 'supersample'
  | 'coverageDimming';

export interface SoundDev {
  tuning: AudioTuning;
  onChange(): void;
  stats(): AudioStats;
  play(kind: RaceSoundKind): unknown;
}

export interface DevMenu {
  setInfo(text: string): void;
  isOpen(): boolean;
  // Shows a setting changed from outside the dev menu.
  refresh(key: NumberSetting): void;
}

export function createDevMenu(
  settings: DevSettings,
  citySettings: CitySettings,
  carSettings: CarSettings,
  chaseSettings: ChaseCameraSettings,
  skySettings: SkySettings,
  scatterSettings: Partial<Record<string, ScatterSettings>>,
  onChange: (setting: keyof DevSettings) => void,
  onCityChange: () => void,
  onSkyChange: () => void,
  onToggle: (open: boolean) => void,
  sound: SoundDev,
): DevMenu {
  const panel = document.createElement('div');
  panel.id = 'dev-menu';
  panel.hidden = true;
  document.body.append(panel);

  const title = document.createElement('div');
  title.textContent = 'dev menu  ( ` to close )';
  panel.append(title);

  const info = document.createElement('div');
  info.style.whiteSpace = 'pre-line';
  panel.append(info);

  // Each page is a div; the page dropdown shows one and hides the rest.
  const pageRow = document.createElement('label');
  const pageText = document.createElement('span');
  pageText.textContent = 'Page';
  const pageSelect = document.createElement('select');
  pageRow.append(pageText, pageSelect);
  panel.append(pageRow);
  const pages: HTMLDivElement[] = [];

  function page(name: string): HTMLDivElement {
    const div = document.createElement('div');
    div.className = 'page';
    div.hidden = pages.length > 0;
    const option = document.createElement('option');
    option.textContent = name;
    option.value = String(pages.length);
    pageSelect.append(option);
    pages.push(div);
    panel.append(div);
    return div;
  }

  pageSelect.addEventListener('change', () => {
    pages.forEach((div, index) => (div.hidden = index !== Number(pageSelect.value)));
    // Release keyboard focus so flying keys don't pick options by their first letter.
    pageSelect.blur();
  });

  function slider(
    parent: HTMLElement,
    label: string,
    value: number,
    min: number,
    max: number,
    step: number,
    onInput: (value: number) => void,
  ): (value: number) => void {
    const row = document.createElement('label');
    const text = document.createElement('span');
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    text.textContent = `${label}: ${value}`;
    input.addEventListener('input', () => {
      text.textContent = `${label}: ${input.value}`;
      onInput(Number(input.value));
    });
    row.append(text, input);
    parent.append(row);
    return (shown) => {
      input.value = String(shown);
      text.textContent = `${label}: ${shown}`;
    };
  }

  const refreshers: Partial<Record<NumberSetting, (value: number) => void>> = {};

  function settingSlider(
    parent: HTMLElement,
    label: string,
    key: NumberSetting,
    min: number,
    max: number,
    step: number,
  ) {
    refreshers[key] = slider(parent, label, settings[key], min, max, step, (value) => {
      settings[key] = value;
      onChange(key);
    });
  }

  function citySlider(
    parent: HTMLElement,
    label: string,
    key: keyof CitySettings,
    min: number,
    max: number,
    step: number,
  ) {
    slider(parent, label, citySettings[key], min, max, step, (value) => {
      citySettings[key] = value;
      onCityChange();
    });
  }

  // Read by the car every tick, so no callback is needed.
  function carSlider(
    parent: HTMLElement,
    label: string,
    key: keyof CarSettings,
    min: number,
    max: number,
    step: number,
  ) {
    slider(parent, label, carSettings[key], min, max, step, (value) => (carSettings[key] = value));
  }

  // Read by the chase camera every frame, so no callback is needed.
  function chaseSlider(
    parent: HTMLElement,
    label: string,
    key: keyof ChaseCameraSettings,
    min: number,
    max: number,
    step: number,
  ) {
    slider(parent, label, chaseSettings[key], min, max, step, (value) => (chaseSettings[key] = value));
  }

  function skySlider(
    parent: HTMLElement,
    label: string,
    key: keyof SkySettings,
    min: number,
    max: number,
    step: number,
  ) {
    slider(parent, label, skySettings[key], min, max, step, (value) => {
      skySettings[key] = value;
      onSkyChange();
    });
  }

  const viewPage = page('View');
  const cityPage = page('City');
  const buildingsPage = page('Buildings');
  const lightingPage = page('Lighting');
  const carPage = page('Car');
  const cameraPage = page('Camera');
  const skyPage = page('Sky');
  const animationPage = page('Animation');
  const scatterPage = page('Scatter');
  const soundPage = page('Sound');

  settingSlider(viewPage, 'FOV', 'fovDegrees', 30, 120, 1);
  settingSlider(viewPage, 'Cell width', 'cellWidth', CELL_WIDTH_MIN, CELL_WIDTH_MAX, 1);
  settingSlider(viewPage, 'View distance', 'viewDistance', 5, 1000, 1);
  settingSlider(viewPage, 'Fog start', 'fogStart', 0, 1000, 1);
  settingSlider(viewPage, 'Samples per cell (each axis)', 'supersample', 1, 4, 1);
  settingSlider(viewPage, 'Coverage dimming', 'coverageDimming', 0, 1, 0.05);
  settingSlider(lightingPage, 'Ambient', 'ambient', 0, 1, 0.01);
  settingSlider(lightingPage, 'Directional light', 'lightIntensity', 0, 1, 0.01);
  settingSlider(lightingPage, 'Glyph shade', 'glyphShade', 0, 1, 0.01);
  settingSlider(lightingPage, 'Headlight cone angle (°)', 'headlightAngle', 5, 120, 1);
  settingSlider(lightingPage, 'Headlight range (m)', 'headlightRange', 5, 150, 1);
  settingSlider(lightingPage, 'Headlight intensity', 'headlightIntensity', 0, 5, 0.1);
  carSlider(carPage, 'Acceleration (m/s²)', 'acceleration', 0, 20, 0.5);
  carSlider(carPage, 'Top speed (m/s)', 'topSpeed', 5, 60, 0.5);
  carSlider(carPage, 'Coast decel (m/s²)', 'coastDecel', 0, 10, 0.1);
  carSlider(carPage, 'Turn speed (rad/s)', 'turnSpeed', 0.05, 3, 0.05);
  carSlider(carPage, 'Drift turn speed (rad/s)', 'driftTurnSpeed', 0.1, 6, 0.1);
  carSlider(carPage, 'Drift follow (/s)', 'driftFollow', 0.1, 10, 0.1);
  carSlider(carPage, 'Grip follow (/s)', 'gripFollow', 1, 60, 1);
  carSlider(carPage, 'Traction time (s)', 'tractionTime', 0.05, 2, 0.05);
  carSlider(carPage, 'Regrip speed (m/s)', 'regripSpeed', 0.1, 10, 0.1);
  carSlider(carPage, 'Slip decel (m/s²)', 'slipDecel', 0, 40, 0.5);
  carSlider(carPage, 'Full turn speed (m/s)', 'fullTurnSpeed', 0.5, 20, 0.5);
  carSlider(carPage, 'Wall bounce', 'wallBounce', 0, 1, 0.05);
  chaseSlider(cameraPage, 'Distance (m)', 'distance', 2, 15, 0.1);
  chaseSlider(cameraPage, 'Height (m)', 'height', 0.5, 8, 0.1);
  chaseSlider(cameraPage, 'Look height (m)', 'lookHeight', 0, 3, 0.1);
  chaseSlider(cameraPage, 'Yaw follow (/s)', 'yawFollow', 0.5, 20, 0.5);
  chaseSlider(cameraPage, 'Speed pull back (m)', 'speedPullBack', 0, 6, 0.1);
  chaseSlider(cameraPage, 'Speed FOV boost (°)', 'speedFovBoost', 0, 40, 1);
  chaseSlider(cameraPage, 'Drift travel blend', 'driftTravelBlend', 0, 1, 0.05);
  chaseSlider(cameraPage, 'Wall return (/s)', 'wallReturn', 0.2, 10, 0.1);
  settingSlider(animationPage, 'Levels', 'animationLevels', 0, 5, 0.1);
  settingSlider(animationPage, 'Loop time (s)', 'animationSeconds', 0.5, 20, 0.5);
  settingSlider(animationPage, 'Wave scale', 'waveScale', 0.1, 4, 0.1);
  settingSlider(animationPage, 'Splash chance', 'splashChance', 0, 1, 0.01);
  settingSlider(animationPage, 'Splash time (s)', 'splashSeconds', 0.05, 2, 0.05);
  // One group of sliders per scatter material, read by the scene pass every frame.
  for (const [name, scatter] of Object.entries(scatterSettings)) {
    if (!scatter) continue;
    slider(scatterPage, `${name} square size (m)`, scatter.square, 0.05, 2, 0.05, (value) => (scatter.square = value));
    slider(scatterPage, `${name} patch size (m)`, scatter.patch, 0.5, 20, 0.5, (value) => (scatter.patch = value));
    slider(scatterPage, `${name} patchiness`, scatter.patchiness, 0, 1, 0.05, (value) => (scatter.patchiness = value));
    slider(scatterPage, `${name} smallest square (cells)`, scatter.minCells, 1, 8, 0.5, (value) => (scatter.minCells = value));
  }
  skySlider(skyPage, 'Star count', 'starCount', 0, 10000, 100);
  skySlider(skyPage, 'Star seed', 'starSeed', 1, 1000, 1);
  skySlider(skyPage, 'Lowest star (y)', 'starMinY', 0, 0.9, 0.01);
  skySlider(skyPage, 'Min brightness', 'starMinBrightness', 0, 1, 0.01);
  skySlider(skyPage, 'Brightness power', 'starBrightnessPower', 0.5, 10, 0.1);

  const soundInfo = document.createElement('div');
  soundInfo.style.whiteSpace = 'pre';
  soundPage.append(soundInfo);
  window.setInterval(() => {
    if (panel.hidden || soundPage.hidden) return;
    const { state, masterGain, nodes, rmsDb, peakDb } = sound.stats();
    soundInfo.textContent =
      `context ${state}\nmaster gain ${masterGain.toFixed(3)}\nnodes ${nodes}\n` +
      `level rms ${rmsDb.toFixed(1)} dB  peak ${peakDb.toFixed(1)} dB`;
  }, SOUND_REFRESH_MS);
  const soundTuning = sound.tuning;
  const retune = () => sound.onChange();
  slider(soundPage, 'Volume curve (power)', soundTuning.volumeCurve, 0.5, 3, 0.05, (value) => ((soundTuning.volumeCurve = value), retune()));
  slider(soundPage, 'Top gain', soundTuning.topGain, 0, 1, 0.01, (value) => ((soundTuning.topGain = value), retune()));
  for (const name of Object.keys(soundTuning.busGains)) {
    slider(soundPage, `${name} bus gain`, soundTuning.busGains[name], 0, 2, 0.01, (value) => ((soundTuning.busGains[name] = value), retune()));
  }
  slider(soundPage, 'Blip gain', soundTuning.blipGain, 0, 0.5, 0.01, (value) => (soundTuning.blipGain = value));
  slider(soundPage, 'Blip pitch (Hz)', soundTuning.blipHertz, 200, 2000, 10, (value) => (soundTuning.blipHertz = value));
  // Read by the engine every frame; the few the graph holds apply through the retune.
  const engine = soundTuning.engine;
  const engineSlider = (label: string, key: Exclude<keyof typeof engine, 'gearTops'>, min: number, max: number, step: number) =>
    slider(soundPage, `Engine ${label}`, engine[key], min, max, step, (value) => ((engine[key] = value), retune()));
  engineSlider('gain', 'gain', 0, 1.5, 0.01);
  engineSlider('idle (Hz)', 'idleHertz', 15, 120, 1);
  engineSlider('launch rise (Hz)', 'launchHertz', 0, 80, 1);
  engineSlider('shift point (Hz)', 'shiftHertz', 40, 400, 1);
  engineSlider('max (Hz)', 'maxHertz', 40, 500, 1);
  engine.gearTops.forEach((top, gear) =>
    slider(soundPage, `Engine gear ${gear + 1} top (share of top speed)`, top, 0.05, 1.5, 0.01, (value) => (engine.gearTops[gear] = value)),
  );
  engineSlider('shift hysteresis (share)', 'shiftHysteresis', 0, 0.2, 0.005);
  engineSlider('reverse top (share)', 'reverseTop', 0.05, 1, 0.01);
  engineSlider('idle level', 'idleLevel', 0, 1, 0.01);
  engineSlider('rev level', 'revLevel', 0, 1, 0.01);
  engineSlider('load level', 'loadLevel', 0, 1, 0.01);
  engineSlider('coast share', 'coastShare', 0, 1, 0.01);
  engineSlider('brake cut', 'brakeCut', 0, 1, 0.01);
  engineSlider('coast brightness (× note)', 'coastBrightness', 1, 30, 0.5);
  engineSlider('load brightness (× note)', 'loadBrightness', 1, 40, 0.5);
  engineSlider('min cutoff (Hz)', 'minCutoff', 50, 3000, 10);
  engineSlider('max cutoff (Hz)', 'maxCutoff', 500, 15000, 50);
  engineSlider('resonance (Q, dB)', 'resonance', 0.1, 20, 0.1);
  engineSlider('high-pass (Hz)', 'highpassHertz', 10, 200, 1);
  engineSlider('sawtooth mix', 'sawMix', 0, 1, 0.01);
  engineSlider('square mix', 'squareMix', 0, 1, 0.01);
  engineSlider('sub-octave mix', 'subMix', 0, 1, 0.01);
  engineSlider('detune (cents)', 'detuneCents', 0, 50, 1);
  engineSlider('noise at idle', 'noiseIdle', 0, 0.5, 0.005);
  engineSlider('noise under load', 'noiseLoad', 0, 0.5, 0.005);
  engineSlider('noise band (× note)', 'noiseBand', 1, 30, 0.5);
  engineSlider('idle wobble (cents)', 'wobbleCents', 0, 100, 1);
  engineSlider('wobble fade (share of revs)', 'wobbleFade', 0.01, 1, 0.01);
  engineSlider('wobble rate (Hz)', 'wobbleHertz', 0.5, 20, 0.5);
  const tyres = soundTuning.tyres;
  const tyreSlider = (label: string, key: keyof typeof tyres, min: number, max: number, step: number) =>
    slider(soundPage, `Screech ${label}`, tyres[key], min, max, step, (value) => ((tyres[key] = value), retune()));
  tyreSlider('gain', 'gain', 0, 30, 0.1);
  tyreSlider('starts at slide (m/s)', 'slideStart', 0, 10, 0.1);
  tyreSlider('full at slide (m/s)', 'slideFull', 0.5, 25, 0.1);
  tyreSlider('fade-in curve (power)', 'fadeCurve', 0.25, 4, 0.05);
  tyreSlider('pitch (Hz)', 'hertz', 300, 5000, 10);
  tyreSlider('pitch rise (share)', 'pitchRise', 0, 1, 0.01);
  tyreSlider('second peak (× pitch)', 'spread', 1, 1.5, 0.005);
  tyreSlider('second peak mix', 'spreadMix', 0, 2, 0.01);
  tyreSlider('octave peak mix', 'harmonicMix', 0, 2, 0.01);
  tyreSlider('peak Q', 'q', 1, 100, 0.5);
  tyreSlider('wobble (cents)', 'wobbleCents', 0, 200, 1);
  tyreSlider('wobble rate (Hz)', 'wobbleHertz', 0.5, 30, 0.5);
  tyreSlider('attack (s)', 'attackSeconds', 0.005, 0.5, 0.005);
  tyreSlider('release (s)', 'releaseSeconds', 0.005, 1, 0.005);
  tyreSlider('high-pass (Hz)', 'highpassHertz', 10, 1000, 5);
  const ambience = soundTuning.ambience;
  const ambienceSlider = (label: string, key: keyof typeof ambience, min: number, max: number, step: number) =>
    slider(soundPage, `Hum ${label}`, ambience[key], min, max, step, (value) => ((ambience[key] = value), retune()));
  ambienceSlider('gain', 'gain', 0, 0.5, 0.005);
  ambienceSlider('rumble (Hz)', 'rumbleHertz', 40, 400, 5);
  ambienceSlider('rumble Q', 'rumbleQ', 0.2, 5, 0.1);
  ambienceSlider('rumble mix', 'rumbleMix', 0, 6, 0.05);
  ambienceSlider('air (Hz)', 'airHertz', 300, 6000, 50);
  ambienceSlider('air Q', 'airQ', 0.2, 5, 0.1);
  ambienceSlider('air mix', 'airMix', 0, 3, 0.05);
  ambienceSlider('mains note (Hz)', 'humHertz', 40, 240, 1);
  ambienceSlider('mains mix', 'humMix', 0, 1, 0.01);
  ambienceSlider('mains harmonics mix', 'harmonicMix', 0, 1, 0.01);
  ambienceSlider('slow swell (share)', 'swell', 0, 0.95, 0.01);
  ambienceSlider('air sweep (cents)', 'sweepCents', 0, 1200, 10);
  ambienceSlider('fade time (s)', 'fadeSeconds', 0.05, 3, 0.05);
  ambienceSlider('speed ducking (share)', 'duck', 0, 1, 0.01);
  ambienceSlider('level with the car (share)', 'carShare', 0, 1, 0.01);
  ambienceSlider('high-pass (Hz)', 'highpassHertz', 10, 200, 1);
  const cars = soundTuning.cars;
  const otherCarSlider = (label: string, key: keyof typeof cars, min: number, max: number, step: number) =>
    slider(soundPage, `Other cars ${label}`, cars[key], min, max, step, (value) => ((cars[key] = value), retune()));
  otherCarSlider('reference distance (m)', 'refDistance', 1, 30, 0.5);
  otherCarSlider('rolloff', 'rolloff', 0, 4, 0.05);
  otherCarSlider('silent from (m)', 'maxDistance', 20, 400, 5);
  otherCarSlider('fade over (m)', 'fadeMeters', 1, 100, 1);
  const impacts = soundTuning.impacts;
  const impactSlider = (label: string, key: keyof typeof impacts, min: number, max: number, step: number) =>
    slider(soundPage, `Thud ${label}`, impacts[key], min, max, step, (value) => ((impacts[key] = value), retune()));
  impactSlider('gain', 'gain', 0, 1.5, 0.01);
  impactSlider('min speed (m/s)', 'minSpeed', 0, 10, 0.1);
  impactSlider('full speed (m/s)', 'fullSpeed', 1, 40, 0.5);
  impactSlider('level at min speed', 'minLevel', 0, 1, 0.01);
  impactSlider('level curve (power)', 'levelCurve', 0.25, 4, 0.05);
  impactSlider('body start (Hz)', 'bodyStartHertz', 40, 1000, 5);
  impactSlider('body start lost on soft hits (share)', 'bodyStartSoft', 0, 0.9, 0.01);
  impactSlider('body end (Hz)', 'bodyEndHertz', 20, 300, 1);
  impactSlider('pitch drop (s)', 'pitchSeconds', 0.01, 0.6, 0.01);
  impactSlider('body length (s)', 'bodySeconds', 0.02, 1, 0.01);
  impactSlider('crunch mix', 'crunchMix', 0, 3, 0.01);
  impactSlider('crunch share on soft hits', 'crunchSoftMix', 0, 1, 0.01);
  impactSlider('crunch low (Hz)', 'crunchLowHertz', 100, 5000, 10);
  impactSlider('crunch high (Hz)', 'crunchHighHertz', 100, 10000, 10);
  impactSlider('crunch length (s)', 'crunchSeconds', 0.01, 0.5, 0.01);
  impactSlider('min gap (s)', 'minGapSeconds', 0, 0.5, 0.01);
  impactSlider('max at once', 'maxPlaying', 1, 8, 1);
  impactSlider('mask fade (s)', 'maskSeconds', 0, 2, 0.01);
  impactSlider('mask ratio', 'maskRatio', 0, 3, 0.05);
  impactSlider('same wall (dot)', 'sameWallDot', -1, 1, 0.05);
  impactSlider('always plays above (× last)', 'harderRatio', 1, 4, 0.05);
  impactSlider('high-pass (Hz)', 'highpassHertz', 10, 400, 1);

  const race = soundTuning.race;
  const raceSlider = (label: string, key: keyof typeof race, min: number, max: number, step: number) =>
    slider(soundPage, `Race ${label}`, race[key], min, max, step, (value) => (race[key] = value));
  const playRow = document.createElement('div');
  for (const kind of RACE_SOUND_KINDS) {
    const button = document.createElement('button');
    button.textContent = `play ${kind}`;
    button.addEventListener('click', () => sound.play(kind));
    playRow.append(button);
  }
  soundPage.append(playRow);
  raceSlider('gain', 'gain', 0, 2, 0.01);
  raceSlider('base note (Hz)', 'baseHertz', 200, 1500, 5);
  raceSlider('octave harmonic', 'harmonicMix', 0, 1, 0.01);
  raceSlider('attack (s)', 'attackSeconds', 0.001, 0.05, 0.001);
  raceSlider('beep length (s)', 'beepSeconds', 0.03, 0.6, 0.01);
  raceSlider('beep level', 'beepLevel', 0, 1, 0.01);
  raceSlider('go octaves above beep', 'goOctaves', 0, 2, 0.05);
  raceSlider('go length (s)', 'goSeconds', 0.05, 1.5, 0.01);
  raceSlider('go level', 'goLevel', 0, 1, 0.01);
  raceSlider('checkpoint rise (ratio)', 'checkpointRise', 1, 2, 0.01);
  raceSlider('checkpoint gap (s)', 'checkpointGap', 0, 0.3, 0.005);
  raceSlider('checkpoint note length (s)', 'checkpointSeconds', 0.03, 0.6, 0.01);
  raceSlider('checkpoint level', 'checkpointLevel', 0, 1, 0.01);
  raceSlider('finish gap (s)', 'finishGap', 0.03, 0.4, 0.005);
  raceSlider('finish note length (s)', 'finishSeconds', 0.05, 0.8, 0.01);
  raceSlider('finish last note length (s)', 'finishLastSeconds', 0.1, 1.5, 0.01);
  raceSlider('finish level', 'finishLevel', 0, 1, 0.01);

  function dropdown<K extends 'renderMode' | 'movement'>(
    parent: HTMLElement,
    label: string,
    key: K,
    values: Record<string, DevSettings[K]>,
  ): HTMLSelectElement {
    const row = document.createElement('label');
    const text = document.createElement('span');
    text.textContent = label;
    const select = document.createElement('select');
    for (const [name, value] of Object.entries(values)) {
      const option = document.createElement('option');
      option.textContent = name;
      option.value = String(value);
      option.selected = value === settings[key];
      select.append(option);
    }
    select.addEventListener('change', () => {
      settings[key] = Number(select.value) as DevSettings[K];
      onChange(key);
      // Release keyboard focus so flying keys don't pick options by their first letter.
      select.blur();
    });
    row.append(text, select);
    parent.append(row);
    return select;
  }

  dropdown(viewPage, 'Render mode', 'renderMode', RenderMode);
  dropdown(viewPage, 'Movement', 'movement', Movement);

  const noclipRow = document.createElement('label');
  noclipRow.className = 'checkbox';
  const noclipText = document.createElement('span');
  noclipText.textContent = 'Noclip';
  const noclip = document.createElement('input');
  noclip.type = 'checkbox';
  noclip.checked = settings.noclip;
  noclip.addEventListener('change', () => {
    settings.noclip = noclip.checked;
    onChange('noclip');
    // Release keyboard focus so Space flies up instead of toggling the box.
    noclip.blur();
  });
  noclipRow.append(noclip, noclipText);
  viewPage.append(noclipRow);

  citySlider(cityPage, 'Seed', 'seed', 1, 1000, 1);
  citySlider(cityPage, 'Blocks per side', 'blocksPerSide', 3, 14, 1);
  citySlider(cityPage, 'Block size (m)', 'blockSize', 40, 100, 1);
  citySlider(cityPage, 'Road width (m)', 'roadWidth', 8, 20, 1);
  citySlider(cityPage, 'Avenue width (m)', 'avenueWidth', 8, 40, 1);
  citySlider(cityPage, 'Avenue density', 'avenueDensity', 0, 1, 0.05);
  citySlider(cityPage, 'Centre density', 'centreDensityChance', 0, 1, 0.05);
  citySlider(cityPage, 'Edge density', 'edgeDensityChance', 0, 1, 0.05);
  citySlider(buildingsPage, 'Wall floors ×', 'wallFloors', 0.1, 3, 0.1);
  citySlider(buildingsPage, 'Houses floors ×', 'housesFloors', 0.1, 3, 0.1);
  citySlider(buildingsPage, 'Low density floors ×', 'lowDensityFloors', 0.1, 3, 0.1);
  citySlider(buildingsPage, 'Mid density floors ×', 'midDensityFloors', 0.1, 3, 0.1);
  citySlider(buildingsPage, 'High-rise floors ×', 'highRiseFloors', 0.1, 3, 0.1);
  citySlider(buildingsPage, 'Supermarket floors ×', 'supermarketFloors', 0.1, 3, 0.1);
  citySlider(buildingsPage, 'Ceiling height ×', 'ceilingHeight', 0.5, 2, 0.05);
  citySlider(buildingsPage, 'Mid alley chance', 'midDensityAlleyChance', 0, 1, 0.025);
  citySlider(buildingsPage, 'Mid merge chance', 'midDensityMergeChance', 0, 1, 0.025);
  citySlider(buildingsPage, 'Low empty lot chance', 'lowDensityEmptyChance', 0, 1, 0.025);
  citySlider(buildingsPage, 'Low merge chance', 'lowDensityMergeChance', 0, 1, 0.025);
  citySlider(buildingsPage, 'Low strip mall chance', 'lowDensityStripMallChance', 0, 1, 0.025);
  citySlider(buildingsPage, 'Big house chance', 'housesBigHouseChance', 0, 1, 0.025);
  citySlider(buildingsPage, 'Garage chance', 'housesGarageChance', 0, 1, 0.025);
  citySlider(lightingPage, 'Street light spacing (m)', 'streetLightSpacing', 10, 60, 1);

  window.addEventListener('keydown', (event) => {
    if (event.code !== 'Backquote') return;
    event.preventDefault();
    if (event.repeat) return;
    panel.hidden = !panel.hidden;
    onToggle(!panel.hidden);
  });

  return {
    setInfo(text) {
      if (!panel.hidden) info.textContent = text;
    },
    isOpen: () => !panel.hidden,
    refresh: (key) => refreshers[key]?.(settings[key]),
  };
}
