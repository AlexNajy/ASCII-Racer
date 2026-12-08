import { assert, assertEquals } from '@std/assert';
import {
  dayNumber,
  drivenDailyLog,
  encodeLogText,
  inputCode,
  MAX_RUN_TICKS,
  replayDaily,
  SIMULATION_VERSION,
} from './dailyLog.ts';
import { REFUSED_REPLAYS_MAX } from '../_shared/handlers.ts';
import { parseDailyResults, RESULT_BUCKETS, TOP_ROWS } from '../../../src/app/dailyResults.ts';

// The functions over HTTP on the local stack (npm run backend:test sets the environment): real sign-ins, real logs,
// the database checked with the service key afterwards.

function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set; run npm run backend:test`);
  return value;
}

const API = env('SUPABASE_URL');
const PUBLISHABLE_KEY = env('SUPABASE_PUBLISHABLE_KEY');
const ANON_KEY = env('SUPABASE_ANON_KEY');
const SERVICE_KEY = env('SUPABASE_SERVICE_KEY');

interface Player {
  id: string;
  token: string;
}

async function signUp(): Promise<Player> {
  const response = await fetch(`${API}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
    body: '{}',
  });
  const session = await response.json();
  assertEquals(response.status, 200, JSON.stringify(session));
  return { id: session.user.id, token: session.access_token };
}

