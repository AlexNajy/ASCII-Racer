import './style.css';
import { readUrlParams } from './dev/urlParams.ts';
import { browserContextFactory, createAudio, installGestureStart, installVisibility, shouldBlip } from './audio/audio.ts';
import { ambienceHeard, createAmbience } from './audio/ambience.ts';
import { createCarVoices, inferThrottle, listenerPose, voiceFrame, type CarVoiceFrame } from './audio/carVoices.ts';
import { createEngine, engineHeard, engineSpeed } from './audio/engine.ts';
import { createThuds, hardestImpact } from './audio/impacts.ts';
import { createRaceCues, createRaceSounds, cueShownEvent, observeRace, takeCue } from './audio/raceSounds.ts';
import { createScreech } from './audio/tyres.ts';
import { createAudioTuning } from './audio/tuning.ts';
import { createDevMenu, Movement, RenderMode, type DevSettings } from './dev/menu.ts';
import { advanceClock, capFrameSeconds, createClock, TICK_SECONDS, TICKS_PER_SECOND } from './game/clock.ts';
import { blendCars, createCar, DEFAULT_CAR_SETTINGS, type Car, type CarSettings, type Impact } from './game/car.ts';
import { NO_INPUT } from './game/carInput.ts';
import { readCarInput } from './input/readCarInput.ts';
import { updateFlyCamera } from './render/flyCamera.ts';
import {
  createChaseCamera,
  DEFAULT_CHASE_CAMERA_SETTINGS,
  updateChaseCamera,
  type ChaseCameraSettings,
} from './render/chaseCamera.ts';
import { inset, SETBACK } from './game/buildings.ts';
import { DEFAULT_CITY_SETTINGS, CURB_HEIGHT, subtract, Zone, type CitySettings, type Rect } from './game/city.ts';
import { pushOutOfColliders } from './game/collision.ts';
import { FENCE_HEIGHT } from './game/fences.ts';
import { isLotZone, lotPavements, type LotZone } from './game/lots.ts';
import { POND_RADIUS, POND_SIDES } from './game/park.ts';
import { signalPhase } from './game/signals.ts';
import { generateRoute, type Route } from './game/route.ts';
import { goTick, raceTicks, type Race } from './game/race.ts';
import { decodeLogText, encodeLogText, inputCode, InputRecorder } from './game/inputLog.ts';
import type { LobbyRace } from './game/lobbyRace.ts';
import { addCar, createLobbyWorld, hashLobbyState, lobbyInputs, stepLobbyWorld, type LobbyWorld } from './game/lobbyWorld.ts';
import { LobbyLink } from './app/lobbyLink.ts';
import { LobbyGuest } from './game/lobbyNet.ts';
import { replayInWorld } from './game/replay.ts';
import { createWorld, regenerateCity as regenerateWorldCity, startJunction, startRace, stepWorld, type CityData } from './game/world.ts';
import { DAILY_EPOCH, dailyCitySettings, dailyRace, dayNumber, MS_PER_DAY } from './game/daily.ts';
import { carSettingsFor, cityRoute, enterState, randomCitySeed, seedRoute, unlimitedRoute } from './app/flow.ts';
import { dailyEntry, recordOnChange, resultsOfRecord, startDaily } from './app/dailyFlow.ts';
import { backendConfig, createDailyBackend, ResultsBoard, runNickname } from './app/dailyBackend.ts';
import { sampleBoard } from './dev/sampleBoard.ts';
import type { DailyResults } from './app/dailyResults.ts';
import { copyText } from './app/clipboard.ts';
import { shareLabel, shareText, type ShareFeedback } from './app/share.ts';
import { browserBackend } from './app/dailyBackendBrowser.ts';
import { lobbyTransport } from './app/lobbyChannelBrowser.ts';
import { peerIdFrom } from './app/lobbyMember.ts';
import { GUEST_ENDS, LobbySession, lobbyNetHost, type GuestStatus, type LobbyStatus, type LobbyView } from './app/lobbySession.ts';
import { joinLobbyKey, joinLobbyPaste, type JoinLobbyChange } from './app/joinLobbyMenu.ts';
import { sampleCars, sampleLinks, sampleLobby, samplePeer } from './dev/sampleLobby.ts';
import { sampleRace } from './dev/sampleRace.ts';
import { type BoardRow, LobbyResults, NameMemory, OwnRaceView, ownRaceEvent, raceActive, raceLine, RaceStarts } from './app/lobbyRaceScreen.ts';
import { BOARD_GUEST_HINT, BOARD_HOST_HINT, lobbyAfterRace, lobbyHint, lobbyKey, lobbySettingsChange, type LobbyKey } from './app/lobbyMenu.ts';
import { ownCarShown, watchCamera, watchText } from './app/lobbyWatch.ts';
import { CarCorrections, CarMeshCache, lookVertices, otherCars, type OtherCar } from './render/otherCars.ts';
import { NameLabels, nameOccluders, placeLabels, tagColor, type NameTag, type PlacedLabel } from './hud/nameLabels.ts';
import { meshDebug } from './dev/meshDebug.ts';
import { PerfProbe } from './dev/perfProbe.ts';
import { createDriver, driverInput, type DriverState } from './game/driver.ts';
import { PeerMesh, type PeerLink } from './app/peerMesh.ts';
import { browserConnections, webRtcAvailable } from './app/peerMeshBrowser.ts';
import { lobbyVersionKey } from './game/lobbyVersion.ts';
import {
  dailyTry,
  finishedRecord,
  loadDailyRecord,
  mergeForStore,
  millisecondsToDay,
  newerRecord,
  readableRecord,
  saveDailyRecord,
  settleRecord,
  type DailyRecord,
} from './app/dailyRecord.ts';
import {
  afterLobbyLeft,
  afterTick,
  dailyRacing,
  dailyResults,
  FIRST_OPTION,
  GARAGE,
  giveUp,
  guestLobby,
  hostLobby,
  joinLobbyAt,
  loadingJoinedLobby,
  loadingLobby,
  type LobbyState,
  MENU,
  menuAt,
  moveSelection,
  opensDaily,
  preRace,
  loaded,
  loading,
  pressEnter,
  picksShare,
  FIRST_DAILY_ENTRY,
  pressEscape,
  race as raceState,
  raceFinished,
  selectEntry,
  type GameState,
} from './app/gameState.ts';
import {
  createLobbyClick,
  createLobbyKey,
  createLobbyPaste,
  createLobbyScreen,
  applyLobbyScreen,
  lobbySettingsOf,
  selectLobbyRow,
  type CreateLobbyScreen,
  type CreateLobbyChange,
  type LobbyDraft,
} from './app/createLobbyMenu.ts';
import { defaultLobbySettings, DEFAULT_LOBBY_CHOICES, lobbyCitySettings, LOBBY_BLOCKS, LOBBY_SIZES, serialiseLobbySettings, type LobbySettings } from './game/lobbySettings.ts';
import { randomLobbyCode } from './game/lobbyCode.ts';
import { cycleChoice, GARAGE_ROWS, garageClick, type GarageChange } from './app/garageMenu.ts';
import { pointerCell } from './app/pointer.ts';
import { deadReason, isOwnScriptError, showDeadPage, type DeadReason } from './app/deadPage.ts';
import { DEFAULT_PLAYER_SETTINGS, loadSettings, saveSettings, serialiseSettings, type PlayerSettings } from './app/settings.ts';
import { modifiedKeyOutcome, settingsClick, settingsKey, settingsKeyFromEvent, settingsKeyRepeats, settingsPaste, type SettingsChange } from './app/settingsMenu.ts';
import { asksQuestion, clickAction, ClickRun, drawnScreen, ENTER_CODES, screenDrawn, screenOf } from './app/shownScreen.ts';
import {
  isFullscreen,
  takeMouseMovement,
  toggleFullscreen,
  trackFullscreenKey,
  trackKeyboard,
  trackKeyPress,
  trackMouse,
} from './input/input.ts';
import {
  createColorTarget,
  createRenderTarget,
  deleteColorTarget,
  resizeRenderTarget,
  type ColorTarget,
} from './gl/framebuffer.ts';
import { createProgram } from './gl/shader.ts';
import { identity, multiply, normalize, perspective, rotationY, translation, type Mat4, type Vec3 } from './math/mat4.ts';
import { viewMatrix, type Camera } from './render/camera.ts';
import { flightPath, flightPose } from './render/menuFlight.ts';
import { createGlyphAtlas } from './render/glyphs.ts';
import { cellGrid } from './render/cellGrid.ts';
import { createHudTexture, uploadHud } from './hud/hudTexture.ts';
import { drawHud, END_RACE_QUESTION, GIVE_UP_QUESTION, giveUpShown, type Rect as HudRect } from './hud/hud.ts';
import { routeGuidance } from './hud/guidance.ts';
import { createMinimap, type MinimapMarker } from './hud/minimap.ts';
import { drawFinishScreen, finishLayout } from './hud/finishScreen.ts';
import { drawGarageScreen, garageLayout, garageRowAt } from './hud/garageScreen.ts';
import { drawLoadingScreen } from './hud/loadingScreen.ts';
import { drawMenuScreen, menuEntryAt, menuLayout } from './hud/menuScreen.ts';
import { dailyResultsLayout, drawDailyResultsScreen, drawPreRaceScreen } from './hud/dailyScreens.ts';
import { createLobbyLayout, createLobbyRowAt, drawCreateLobbyScreen } from './hud/createLobbyScreen.ts';
import { drawJoinLobbyScreen } from './hud/joinLobbyScreen.ts';
import { lobbyPanelSize, type LobbyHudValues } from './hud/lobbyHud.ts';
import { drawSettingsScreen, settingsLayout, settingsRowAt } from './hud/settingsScreen.ts';
import { drawTestCard } from './hud/testCard.ts';
import { printableRows, TextGrid } from './hud/textGrid.ts';
import { ANIMATED_MATERIALS, EDGE_MATERIALS, SCATTER_MATERIALS, STROKE_MATERIALS, STROKE_ROW, SCATTER_SETTINGS, scatterParams, GLYPH_RAMPS, MATERIAL, RAMP_LENGTH, type Material } from './render/materials.ts';
import { createSignalTexture, updateSignalTexture } from './render/signalTexture.ts';
import { box, flatDisc, FLOATS_PER_VERTEX, withMaterial, withSideColor, withSideMaterial } from './render/shapes.ts';
import { windowStyleParams } from './render/models/facade.ts';
import { streetLightVertices } from './render/models/street/streetLight.ts';
import { stopSignVertices } from './render/models/street/stopSign.ts';
import { trafficLightVertices } from './render/models/street/trafficLight.ts';
import type { CarShape } from './render/models/car.ts';
import { carColor, type CarColor } from './render/models/palettes.ts';
import {
  GARAGE_AMBIENT,
  GARAGE_CAMERA,
  GARAGE_LIGHT_DIRECTION,
  GARAGE_LIGHT_INTENSITY,
  garageFieldOfView,
  garageFloorVertices,
  garageHeading,
} from './render/garage.ts';
import { routeGateVertices } from './render/models/gate.ts';
import { DEFAULT_SKY_SETTINGS, FLOATS_PER_STAR, starVertices, type SkySettings } from './render/sky.ts';
import { headlight, HEADLIGHT_SOFT_EDGE } from './render/headlights.ts';
import { burst, createParticles, FLOATS_PER_PARTICLE, MAX_PARTICLES, particleVertices, updateParticles, type ParticleKind } from './render/particles.ts';
import { debrisOrigin } from './render/debrisOrigin.ts';
import { createGround, pavementRects } from './render/ground.ts';
import { DRIFT_SLIDE_SPEED, rearWheels, slideSpeed } from './render/drift.ts';
import vertexSource from './shaders/triangle.vert.glsl?raw';
import fragmentSource from './shaders/triangle.frag.glsl?raw';
import fullscreenVertexSource from './shaders/fullscreen.vert.glsl?raw';
import asciiFragmentSource from './shaders/ascii.frag.glsl?raw';
import crtFragmentSource from './shaders/crt.frag.glsl?raw';
import resolveFragmentSource from './shaders/resolve.frag.glsl?raw';
import skyVertexSource from './shaders/sky.vert.glsl?raw';
import skyFragmentSource from './shaders/sky.frag.glsl?raw';
import particleVertexSource from './shaders/particle.vert.glsl?raw';
import particleFragmentSource from './shaders/particle.frag.glsl?raw';

const canvas = document.getElementById('game') as HTMLCanvasElement;
const gl = canvas.getContext('webgl2', { antialias: false });
// A page that can't draw shows its line and stops for good: no frames, no simulation, no input, no sound, no lobby.
// A lost context is not restored. The console keeps the real error.
let dead = false;
let started = false; // the frame loop runs: a throw in it costs that frame only
let stopGame = () => {};
function die(reason: DeadReason) {
  if (dead) return;
  dead = true;
  showDeadPage(reason);
  try {
    document.exitPointerLock?.();
  } catch {
    // The line is up either way.
  }
  stopGame();
}
window.addEventListener('error', (event) => {
  if (!started && isOwnScriptError(event.filename, location.origin)) die(deadReason({ webgl2: !!gl, contextLost: gl?.isContextLost() ?? false }));
});
// First in the capture phase on window, so no handler of the game sees input on a dead page.
for (const type of ['keydown', 'keyup', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'mousemove', 'wheel']) {
  window.addEventListener(type, (event) => dead && event.stopImmediatePropagation(), { capture: true });
}
canvas.addEventListener('webglcontextlost', () => die('lost'));
if (!gl) {
  die('noWebGL2');
  throw new Error('WebGL2 not supported');
}

const program = createProgram(gl, vertexSource, fragmentSource);
const modelViewLocation = gl.getUniformLocation(program, 'u_modelView');
const normalMatrixLocation = gl.getUniformLocation(program, 'u_normalMatrix');
const projectionLocation = gl.getUniformLocation(program, 'u_projection');
const fogColorLocation = gl.getUniformLocation(program, 'u_fogColor');
const fogStartLocation = gl.getUniformLocation(program, 'u_fogStart');
const fogEndLocation = gl.getUniformLocation(program, 'u_fogEnd');
const showNormalsLocation = gl.getUniformLocation(program, 'u_showNormals');
const lightDirectionLocation = gl.getUniformLocation(program, 'u_lightDirection');
const lightIntensityLocation = gl.getUniformLocation(program, 'u_lightIntensity');
const ambientLocation = gl.getUniformLocation(program, 'u_ambient');
const modelLocation = gl.getUniformLocation(program, 'u_model');
const headlightPositionLocation = gl.getUniformLocation(program, 'u_headlightPosition');
const headlightDirectionLocation = gl.getUniformLocation(program, 'u_headlightDirection');
const headlightOuterCosLocation = gl.getUniformLocation(program, 'u_headlightOuterCos');
const headlightInnerCosLocation = gl.getUniformLocation(program, 'u_headlightInnerCos');
const headlightRangeLocation = gl.getUniformLocation(program, 'u_headlightRange');
const headlightIntensityLocation = gl.getUniformLocation(program, 'u_headlightIntensity');
const positionLocation = gl.getAttribLocation(program, 'a_position');
const colorLocation = gl.getAttribLocation(program, 'a_color');
const normalLocation = gl.getAttribLocation(program, 'a_normal');
const emissionLocation = gl.getAttribLocation(program, 'a_emission');
const idLocation = gl.getAttribLocation(program, 'a_id');
const materialLocation = gl.getAttribLocation(program, 'a_material');
const facadeUvLocation = gl.getAttribLocation(program, 'a_facadeUv');
const facadeLocation = gl.getAttribLocation(program, 'a_facade');
const windowStylesLocation = gl.getUniformLocation(program, 'u_windowStyles');
const windowLitMaterialLocation = gl.getUniformLocation(program, 'u_windowLitMaterial');
const windowDarkMaterialLocation = gl.getUniformLocation(program, 'u_windowDarkMaterial');
const beaconOnLocation = gl.getUniformLocation(program, 'u_beaconOn');
const brakingLocation = gl.getUniformLocation(program, 'u_braking');
const nextGateLocation = gl.getUniformLocation(program, 'u_nextGate');
const gatePulseLocation = gl.getUniformLocation(program, 'u_gatePulse');
const signalsTextureLocation = gl.getUniformLocation(program, 'u_signals');
const sceneScatterMaterialsLocation = gl.getUniformLocation(program, 'u_scatterMaterials');
const scatterParamsLocation = gl.getUniformLocation(program, 'u_scatterParams');
const supersampleLocation = gl.getUniformLocation(program, 'u_supersample');

