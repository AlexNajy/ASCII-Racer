// The Edge Functions without Docker: a Deno type check of every function and the Deno unit tests (`npm run check`).
import { spawnSync } from 'node:child_process';
import { DENO_CONFIG, E2E_TESTS, ENTRY_POINTS, UNIT_TESTS } from './functions-config.mjs';

for (const args of [
  ['check', '--config', DENO_CONFIG, ...ENTRY_POINTS, ...E2E_TESTS],
  ['test', '--config', DENO_CONFIG, ...UNIT_TESTS],
]) {
  const result = spawnSync('npx', ['--no', 'deno', ...args], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