async function call(
  name: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<{ status: number; json: Record<string, unknown>; ms: number }> {
  const start = performance.now();
  const response = await fetch(`${API}/functions/v1/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const json = await response.json();
  return { status: response.status, json, ms: performance.now() - start };
}

function as(player: Player): Record<string, string> {
  return { Authorization: `Bearer ${player.token}`, apikey: PUBLISHABLE_KEY };
}

async function rest(path: string, key: string, token = key): Promise<{ status: number; json: unknown }> {
  const response = await fetch(`${API}/rest/v1/${path}`, { headers: { apikey: key, Authorization: `Bearer ${token}` } });
  return { status: response.status, json: await response.json() };
}

async function serviceRows(table: string, userId: string): Promise<Record<string, unknown>[]> {
  const { status, json } = await rest(`${table}?user_id=eq.${userId}`, SERVICE_KEY);
  assertEquals(status, 200);
  return json as Record<string, unknown>[];
}

function base64url(text: string): string {
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hs256(header: object, payload: object, secret: string): Promise<string> {
  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(unsigned)));
  return `${unsigned}.${base64url(String.fromCharCode(...signature))}`;
}

async function dailyResults(runDay: number, headers: Record<string, string>): Promise<{ status: number; json: unknown }> {
  const response = await fetch(`${API}/rest/v1/rpc/daily_results`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ run_day: runDay }),
  });
  return { status: response.status, json: await response.json() };
}

async function serviceRpc(name: string, args: Record<string, unknown>): Promise<unknown> {
  const response = await fetch(`${API}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const text = await response.text();
  assertEquals(response.status, 200, text);
  return JSON.parse(text);
}

async function serviceInsert(table: string, rows: Record<string, unknown>[]): Promise<void> {
  const response = await fetch(`${API}/rest/v1/${table}`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(rows),
  });
  assertEquals(response.status, 201, await response.text());
}

interface RunRow {
  user_id: string;
  ticks: number;
  nickname: string;
  created_at: string;
}

// What daily_results should answer for `caller` over these runs, worked out here the slow way.
function expectedResults(runs: RunRow[], caller: string): unknown {
  // created_at as Postgres writes it (same offset, trailing zeros dropped) sorts as text.
  const order = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  const sorted = runs.slice().sort((p, q) => p.ticks - q.ticks || order(p.created_at, q.created_at) || order(p.user_id, q.user_id));
  const rank = (ticks: number) => 1 + runs.filter((r) => r.ticks < ticks).length;
  const mine = runs.find((r) => r.user_id === caller);
  if (sorted.length === 0) return { count: 0, own: null, top: [], histogram: null };
  const from = sorted[0].ticks;
  const percentile = sorted[Math.ceil(sorted.length * 0.95) - 1].ticks; // percentile_disc(0.95)
  const to = Math.max(percentile, from + RESULT_BUCKETS);
  const counts = new Array(RESULT_BUCKETS).fill(0);
  for (const r of runs) counts[Math.min(RESULT_BUCKETS - 1, Math.floor(((r.ticks - from) * RESULT_BUCKETS) / (to - from)))]++;
  return {
    count: runs.length,
    own: mine ? { ticks: mine.ticks, rank: rank(mine.ticks), slower: runs.filter((r) => r.ticks > mine.ticks).length } : null,
    top: sorted.slice(0, TOP_ROWS).map((r) => ({ rank: rank(r.ticks), nickname: r.nickname, ticks: r.ticks, own: r.user_id === caller })),
    histogram: { from, to, counts },
  };
}

function report(label: string, ms: number): void {
  console.log(`  ${label}: ${ms.toFixed(0)} ms`);
}

const day = dayNumber(Date.now());
const driven = drivenDailyLog(day);
const run = (log: string, extra: Record<string, unknown> = {}) => ({
  day,
  log,
  nickname: 'e2e racer',
  version: SIMULATION_VERSION,
  ticks: 1, // a claimed time: never read
  ...extra,
});

Deno.test('daily functions end to end', async (t) => {
  const a = await signUp();
  const b = await signUp();
  const c = await signUp();
  const d = await signUp(); // only starts an attempt, for a to not see
  const e = await signUp(); // never starts an attempt
  const f = await signUp();
  const g = await signUp();
  const h = await signUp(); // sends a run naming a in its body
  const i = await signUp(); // sends runs that don't finish until refused

  await t.step('no identity: refused with 401 and nothing stored', async () => {
    const [, payload] = a.token.split('.');
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    const later = { ...claims, exp: claims.exp + 3600 };
    const [header, , signature] = a.token.split('.');
    const tampered = `${header}.${base64url(JSON.stringify(later))}.${signature}`;
    const forged = await hs256({ alg: 'HS256', typ: 'JWT' }, { ...claims }, 'not-the-project-secret-but-32-characters');
    const refusedHeaders: Record<string, string>[] = [
      {},
      { apikey: ANON_KEY },
      { apikey: PUBLISHABLE_KEY },
      { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` },
      { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${PUBLISHABLE_KEY}` },
      { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${forged}` },
      { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${tampered}` },
    ];
    for (const headers of refusedHeaders) {
      for (const [name, body] of [['start-attempt', { day }], ['submit-run', run(driven.text)]] as const) {
        const { status, json } = await call(name, body, headers);
        assertEquals([status, json], [401, { error: 'unauthorized' }], `${name} ${JSON.stringify(headers)}`);
      }
    }
    assertEquals(await serviceRows('attempts', a.id), []);
  });

  await t.step('a 1 MB body is refused before any work', async () => {
    const { status, json, ms } = await call('submit-run', run('A'.repeat(1 << 20)), as(a));
    assertEquals([status, json], [413, { error: 'bodyTooLarge' }]);
    report('1 MB body refused', ms);
  });

  await t.step('a refused run without starting makes no attempt and opens no board', async () => {
    const cut = encodeLogText(driven.log.slice(0, driven.log.length - 60));
    const { status, json } = await call('submit-run', run(cut), as(a));
    assertEquals([status, json], [422, { error: 'logEnded' }]);
    assertEquals(await serviceRows('runs', a.id), []);
    assertEquals(await serviceRows('attempts', a.id), []);
    assertEquals(await dailyResults(day, as(a)), { status: 200, json: null });
  });

  await t.step('start-attempt: started, then already started', async () => {
    assertEquals((await call('start-attempt', { day }, as(a))).json, { status: 'started' });
    assertEquals((await call('start-attempt', { day }, as(a))).json, { status: 'alreadyStarted' });
    assertEquals((await call('start-attempt', { day: day + 1 }, as(a))).json, { error: 'dayNotOpen' });
    assertEquals((await serviceRows('attempts', a.id)).map((row) => row.day), [day]);
  });

  await t.step('a log cut short stores nothing', async () => {
    const cut = encodeLogText(driven.log.slice(0, driven.log.length - 60));
    const { status, json } = await call('submit-run', run(cut), as(a));
    assertEquals([status, json], [422, { error: 'logEnded' }]);
    assertEquals(await serviceRows('runs', a.id), []);
  });

  await t.step('a real log is stored with the ticks the server replayed', async () => {
    const { status, json, ms } = await call('submit-run', run(driven.text), as(a));
    assertEquals([status, json], [200, { status: 'stored', ticks: driven.ticks }]);
    report(`submit-run, real log (${driven.ticks} ticks, ${driven.text.length} characters)`, ms);
    const [stored] = await serviceRows('runs', a.id);
    assertEquals([stored.ticks, stored.nickname, stored.simulation_version], [driven.ticks, 'e2e racer', SIMULATION_VERSION]);
    assertEquals((await serviceRows('run_logs', a.id)).map((row) => row.log), [driven.text]);
  });

  await t.step('the player sees its run only on the board: no row of runs or run_logs, no other attempt', async () => {
    const board = parseDailyResults((await dailyResults(day, as(a))).json);
    assertEquals([board?.own?.ticks, board?.top.find((row) => row.own)?.nickname], [driven.ticks, 'e2e racer']);
    for (
      const path of [
        'runs?select=*',
        `runs?select=*&day=eq.${day}`,
        `runs?select=day,ticks,nickname&user_id=eq.${a.id}`,
        'attempts?select=*,runs(*)',
        'run_logs?select=*',
        `run_logs?select=log&user_id=eq.${a.id}`,
      ]
    ) {
      const { status, json } = await rest(path, PUBLISHABLE_KEY, a.token);
      assertEquals([status, (json as { code?: string }).code], [403, '42501'], path);
    }
    assertEquals((await call('start-attempt', { day }, as(d))).json, { status: 'started' });
    const attempts = await rest('attempts?select=user_id,day', PUBLISHABLE_KEY, a.token);
    assertEquals(attempts, { status: 200, json: [{ user_id: a.id, day }] });
    assertEquals(await rest(`attempts?select=day&user_id=eq.${d.id}`, PUBLISHABLE_KEY, a.token), { status: 200, json: [] });
  });

  await t.step('a second submit gives the stored run without a replay', async () => {
    const { status, json } = await call('submit-run', run('AQ', { nickname: 'other' }), as(a));
    assertEquals([status, json], [200, { status: 'alreadyStored', ticks: driven.ticks }]);
    assertEquals((await serviceRows('runs', a.id))[0].nickname, 'e2e racer');
  });

  await t.step("another player's token can't submit for the first: stored under the token's user or refused", async () => {
    // a's run is stored: answered for a, these would be alreadyStored
    const cut = encodeLogText(driven.log.slice(0, driven.log.length - 60));
    const refused = await call('submit-run', run(cut, { user_id: a.id, userId: a.id }), as(b));
    assertEquals([refused.status, refused.json], [422, { error: 'logEnded' }]);
    assertEquals(await serviceRows('runs', b.id), []);
    assertEquals(await serviceRows('attempts', b.id), []);
    const nickname = 'not a';
    const stored = await call('submit-run', run(driven.text, { nickname, user_id: a.id, userId: a.id, sub: a.id }), as(h));
    assertEquals([stored.status, stored.json], [200, { status: 'stored', ticks: driven.ticks }]);
    const named = await rest(`runs?day=eq.${day}&nickname=eq.${encodeURIComponent(nickname)}&select=user_id,ticks`, SERVICE_KEY);
    assertEquals(named, { status: 200, json: [{ user_id: h.id, ticks: driven.ticks }] });
    assertEquals((await serviceRows('run_logs', h.id)).map((row) => row.log), [driven.text]);
    assertEquals((await serviceRows('attempts', h.id)).map((row) => row.day), [day]);
    assertEquals((await serviceRows('runs', a.id)).map((row) => [row.ticks, row.nickname]), [[driven.ticks, 'e2e racer']]);
    assertEquals((await serviceRows('run_logs', a.id)).map((row) => row.log), [driven.text]);
  });

  await t.step('the worst case: a full log that never finishes', async () => {
    assertEquals((await call('start-attempt', { day }, as(b))).json, { status: 'started' });
    const throttle = inputCode({ throttle: 1, brake: 0, steer: 0, drift: 0 });
    const full = new Uint8Array(MAX_RUN_TICKS).fill(throttle);
    const expected = replayDaily(day, full);
    assert(!expected.finished);
    const { status, json, ms } = await call('submit-run', run(encodeLogText(full)), as(b));
    assertEquals([status, json], [422, { error: expected.reason }]);
    report(`submit-run, worst case (${MAX_RUN_TICKS} ticks of full throttle)`, ms);
    assertEquals(await serviceRows('runs', b.id), []);
  });

  await t.step('one input changed mid-race: refused, or stored with the server ticks', async () => {
    const changed = driven.log.slice();
    const middle = Math.floor(changed.length / 2);
    changed[middle] = inputCode({ throttle: 0, brake: 1, steer: 1, drift: 1 });
    const text = encodeLogText(changed);
    const expected = replayDaily(day, changed);
    const { status, json } = await call('submit-run', run(text), as(b));
    if (expected.finished) {
      assertEquals([status, json], [200, { status: 'stored', ticks: expected.ticks }]);
      assertEquals((await serviceRows('runs', b.id))[0].ticks, expected.ticks);
    } else {
      assertEquals([status, json], [422, { error: expected.reason }]);
      assertEquals(await serviceRows('runs', b.id), []);
    }
    assertEquals((await serviceRows('runs', a.id))[0].ticks, driven.ticks);
  });

  await t.step('two submits racing each other leave one run with its log', async () => {
    assertEquals((await call('start-attempt', { day }, as(c))).json, { status: 'started' });
    const replies = await Promise.all([
      call('submit-run', run(driven.text, { nickname: 'first' }), as(c)),
      call('submit-run', run(driven.text, { nickname: 'second' }), as(c)),
    ]);
    assertEquals(replies.map(({ status, json }) => [status, json.ticks]), [[200, driven.ticks], [200, driven.ticks]]);
    assertEquals(replies.map(({ json }) => json.status).sort(), ['alreadyStored', 'stored']);
    const runs = await serviceRows('runs', c.id);
    assertEquals(runs.length, 1);
    assertEquals(runs[0].nickname, replies[0].json.status === 'stored' ? 'first' : 'second');
    assertEquals((await serviceRows('run_logs', c.id)).map((row) => row.log), [driven.text]);
  });
  await t.step('a run from an identity that never started: stored, the attempt made, on its board', async () => {
    const { status, json } = await call('submit-run', run(driven.text, { nickname: 'late racer' }), as(e));
    assertEquals([status, json], [200, { status: 'stored', ticks: driven.ticks }]);
    assertEquals((await serviceRows('attempts', e.id)).map((row) => row.day), [day]);
    assertEquals((await serviceRows('runs', e.id)).map((row) => [row.ticks, row.nickname]), [[driven.ticks, 'late racer']]);
    assertEquals((await serviceRows('run_logs', e.id)).map((row) => row.log), [driven.text]);
    const board = parseDailyResults((await dailyResults(day, as(e))).json);
    assertEquals(board?.own?.ticks, driven.ticks);
    assertEquals((await call('start-attempt', { day }, as(e))).json, { status: 'alreadyStarted' });
  });

  await t.step('two submits without an attempt racing leave one attempt, one run, one log', async () => {
    const replies = await Promise.all([
      call('submit-run', run(driven.text, { nickname: 'first' }), as(f)),
      call('submit-run', run(driven.text, { nickname: 'second' }), as(f)),
    ]);
    assertEquals(replies.map(({ status, json }) => [status, json.ticks]), [[200, driven.ticks], [200, driven.ticks]]);
    assertEquals(replies.map(({ json }) => json.status).sort(), ['alreadyStored', 'stored']);
    assertEquals((await serviceRows('attempts', f.id)).length, 1);
    assertEquals((await serviceRows('runs', f.id)).length, 1);
    assertEquals((await serviceRows('run_logs', f.id)).map((row) => row.log), [driven.text]);
  });

  await t.step('a submit and a start-attempt racing', async () => {
    const [started, submitted] = await Promise.all([
      call('start-attempt', { day }, as(g)),
      call('submit-run', run(driven.text), as(g)),
    ]);
    assertEquals(started.status, 200);
    assert(['started', 'alreadyStarted'].includes(started.json.status as string), JSON.stringify(started.json));
    assertEquals([submitted.status, submitted.json], [200, { status: 'stored', ticks: driven.ticks }]);
    assertEquals((await serviceRows('attempts', g.id)).length, 1);
    assertEquals((await serviceRows('runs', g.id)).length, 1);
  });

  await t.step('replays that do not finish: counted, then refused before replaying', async () => {
    const short = encodeLogText(driven.log.slice(0, 100));
    for (let n = 1; n <= REFUSED_REPLAYS_MAX; n++) {
      const { status, json } = await call('submit-run', run(short), as(i));
      assertEquals([status, json], [422, { error: 'logEnded' }], `send ${n}`);
    }
    const { status, json } = await call('submit-run', run(short), as(i));
    assertEquals([status, json], [429, { error: 'tooManyRefusals' }]);
    const stopped = await call('submit-run', run(driven.text), as(i));
    assertEquals([stopped.status, stopped.json], [429, { error: 'tooManyRefusals' }], 'a log that would finish is not replayed');
    assertEquals(await serviceRows('runs', i.id), []);
    assertEquals(await serviceRows('attempts', i.id), []);
    assertEquals((await serviceRows('refused_replays', i.id)).map((row) => [row.day, row.refusals]), [[day, REFUSED_REPLAYS_MAX]]);
    const other = await call('submit-run', run(short), as(d));
    assertEquals([other.status, other.json], [422, { error: 'logEnded' }], 'another identity is not refused');
    const racing = Array.from({ length: 20 }, (_, n) => n + 1);
    const counts = await Promise.all(racing.map(() => serviceRpc('count_refused_replay', { player: d.id, run_day: day - 30 })));
    assertEquals(counts.sort((x, y) => Number(x) - Number(y)), racing, 'racing counts all count');
    const { status: restStatus, json: restJson } = await rest('refused_replays?select=*', PUBLISHABLE_KEY, i.token);
    assertEquals([restStatus, (restJson as { code?: string }).code], [403, '42501'], 'the counts are not readable by the player');
  });

  await t.step('daily_results: refused without a sign-in, null without an attempt', async () => {
    const refused: Record<string, string>[] = [
      {},
      { apikey: ANON_KEY },
      { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` },
      { apikey: PUBLISHABLE_KEY },
      { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${PUBLISHABLE_KEY}` },
    ];
    for (const headers of refused) {
      const { status, json } = await dailyResults(day, headers);
      assert(status === 401 || status === 403, `${JSON.stringify(headers)} answered ${status} ${JSON.stringify(json)}`);
    }
    assertEquals(await dailyResults(day + 5, as(a)), { status: 200, json: null });
  });

  await t.step("daily_results: today's board for players with real runs", async () => {
    const { status, json } = await rest(`runs?day=eq.${day}&select=user_id,ticks,nickname,created_at`, SERVICE_KEY);
    assertEquals(status, 200);
    const runs = json as RunRow[];
    assert(runs.length >= 5, 'a, c, e, f and g stored runs today');
    for (const player of [a, b, e]) {
      const answer = await dailyResults(day, as(player));
      assertEquals(answer, { status: 200, json: expectedResults(runs, player.id) });
      assertEquals(parseDailyResults(answer.json), answer.json);
    }
    assertEquals(parseDailyResults((await dailyResults(day, as(a))).json)?.own?.ticks, driven.ticks);
  });

  await t.step("daily_results: another day's board, other players' rows written by the service role", async () => {
    const yesterday = day - 1;
    await serviceInsert('attempts', [a, b, c].map((p) => ({ user_id: p.id, day: yesterday })));
    await serviceInsert('runs', [
      { user_id: b.id, day: yesterday, ticks: 5000, nickname: 'bee', simulation_version: 1, created_at: '2026-01-01T00:00:00Z' },
      { user_id: c.id, day: yesterday, ticks: 5000, nickname: 'sea', simulation_version: 1, created_at: '2026-01-01T00:00:01Z' },
    ]);
    const counts = new Array(RESULT_BUCKETS).fill(0);
    counts[0] = 2;
    const expected = {
      count: 2,
      own: null,
      top: [
        { rank: 1, nickname: 'bee', ticks: 5000, own: false },
        { rank: 1, nickname: 'sea', ticks: 5000, own: false },
      ],
      histogram: { from: 5000, to: 5048, counts },
    };
    const { status, json } = await dailyResults(yesterday, as(a));
    assertEquals([status, json], [200, expected]);
    assertEquals(parseDailyResults(json), expected);
    assertEquals(await dailyResults(yesterday - 1, as(a)), { status: 200, json: null });
  });
});