interface Mesh {
  vao: WebGLVertexArrayObject;
  buffer: WebGLBuffer;
  vertexCount: number;
}

function uploadMesh(vertices: number[]): Mesh {
  const vao = gl!.createVertexArray();
  gl!.bindVertexArray(vao);

  const buffer = gl!.createBuffer();
  gl!.bindBuffer(gl!.ARRAY_BUFFER, buffer);
  gl!.bufferData(gl!.ARRAY_BUFFER, new Float32Array(vertices), gl!.STATIC_DRAW);

  const stride = FLOATS_PER_VERTEX * 4;
  gl!.enableVertexAttribArray(positionLocation);
  gl!.vertexAttribPointer(positionLocation, 3, gl!.FLOAT, false, stride, 0);
  gl!.enableVertexAttribArray(colorLocation);
  gl!.vertexAttribPointer(colorLocation, 3, gl!.FLOAT, false, stride, 3 * 4);
  gl!.enableVertexAttribArray(normalLocation);
  gl!.vertexAttribPointer(normalLocation, 3, gl!.FLOAT, false, stride, 6 * 4);
  gl!.enableVertexAttribArray(emissionLocation);
  gl!.vertexAttribPointer(emissionLocation, 1, gl!.FLOAT, false, stride, 9 * 4);
  gl!.enableVertexAttribArray(idLocation);
  gl!.vertexAttribPointer(idLocation, 1, gl!.FLOAT, false, stride, 10 * 4);
  gl!.enableVertexAttribArray(materialLocation);
  gl!.vertexAttribPointer(materialLocation, 1, gl!.FLOAT, false, stride, 11 * 4);
  gl!.enableVertexAttribArray(facadeUvLocation);
  gl!.vertexAttribPointer(facadeUvLocation, 2, gl!.FLOAT, false, stride, 12 * 4);
  gl!.enableVertexAttribArray(facadeLocation);
  gl!.vertexAttribPointer(facadeLocation, 2, gl!.FLOAT, false, stride, 14 * 4);

  gl!.bindVertexArray(null);
  return { vao, buffer, vertexCount: vertices.length / FLOATS_PER_VERTEX };
}

function deleteMesh(mesh: Mesh) {
  gl!.deleteBuffer(mesh.buffer);
  gl!.deleteVertexArray(mesh.vao);
}

// The player's car, rebuilt whenever the garage's choice changes.
let carMesh: Mesh | null = null;
let carMeshChoice = '';
function updateCarMesh(): Mesh {
  const choice = `${playerSettings.carShape} ${playerSettings.carColor}`;
  if (!carMesh || choice !== carMeshChoice) {
    if (carMesh) deleteMesh(carMesh);
    carMesh = uploadMesh(lookVertices(playerSettings.carShape, carColor(playerSettings.carColor)));
    carMeshChoice = choice;
  }
  return carMesh;
}
const garageFloorMesh = uploadMesh(garageFloorVertices());
// Other players' cars in a lobby: one mesh per (shape, colour) in use.
const otherCarMeshes = new CarMeshCache<Mesh>((shape, color) => uploadMesh(lookVertices(shape, color)), deleteMesh);

const skyProgram = createProgram(gl, skyVertexSource, skyFragmentSource);
const skyViewRotationLocation = gl.getUniformLocation(skyProgram, 'u_viewRotation');
const skyProjectionLocation = gl.getUniformLocation(skyProgram, 'u_projection');
const skyMaterialLocation = gl.getUniformLocation(skyProgram, 'u_material');
const skyCellsLocation = gl.getUniformLocation(skyProgram, 'u_cells');
const skyPointSizeLocation = gl.getUniformLocation(skyProgram, 'u_pointSize');
const skySettings: SkySettings = { ...DEFAULT_SKY_SETTINGS };
let starCount = 0;
const starBuffer = gl.createBuffer();
const starVao = gl.createVertexArray();
gl.bindVertexArray(starVao);
gl.bindBuffer(gl.ARRAY_BUFFER, starBuffer);
const starDirectionLocation = gl.getAttribLocation(skyProgram, 'a_direction');
const starColorLocation = gl.getAttribLocation(skyProgram, 'a_color');
gl.enableVertexAttribArray(starDirectionLocation);
gl.vertexAttribPointer(starDirectionLocation, 3, gl.FLOAT, false, FLOATS_PER_STAR * 4, 0);
gl.enableVertexAttribArray(starColorLocation);
gl.vertexAttribPointer(starColorLocation, 3, gl.FLOAT, false, FLOATS_PER_STAR * 4, 3 * 4);
gl.bindVertexArray(null);

function uploadStars() {
  const stars = starVertices(skySettings);
  starCount = stars.length / FLOATS_PER_STAR;
  gl!.bindBuffer(gl!.ARRAY_BUFFER, starBuffer);
  gl!.bufferData(gl!.ARRAY_BUFFER, new Float32Array(stars), gl!.STATIC_DRAW);
}
uploadStars();

const particleProgram = createProgram(gl, particleVertexSource, particleFragmentSource);
const particleViewLocation = gl.getUniformLocation(particleProgram, 'u_view');
const particleProjectionLocation = gl.getUniformLocation(particleProgram, 'u_projection');
const particleFogColorLocation = gl.getUniformLocation(particleProgram, 'u_fogColor');
const particleFogStartLocation = gl.getUniformLocation(particleProgram, 'u_fogStart');
const particleFogEndLocation = gl.getUniformLocation(particleProgram, 'u_fogEnd');
const particleCellsLocation = gl.getUniformLocation(particleProgram, 'u_cells');
const particlePointSizeLocation = gl.getUniformLocation(particleProgram, 'u_pointSize');
const particles = createParticles();
// Sized once for the most particles there can be; each frame only overwrites the part in use.
const particleBuffer = gl.createBuffer();
const particleVao = gl.createVertexArray();
gl.bindVertexArray(particleVao);
gl.bindBuffer(gl.ARRAY_BUFFER, particleBuffer);
gl.bufferData(gl.ARRAY_BUFFER, MAX_PARTICLES * FLOATS_PER_PARTICLE * 4, gl.DYNAMIC_DRAW);
const particlePositionLocation = gl.getAttribLocation(particleProgram, 'a_position');
const particleColorLocation = gl.getAttribLocation(particleProgram, 'a_color');
const particleMaterialLocation = gl.getAttribLocation(particleProgram, 'a_material');
gl.enableVertexAttribArray(particlePositionLocation);
gl.vertexAttribPointer(particlePositionLocation, 3, gl.FLOAT, false, FLOATS_PER_PARTICLE * 4, 0);
gl.enableVertexAttribArray(particleColorLocation);
gl.vertexAttribPointer(particleColorLocation, 3, gl.FLOAT, false, FLOATS_PER_PARTICLE * 4, 3 * 4);
gl.enableVertexAttribArray(particleMaterialLocation);
gl.vertexAttribPointer(particleMaterialLocation, 1, gl.FLOAT, false, FLOATS_PER_PARTICLE * 4, 6 * 4);
gl.bindVertexArray(null);
const DEBRIS: ParticleKind = { color: [1, 0.9, 0.7], material: MATERIAL.debris, life: 1.5, spread: 0.8, gravity: 1, drag: 0.2 };
const DRIFT_SPARKS: ParticleKind = { color: [0.9, 0.9, 0.9], material: MATERIAL.driftSpark, life: 0.7, spread: 0.6, gravity: 1, drag: 0.3 };
const DEBRIS_MIN_SPEED = 3; // m/s into a wall, softer bumps throw nothing
const DEBRIS_PER_SPEED = 6; // particles per m/s into the wall
const DEBRIS_SPEED_SHARE = 0.5; // debris flies off at up to this share of the impact speed
const DEBRIS_HEIGHT = 0.7; // m, about the bumper

// Other players' cars throw nothing once this many particles are alive, so the own car's always have room.
const OTHER_CARS_PARTICLE_LIMIT = MAX_PARTICLES - 600;

// Debris flies back off the wall from where the car touched it, more and faster the harder it hit.
function crashDebris(impact: Impact, car: Car = world.car, limit = MAX_PARTICLES) {
  const { speed, normalX, normalZ } = impact;
  if (speed < DEBRIS_MIN_SPEED) return;
  const [x, z] = debrisOrigin(car, impact);
  const contact: Vec3 = [x, DEBRIS_HEIGHT, z];
  const count = Math.round(speed * DEBRIS_PER_SPEED);
  burst(particles, DEBRIS, contact, [normalX, 0, normalZ], count, speed * DEBRIS_SPEED_SHARE, limit);
}

const DRIFT_PARTICLES_PER_SLIDE_SPEED = 0.25; // per wheel per tick, per m/s sideways
const DRIFT_PARTICLE_SPEED_SHARE = 0.6; // particles fly up at up to this share of the slide speed

// Bursts from the bottom of the rear tyres while sliding, like crash debris: more and faster the harder the slide.
function driftParticles(car: Car = world.car, limit = MAX_PARTICLES) {
  const slide = slideSpeed(car);
  if (slide <= DRIFT_SLIDE_SPEED) return;
  const count = Math.max(1, Math.round(slide * DRIFT_PARTICLES_PER_SLIDE_SPEED));
  for (const [x, z] of rearWheels(car)) {
    burst(particles, DRIFT_SPARKS, [x, 0, z], [0, 1, 0], count, slide * DRIFT_PARTICLE_SPEED_SHARE, limit);
  }
}

function slab(rect: Rect, bottom: number, top: number, color: Vec3): number[] {
  return box([rect.minX, bottom, rect.minZ], [rect.maxX, top, rect.maxZ], color);
}

const ROAD_COLOR: Vec3 = [0.2, 0.2, 0.2];
const CONCRETE_COLOR: Vec3 = [0.42, 0.42, 0.42];
const GRASS_COLOR: Vec3 = [0.2, 0.45, 0.15];

// What each block's ground is made of. With `sidewalk`, the setback in front of the buildings is concrete and the
// ground sits inside it. Lot zones (game/lots.ts) are not here: a car park at road level inside a sidewalk with an entrance.
const ZONE_SURFACES: Record<Exclude<Zone, LotZone>, { material: Material; color: Vec3; sidewalk?: boolean }> = {
  [Zone.LowDensity]: { material: 'concrete', color: CONCRETE_COLOR },
  [Zone.MidDensity]: { material: 'concrete', color: CONCRETE_COLOR },
  [Zone.HighRise]: { material: 'concrete', color: CONCRETE_COLOR },
  [Zone.Houses]: { material: 'grass', color: GRASS_COLOR, sidewalk: true },
  [Zone.Park]: { material: 'grass', color: GRASS_COLOR },
  [Zone.Plaza]: { material: 'concrete', color: CONCRETE_COLOR },
};

const WINDOW_STYLE_PARAMS = windowStyleParams();
const BEACON_CYCLE_TICKS = 2 * TICKS_PER_SECOND;
const BEACON_ON_TICKS = TICKS_PER_SECOND / 2;
// The next gate breathes between GATE_PULSE_MIN and full glow, brightest on whole cycles of the tick.
const GATE_PULSE_TICKS = 2 * TICKS_PER_SECOND;
const GATE_PULSE_MIN = 0.7;
const POND_COLOR: Vec3 = [0.15, 0.3, 0.6];
const FENCE_COLOR: Vec3 = [0.45, 0.35, 0.25];

function buildCityMeshes({ city, layout, driveways, models, fences, streetLights, intersections }: CityData): Mesh[] {
  const { buildings } = layout;
  const { trafficLights, stopSigns } = intersections;
  const road = uploadMesh(withMaterial(slab(city.bounds, -0.1, 0, ROAD_COLOR), MATERIAL.defaultRoad));
  // Raised slightly so the paint doesn't fight the road surface for depth.
  const markings = uploadMesh(
    withMaterial(city.markings.flatMap((marking) => slab(marking, 0, 0.02, [1, 1, 1])), MATERIAL.roadMarkings),
  );
  const curb = (vertices: number[]) =>
    withSideColor(withSideMaterial(withMaterial(vertices, MATERIAL.concrete), MATERIAL.defaultCurbSide), CONCRETE_COLOR);
  const pavements = uploadMesh(
    city.blocks.flatMap((block) => {
      const { rect, zone } = block;
      if (isLotZone(zone)) return curb(lotPavements(block, buildings).flatMap((r) => slab(r, 0, CURB_HEIGHT, CONCRETE_COLOR)));
      const surface = ZONE_SURFACES[zone];
      const { material, color, sidewalk } = surface;
      if (!sidewalk) {
        const vertices = slab(rect, 0, CURB_HEIGHT, color);
        return withSideColor(withSideMaterial(withMaterial(vertices, MATERIAL[material]), MATERIAL.defaultCurbSide), CONCRETE_COLOR);
      }
      // Raised slightly so the ground doesn't fight the sidewalk under it for depth.
      // Driveways are holes in it, where the sidewalk shows through.
      const ground = subtract(inset(rect, SETBACK), driveways).flatMap((r) => slab(r, CURB_HEIGHT, CURB_HEIGHT + 0.02, color));
      return [...curb(slab(rect, 0, CURB_HEIGHT, CONCRETE_COLOR)), ...withMaterial(ground, MATERIAL[material])];
    }),
  );
  const wall = uploadMesh(
    curb([
      ...city.wallPavement.flatMap((strip) => slab(strip, 0, CURB_HEIGHT, CONCRETE_COLOR)),
      ...city.wall.flatMap(({ rect }) => slab(rect, 0, CURB_HEIGHT, CONCRETE_COLOR)),
    ]),
  );
  // Everything on the lots in one mesh, with corners already in world position, so it draws in a single call.
  const modelMesh = uploadMesh(models.vertices);
  // Nothing reads them after the upload, and they were most of the page's heap.
  models.vertices = [];
  const fenceMesh = uploadMesh(
    withMaterial(
      fences.flatMap((rect) => slab(rect, CURB_HEIGHT, CURB_HEIGHT + FENCE_HEIGHT, FENCE_COLOR)),
      MATERIAL.default,
    ),
  );
  const ponds = uploadMesh(
    withMaterial(
      city.blocks
        .filter(({ zone }) => zone === Zone.Park)
        .flatMap(({ rect }) => {
          const centre: Vec3 = [(rect.minX + rect.maxX) / 2, CURB_HEIGHT + 0.02, (rect.minZ + rect.maxZ) / 2];
          return flatDisc(centre, POND_RADIUS, POND_SIDES, POND_COLOR);
        }),
      MATERIAL.water,
    ),
  );
  const lights = uploadMesh(streetLights.flatMap(streetLightVertices));
  const signals = uploadMesh([
    ...trafficLights.flatMap((light) => trafficLightVertices(light)),
    ...stopSigns.flatMap((sign) => stopSignVertices(sign)),
  ]);
  return [road, markings, pavements, wall, modelMesh, fenceMesh, ponds, lights, signals];
}

const citySettings: CitySettings = { ...DEFAULT_CITY_SETTINGS };
const carSettings: CarSettings = { ...DEFAULT_CAR_SETTINGS };
const chaseSettings: ChaseCameraSettings = { ...DEFAULT_CHASE_CAMERA_SETTINGS };

