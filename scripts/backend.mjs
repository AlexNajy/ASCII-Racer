// Every backend test against the local Supabase stack (Docker must be running): start what is needed, reset the
// database, pgTAP, the database lint, the functions' unit tests, the functions end to end over HTTP, then lobby
// presence end to end over Realtime, then the peer mesh and lobby races between real browsers, then the daily in a
// real browser.
// `node scripts/backend.mjs start` only starts the stack, `node scripts/backend.mjs stop` stops it.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const DENO_CONFIG = 'supabase/functions/deno.json';
const UNIT_TESTS = ['supabase/functions/tests/handlers.test.ts', 'supabase/functions/tests/http.test.ts'];
const E2E_TESTS = ['supabase/functions/tests/e2e.test.ts'];
const LOBBY_TESTS = 'scripts/lobby-e2e.ts';
const BROWSER_TESTS = 'scripts/lobby-browsers.mjs';
const RACE_BROWSER_TESTS = 'scripts/lobby-race-browsers.ts';
const DAILY_BROWSER_TESTS = 'scripts/daily-browsers.ts';
const FUNCTIONS = ['start-attempt', 'submit-run'];
const FUNCTIONS_READY_MS = 60_000; // the functions answering after a start or a restart of their runtime
const BOOT_ERRORS_FINAL = 3; // BOOT_ERROR answers in a row that say the runtime can't load the files it has mounted
const POLL_MS = 500;

function run(command, args, options = {}) {
  console.log(`\n> ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function supabase(...args) {
  run('npx', ['--no', 'supabase', ...args]);
}

function deno(args, env) {
  run('npx', ['--no', 'deno', 'test', '--config', DENO_CONFIG, ...args], { env: { ...process.env, ...env } });
}

function status() {
  const result = spawnSync('npx', ['--no', 'supabase', 'status', '-o', 'json'], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`supabase status failed: ${result.stderr}`);
  return JSON.parse(result.stdout.slice(result.stdout.indexOf('{')));
}

function running() {
  return spawnSync('npx', ['--no', 'supabase', 'status', '-o', 'json'], { encoding: 'utf8' }).status === 0;
}

function projectId() {
  const match = /"project_id"\s*:\s*"([^"]+)"/.exec(readFileSync('supabase/config.jsonc', 'utf8'));
  if (!match) throw new Error('no project_id in supabase/config.jsonc');
  return match[1];
}

// True once every function answers a request without a token with 401, false when its runtime keeps failing to boot
// it or nothing answers in time.
async function functionsServe(apiUrl) {
  const deadline = Date.now() + FUNCTIONS_READY_MS;
  let bootErrors = 0;
  for (;;) {
    const answers = await Promise.all(
      FUNCTIONS.map((name) =>
        fetch(`${apiUrl}/functions/v1/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10_000) })
          .then(async (response) => ({ status: response.status, text: await response.text() }))
          .catch((error) => ({ status: 0, text: String(error) })),
      ),
    );
    if (answers.every(({ status }) => status === 401)) return true;
    bootErrors = answers.some(({ text }) => text.includes('BOOT_ERROR')) ? bootErrors + 1 : 0;
    if (bootErrors >= BOOT_ERRORS_FINAL || Date.now() > deadline) {
      console.log(`functions answered: ${answers.map(({ status, text }) => `${status} ${text.slice(0, 120)}`).join(' | ')}`);
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

// The stack, with the Edge Runtime serving the checked-out files. The runtime mounts each file of the functions'
// imports on its own; git writing one anew (unlink, then create) leaves a running runtime without it (BOOT_ERROR once
// a worker boots again), so a stack that was already running gets its runtime restarted, and the whole stack restarted
// if that is not enough (a file new to the imports is mounted only when the container is made).
async function start() {
  const reused = running();
  supabase('start');
  let restarted = true;
  if (reused) {
    const container = `supabase_edge_runtime_${projectId()}`;
    console.log(`\n> docker restart ${container}`);
    restarted = spawnSync('docker', ['restart', container], { stdio: 'inherit' }).status === 0;
  }
  if (restarted && (await functionsServe(status().API_URL))) return;
  console.log('\nthe functions do not serve the checked-out files: restarting the stack');
  supabase('stop');
  supabase('start');
  if (!(await functionsServe(status().API_URL))) {
    console.error('the functions still do not answer');
    process.exit(1);
  }
}

if (process.argv[2] === 'stop') {
  supabase('stop');
} else if (process.argv[2] === 'start') {
  await start();
} else {
  await start();
  supabase('db', 'reset');
  supabase('test', 'db');
  supabase('db', 'lint', '--fail-on', 'warning');
  deno(UNIT_TESTS);
  const stack = status();
  deno(['--allow-net', '--allow-env', ...E2E_TESTS], {
    SUPABASE_URL: stack.API_URL,
    SUPABASE_PUBLISHABLE_KEY: stack.PUBLISHABLE_KEY,
    SUPABASE_ANON_KEY: stack.ANON_KEY,
    SUPABASE_SERVICE_KEY: stack.SECRET_KEY ?? stack.SERVICE_ROLE_KEY,
  });
  const lobbyEnv = { ...process.env, SUPABASE_URL: stack.API_URL, SUPABASE_PUBLISHABLE_KEY: stack.PUBLISHABLE_KEY };
  run('node', ['--disable-warning=ExperimentalWarning', '--test', LOBBY_TESTS], { env: lobbyEnv });
  run('node', ['--test', BROWSER_TESTS], { env: lobbyEnv });
  run('node', ['--disable-warning=ExperimentalWarning', '--test', RACE_BROWSER_TESTS], { env: lobbyEnv });
  const dailyEnv = { ...lobbyEnv, SUPABASE_SERVICE_KEY: stack.SECRET_KEY ?? stack.SERVICE_ROLE_KEY };
  run('node', ['--disable-warning=ExperimentalWarning', '--test', DAILY_BROWSER_TESTS], { env: dailyEnv });
}