const urlParams = readUrlParams(window.location.search, (message) => console.warn(message));
const probe = urlParams.perf ? new PerfProbe(gl) : null;
// Shots pin the clock: next= seconds (SHOT_NEXT_SECONDS without it) before the day after day= (day 0 without it).
const SHOT_NEXT_SECONDS = 5 * 3600 + 12 * 60 + 44;
const pinnedNow = urlParams.shot ? DAILY_EPOCH + ((urlParams.day ?? 0) + 1) * MS_PER_DAY - (urlParams.next ?? SHOT_NEXT_SECONDS) * 1000 : null;
// App flow: the daily's day and the countdown to the next one read the browser clock, never the simulation.
function now(): number {
  return pinnedNow ?? Date.now();
}
// The city is today's daily one, day= another day's, seed= any seed.
citySettings.seed = urlParams.seed ?? dailyRace(urlParams.day ?? dayNumber(now())).seed;
if (urlParams.blocks !== null) citySettings.blocksPerSide = urlParams.blocks;
// Even reaching localStorage can throw; loadSettings and saveSettings catch it. Shots run with the defaults and
// never write, so every load gives the same picture.
const storage = () => window.localStorage;
let playerSettings: PlayerSettings = urlParams.shot ? { ...DEFAULT_PLAYER_SETTINGS } : loadSettings(storage);
// The daily's try, in memory and, where it can be, in storage; a load with a parameter that changes races, their
// clock or shows a daily screen (urlParams.dailyStorage) neither reads nor writes it. A try that was started before
// this page loaded never finished.
let dailyRecord: DailyRecord | null = null;
// The stored try may have changed in another tab, or be gone; the one that says more wins.
function knownDaily(): DailyRecord | null {
  const today = dayNumber(now());
  const stored = urlParams.dailyStorage ? loadDailyRecord(storage) : null;
  return newerRecord(readableRecord(dailyRecord, today), readableRecord(stored, today));
}
// Read again just before writing; a record that says less than the known one is refused, and memory follows it.
function storeDaily(record: DailyRecord) {
  const kept = mergeForStore(knownDaily(), record, dayNumber(now()));
  dailyRecord = kept;
  if (urlParams.dailyStorage && kept === record) saveDailyRecord(storage, kept);
}
function latestDaily() {
  const latest = settleRecord(knownDaily());
  if (latest && latest !== dailyRecord) storeDaily(latest);
}
latestDaily();
// The daily's server, only in a build that has one and on a load that may store the try: nothing else signs in or
// sends anything. supabase-js loads the first time the daily is opened.
const backendSettings = backendConfig(import.meta.env, urlParams.dailyStorage);
const backendBrowser = backendSettings && browserBackend(backendSettings);
const dailyBackend = createDailyBackend(backendSettings, () => ({
  ...backendBrowser!,
  record: knownDaily,
  write: (record) => {
    storeDaily(record);
    if (gameState.kind === 'dailyResults') changeState(resultsOfRecord(gameState, dailyRecord));
    if (record.sent?.status === 'stored') resultsBoard?.stored(record.day);
  },
  nickname: () => playerSettings.nickname,
  log: (message) => console.log(message),
  today: () => dayNumber(now()),
  attemptStarted: (day) => resultsBoard?.stored(day),
}));
// The daily results' leaderboard, fetched while the results are open; a board that changes redraws the whole text
// layer, as its layout may differ.
const resultsBoard =
  backendBrowser &&
  new ResultsBoard({
    fetch: (day) => backendBrowser.results(day),
    timer: backendBrowser.timer,
    changed: () => {
      if (urlParams.hud !== 'test') hud.clear();
    },
  });
// Lobbies: at most one session, over the app's one supabase-js client, so only with a backend configuration (none
// in the default build, on dev URL loads or in shots: then nothing is requested and a lobby is offline).
const lobbyPeer = peerIdFrom(() => crypto.getRandomValues(new Uint32Array(1))[0]);
const lobbyChannels = backendBrowser && lobbyTransport(backendBrowser.client, lobbyPeer);
let lobbySession: LobbySession | null = null;
let lobbyChanged = false; // the session's view changed; read in the frame loop
// The direct links to the other members, with the session; none without WebRTC.
let lobbyMesh: PeerMesh | null = null;
let meshEpoch = 0;
const lobbyMeshDebug = urlParams.lobbyDebug ? meshDebug() : null;
// The input read on the last tick, for the brake lights and the engine.
let carInput = NO_INPUT;
// The lobby's simulation while in the lobby state; lobby=debug can make it lose outgoing input packets.
let lobbyLink: LobbyLink | null = null;
let lobbyHardest: Impact | null = null; // the hardest impact of the lobby steps since the last frame
const carCorrections = new CarCorrections(); // other cars' jumps when a guest's prediction is replayed
// A held shot's lobby (tick=): the player in slot 0 and, with members=, the sample guests' cars standing round it, or
// with lobbyrace= a held race (and who raced it).
let heldLobby: { world: LobbyWorld; slots: (string | null)[]; racePeers: (string | null)[] } | null = null;
// A lobby race on screen: the player's own part as a single player race, the start the camera cuts at, the names
// seen in the lobby and the results board of the confirmed race.
const ownRace = new OwnRaceView();
const raceStarts = new RaceStarts();
const memberNames = new NameMemory();
const lobbyResults = new LobbyResults();
let namedMembers: readonly unknown[] | null = null; // the member list last remembered
let raceRefused: { end: boolean; at: number } | null = null; // the host's last refused start or end, shown a moment
// A made-up lobby for shots (members=; the player alone without it).
let shotLobby: LobbyView | null = null;
let shotLinks: Map<string, PeerLink> | null = null;
const lobbyNetFaults = urlParams.lobbyDebug ? { loss: 0 } : null;
// lobby=debug: the impacts thrown since the last look: slot, the tick of the step that made it, speed.
const lobbyThrown: { slot: number; tick: number; speed: number }[] | null = urlParams.lobbyDebug ? [] : null;
function openLobby(role: 'host' | 'guest', code: string, settings?: LobbySettings) {
  leaveLobby();
  if (!lobbyChannels) return;
  const deps = {
    transport: lobbyChannels,
    timer: backendBrowser!.timer,
    now: () => Date.now(),
    random: randomUnit,
    randomCode: () => randomLobbyCode(randomUnit),
    self: { peer: lobbyPeer, nickname: runNickname(playerSettings.nickname), shape: playerSettings.carShape, color: playerSettings.carColor, version: lobbyVersionKey() },
    changed: () => {
      lobbyChanged = true;
      queueMicrotask(meshMembers); // not in the frame loop: a hidden tab's frames stop
    },
    broadcast: (event: string, payload: unknown) => lobbyMesh?.signal(event, payload),
  };
  const session = role === 'host' ? LobbySession.host(deps, code, settings!) : LobbySession.guest(deps, code);
  lobbySession = session;
  if (!webRtcAvailable()) return;
  meshEpoch = Math.max(Date.now(), meshEpoch + 1);
  lobbyMesh = new PeerMesh({
    self: lobbyPeer,
    topology: 'star',
    epoch: meshEpoch,
    connect: browserConnections(lobbyMeshDebug?.faults),
    send: (event, payload) => session.send(event, payload),
    timer: backendBrowser!.timer,
    now: () => performance.now(),
    random: randomUnit,
  });
  lobbyMeshDebug?.attach(lobbyMesh);
}
// The mesh follows the session's members; a guest still joining has none yet, an ended session none.
function meshMembers() {
  if (!lobbySession || !lobbyMesh) return;
  const view = lobbySession.view();
  if (view.status === 'joining') return;
  lobbyMesh.members(GUEST_ENDS.includes(view.status as GuestStatus) ? [] : view.members);
}
function leaveLobby() {
  memberNames.clear();
  namedMembers = null;
  lobbyMesh?.close();
  lobbyMesh = null;
  lobbyMeshDebug?.attach(null);
  lobbySession?.leave();
  lobbySession = null;
}
// A page kept in the back/forward cache comes back with its lobby left as it went: never in a lobby without a session.
let leftOnHide = false;
window.addEventListener('pagehide', () => {
  leftOnHide ||= lobbySession !== null;
  leaveLobby();
});
window.addEventListener('pageshow', (event) => {
  const left = leftOnHide;
  leftOnHide = false;
  if (!event.persisted || !left || dead) return;
  const next = afterLobbyLeft(gameState);
  if (next) changeState(next);
});
if (lobbyMeshDebug) {
  const debug = lobbyMeshDebug;
  Object.assign(window, {
    lobbyDebug: () => ({
      state: gameState,
      seed: world.citySettings.seed,
      blocks: world.citySettings.blocksPerSide,
      view: lobbySession?.view() ?? null,
      mesh: debug.state(),
      net: lobbyNetState(),
      drawn: drawnLobbyState(),
      screenDrawn: onScreen(),
      // The single player car and race, for scripts that drive a daily or unlimited race through the keys.
      car: structuredClone(world.car),
      race: world.race && { phase: world.race.phase, startTick: world.race.startTick, nextGate: world.race.nextGate, finishTick: world.race.finishTick, gates: world.race.route.gates.length },
      tick: world.tick,
      daily: knownDaily(),
    }),
    lobbyHudText: () =>
      Array.from({ length: hud.rows }, (_, row) => Array.from({ length: hud.columns }, (_, column) => String.fromCharCode(hud.get(column, row)!.code || 32)).join('')),
    lobbyMeshDebug: debug,
    // The signed-in player of the daily, for scripts that check the server's rows.
    lobbyDailyUser: () => backendBrowser?.userId() ?? null,
    lobbyNetDebug: {
      hashAt: (tick: number) => lobbyLink?.hashes.get(tick) ?? null,
      setLoss: (share: number) => (lobbyNetFaults!.loss = share),
      thrown: () => lobbyThrown!.splice(0),
      startRace: () => lobbyLink?.startRace() ?? false,
      endRace: () => lobbyLink?.endRace() ?? false,
    },
  });
}
// shape= and color= pick the car as the garage would (saved with the next change unless under shot).
if (urlParams.shape) playerSettings = { ...playerSettings, carShape: urlParams.shape };
if (urlParams.color) playerSettings = { ...playerSettings, carColor: urlParams.color };

// No context under shot or tick, so those runs never differ.
const audioTuning = createAudioTuning();
const audio = createAudio(urlParams.shot ? null : browserContextFactory(), audioTuning);
audio.setLevels(playerSettings.volume, playerSettings.muted);
if (!urlParams.shot) installGestureStart(window, audio);
installVisibility(document, audio);
// An impact kept for the next frame is dropped when the tab is hidden: it would thud on coming back.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) lobbyHardest = null;
});
stopGame = () => {
  for (const stop of [() => audio.stop(), stopLobbyNet, leaveLobby]) {
    try {
      stop();
    } catch {
      // The rest stop all the same.
    }
  }
};
if (dead) stopGame();
const engine = createEngine(audio, audioTuning);
const screech = createScreech(audio, audioTuning);
const thuds = createThuds(audio, audioTuning);
const ambience = createAmbience(audio, audioTuning);
const carVoices = createCarVoices(audio, audioTuning);
const carVoiceFrames: CarVoiceFrame[] = [];
const otherThrottles: number[] = []; // by slot, the last reading of each other car's throttle
const raceSounds = createRaceSounds(audio, audioTuning);
const raceCues = createRaceCues();
const raceSoundLog: { kind: string; time: number; tick: number }[] = []; // audio=debug only
// Filled in place every frame, so driving the sounds allocates nothing.
const engineInput = { speed: 0, topSpeed: 0, throttle: 0, brake: 0 };
const screechInput = { slide: 0, speed: 0 };
const ambienceInput = { speed: 0, topSpeed: 0, car: false };
const impactLog: number[] = []; // audio=debug only: every tick's impact speed
if (urlParams.audioDebug) {
  (window as unknown as { audioDebug: object }).audioDebug = {
    stats: audio.stats,
    waveform: audio.waveform,
    engine: () => ({ ...engine.targets(), ...engineInput }),
    screech: () => ({ ...screech.targets(), ...screechInput }),
    cars: () => ({ voices: carVoices.describe(), leaving: carVoices.leaving() }),
    ambience: () => ({ ...ambience.targets(), ...ambienceInput }),
    raceSounds: () => ({ playing: raceSounds.playing(), played: raceSounds.played(), log: raceSoundLog.splice(0) }),
    thuds: () => ({ playing: thuds.playing(), played: thuds.played(), impacts: impactLog.splice(0) }),
    tuning: audioTuning,
  };
}

const asciiProgram = createProgram(gl, fullscreenVertexSource, asciiFragmentSource);
const sceneTextureLocation = gl.getUniformLocation(asciiProgram, 'u_scene');
const normalTextureLocation = gl.getUniformLocation(asciiProgram, 'u_normals');
const scatterTextureLocation = gl.getUniformLocation(asciiProgram, 'u_scatter');
const scatterMaterialsLocation = gl.getUniformLocation(asciiProgram, 'u_scatterMaterials');
const cellSizeLocation = gl.getUniformLocation(asciiProgram, 'u_cellSize');
const glyphsLocation = gl.getUniformLocation(asciiProgram, 'u_glyphs');
const rampLengthLocation = gl.getUniformLocation(asciiProgram, 'u_rampLength');
const edgeMaterialsLocation = gl.getUniformLocation(asciiProgram, 'u_edgeMaterials');
const animatedMaterialsLocation = gl.getUniformLocation(asciiProgram, 'u_animatedMaterials');
const animationPhaseLocation = gl.getUniformLocation(asciiProgram, 'u_animationPhase');
const animationLevelsLocation = gl.getUniformLocation(asciiProgram, 'u_animationLevels');
const waveScaleLocation = gl.getUniformLocation(asciiProgram, 'u_waveScale');
const tickLocation = gl.getUniformLocation(asciiProgram, 'u_tick');
const splashChanceLocation = gl.getUniformLocation(asciiProgram, 'u_splashChance');
const splashTicksLocation = gl.getUniformLocation(asciiProgram, 'u_splashTicks');
const backgroundLocation = gl.getUniformLocation(asciiProgram, 'u_background');
const renderModeLocation = gl.getUniformLocation(asciiProgram, 'u_renderMode');
const glyphShadeLocation = gl.getUniformLocation(asciiProgram, 'u_glyphShade');
const asciiViewRotationLocation = gl.getUniformLocation(asciiProgram, 'u_viewRotation');
const strokeMaterialsLocation = gl.getUniformLocation(asciiProgram, 'u_strokeMaterials');
const strokeRowLocation = gl.getUniformLocation(asciiProgram, 'u_strokeRow');
const hudLocation = gl.getUniformLocation(asciiProgram, 'u_hud');
const textRowLocation = gl.getUniformLocation(asciiProgram, 'u_textRow');
const atlasColumnsLocation = gl.getUniformLocation(asciiProgram, 'u_atlasColumns');
const fullscreenVao = gl.createVertexArray();
const resolveProgram = createProgram(gl, fullscreenVertexSource, resolveFragmentSource);
const resolveSceneLocation = gl.getUniformLocation(resolveProgram, 'u_scene');
const resolveNormalsLocation = gl.getUniformLocation(resolveProgram, 'u_normals');
const resolveScatterLocation = gl.getUniformLocation(resolveProgram, 'u_scatter');
const resolveSupersampleLocation = gl.getUniformLocation(resolveProgram, 'u_supersample');
const resolveCoverageDimmingLocation = gl.getUniformLocation(resolveProgram, 'u_coverageDimming');
const crtProgram = createProgram(gl, fullscreenVertexSource, crtFragmentSource);
const crtImageLocation = gl.getUniformLocation(crtProgram, 'u_image');
// For the CRT glyphs view: the glyph picture is drawn here first, then blurred to the screen. It only exists
// while that view is on, so it costs no memory otherwise.
let glyphImage: ColorTarget | null = null;

// Creates, resizes or deletes the CRT glyph image to match whether the view is on.
function updateGlyphImage(on: boolean): ColorTarget | null {
  const fits = glyphImage !== null && glyphImage.width === canvas.width && glyphImage.height === canvas.height;
  if (glyphImage && (!on || !fits)) {
    deleteColorTarget(gl!, glyphImage);
    glyphImage = null;
  }
  if (on && !glyphImage) glyphImage = createColorTarget(gl!, canvas.width, canvas.height);
  return glyphImage;
}

const settings: DevSettings = {
  fovDegrees: 60,
  cellWidth: urlParams.cellWidth ?? playerSettings.cellWidth,
  viewDistance: 1000,
  fogStart: 150,
  renderMode: urlParams.renderMode ?? RenderMode.Glyphs,
  movement: urlParams.camera ? Movement.FlyCamera : Movement.Car,
  noclip: false,
  ambient: 0.5,
  lightIntensity: 0.4,
  glyphShade: 1,
  headlightAngle: 70,
  headlightRange: 50,
  headlightIntensity: 1,
  animationLevels: 1.5,
  animationSeconds: 10,
  waveScale: 2,
  splashChance: 0.4,
  splashSeconds: 1.2,
  supersample: 3,
  coverageDimming: 0.5,
};

// Read again on every resize and whenever it changes (a zoom, a move to another screen); the canvas, cells, atlas,
// text grid and mouse follow.
let pixelRatio = window.devicePixelRatio || 1;
// The largest side a texture (the atlas) or renderbuffer (the scene's samples) may have.
const MAX_GPU_SIZE = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number);
// The scene is drawn into `scene` with `supersample` × `supersample` samples per cell, then resolved into `cells`,
// one pixel per cell, which the ASCII pass reads.
const scene = createRenderTarget(gl);
const cells = createRenderTarget(gl);

let cellWidth = 0;
let cellHeight = 0;
let glyphAtlas: WebGLTexture | null = null;
// The printable characters follow the material rows in the atlas, cut to the same width.
const ATLAS_COLUMNS = [...GLYPH_RAMPS[0]].length;
const ATLAS_ROWS = [...GLYPH_RAMPS, ...printableRows(ATLAS_COLUMNS)];
const TEXT_ROW = GLYPH_RAMPS.length;
const hud = new TextGrid();
const hudTexture = createHudTexture(gl);

// Sizes the canvas, cells, render targets and text grid; the atlas is rebuilt when the cell size changed.
function resize() {
  if (dead) return;
  pixelRatio = window.devicePixelRatio || 1;
  const grid = cellGrid({
    cssWidth: canvas.clientWidth,
    cssHeight: canvas.clientHeight,
    pixelRatio,
    glyphSize: settings.cellWidth,
    supersample: settings.supersample,
    atlasColumns: ATLAS_COLUMNS,
    atlasRows: ATLAS_ROWS.length,
    maxSize: MAX_GPU_SIZE,
  });
  canvas.width = grid.canvasWidth;
  canvas.height = grid.canvasHeight;
  if (!glyphAtlas || grid.cellWidth !== cellWidth || grid.cellHeight !== cellHeight) {
    cellWidth = grid.cellWidth;
    cellHeight = grid.cellHeight;
    gl!.deleteTexture(glyphAtlas);
    glyphAtlas = createGlyphAtlas(gl!, ATLAS_ROWS, cellWidth, cellHeight);
  }
  resizeRenderTarget(gl!, cells, grid.columns, grid.rows);
  resizeRenderTarget(gl!, scene, grid.columns * settings.supersample, grid.rows * settings.supersample);
  // Only whole cells, so nothing written is cut off at the right or top edge.
  hud.resize(grid.textColumns, grid.textRows);
  if (urlParams.hud === 'test') drawTestCard(hud);
}

// A move between screens of the same CSS size fires no resize: a query for the current ratio says when it changes.
function watchPixelRatio() {
  matchMedia(`(resolution: ${pixelRatio}dppx)`).addEventListener(
    'change',
    () => {
      resize();
      watchPixelRatio();
    },
    { once: true },
  );
}

resize();
window.addEventListener('resize', resize);
watchPixelRatio();

const background: Vec3 = [0, 0, 0];

// Resolves the scene's samples into cells, then draws the glyphs (and the text layer) to the screen.
function asciiPasses(view: Mat4, tick: number, crtImage: ColorTarget | null) {
  gl!.bindFramebuffer(gl!.FRAMEBUFFER, cells.framebuffer);
  gl!.viewport(0, 0, cells.width, cells.height);
  gl!.disable(gl!.DEPTH_TEST);
  gl!.useProgram(resolveProgram);
  gl!.activeTexture(gl!.TEXTURE0);
  gl!.bindTexture(gl!.TEXTURE_2D, scene.colorTexture);
  gl!.uniform1i(resolveSceneLocation, 0);
  gl!.activeTexture(gl!.TEXTURE2);
  gl!.bindTexture(gl!.TEXTURE_2D, scene.normalTexture);
  gl!.uniform1i(resolveNormalsLocation, 2);
  gl!.activeTexture(gl!.TEXTURE4);
  gl!.bindTexture(gl!.TEXTURE_2D, scene.scatterTexture);
  gl!.uniform1i(resolveScatterLocation, 4);
  gl!.uniform1i(resolveSupersampleLocation, settings.supersample);
  gl!.uniform1f(resolveCoverageDimmingLocation, settings.coverageDimming);
  gl!.bindVertexArray(fullscreenVao);
  probe?.gpuPass('resolve');
  gl!.drawArrays(gl!.TRIANGLES, 0, 3);
  probe?.gpuPass('ascii');

  gl!.bindFramebuffer(gl!.FRAMEBUFFER, crtImage ? crtImage.framebuffer : null);
  gl!.viewport(0, 0, canvas.width, canvas.height);
  gl!.disable(gl!.DEPTH_TEST);

  gl!.useProgram(asciiProgram);
  gl!.activeTexture(gl!.TEXTURE0);
  gl!.bindTexture(gl!.TEXTURE_2D, cells.colorTexture);
  gl!.uniform1i(sceneTextureLocation, 0);
  gl!.uniform2i(cellSizeLocation, cellWidth, cellHeight);
  gl!.activeTexture(gl!.TEXTURE1);
  gl!.bindTexture(gl!.TEXTURE_2D, glyphAtlas);
  gl!.uniform1i(glyphsLocation, 1);
  gl!.activeTexture(gl!.TEXTURE2);
  gl!.bindTexture(gl!.TEXTURE_2D, cells.normalTexture);
  gl!.uniform1i(normalTextureLocation, 2);
  gl!.activeTexture(gl!.TEXTURE4);
  gl!.bindTexture(gl!.TEXTURE_2D, cells.scatterTexture);
  gl!.uniform1i(scatterTextureLocation, 4);
  gl!.uniform1i(scatterMaterialsLocation, SCATTER_MATERIALS);
  gl!.uniform1i(rampLengthLocation, RAMP_LENGTH);
  gl!.uniform1i(edgeMaterialsLocation, EDGE_MATERIALS);
  gl!.uniform1i(animatedMaterialsLocation, ANIMATED_MATERIALS);
  gl!.uniform1i(strokeMaterialsLocation, STROKE_MATERIALS);
  gl!.uniform1i(strokeRowLocation, STROKE_ROW);
  gl!.activeTexture(gl!.TEXTURE5);
  uploadHud(gl!, hudTexture, hud);
  gl!.uniform1i(hudLocation, 5);
  gl!.uniform1i(textRowLocation, TEXT_ROW);
  gl!.uniform1i(atlasColumnsLocation, ATLAS_COLUMNS);
  const animationTicks = Math.round(settings.animationSeconds * TICKS_PER_SECOND);
  gl!.uniform1f(animationPhaseLocation, (tick % animationTicks) / animationTicks);
  gl!.uniform1f(animationLevelsLocation, settings.animationLevels);
  gl!.uniform1f(waveScaleLocation, settings.waveScale);
  gl!.uniform1i(tickLocation, tick);
  gl!.uniform1f(splashChanceLocation, settings.splashChance);
  gl!.uniform1i(splashTicksLocation, Math.max(1, Math.round(settings.splashSeconds * TICKS_PER_SECOND)));
  gl!.uniform3fv(backgroundLocation, background);
  gl!.uniform1f(glyphShadeLocation, settings.glyphShade);
  gl!.uniformMatrix3fv(asciiViewRotationLocation, false, [view[0], view[1], view[2], view[4], view[5], view[6], view[8], view[9], view[10]]);
  gl!.uniform1i(renderModeLocation, crtImage ? RenderMode.Glyphs : settings.renderMode);
  gl!.bindVertexArray(fullscreenVao);
  gl!.drawArrays(gl!.TRIANGLES, 0, 3);
  if (!crtImage) return;

  gl!.bindFramebuffer(gl!.FRAMEBUFFER, null);
  gl!.useProgram(crtProgram);
  gl!.activeTexture(gl!.TEXTURE0);
  gl!.bindTexture(gl!.TEXTURE_2D, crtImage.texture);
  gl!.uniform1i(crtImageLocation, 0);
  gl!.drawArrays(gl!.TRIANGLES, 0, 3);
}

// The loading line on an empty scene, before the city exists.
function drawLoadingFrame() {
  if (urlParams.hud !== 'test') drawLoadingScreen(hud);
  const crtImage = updateGlyphImage(settings.renderMode === RenderMode.CrtGlyphs);
  const glyphs = settings.renderMode !== RenderMode.FullResolution && settings.renderMode !== RenderMode.Normals;
  const target = glyphs ? scene : { framebuffer: null, width: canvas.width, height: canvas.height };
  gl!.bindFramebuffer(gl!.FRAMEBUFFER, target.framebuffer);
  gl!.viewport(0, 0, target.width, target.height);
  gl!.clearColor(0, 0, 0, 0);
  gl!.clear(gl!.COLOR_BUFFER_BIT | gl!.DEPTH_BUFFER_BIT);
  if (glyphs) asciiPasses(identity(), 0, crtImage);
}

// A frame is only shown once the task that drew it has ended, so the city is built in a task of its own after it.
await new Promise<void>((resolve) =>
  requestAnimationFrame(() => {
    drawLoadingFrame();
    setTimeout(resolve);
  }),
);

const SHOT_LOBBY_CODE = 'SHW242';
// The last create lobby settings of this session; reopening the screen shows them.
let lobbyDraft: LobbyDraft = createLobbyScreen().draft;
const world = createWorld(citySettings, carSettings);
// What the built city was made from, to tell whether the daily's city is the one loaded.
let builtCity = JSON.stringify(citySettings);
// The game starts on the menu, on the daily while today's try is open. state=race (and results) starts an unlimited
// race on the city seed's route at tick 0, as shots do; race=0 drives freely instead. The daily states use day='s.
let gameState: GameState = dailyTry(dailyRecord, dayNumber(now())).used ? menuAt('unlimited') : MENU;
if (urlParams.state === 'race' || urlParams.state === 'results') {
  const route = urlParams.race ? cityRoute(world) : null;
  gameState = raceState('unlimited', route);
  if (route) startRace(world, route);
} else if (urlParams.state === 'preRace' || urlParams.state === 'dailyRace' || urlParams.state === 'dailyResults') {
  const day = urlParams.day!;
  const { route } = dailyRace(day);
  if (urlParams.state === 'preRace') {
    gameState = preRace(day, route);
    enterState(world, gameState, MENU);
  } else if (urlParams.state === 'dailyResults' && urlParams.dnf) {
    gameState = selectEntry(dailyResults(day, null), urlParams.entry ?? FIRST_DAILY_ENTRY);
  } else {
    gameState = { ...dailyRacing(day, route), givingUp: urlParams.giveUp };
    startRace(world, route);
  }
  world.carSettings = carSettingsFor(gameState, carSettings);
} else if (urlParams.state === 'settings') {
  const editing = urlParams.edit === null ? null : { text: urlParams.edit, ruleShown: urlParams.rule };
  gameState = { kind: 'settings', selected: urlParams.entry ?? 0, editing };
} else if (urlParams.state === 'garage') {
  gameState = selectEntry(GARAGE, urlParams.entry ?? 0);
} else if (urlParams.state === 'createLobby') {
  const editing = urlParams.edit === null ? null : { text: urlParams.edit, invalid: false };
  gameState = { kind: 'createLobby', ...createLobbyScreen(undefined, urlParams.entry ?? 0), editing };
} else if (urlParams.state === 'joinLobby') {
  gameState = joinLobbyAt(urlParams.edit ?? '', urlParams.joinStatus);
} else if (urlParams.state === 'lobby') {
  // A shot's lobby is whatever city seed= and blocks= built, with a fixed code.
  const size = LOBBY_SIZES.find((name) => LOBBY_BLOCKS[name] === citySettings.blocksPerSide) ?? DEFAULT_LOBBY_CHOICES.size;
  const code = urlParams.shot ? SHOT_LOBBY_CODE : randomLobbyCode(randomUnit);
  const settings: LobbySettings = { ...defaultLobbySettings(Math.max(1, citySettings.seed)), size };
  const lobbyState = (urlParams.guest ? guestLobby(code, settings) : hostLobby(code, settings)) as LobbyState;
  gameState = {
    ...lobbyState,
    ...(urlParams.ask ? { asking: true } : {}),
    ...(urlParams.lobbyEdit ? { settingsScreen: applyLobbyScreen(settings, urlParams.entry ?? 0) } : {}),
  };
  enterState(world, gameState, MENU);
  world.carSettings = carSettingsFor(gameState, carSettings);
  if (!urlParams.guest) openLobby('host', code, settings);
  if (gameState.kind === 'lobby' && urlParams.tick === null) startLobbyNet(gameState);
} else if (urlParams.state === 'loading') {
  gameState = loading('unlimited');
} else if (urlParams.entry !== null) {
  gameState = selectEntry(gameState, urlParams.entry);
}
// gate=N with N the number of gates finishes the race once the held tick is reached, at that time; more than that is
// ignored.
let urlGate = urlParams.gate;
if (urlGate !== null && world.race && urlGate > world.race.route.gates.length) {
  console.warn(`URL parameter gate: the route has ${world.race.route.gates.length} gates; ignored`);
  urlGate = null;
}
const finishAtStart = urlGate !== null && world.race !== null && urlGate === world.race.route.gates.length;
if (urlGate !== null && world.race && !finishAtStart) world.race.nextGate = urlGate;
function placeUrlCar(target: typeof world) {
  if (!urlParams.car) return;
  const { x, z, quarterTurns } = urlParams.car;
  target.car = createCar(x, z, (quarterTurns * Math.PI) / 2);
  target.previousCar = { ...target.car };
}
placeUrlCar(world);
// gate= and car= changed this race at its start; a replay of it does the same.
const urlChangedRace = urlGate !== null || urlParams.car ? world.race : null;
// A held tick: the world is stepped there once and the clock never runs, so every frame is the same picture.
const heldTick = urlParams.tick;
const heldInput = urlParams.drive && (gameState.kind === 'race' || gameState.kind === 'lobby') ? { ...NO_INPUT, throttle: 1 } : NO_INPUT;
for (let i = 0; i < (heldTick ?? 0); i++) stepWorld(world, heldInput);
// A held lobby is the host alone, its car stepped there in its slot's lobby world.
if (gameState.kind === 'lobby' && heldTick !== null && urlParams.lobbyRace) {
  const lobby = createLobbyWorld(gameState.settings, true, lobbyCityData());
  const view = shotLobbyView(gameState);
  const count = view?.members.length ?? 1;
  const peers = Array.from({ length: lobby.state.cars.length }, (_, slot) => (slot >= count ? null : view ? samplePeer(slot) : lobbyPeer));
  if (view) memberNames.remember(view.members.map((member) => ({ peer: member.peer, nickname: member.nickname, color: tagColor(carColor(member.color).body) })));
  const self = view?.self ?? lobbyPeer;
  const racePeers = sampleRace(lobby, urlParams.lobbyRace, count, heldTick, peers, (race, raced) => lobbyResults.observe(race, raced, memberNames, self));
  showLobbyCar(lobby, 0, false);
  heldLobby = { world: lobby, slots: lobby.state.cars.map((car, slot) => (car ? peers[slot] : null)), racePeers };
} else if (gameState.kind === 'lobby' && heldTick !== null) {
  const lobby = createLobbyWorld(gameState.settings, true, lobbyCityData());
  addCar(lobby, 0);
  const inputs = lobbyInputs();
  inputs[0] = inputCode(heldInput);
  for (let i = 0; i < heldTick; i++) stepLobbyWorld(lobby, inputs);
  showLobbyCar(lobby, 0, false);
  const view = shotLobbyView(gameState);
  const slots: (string | null)[] = lobby.state.cars.map(() => null);
  slots[0] = lobbyPeer;
  if (view) {
    slots[0] = view.self;
    for (const { slot, car } of sampleCars(lobby.state.cars[0]!, view.members.length)) {
      lobby.state.cars[slot] = car;
      lobby.previousCars[slot] = { ...car };
      slots[slot] = samplePeer(slot);
    }
  }
  heldLobby = { world: lobby, slots, racePeers: [] };
}
if (finishAtStart && world.race) {
  world.race.nextGate = world.race.route.gates.length;
  world.race.phase = 'finished';
  world.race.finishTick = Math.max(world.tick, goTick(world.race));
}
// Without a finished race the results are not shown and the race stays on screen.
const urlResults = urlParams.state === 'results' || (urlParams.state === 'dailyResults' && !urlParams.dnf);
if (urlResults && world.race?.phase !== 'finished') console.warn('URL parameter state: results needs a finished race (gate=<gate count>); showing the race');
if (urlResults && world.race?.phase === 'finished') {
  const ticks = raceTicks(world.race, world.tick);
  gameState =
    gameState.kind === 'race' && gameState.mode === 'daily'
      ? selectEntry(dailyResults(gameState.day, ticks), urlParams.entry ?? FIRST_DAILY_ENTRY)
      : selectEntry({ kind: 'results', mode: 'unlimited', route: world.race.route, ticks, selected: FIRST_OPTION }, urlParams.entry ?? FIRST_OPTION);
}
let cityMeshes = buildCityMeshes(world);
let ground = createGround(pavementRects(world.city, world.layout.buildings));
// The race's gates, rebuilt whenever its route changes; none in free driving.
let gateMesh: Mesh | null = null;
let gateRoute: Route | null = null;
function updateGateMesh(race: Race | null) {
  const route = race?.route ?? (gameState.kind === 'preRace' ? gameState.route : null);
  if (route === gateRoute) return;
  if (gateMesh) deleteMesh(gateMesh);
  gateMesh = route ? uploadMesh(routeGateVertices(route.gates)) : null;
  gateRoute = route;
}
let signals = createSignalTexture(gl, world.city.junctions.length);
let minimap = createMinimap(world.city);
let flight = flightPath(world.roadGraph);

// Builds the city of `settings`: the world's data, meshes, signals, minimap and flight. Blocks the main thread for a
// moment. The car and the race are left as they were; the caller changes the game state next. The daily's city is
// built from its own settings, so the dev menu's city settings never reach it.
function loadCity(settings: CitySettings) {
  cityMeshes.forEach(deleteMesh);
  world.citySettings = settings;
  builtCity = JSON.stringify(settings);
  regenerateWorldCity(world);
  cityMeshes = buildCityMeshes(world);
  ground = createGround(pavementRects(world.city, world.layout.buildings));
  gl!.deleteTexture(signals.texture);
  signals = createSignalTexture(gl!, world.city.junctions.length);
  // The new map may be smaller than the old one; the HUD draws itself again next frame.
  if (urlParams.hud !== 'test') hud.clear();
  minimap = createMinimap(world.city);
  flight = flightPath(world.roadGraph);
}

// The dev menu's regenerate: the old route and the car's place mean nothing in the new city.
function regenerateCity() {
  loadCity(citySettings);
  setGameState(MENU);
}

// Unlimited's next race: a random city that holds a route, built; null when none was found. The seed goes into the
// settings the dev menu edits, so its info line shows the city.
function newUnlimitedRoute(): Route | null {
  const route = unlimitedRoute(randomCitySeed, (seed) => seedRoute(citySettings, seed));
  if (!route) return null;
  citySettings.seed = route.seed;
  loadCity(citySettings);
  return route;
}

// App flow, not simulation: lobby codes come from the browser's random source.
function randomUnit(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
}

// The lobby's simulation runs its own world on the city already built; the player's car is copied into `world` after
// every step, so the camera, the HUD, the particles and the sounds read it as in single player.
function lobbyCityData(): CityData {
  const { city, layout, fences, driveways, streetLights, intersections, signalOffsets, roadGraph, models, colliders } = world;
  return { city, layout, fences, driveways, streetLights, intersections, signalOffsets, roadGraph, models, colliders };
}
// `stepped`: the shown state's first step of a tick, which throws drift sparks; `between`: drawn from the car before
// the last step, as after a step.
function showLobbyCar(lobby: LobbyWorld, slot: number, stepped: boolean, between = stepped) {
  if (stepped) {
    lobby.state.cars.forEach((car, other) => car && other !== slot && driftParticles(car, OTHER_CARS_PARTICLE_LIMIT));
  }
  const car = slot >= 0 ? lobby.state.cars[slot] : null;
  if (!car) return;
  world.car = { ...car };
  world.previousCar = { ...((between && lobby.previousCars[slot]) || car) };
  if (stepped) driftParticles();
}
// A confirmed step's impacts, where the confirmed state has the cars: debris (the other cars' never past
// OTHER_CARS_PARTICLE_LIMIT) and the player's thud.
function lobbyImpacts(lobby: LobbyWorld, ownSlot: number) {
  lobby.impacts.forEach((impact, slot) => {
    const car = lobby.state.cars[slot];
    if (!impact || !car) return;
    if (lobbyThrown && lobbyThrown.length < 1000) lobbyThrown.push({ slot, tick: lobby.state.tick - 1, speed: impact.speed });
    if (!document.hidden) crashDebris(impact, car, slot === ownSlot ? MAX_PARTICLES : OTHER_CARS_PARTICLE_LIMIT);
    if (slot === ownSlot) lobbyHardest = hardestImpact(lobbyHardest, impact, document.hidden);
  });
}
// What is drawn of the lobby: the running simulation's world, or a held shot's.
function lobbyShown(): { world: LobbyWorld; slots: readonly (string | null)[]; ownSlot: number; fraction: number } | null {
  if (gameState.kind !== 'lobby') return null;
  if (lobbyLink) return { world: lobbyLink.world(), slots: lobbyLink.slots(), ownSlot: lobbyLink.ownSlot(), fraction: lobbyLink.fraction() };
  return heldLobby && { ...heldLobby, ownSlot: 0, fraction: 1 };
}
// The race shown for the player: single player's, or in a lobby its own racer's part of what is shown.
function shownRace(): Race | null {
  if (gameState.kind !== 'lobby') return world.race;
  const lobby = lobbyShown();
  return lobby ? ownRace.of(lobby.world.state.race, lobby.world.route, lobby.ownSlot, lobby.world.state.tick) : null;
}
function shownTick(): number {
  return gameState.kind === 'lobby' ? (lobbyShown()?.world.state.tick ?? world.tick) : world.tick;
}
// Races are run here: by the lobby's simulation, or a held shot's race (the older held shots keep their panel).
function lobbyRaces(): boolean {
  return lobbyLink !== null || !!heldLobby?.world.state.race;
}
// A lobby race counts down or runs in what is shown.
function lobbyRacing(): boolean {
  return raceActive(lobbyShown()?.world.state.race ?? null);
}
// The confirmed lobby race (the host's state, a guest's from the frames), its tick and who raced it.
function confirmedLobby(): { race: LobbyRace | null; tick: number; peers: readonly (string | null)[] } | null {
  if (gameState.kind !== 'lobby') return null;
  if (lobbyLink) return { race: lobbyLink.confirmedRace(), tick: lobbyLink.net.world.state.tick, peers: lobbyLink.racePeers() };
  return heldLobby && { race: heldLobby.world.state.race, tick: heldLobby.world.state.tick, peers: heldLobby.racePeers };
}
function lobbyInput(): number {
  carInput = settings.movement === Movement.Car && gameState.kind === 'lobby' && !gameState.settingsScreen ? readCarInput() : NO_INPUT;
  try {
    return inputCode(carInput);
  } catch {
    return inputCode(NO_INPUT);
  }
}
function startLobbyNet(state: Extract<GameState, { kind: 'lobby' }>) {
  stopLobbyNet();
  const host = lobbyNetHost(state.role, lobbyPeer, lobbySession?.view() ?? null);
  if (!host) return;
  lobbyLink = new LobbyLink({
    role: state.role,
    world: createLobbyWorld(state.settings, true, lobbyCityData()),
    self: lobbyPeer,
    host,
    mesh: lobbyMesh,
    members: () => lobbySession?.view().members ?? [],
    now: () => performance.now(),
    input: lobbyInput,
    random: randomUnit,
    stepped: (lobby, slot) => showLobbyCar(lobby, slot, true),
    restored: (lobby, slot) => showLobbyCar(lobby, slot, false, true),
    impacts: lobbyImpacts,
    // Go, the player's gates and finish, each once as it is first shown (late when only a replay or the confirmed
    // state found it); none while the tab is hidden.
    raceShown: (events, lobby, slot) => {
      const event = ownRaceEvent(events, lobby.state.race, slot);
      if (event) cueShownEvent(raceCues, event, document.hidden);
    },
    raceConfirmed: (lobby) => {
      if (lobbyLink) lobbyResults.observe(lobby.state.race, lobbyLink.racePeers(), memberNames, lobbyPeer);
    },
    corrected: (slot, dx, dz, heading) => carCorrections.add(slot, dx, dz, heading),
    rosterChanged: (slot) => carCorrections.forget(slot),
    every: (callback, ms) => {
      const id = setInterval(callback, ms);
      return () => clearInterval(id);
    },
    debug: urlParams.lobbyDebug,
    drop: lobbyNetFaults ? () => Math.random() < lobbyNetFaults.loss : undefined,
  });
}
function stopLobbyNet() {
  lobbyLink?.close();
  lobbyLink = null;
  lobbyHardest = null;
  lobbyResults.reset();
  raceRefused = null;
  carCorrections.clear();
}
// lobby=debug: the simulation's tick and hash, the slots, the counters and each slot's car.
function lobbyNetState() {
  if (!lobbyLink) return null;
  const { net } = lobbyLink;
  const { state } = net.world;
  return {
    role: net instanceof LobbyGuest ? 'guest' : 'host',
    tick: state.tick,
    hash: hashLobbyState(state),
    shownTick: lobbyLink.world().state.tick,
    ownSlot: lobbyLink.ownSlot(),
    slots: [...net.slots],
    status: lobbyLink.guestStatus(),
    held: lobbyLink.guestHeld(),
    hostLink: lobbyLink.hostLink(),
    buffered: net instanceof LobbyGuest ? net.buffered() : 0,
    stats: structuredClone(net.stats),
    pumps: { ...lobbyLink.pumps },
    cars: state.cars.map((car) => car && { x: car.x, z: car.z, heading: car.heading, speed: Math.hypot(car.velocityX, car.velocityZ) }),
    shownCars: lobbyLink.world().state.cars.map((car) => car && { x: car.x, z: car.z, heading: car.heading, speed: Math.hypot(car.velocityX, car.velocityZ) }),
    race: structuredClone(lobbyLink.confirmedRace()),
    shownRace: structuredClone(lobbyLink.race()),
    racePeers: [...lobbyLink.racePeers()],
    gates: lobbyLink.route()?.gates.length ?? null,
    ownCar: structuredClone(lobbyLink.world().state.cars[lobbyLink.ownSlot()] ?? null),
  };
}

function dailyCityBuilt(seed: number): boolean {
  return builtCity === JSON.stringify(dailyCitySettings(seed));
}

// The loading state builds its city in a task after the frame showing the loading line; state=loading only holds it.
const holdLoading = urlParams.state === 'loading';
let loadPending = false;
function finishLoading() {
  loadPending = false;
  if (gameState.kind !== 'loading') return;
  try {
    if (gameState.mode === 'daily') {
      loadCity(dailyCitySettings(gameState.route.seed));
      setGameState(loaded(gameState, gameState.route));
    } else if (gameState.mode === 'lobby') {
      const settings: LobbySettings = lobbySettingsOf(gameState.draft, gameState.draft.seed ?? randomCitySeed());
      loadCity(lobbyCitySettings(settings));
      setGameState(hostLobby(randomLobbyCode(randomUnit), settings));
    } else if (gameState.mode === 'joinedLobby') {
      loadCity(lobbyCitySettings(gameState.settings));
      setGameState(guestLobby(gameState.code, gameState.settings));
    } else if (gameState.mode === 'changedLobby') {
      loadCity(lobbyCitySettings(gameState.settings));
      setGameState(hostLobby(gameState.code, gameState.settings));
    } else {
      setGameState(loaded(gameState, newUnlimitedRoute()));
    }
  } catch (error) {
    // A failed build must not be retried every frame.
    setGameState(loaded(gameState, null));
    throw error;
  } finally {
    // The countdown starts after the build, not during it.
    previousTimeMs = performance.now();
  }
}

// The loading line goes; the test card stays.
hud.clear();
if (urlParams.hud === 'test') drawTestCard(hud);

const devMenu = createDevMenu(
  settings,
  citySettings,
  carSettings,
  chaseSettings,
  skySettings,
  SCATTER_SETTINGS,
  (setting) => {
    if (setting === 'cellWidth' || setting === 'supersample') resize();
    if (setting === 'cellWidth') storePlayerSettings(shownPlayerSettings());
  },
  regenerateCity,
  uploadStars,
  (open) => {
    if (open) document.exitPointerLock();
    else if (!hasList(gameState)) canvas.requestPointerLock().catch(() => {});
  },
  {
    tuning: audioTuning,
    onChange: () => {
      audio.retune();
      engine.retune();
      screech.retune();
      carVoices.retune();
      thuds.retune();
      ambience.retune();
    },
    stats: audio.stats,
    play: (kind) => raceSounds.play(kind),
  },
);

trackKeyboard();
trackFullscreenKey(document.body);
let headlightsOn = true;
trackKeyPress('KeyH', () => (headlightsOn = !headlightsOn));

const camera: Camera = {
  position: [0, 1.5, 4],
  yaw: 0,
  pitch: -0.2,
};
if (urlParams.camera) {
  camera.position = urlParams.camera.position;
  camera.yaw = urlParams.camera.yaw;
  camera.pitch = urlParams.camera.pitch;
}
// After the car jumps to a start, so the chase camera doesn't swing round from where it was.
function faceCarHeading() {
  if (settings.movement !== Movement.Car) return;
  camera.yaw = world.car.heading;
  chase.share = 1;
}
let framesDrawn = 0;
// Whether the player had a car last frame: when one arrives the camera cuts to behind it.
let hadCar = true;
// What the last frame drew of the other players, for lobby=debug.
let drawnOthers: OtherCar[] = [];
let drawnLabels: PlacedLabel[] = [];
// What the last frame showed of a lobby race: the player's own race, the line, the board.
let drawnRace: { race: Race | null; line: string | null; board: readonly BoardRow[] | null } = { race: null, line: null, board: null };
const nameLabels = new NameLabels();
function drawnLobbyState() {
  return {
    hasCar: hadCar,
    camera: [...camera.position],
    others: drawnOthers.map(({ slot, car, shape, color, nickname }) => ({ slot, x: car.x, z: car.z, heading: car.heading, shape, color: color.id, nickname })),
    labels: drawnLabels,
    meshes: otherCarMeshes.size,
    race: drawnRace.race && { phase: drawnRace.race.phase, startTick: drawnRace.race.startTick, nextGate: drawnRace.race.nextGate, finishTick: drawnRace.race.finishTick, gates: drawnRace.race.route.gates.length },
    line: drawnRace.line,
    board: drawnRace.board && drawnRace.board.map((row) => ({ ...row })),
    question: asksQuestion(gameState) && onScreen(),
  };
}
const CAMERA_RADIUS = 0.5;

// A fixed light high up, from +x and +z, until the night lights replace it.
const LIGHT_DIRECTION = normalize([0.5, 1, 0.3]);

function draw(mesh: Mesh, mode: GLenum, view: Mat4, model?: Mat4) {
  gl!.uniformMatrix4fv(modelViewLocation, false, model ? multiply(view, model) : view);
  // Only valid while models have no scaling.
  const m = model ?? identity();
  gl!.uniformMatrix4fv(modelLocation, false, m);
  gl!.uniformMatrix3fv(normalMatrixLocation, false, [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]]);
  gl!.bindVertexArray(mesh.vao);
  gl!.drawArrays(mode, 0, mesh.vertexCount);
}

const clock = createClock();
const chase = createChaseCamera();
faceCarHeading();

function setGameState(entered: GameState) {
  // The daily's try is written before its countdown's first tick; its results show what is stored for the day.
  const written = recordOnChange(gameState, entered);
  if (written) storeDaily(written);
  const next = resultsOfRecord(entered, dailyRecord);
  if (dailyBackend) {
    if (written?.status === 'started') dailyBackend.startAttempt(written.day);
    const daily = next.kind === 'preRace' || next.kind === 'dailyResults' || ((next.kind === 'loading' || next.kind === 'race') && next.mode === 'daily');
    if ((next.kind === 'preRace' || next.kind === 'dailyResults') && next.kind !== gameState.kind) dailyBackend.open();
    else if (!daily) dailyBackend.close();
  }
  // A lobby's session lives through its join, its loading and the lobby itself; a host's starts with its lobby.
  // The host's own settings change keeps its session through the loading.
  const changing = (state: GameState) => state.kind === 'loading' && state.mode === 'changedLobby';
  const inLobby = next.kind === 'lobby' || (next.kind === 'loading' && next.mode === 'joinedLobby') || changing(next) || (next.kind === 'joinLobby' && next.status === 'joining');
  if (!inLobby) leaveLobby();
  else if (next.kind === 'lobby' && next.role === 'host' && gameState.kind !== 'lobby' && !changing(gameState)) openLobby('host', next.code, next.settings);
  world.carSettings = carSettingsFor(next, carSettings);
  enterState(world, next, gameState);
  if (next.kind !== 'lobby') stopLobbyNet();
  else if (gameState.kind !== 'lobby' && heldTick === null) startLobbyNet(next);
  // Every state but the results puts the car somewhere new.
  if (next.kind !== 'results' && next.kind !== 'dailyResults') faceCarHeading();
  gameState = next;
  if (hasList(next) && document.pointerLockElement) document.exitPointerLock();
  if (urlParams.hud !== 'test') hud.clear();
}
// The menu, the finish screen, the garage and the settings are lists chosen from with the keys and the mouse, which
// is never captured there.
function hasList(state: GameState): boolean {
  if (state.kind === 'lobby') return !!state.settingsScreen;
  return state.kind === 'menu' || state.kind === 'createLobby' || state.kind === 'joinLobby' || state.kind === 'results' || state.kind === 'settings' || state.kind === 'garage' || state.kind === 'dailyResults';
}
// The create lobby screen shown: its own state's, or the host's settings screen in its lobby.
function createScreenShown(state: GameState): CreateLobbyScreen | null {
  if (state.kind === 'createLobby') return state;
  return state.kind === 'lobby' ? (state.settingsScreen ?? null) : null;
}
// The menu's flight, behind the menu, the settings and the daily results when no race is left to watch.
function menuFlight(): boolean {
  return gameState.kind === 'menu' || gameState.kind === 'settings' || gameState.kind === 'createLobby' || gameState.kind === 'joinLobby' || (gameState.kind === 'dailyResults' && !world.race);
}
// Only on screen in the car movement; the fly camera hides the text layer.
function listShown(): boolean {
  return hasList(gameState) && settings.movement === Movement.Car;
}
function changeState(next: GameState) {
  if (next === gameState) return;
  if (next.kind === 'createLobby') lobbyDraft = next.draft;
  // In the lobby a question or the settings screen comes and goes over the running lobby; a screen redraws the layer.
  if (next.kind === 'lobby' && gameState.kind === 'lobby') {
    const toggled = !next.settingsScreen !== !gameState.settingsScreen;
    gameState = next;
    if (!toggled) return;
    nameLabels.forget();
    if (urlParams.hud !== 'test') hud.clear();
    if (hasList(next) && document.pointerLockElement) document.exitPointerLock();
    return;
  }
  // A new selection only redraws the two entry rows; the daily's give-up question only its line.
  if (next.kind === gameState.kind && (hasList(next) || next.kind === 'race')) gameState = next;
  else setGameState(next);
}
// Enter, which on the daily entry (and on the daily results once the next day has begun) reads the clock and the
// stored try.
function enter(state: GameState): GameState {
  if (state.kind === 'dailyResults' && picksShare(state)) {
    shareResults(state);
    return state;
  }
  const today = dayNumber(now());
  if (state.kind === 'preRace') {
    latestDaily();
    return startDaily(state, dailyRecord, today, dailyCityBuilt);
  }
  if (!opensDaily(state, today)) {
    const next = pressEnter(state);
    if (next.kind === 'joinLobby' && state.kind === 'menu' && !lobbyChannels) return joinLobbyAt('', 'unavailable');
    return next.kind === 'createLobby' && state.kind === 'menu' ? { ...next, draft: { ...lobbyDraft } } : next;
  }
  latestDaily();
  return dailyEntry(today, dailyRecord, dailyCityBuilt);
}
// board= on a shot: a made-up day of that many runs, the player's among them when finished.
let shotBoard: { ticks: number | null; board: DailyResults } | null = null;
function boardOf(state: Extract<GameState, { kind: 'dailyResults' }>): DailyResults | null {
  if (urlParams.board === null) return resultsBoard?.results(state.day) ?? null;
  if (shotBoard?.ticks !== state.ticks) shotBoard = { ticks: state.ticks, board: sampleBoard(state.day, urlParams.board, state.ticks, runNickname(playerSettings.nickname)) };
  return shotBoard.board;
}
// The share entry: the text goes to the clipboard from inside the key or click handler; the entry says how it went.
let shareFeedback: ShareFeedback | null = null;
function shareResults(state: Extract<GameState, { kind: 'dailyResults' }>) {
  if (state.ticks === null) return;
  const text = shareText({ day: state.day, ticks: state.ticks, results: boardOf(state) });
  copyText(text).then((copied) => {
    shareFeedback = { outcome: copied ? 'copied' : 'failed', at: performance.now() };
  });
}
function dailyResultsShown(state: Extract<GameState, { kind: 'dailyResults' }>) {
  const leaderboard = dailyBackend ? dailyBackend.status(dailyRecord, state.day) : 'unavailable';
  const untilNext = millisecondsToDay(state.day + 1, now());
  return { day: state.day, ticks: state.ticks, untilNext, leaderboard, board: boardOf(state), nickname: runNickname(playerSettings.nickname), shareLabel: shareLabel(shareFeedback, performance.now()) };
}
function moveMenuSelection(step: number) {
  if (listShown() && !devMenu.isOpen()) changeState(moveSelection(gameState, step));
}
trackKeyPress('ArrowUp', () => moveMenuSelection(-1));
trackKeyPress('KeyW', () => moveMenuSelection(-1));
trackKeyPress('ArrowDown', () => moveMenuSelection(1));
trackKeyPress('KeyS', () => moveMenuSelection(1));
function cellUnder(event: MouseEvent) {
  return pointerCell(event.offsetX, event.offsetY, {
    pixelRatio,
    cellWidth,
    cellHeight,
    canvasHeight: canvas.height,
    columns: hud.columns,
    rows: hud.rows,
  });
}
function menuEntryUnder(event: MouseEvent): number | null {
  const layout =
    gameState.kind === 'results'
      ? finishLayout(hud.columns, hud.rows, gameState.ticks)
      : gameState.kind === 'dailyResults'
        ? dailyResultsLayout(hud.columns, hud.rows, dailyResultsShown(gameState))
        : menuLayout(hud.columns, hud.rows);
  const cell = cellUnder(event);
  return layout && cell ? menuEntryAt(layout, cell.column, cell.row) : null;
}
function settingUnder(event: MouseEvent) {
  const layout = settingsLayout(hud.columns, hud.rows);
  const cell = cellUnder(event);
  return layout && cell ? settingsRowAt(layout, cell.column, cell.row) : null;
}
function lobbyRowUnder(event: MouseEvent) {
  const layout = createLobbyLayout(hud.columns, hud.rows, createScreenShown(gameState)?.apply);
  const cell = cellUnder(event);
  return layout && cell ? createLobbyRowAt(layout, cell.column, cell.row) : null;
}
function garageRowUnder(event: MouseEvent) {
  const layout = garageLayout(hud.columns, hud.rows);
  const cell = cellUnder(event);
  return layout && cell ? garageRowAt(layout, cell.column, cell.row) : null;
}
canvas.addEventListener('mousemove', (event) => {
  if (!listShown() || gameState.kind === 'joinLobby') return;
  const entry =
    gameState.kind === 'settings'
      ? (settingUnder(event)?.index ?? null)
      : gameState.kind === 'garage'
        ? (garageRowUnder(event)?.index ?? null)
        : createScreenShown(gameState)
          ? (lobbyRowUnder(event)?.index ?? null)
          : menuEntryUnder(event);
  if (entry === null) return;
  if (gameState.kind === 'lobby' && gameState.settingsScreen) changeState({ ...gameState, settingsScreen: selectLobbyRow(gameState.settingsScreen, entry) });
  else changeState(selectEntry(gameState, entry));
});
// The one click path: in the menu, the finish screen and the settings a click picks an entry and never captures the
// pointer; elsewhere it captures it. The later clicks of a double-click act only on the screen it began on.
const clickRun = new ClickRun();
trackMouse(canvas, (event) => {
  const action = clickAction(clickRun.acts(event.detail, screenOf(gameState)), listShown(), hasList(gameState));
  if (action !== 'list') return action === 'capture';
  if (gameState.kind === 'joinLobby' || !onScreen()) return false;
  if (gameState.kind === 'settings') {
    const setting = settingUnder(event);
    if (setting) applySettingsChange(settingsClick(gameState, shownPlayerSettings(), setting.index, setting.offset));
    return false;
  }
  const createScreen = createScreenShown(gameState);
  if (createScreen) {
    const row = lobbyRowUnder(event);
    if (row) applyCreateLobbyChange(createLobbyClick(createScreen, row.index, row.offset));
    return false;
  }
  if (gameState.kind === 'garage') {
    const row = garageRowUnder(event);
    if (row) applyGarageChange(garageClick(gameState.selected, shownPlayerSettings(), row.index, row.offset));
    return false;
  }
  const entry = menuEntryUnder(event);
  if (entry !== null) {
    const selected = selectEntry(gameState, entry);
    changeState(selected);
    changeState(enter(selected));
  }
  return false;
});
trackKeyPress(ENTER_CODES, () => {
  if (devMenu.isOpen() || !onScreen()) return;
  if (gameState.kind === 'lobby') pressLobbyKey('enter');
  else changeState(enter(gameState));
});
// The give-up question (and the lobby host's end-race one) is only asked where it can be seen: the text layer shows
// only in the glyph modes.
function canAskGiveUp(texts = GIVE_UP_QUESTION): boolean {
  const textShown = settings.renderMode === RenderMode.Glyphs || settings.renderMode === RenderMode.CrtGlyphs;
  return settings.movement === Movement.Car && textShown && urlParams.hud !== 'test' && giveUpShown(hud.columns, hud.rows, texts);
}
// The screen the last frame drew: Enter and a click act only on a screen drawn, a question only once it was drawn.
let shownScreen: string | null = null;
function onScreen(): boolean {
  return screenDrawn(gameState, shownScreen);
}
trackKeyPress('Escape', () => {
  if (devMenu.isOpen()) return;
  if (gameState.kind === 'lobby') pressLobbyKey('escape');
  else changeState(pressEscape(gameState, canAskGiveUp()));
});
trackKeyPress('KeyL', () => {
  if (!devMenu.isOpen() && gameState.kind === 'lobby') pressLobbyKey('settings');
});
// The lobby's own keys: the host starts and ends races and opens its settings; a refused start or end says so.
function pressLobbyKey(key: LobbyKey) {
  if (gameState.kind !== 'lobby') return;
  const { state, start, end } = lobbyKey(gameState, key, { racing: lobbyRacing(), canAsk: canAskGiveUp(END_RACE_QUESTION), onScreen: onScreen(), now: performance.now() });
  if ((start || end) && lobbyLink) raceRefused = (start ? lobbyLink.startRace() : lobbyLink.endRace()) ? null : { end, at: performance.now() };
  changeState(state);
}
// The garage's Left and Right change the selected row's choice.
function cycleGarage(step: number) {
  if (gameState.kind !== 'garage' || !listShown() || devMenu.isOpen()) return;
  const { selected } = gameState;
  applyGarageChange({ selected, settings: cycleChoice(shownPlayerSettings(), GARAGE_ROWS[selected], step) });
}
trackKeyPress('ArrowLeft', () => cycleGarage(-1));
trackKeyPress('KeyA', () => cycleGarage(-1));
trackKeyPress('ArrowRight', () => cycleGarage(1));
trackKeyPress('KeyD', () => cycleGarage(1));

// The player's settings with the cell width the renderer uses: the dev menu's, which the URL parameter cell= may
// have set instead of the stored one.
function shownPlayerSettings(): PlayerSettings {
  return { ...playerSettings, cellWidth: settings.cellWidth };
}
// Saved as they change, except a cell width from cell=, which stays the URL's.
function storePlayerSettings(next: PlayerSettings) {
  const stored = urlParams.cellWidth === null ? next : { ...next, cellWidth: playerSettings.cellWidth };
  if (serialiseSettings(stored) === serialiseSettings(playerSettings)) return;
  playerSettings = stored;
  audio.setLevels(stored.volume, stored.muted);
  if (!urlParams.shot) saveSettings(storage, playerSettings);
}
// Saved at once; the car mesh follows next frame.
function applyGarageChange({ selected, settings: next }: GarageChange) {
  if (gameState.kind !== 'garage') return;
  storePlayerSettings(next);
  changeState(selectEntry(gameState, selected));
}
function applySettingsChange({ screen, settings: next, toggleFullscreen: fullscreen, leave }: SettingsChange) {
  if (gameState.kind !== 'settings') return;
  if (fullscreen) toggleFullscreen(document.body);
  if (next.cellWidth !== settings.cellWidth) {
    settings.cellWidth = next.cellWidth;
    resize();
    devMenu.refresh('cellWidth');
  }
  const previous = shownPlayerSettings();
  storePlayerSettings(next);
  if (shouldBlip(previous, next, audioTuning)) audio.blip();
  changeState(leave ? pressEscape(gameState) : { ...gameState, ...screen });
}
function applyJoinLobbyChange({ screen, leave, join }: JoinLobbyChange) {
  if (gameState.kind !== 'joinLobby') return;
  if (leave) return changeState(pressEscape(gameState));
  if (join && !lobbyChannels) return changeState({ ...gameState, ...screen, status: 'unavailable' });
  if (join) openLobby('guest', join);
  changeState({ ...gameState, ...screen });
}
// What the lobby's session says, applied to the game state: a guest's join leads to its city, a guest's lobby that
// ended back to the join screen saying why, a change of the host's settings to its city built again.
function updateLobby() {
  if (gameState.kind === 'lobby' && lobbyLink?.guestStatus() === 'versionMismatch') {
    const code = gameState.code;
    leaveLobby();
    return changeState(joinLobbyAt(code, 'versionMismatch'));
  }
  if (!lobbySession || !lobbyChanged) return;
  lobbyChanged = false;
  const view = lobbySession.view();
  if (view.role !== 'guest') return;
  const ended = GUEST_ENDS.includes(view.status as GuestStatus) ? (view.status as Exclude<GuestStatus, 'joining' | 'joined' | 'reconnecting'>) : null;
  const guest = gameState.kind === 'joinLobby' || gameState.kind === 'lobby' || (gameState.kind === 'loading' && gameState.mode === 'joinedLobby');
  if (!guest) return;
  if (ended) {
    leaveLobby();
    return changeState(joinLobbyAt(view.code, ended));
  }
  if (!view.settings || view.status !== 'joined') return;
  const built = gameState.kind === 'joinLobby' ? null : serialiseLobbySettings(gameState.kind === 'lobby' ? gameState.settings : (gameState as { settings: LobbySettings }).settings);
  if (view.settingsText !== built) changeState(loadingJoinedLobby(view.code, view.settings));
}
const LOBBY_STATUS_TEXT: Partial<Record<LobbyStatus, string>> = { connecting: 'connecting...', reconnecting: 'reconnecting', unavailable: 'offline' };
function shotLobbyView(state: GameState): LobbyView | null {
  if (!urlParams.shot || state.kind !== 'lobby') return null;
  shotLobby ??= sampleLobby(state.code, state.settings, urlParams.members ?? 1, runNickname(playerSettings.nickname), urlParams.guest);
  shotLinks ??= sampleLinks(shotLobby);
  return shotLobby;
}
// The lobby's members as this page knows them: the session's, or a shot's sample.
const NO_MEMBERS: LobbyView['members'] = [];
function lobbyMembers(): LobbyView['members'] {
  return (shotLobby ?? lobbySession?.view())?.members ?? NO_MEMBERS;
}
// The other members' looks, built one a frame from when they appear in the lobby view rather than all in the frame
// that first draws their cars, and kept while they are members.
let lookMembers: readonly unknown[] | null = null;
let memberLooks: { shape: CarShape; color: CarColor }[] = [];
let looksPending = false;
function prepareMemberLooks() {
  const members = lobbyMembers();
  if (members !== lookMembers) {
    lookMembers = members;
    const self = (shotLobby ?? lobbySession?.view())?.self;
    memberLooks = members.filter((member) => member.peer !== self).map((member) => ({ shape: member.shape, color: carColor(member.color) }));
    looksPending = true;
  }
  if (looksPending) looksPending = otherCarMeshes.prepare(memberLooks);
}
function lobbyHudValues(state: Extract<GameState, { kind: 'lobby' }>): LobbyHudValues {
  const view = shotLobbyView(state) ?? lobbySession?.view();
  if (!view) return { code: state.code, players: 1, status: 'offline' };
  const links = shotLinks ?? lobbyMesh?.peers();
  return {
    code: view.code,
    players: view.members.length,
    status: LOBBY_STATUS_TEXT[view.status] ?? (state.role === 'guest' ? guestNetText() : null),
    hint: lobbyRaces() ? lobbyHint(state.role, lobbyRacing(), raceRefused, performance.now()) : null,
    names: view.members.map((member) => ({
      nickname: member.nickname,
      host: member.role === 'host',
      you: member.peer === view.self,
      link: links?.get(member.peer) ?? null,
      color: tagColor(carColor(member.color).body),
    })),
  };
}
// A guest takes part only through its link to the host: what it waits for, when it does.
function guestNetText(): string | null {
  if (!lobbyLink) return null;
  const link = lobbyLink.hostLink();
  if (link === 'failed') return 'no link to host - esc';
  if (link !== 'open') return 'connecting to host...';
  return watchText(lobbyLink.guestStatus() === 'running', lobbyLink.guestHeld(), lobbyLink.ownSlot(), lobbyLink.slots());
}
let lobbyLayout: string | null = null; // which lobby elements were drawn: a change of them redraws the text layer
// The members' names and colours, remembered for the results board whenever the member list changes.
function rememberMembers() {
  const members = lobbyMembers();
  if (members === namedMembers || members.length === 0) return;
  namedMembers = members;
  memberNames.remember(members.map((member) => ({ peer: member.peer, nickname: member.nickname, color: tagColor(carColor(member.color).body) })));
}
function applyCreateLobbyChange(change: CreateLobbyChange) {
  if (gameState.kind === 'lobby') {
    const { state, announce } = lobbySettingsChange(gameState, change, randomCitySeed);
    if (announce) lobbySession?.setSettings(announce);
    return changeState(state);
  }
  const { screen, leave, create } = change;
  if (gameState.kind !== 'createLobby') return;
  if (leave) return changeState(pressEscape(gameState));
  const next = { ...gameState, ...screen };
  if (create) return changeState(loadingLobby(next.draft));
  changeState(next);
}
// Ahead of every other key handler: on the settings and create lobby screens their keys act only here, and while
// the nickname or seed is typed no other key does anything (Cmd and Ctrl combinations still reach the browser).
window.addEventListener(
  'keydown',
  (event) => {
    const createScreen = createScreenShown(gameState);
    if ((gameState.kind !== 'settings' && !createScreen && gameState.kind !== 'joinLobby') || !listShown() || devMenu.isOpen()) return;
    const editing = gameState.kind === 'joinLobby' || (createScreen ?? (gameState as { editing: unknown })).editing !== null; // the code field always types
    const outcome = modifiedKeyOutcome(editing, event);
    if (outcome === 'browser') return;
    const key = outcome === 'read' ? settingsKeyFromEvent(event.code, event.key, editing) : null;
    if (!editing && !key) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!key || (key === 'enter' && !onScreen())) return;
    // Held keys repeat typing, moving and stepping, never Enter, Esc or a switch.
    if (event.repeat && !(gameState.kind === 'settings' ? settingsKeyRepeats(gameState, key) : key !== 'enter' && key !== 'escape')) return;
    if (gameState.kind === 'joinLobby') applyJoinLobbyChange(joinLobbyKey(gameState, key));
    else if (createScreen) applyCreateLobbyChange(createLobbyKey(createScreen, key));
    else if (gameState.kind === 'settings') applySettingsChange(settingsKey(gameState, shownPlayerSettings(), key));
  },
  { capture: true },
);
// A paste (Cmd or Ctrl+V, or the browser's menu) goes into the field being typed, as typed characters: the code on
// the join screen, the seed or the nickname being typed. Anywhere else it is the browser's.
window.addEventListener('paste', (event) => {
  if (!listShown() || devMenu.isOpen()) return;
  let text: string;
  try {
    text = event.clipboardData?.getData('text/plain') ?? '';
  } catch {
    text = '';
  }
  const createScreen = createScreenShown(gameState);
  const createChange = createScreen && createLobbyPaste(createScreen, text);
  const settingsScreen = gameState.kind === 'settings' ? settingsPaste(gameState, shownPlayerSettings(), text) : null;
  if (gameState.kind === 'joinLobby') changeState({ ...gameState, ...joinLobbyPaste(gameState, text) });
  else if (createChange) applyCreateLobbyChange(createChange);
  else if (gameState.kind === 'settings' && settingsScreen) changeState({ ...gameState, ...settingsScreen });
  else return;
  event.preventDefault();
});
// The inputs of the race being driven, one per tick it reads them.
const recorder = new InputRecorder();
let recordedRace: Race | null = null;

// In dev builds and with replay=1: the finished race's log, packed and unpacked, replayed headless as a server would.
function checkReplay(race: Race, car: Car) {
  const decoded = decodeLogText(encodeLogText(recorder.log()));
  if (!decoded.ok) {
    console.log(`replay: the log was refused (${decoded.fault})`);
    return;
  }
  const started = performance.now();
  const replayWorld = createWorld({ ...world.citySettings }, { ...world.carSettings }, false);
  startRace(replayWorld, generateRoute(replayWorld.roadGraph, race.route.seed, { length: race.route.target }));
  if (race === urlChangedRace) {
    if (urlGate !== null) replayWorld.race!.nextGate = urlGate;
    placeUrlCar(replayWorld);
  }
  const result = replayInWorld(replayWorld, decoded.log);
  const replayed = result.finished ? String(result.ticks) : `none (${result.reason})`;
  const ms = Math.round(performance.now() - started);
  const sameCar = JSON.stringify(replayWorld.car) === JSON.stringify(car);
  console.log(
    `replay: finish tick live ${raceTicks(race, world.tick)} vs replay ${replayed}, car ${sameCar ? 'same' : 'different'}, ${decoded.log.length} ticks, ${encodeLogText(decoded.log).length} characters, ${ms} ms`,
  );
}

// autodrive=1: the test driver drives every single-player race (never stored: the parameter keeps the daily's try out of storage).
// Steering is tapped as on a keyboard (as driveRace's keys), so every input is one the input log takes.
const AUTODRIVE_STEER_THRESHOLD = 0.5;
let autodriver: { race: Race; state: DriverState; steerLeft: number } | null = null;
function raceInput() {
  if (!urlParams.autodrive || !world.race) return readCarInput();
  if (autodriver?.race !== world.race) autodriver = { race: world.race, state: createDriver(), steerLeft: 0 };
  const input = driverInput(world, autodriver.state);
  autodriver.steerLeft += input.steer;
  const steer = autodriver.steerLeft >= AUTODRIVE_STEER_THRESHOLD ? 1 : autodriver.steerLeft <= -AUTODRIVE_STEER_THRESHOLD ? -1 : 0;
  autodriver.steerLeft -= steer;
  return { ...input, steer };
}
if (probe) {
  Object.assign(window, {
    perfProbe: {
      take: () => probe.take(),
      state: () => ({
        kind: gameState.kind,
        screenDrawn: onScreen(),
        phase: shownRace()?.phase ?? null,
        speed: Math.hypot(world.car.velocityX, world.car.velocityZ),
        particles: particles.list.length,
        grid: [hud.columns, hud.rows],
        scene: [scene.width, scene.height],
        lobby: lobbyLink ? { slot: lobbyLink.ownSlot(), guest: lobbyLink.net instanceof LobbyGuest, stats: structuredClone(lobbyLink.net.stats) } : null,
      }),
    },
  });
}

// Larger than needed up close, so the depth buffer keeps precision for curbs and markings far away.
const NEAR_PLANE = 0.5;
// Never moved back: the first frame after a long task can carry a time from before it.
let previousTimeMs = performance.now();

function frame(timeMs: number) {
  if (dead) return;
  probe?.begin();
  drawFrame(timeMs);
  probe?.end();
}

function drawFrame(timeMs: number) {
  requestAnimationFrame(frame);
  // The previous frame was drawn completely, with the glyph atlas built before the loop started.
  if (urlParams.shot && framesDrawn > 0) canvas.dataset.ready = 'true';
  framesDrawn++;
  const dt = heldTick === null ? capFrameSeconds(Math.max(0, timeMs - previousTimeMs) / 1000) : 0;
  previousTimeMs = Math.max(previousTimeMs, timeMs);
  updateLobby();
  lobbyLink?.pump('frame');
  probe?.lap('lobby');
  // A lobby race newly shown: every car jumped to the grid, so nothing is smoothed and the camera cuts behind the car.
  if (raceStarts.seen(lobbyShown()?.world.state.race ?? null)) {
    carCorrections.clear();
    if (shownRace()) faceCarHeading();
  }
  if (gameState.kind === 'lobby') {
    gameState = lobbyAfterRace(gameState, lobbyRacing(), performance.now());
    rememberMembers();
  }
  const frameImpact: { hardest: Impact | null } = { hardest: lobbyHardest };
  lobbyHardest = null;
  if (heldTick === null) advanceClock(clock, dt, () => {
    // In the lobby the car is the lobby simulation's (lobbyLink); the world's clock only moves the signals.
    if (gameState.kind === 'lobby') {
      world.tick++;
      return;
    }
    carInput = settings.movement === Movement.Car && gameState.kind === 'race' ? raceInput() : NO_INPUT;
    probe?.tick();
    const reading = world.race?.phase === 'running' ? world.race : null;
    const { impact, race: raceEvent } = stepWorld(world, carInput);
    observeRace(raceCues, world.race, world.tick, raceEvent);
    if (reading) {
      if (reading !== recordedRace) recorder.reset();
      recordedRace = reading;
      recorder.record(carInput);
    }
    // The daily's finish is written at the finishing tick, with its log; past the timer's cap it did not finish.
    if (gameState.kind === 'race' && gameState.mode === 'daily' && gameState.finished === null) {
      if (reading && recorder.overflowed) setGameState(giveUp(gameState));
      else if (raceEvent?.kind === 'finish') {
        storeDaily(finishedRecord(gameState.day, raceEvent.ticks, encodeLogText(recorder.log())));
        gameState = raceFinished(gameState, raceEvent.ticks);
        dailyBackend?.finished();
      }
    }
    if (raceEvent?.kind === 'finish' && (import.meta.env.DEV || urlParams.replay)) {
      const finished = world.race!;
      const car = { ...world.car };
      setTimeout(() => checkReplay(finished, car));
    }
    if (impact) {
      if (!document.hidden) crashDebris(impact);
      frameImpact.hardest = hardestImpact(frameImpact.hardest, impact, document.hidden);
      if (urlParams.audioDebug && impactLog.length < 1000) impactLog.push(impact.speed);
    }
    driftParticles();
    const next = afterTick(gameState, world.race, world.tick);
    if (next !== gameState) setGameState(next);
  });
  probe?.lap('simulation');
  // Nothing is kept for later: a cue while the context is not running or the tab is hidden is dropped.
  const frameRace = shownRace();
  observeRace(raceCues, frameRace, shownTick(), null);
  const cue = takeCue(raceCues);
  if (cue && !document.hidden) {
    const time = raceSounds.play(cue);
    if (time !== null && urlParams.audioDebug && raceSoundLog.length < 1000) raceSoundLog.push({ kind: cue, time, tick: world.tick });
  }
  const { hardest } = frameImpact;
  if (hardest) thuds.hit(hardest.speed, hardest.normalX, hardest.normalZ, engineHeard(gameState, world.race !== null));
  updateParticles(particles, dt, ground);
  // Drawn between the last two ticks by the time left over, so motion is smooth on any refresh rate.
  const { car } = world;
  const drawnCar = blendCars(world.previousCar, car, lobbyLink && gameState.kind === 'lobby' ? lobbyLink.fraction() : clock.leftover / TICK_SECONDS);
  // In a lobby the player may have no car yet (or none at all): then it watches, with no car, headlights, speedometer
  // or engine of its own.
  const lobby = lobbyShown();
  const hasCar = ownCarShown(gameState.kind === 'lobby', lobby?.ownSlot ?? -1);
  if (hasCar && !hadCar) faceCarHeading();
  hadCar = hasCar;
  prepareMemberLooks();
  const others = lobby
    ? otherCars({ cars: lobby.world.state.cars, previousCars: lobby.world.previousCars, slots: lobby.slots }, lobbyMembers(), lobby.ownSlot, lobby.fraction)
    : [];
  carCorrections.apply(others, dt);
  drawnOthers = others;
  let fovBoost = 0;
  if (settings.movement === Movement.FlyCamera) {
    updateFlyCamera(camera, dt);
    if (!settings.noclip) pushOutOfColliders(camera.position, CAMERA_RADIUS, world.colliders);
  } else if (gameState.kind === 'garage') {
    takeMouseMovement();
    camera.position = [...GARAGE_CAMERA.position];
    camera.yaw = GARAGE_CAMERA.yaw;
    camera.pitch = GARAGE_CAMERA.pitch;
  } else if (menuFlight()) {
    takeMouseMovement();
    const pose = flightPose(flight, world.tick + clock.leftover / TICK_SECONDS);
    camera.position = pose.position;
    camera.yaw = pose.yaw;
    camera.pitch = pose.pitch;
  } else if (!hasCar) {
    takeMouseMovement();
    Object.assign(camera, watchCamera(startJunction(world.city)));
  } else {
    fovBoost = updateChaseCamera(camera, chase, drawnCar, world.carSettings, chaseSettings, world.colliders, dt);
  }
  probe?.lap('update');
  // The countdown holds the car and reads no input, so the engine idles through it.
  const pedalsRead = (gameState.kind === 'race' || gameState.kind === 'lobby') && frameRace?.phase !== 'countdown';
  engineInput.speed = engineSpeed(drawnCar);
  engineInput.topSpeed = world.carSettings.topSpeed;
  engineInput.throttle = pedalsRead ? carInput.throttle : 0;
  engineInput.brake = pedalsRead ? carInput.brake : 0;
  const carHeard = engineHeard(gameState, world.race !== null) && hasCar;
  engine.update(engineInput, carHeard);
  screechInput.slide = slideSpeed(drawnCar);
  screechInput.speed = Math.abs(engineInput.speed);
  screech.update(screechInput, carHeard);
  ambienceInput.speed = engineInput.speed;
  ambienceInput.topSpeed = engineInput.topSpeed;
  ambienceInput.car = carHeard;
  ambience.update(ambienceInput, ambienceHeard(gameState));
  // Other players' cars are heard from where they are drawn, as seen from the camera.
  carVoiceFrames.length = 0;
  if (lobby) {
    for (const other of others) {
      const now = lobby.world.state.cars[other.slot];
      const before = lobby.world.previousCars[other.slot];
      const throttle = now && before ? inferThrottle(before, now, otherThrottles[other.slot] ?? 0, audioTuning.cars) : 0;
      carVoiceFrames.push(voiceFrame(other.slot, other.car, throttle));
    }
  }
  for (let slot = 0; slot < otherThrottles.length; slot++) otherThrottles[slot] = 0;
  for (const voice of carVoiceFrames) otherThrottles[voice.slot] = voice.throttle;
  carVoices.update(carVoiceFrames, listenerPose(camera), lobby ? lobby.world.carSettings.topSpeed : 0, engineHeard(gameState, world.race !== null));
  probe?.lap('audio');

  let questionShown = false;
  // The HUD's panels this frame, which the other players' names keep clear of; null when no names are drawn.
  let hudRects: HudRect[] | null = null;
  if (gameState.kind === 'dailyResults') resultsBoard?.show(gameState.day);
  else resultsBoard?.hide();
  if (urlParams.hud !== 'test') {
    if (settings.movement !== Movement.Car || gameState.kind !== 'lobby') nameLabels.forget();
    if (settings.movement !== Movement.Car) {
      hud.clear();
    } else if (gameState.kind === 'loading') {
      drawLoadingScreen(hud);
    } else if (gameState.kind === 'menu') {
      drawMenuScreen(hud, gameState.selected);
    } else if (gameState.kind === 'preRace') {
      drawPreRaceScreen(hud, { day: gameState.day, route: gameState.route, minimap, tick: world.tick });
    } else if (gameState.kind === 'results') {
      drawFinishScreen(hud, gameState.ticks, gameState.selected);
    } else if (gameState.kind === 'dailyResults') {
      drawDailyResultsScreen(hud, dailyResultsShown(gameState), gameState.selected);
    } else if (gameState.kind === 'garage') {
      drawGarageScreen(hud, { selected: gameState.selected, settings: playerSettings });
    } else if (gameState.kind === 'createLobby') {
      drawCreateLobbyScreen(hud, gameState);
    } else if (gameState.kind === 'joinLobby') {
      drawJoinLobbyScreen(hud, gameState);
    } else if (gameState.kind === 'settings') {
      drawSettingsScreen(hud, { screen: gameState, settings: shownPlayerSettings(), fullscreen: isFullscreen() });
    } else if (gameState.kind === 'lobby' && gameState.settingsScreen) {
      drawCreateLobbyScreen(hud, gameState.settingsScreen);
    } else {
      const lobbyValues = gameState.kind === 'lobby' ? lobbyHudValues(gameState) : undefined;
      const confirmed = confirmedLobby();
      const board = confirmed && lobbyResults.board(confirmed.tick);
      const hosting = gameState.kind === 'lobby' && gameState.role === 'host';
      const asking = gameState.kind === 'lobby' && !!gameState.asking;
      // The host's question has its place while a race counts down or runs (and while it is asked).
      const question = hosting && lobbyRaces() && (lobbyRacing() || asking) ? { asked: asking, texts: END_RACE_QUESTION } : undefined;
      const line = lobby ? raceLine(lobby.world.state.race, frameRace, lobby.ownSlot) : null;
      // In a lobby the elements come and go without a change of state: any change of which are drawn (or of the
      // panel's size) redraws the text layer, so nothing is left behind.
      const layout = lobbyValues ? JSON.stringify([lobbyPanelSize(lobbyValues), !!frameRace, !!board, line, !!question]) : null;
      if (layout !== lobbyLayout) {
        lobbyLayout = layout;
        hud.clear();
      }
      drawnRace = { race: frameRace, line, board: board || null };
      const markers: MinimapMarker[] = others.map(({ car: other, color }) => ({ x: other.x, z: other.z, color: tagColor(color.body) }));
      hudRects = [];
      const questionDrawn = drawHud(hud, {
        speed: hasCar ? Math.hypot(drawnCar.velocityX, drawnCar.velocityZ) : null,
        topSpeed: world.carSettings.topSpeed,
        minimap: { minimap, car: hasCar ? drawnCar : null, others: markers },
        lobby: lobbyValues,
        race: frameRace
          ? {
              race: frameRace,
              tick: shownTick(),
              guidance: routeGuidance(world.roadGraph, frameRace, { ...drawnCar, heading: camera.yaw }),
              giveUp: gameState.kind === 'race' && gameState.mode === 'daily' ? gameState.givingUp : undefined,
            }
          : undefined,
        raceLine: line,
        board: board ? { rows: board, hint: hosting ? BOARD_HOST_HINT : BOARD_GUEST_HINT } : null,
        question,
      }, hudRects);
      questionShown = questionDrawn && canAskGiveUp(gameState.kind === 'lobby' ? END_RACE_QUESTION : GIVE_UP_QUESTION);
    }
  }
  shownScreen = drawnScreen(gameState, questionShown);
  if (gameState.kind === 'loading' && !holdLoading && !loadPending) {
    loadPending = true;
    setTimeout(finishLoading);
  }
  probe?.lap('text');
  const [cameraX, cameraY, cameraZ] = camera.position;
  const degrees = (radians: number) => Math.round((radians * 180) / Math.PI);
  devMenu.setInfo(
    `camera ${cameraX.toFixed(1)}, ${cameraY.toFixed(1)}, ${cameraZ.toFixed(1)}` +
      `  yaw ${degrees(camera.yaw)}°  pitch ${degrees(camera.pitch)}°  seed ${world.citySettings.seed}  tick ${world.tick}` +
      `\ncar ${car.x.toFixed(1)}, ${car.z.toFixed(1)}  heading ${degrees(car.heading)}°` +
      `  ${(Math.hypot(car.velocityX, car.velocityZ) * 3.6).toFixed(0)} km/h${car.drifting ? '  DRIFT' : ''}  traction ${car.traction.toFixed(2)}` +
      `\ninput throttle ${carInput.throttle}  brake ${carInput.brake}  steer ${carInput.steer}  drift ${carInput.drift}`,
  );
  probe?.lap('devInfo');

  const crtImage = updateGlyphImage(settings.renderMode === RenderMode.CrtGlyphs);
  // Full resolution and normals skip the ASCII pass and draw the scene straight to the screen.
  const showNormals = settings.renderMode === RenderMode.Normals;
  const fullResolution = settings.renderMode === RenderMode.FullResolution || showNormals;
  const target = fullResolution ? { framebuffer: null, width: canvas.width, height: canvas.height } : scene;
  gl!.bindFramebuffer(gl!.FRAMEBUFFER, target.framebuffer);
  gl!.viewport(0, 0, target.width, target.height);
  gl!.enable(gl!.DEPTH_TEST);
  gl!.clearColor(background[0], background[1], background[2], 0);
  probe?.gpuPass('scene');
  gl!.clear(gl!.COLOR_BUFFER_BIT | gl!.DEPTH_BUFFER_BIT);

  gl!.useProgram(program);
  gl!.uniform3fv(fogColorLocation, background);
  gl!.uniform1f(fogStartLocation, settings.fogStart);
  gl!.uniform1f(fogEndLocation, settings.viewDistance);
  gl!.uniform1i(showNormalsLocation, showNormals ? 1 : 0);
  // The menu's flight passes over the car parked on the middle junction; it and its headlights stay out of the way.
  // The garage draws its own car instead, on its own stage, under its own light.
  const inGarage = gameState.kind === 'garage';
  gl!.uniform3fv(lightDirectionLocation, inGarage ? GARAGE_LIGHT_DIRECTION : LIGHT_DIRECTION);
  gl!.uniform1f(ambientLocation, inGarage ? GARAGE_AMBIENT : settings.ambient);
  gl!.uniform1f(lightIntensityLocation, inGarage ? GARAGE_LIGHT_INTENSITY : settings.lightIntensity);
  const carShown = !menuFlight() && !inGarage && gameState.kind !== 'loading' && hasCar;
  const light = headlight(drawnCar);
  const halfAngle = (settings.headlightAngle * Math.PI) / 360;
  gl!.uniform3fv(headlightPositionLocation, light.position);
  gl!.uniform3fv(headlightDirectionLocation, light.direction);
  gl!.uniform1f(headlightOuterCosLocation, Math.cos(halfAngle));
  gl!.uniform1f(headlightInnerCosLocation, Math.cos(halfAngle * (1 - HEADLIGHT_SOFT_EDGE)));
  gl!.uniform1f(headlightRangeLocation, settings.headlightRange);
  gl!.uniform1f(headlightIntensityLocation, headlightsOn && carShown ? settings.headlightIntensity : 0);
  gl!.uniform1i(sceneScatterMaterialsLocation, SCATTER_MATERIALS);
  gl!.uniform4fv(scatterParamsLocation, scatterParams());
  gl!.uniform4fv(windowStylesLocation, WINDOW_STYLE_PARAMS);
  gl!.uniform1f(windowLitMaterialLocation, MATERIAL.windowLit);
  gl!.uniform1f(windowDarkMaterialLocation, MATERIAL.windowDark);
  // Full resolution draws straight to the screen, where each pixel stands in for a cell.
  const samples = fullResolution ? 1 : settings.supersample;
  const pointCells = [target.width / samples, target.height / samples];
  gl!.uniform1f(supersampleLocation, samples);
  gl!.uniform1i(beaconOnLocation, world.tick % BEACON_CYCLE_TICKS < BEACON_ON_TICKS ? 1 : 0);
  gl!.uniform1i(brakingLocation, carInput.brake > 0 ? 1 : 0);
  gl!.uniform1i(nextGateLocation, frameRace?.nextGate ?? 0);
  const pulse = 0.5 + 0.5 * Math.cos((2 * Math.PI * (world.tick % GATE_PULSE_TICKS)) / GATE_PULSE_TICKS);
  gl!.uniform1f(gatePulseLocation, GATE_PULSE_MIN + (1 - GATE_PULSE_MIN) * pulse);
  const aspect = canvas.width / canvas.height;
  const fieldOfView = ((settings.fovDegrees + fovBoost) * Math.PI) / 180;
  const projection = perspective(inGarage ? garageFieldOfView(fieldOfView, aspect) : fieldOfView, aspect, NEAR_PLANE, settings.viewDistance);
  gl!.uniformMatrix4fv(projectionLocation, false, projection);
  gl!.activeTexture(gl!.TEXTURE3);
  updateSignalTexture(gl!, signals, world.signalOffsets.map((offset) => signalPhase(world.tick, offset)));
  gl!.uniform1i(signalsTextureLocation, 3);
  const view = viewMatrix(camera);

  // While a city loads the scene stays empty under the loading line.
  const sceneShown = gameState.kind !== 'loading';
  // Stars first and without depth, so anything in the city covers them.
  gl!.useProgram(skyProgram);
  gl!.uniformMatrix4fv(skyViewRotationLocation, false, viewMatrix({ ...camera, position: [0, 0, 0] }));
  gl!.uniformMatrix4fv(skyProjectionLocation, false, projection);
  gl!.uniform1f(skyMaterialLocation, MATERIAL.star);
  gl!.uniform2fv(skyCellsLocation, pointCells);
  gl!.uniform1f(skyPointSizeLocation, samples);
  gl!.disable(gl!.DEPTH_TEST);
  gl!.bindVertexArray(starVao);
  if (sceneShown) gl!.drawArrays(gl!.POINTS, 0, starCount);
  gl!.enable(gl!.DEPTH_TEST);
  gl!.useProgram(program);

  updateGateMesh(frameRace);
  const playerCar = updateCarMesh();
  if (inGarage) {
    draw(garageFloorMesh, gl!.TRIANGLES, view);
    draw(playerCar, gl!.TRIANGLES, view, rotationY(garageHeading(world.tick + clock.leftover / TICK_SECONDS)));
  } else if (sceneShown) {
    if (!urlParams.noCity) for (const mesh of cityMeshes) draw(mesh, gl!.TRIANGLES, view);
    if (gateMesh) draw(gateMesh, gl!.TRIANGLES, view);
  }
  if (carShown) draw(playerCar, gl!.TRIANGLES, view, multiply(translation(drawnCar.x, 0, drawnCar.z), rotationY(drawnCar.heading)));
  // The other players' cars, their lamps glowing but lighting nothing (the scene has one headlight, the player's); their
  // brake lights stay dim, as their pedals aren't known here.
  const othersShown = sceneShown && !inGarage ? others : [];
  gl!.uniform1i(brakingLocation, 0);
  for (const { car: other, shape, color } of othersShown) {
    draw(otherCarMeshes.get(shape, color), gl!.TRIANGLES, view, multiply(translation(other.x, 0, other.z), rotationY(other.heading)));
  }
  otherCarMeshes.retain(othersShown, memberLooks);

  const particleCount = particleVertices(particles);
  if (particleCount > 0 && sceneShown) {
    gl!.useProgram(particleProgram);
    gl!.uniformMatrix4fv(particleViewLocation, false, view);
    gl!.uniformMatrix4fv(particleProjectionLocation, false, projection);
    gl!.uniform3fv(particleFogColorLocation, background);
    gl!.uniform1f(particleFogStartLocation, settings.fogStart);
    gl!.uniform1f(particleFogEndLocation, settings.viewDistance);
    gl!.uniform2fv(particleCellsLocation, pointCells);
    gl!.uniform1f(particlePointSizeLocation, samples);
    gl!.bindBuffer(gl!.ARRAY_BUFFER, particleBuffer);
    gl!.bufferSubData(gl!.ARRAY_BUFFER, 0, particles.vertices, 0, particleCount * FLOATS_PER_PARTICLE);
    gl!.bindVertexArray(particleVao);
    gl!.drawArrays(gl!.POINTS, 0, particleCount);
  }
  probe?.lap('scene');
  // The names over the other cars, projected with this frame's camera into the text layer.
  drawnLabels = [];
  if (hudRects) {
    const tags: NameTag[] = othersShown.map(({ slot, car: other, color, nickname, height }) => ({ slot, text: nickname ?? '', color: tagColor(color.body), x: other.x, z: other.z, height }));
    const labelView = { viewProjection: multiply(projection, view), camera: camera.position, sceneColumns: cells.width, sceneRows: cells.height, columns: hud.columns, rows: hud.rows };
    drawnLabels = placeLabels(tags, labelView, nameOccluders(world.colliders), hudRects);
    nameLabels.draw(hud, drawnLabels, hudRects);
  }
  probe?.lap('labels');
  if (fullResolution) return;

  asciiPasses(view, world.tick, crtImage);
  probe?.lap('ascii');
}
started = true;
requestAnimationFrame(frame);
