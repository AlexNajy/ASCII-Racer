import { assert, assertEquals, assertRejects } from '@std/assert';
import {
  DAY_GRACE_MS,
  REFUSED_REPLAYS_MAX,
  startAttempt,
  submitRun,
  type Reply,
  type Store,
  type StoredRun,
} from '../_shared/handlers.ts';
import { DAILY_EPOCH, drivenDailyLog, encodeLogText, MS_PER_DAY, SIMULATION_VERSION } from './dailyLog.ts';

const DAY = 330;
const USER = '00000000-0000-0000-0000-00000000000a';
const OTHER = '00000000-0000-0000-0000-00000000000b';
const MS_SECOND = 1000;

function at(day: number, ms = 0): number {
  return DAILY_EPOCH + day * MS_PER_DAY + ms;
}
const NOON = 12 * 3600 * MS_SECOND;
const LAST_MS = MS_PER_DAY - 1; // 23:59:59.999

class FakeStore implements Store {
  attempts = new Set<string>();
  runs = new Map<string, StoredRun>();
  refused = new Map<string, number>();
  // A run that turns up between the check and the write, as from a racing submit.
  racedTicks: number | null = null;
  countFails = false;
  readFails = false;

  startAttempt(userId: string, day: number) {
    const key = `${userId}/${day}`;
    const isNew = !this.attempts.has(key);
    this.attempts.add(key);
    return Promise.resolve(isNew);
  }
  runTicks(userId: string, day: number) {
    return Promise.resolve(this.runs.get(`${userId}/${day}`)?.ticks ?? null);
  }
  storeRun(run: StoredRun) {
    const key = `${run.userId}/${run.day}`;
    const ticks = this.racedTicks ?? this.runs.get(key)?.ticks;
    if (ticks !== undefined) return Promise.resolve({ stored: false, ticks });
    this.attempts.add(key); // as store_run: the attempt with the run when there is none
    this.runs.set(key, run);
    return Promise.resolve({ stored: true, ticks: run.ticks });
  }
  refusedReplays(userId: string, day: number) {
    if (this.readFails) return Promise.reject(new Error('database down'));
    return Promise.resolve(this.refused.get(`${userId}/${day}`) ?? 0);
  }
  countRefusedReplay(userId: string, day: number) {
    if (this.countFails) return Promise.reject(new Error('database down'));
    const key = `${userId}/${day}`;
    const count = (this.refused.get(key) ?? 0) + 1;
    this.refused.set(key, count);
    return Promise.resolve(count);
  }
}

function withAttempt(day = DAY, userId = USER): FakeStore {
  const store = new FakeStore();
  store.attempts.add(`${userId}/${day}`);
  return store;
}

function refused(code: number, error: string, extra: Record<string, unknown> = {}): Reply {
  return { code, body: { error, ...extra } };
}

const driven = drivenDailyLog(DAY);

function submission(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  // ticks is a claimed time: never read
  return { day: DAY, log: driven.text, nickname: 'anon', version: SIMULATION_VERSION, ticks: 1, ...overrides };
}

Deno.test('start-attempt: malformed bodies', async () => {
  for (const body of [null, 'x', [], {}, { day: '330' }, { day: 330.5 }, { day: Number.MAX_SAFE_INTEGER + 1 }]) {
    const store = new FakeStore();
    assertEquals(await startAttempt(body, USER, at(DAY, NOON), store), refused(400, 'malformed'));
    assertEquals(store.attempts.size, 0);
  }
});

Deno.test('start-attempt: a new attempt, then the same one again', async () => {
  const store = new FakeStore();
  assertEquals(await startAttempt({ day: DAY }, USER, at(DAY, NOON), store), { code: 200, body: { status: 'started' } });
  assertEquals(await startAttempt({ day: DAY }, USER, at(DAY, NOON), store), {
    code: 200,
    body: { status: 'alreadyStarted' },
  });
  assertEquals(await startAttempt({ day: DAY }, OTHER, at(DAY, NOON), store), { code: 200, body: { status: 'started' } });
  assertEquals(store.attempts.size, 2);
});

Deno.test('start-attempt: the day by the server clock', async () => {
  const cases: [number, number, string | null][] = [
    [DAY, at(DAY, 0), null],
    [DAY, at(DAY, LAST_MS), null],
    [DAY + 1, at(DAY, LAST_MS), 'dayNotOpen'],
    [DAY, at(DAY + 1, 0), null],
    [DAY + 1, at(DAY + 1, 0), null],
    [DAY, at(DAY + 1, DAY_GRACE_MS - 1), null],
    [DAY, at(DAY + 1, DAY_GRACE_MS), 'dayOver'],
    [DAY - 1, at(DAY + 1, 0), 'dayOver'],
    [DAY - 1, at(DAY, NOON), 'dayOver'],
    [DAY + 2, at(DAY, NOON), 'dayNotOpen'],
  ];
  for (const [day, now, error] of cases) {
    const store = new FakeStore();
    const reply = await startAttempt({ day }, USER, now, store);
    assertEquals(reply, error ? refused(409, error) : { code: 200, body: { status: 'started' } }, `day ${day} at ${now}`);
    assertEquals(store.attempts.size, error ? 0 : 1);
  }
});

Deno.test('submit-run: malformed bodies', async () => {
  const bodies: unknown[] = [
    null,
    [],
    {},
    submission({ day: undefined }),
    submission({ day: '330' }),
    submission({ day: 330.5 }),
    submission({ log: undefined }),
    submission({ log: 5 }),
    submission({ nickname: undefined }),
    submission({ nickname: ['anon'] }),
    submission({ version: undefined }),
    submission({ version: '1' }),
    submission({ version: 1.5 }),
  ];
  for (const body of bodies) {
    const store = withAttempt();
    assertEquals(await submitRun(body, USER, at(DAY, NOON), store), refused(400, 'malformed'), JSON.stringify(body));
    assertEquals(store.runs.size, 0);
  }
});

Deno.test('submit-run: another simulation version', async () => {
  for (const version of [SIMULATION_VERSION - 1, SIMULATION_VERSION + 1]) {
    const store = withAttempt();
    assertEquals(
      await submitRun(submission({ version }), USER, at(DAY, NOON), store),
      refused(409, 'versionMismatch', { version: SIMULATION_VERSION }),
    );
    assertEquals(store.runs.size, 0);
  }
});

Deno.test('submit-run: the nickname rule, not normalised for the caller', async () => {
  for (const nickname of ['', 'ab', ' anon', 'anon ', 'an  on', 'abcdefghijklm', 'an@n', 'anön']) {
    const store = withAttempt();
    assertEquals(await submitRun(submission({ nickname }), USER, at(DAY, NOON), store), refused(422, 'invalidNickname'));
    assertEquals(store.runs.size, 0);
  }
  for (const nickname of ['abc', 'abcdefghijkl', 'an on', 'Car 42']) {
    const store = withAttempt();
    assertEquals((await submitRun(submission({ nickname }), USER, at(DAY, NOON), store)).body.status, 'stored');
  }
});

Deno.test('submit-run: the day by the server clock', async () => {
  const cases: [number, number, string | null][] = [
    [DAY, at(DAY, 0), null],
    [DAY, at(DAY + 1, 0), null],
    [DAY, at(DAY + 1, LAST_MS), null],
    [DAY, at(DAY + 2, 0), 'tooLate'],
    [DAY, at(DAY + 2, NOON), 'tooLate'],
    [DAY, at(DAY - 1, LAST_MS), 'dayNotOpen'],
  ];
  for (const [day, now, error] of cases) {
    const store = withAttempt(day);
    const reply = await submitRun(submission({ day }), USER, now, store);
    assertEquals(reply, error ? refused(409, error) : { code: 200, body: { status: 'stored', ticks: driven.ticks } });
    assertEquals(store.runs.size, error ? 0 : 1);
  }
});

Deno.test('submit-run: no attempt for the day: stored like any other, the attempt made with it', async () => {
  const store = withAttempt(DAY, OTHER);
  store.attempts.add(`${USER}/${DAY - 1}`);
  assertEquals(await submitRun(submission(), USER, at(DAY, NOON), store), {
    code: 200,
    body: { status: 'stored', ticks: driven.ticks },
  });
  assertEquals(store.runs.get(`${USER}/${DAY}`)?.ticks, driven.ticks);
  assert(store.attempts.has(`${USER}/${DAY}`));
});

Deno.test('submit-run: started offline, sent the next day after start-attempt is over: stored', async () => {
  const store = new FakeStore();
  const nextDay = at(DAY + 1, 3600 * MS_SECOND);
  assertEquals(await startAttempt({ day: DAY }, USER, nextDay, store), refused(409, 'dayOver'));
  assertEquals(store.attempts.size, 0);
  assertEquals(await submitRun(submission(), USER, nextDay, store), {
    code: 200,
    body: { status: 'stored', ticks: driven.ticks },
  });
  assertEquals([...store.attempts], [`${USER}/${DAY}`]);
  assertEquals(await submitRun(submission(), USER, at(DAY + 1, LAST_MS), store), {
    code: 200,
    body: { status: 'alreadyStored', ticks: driven.ticks },
  });
});

Deno.test('submit-run: no attempt and outside the window: refused, nothing made', async () => {
  const cases: [number, string][] = [
    [at(DAY + 2, 0), 'tooLate'],
    [at(DAY + 5, NOON), 'tooLate'],
    [at(DAY - 1, LAST_MS), 'dayNotOpen'],
  ];
  for (const [now, error] of cases) {
    const store = new FakeStore();
    assertEquals(await submitRun(submission(), USER, now, store), refused(409, error));
    assertEquals([store.attempts.size, store.runs.size], [0, 0]);
  }
});

Deno.test('submit-run: no attempt and a refused run: nothing stored, no attempt made', async () => {
  const cases: [Record<string, unknown>, Reply][] = [
    [{ log: encodeLogText(driven.log.slice(0, 100)) }, refused(422, 'logEnded')],
    [{ log: 'not base64!' }, refused(422, 'badLog', { fault: 'text' })],
    [{ version: SIMULATION_VERSION + 1 }, refused(409, 'versionMismatch', { version: SIMULATION_VERSION })],
    [{ nickname: 'x' }, refused(422, 'invalidNickname')],
    [{ day: '330' }, refused(400, 'malformed')],
  ];
  for (const [overrides, reply] of cases) {
    const store = new FakeStore();
    assertEquals(await submitRun(submission(overrides), USER, at(DAY, NOON), store), reply);
    assertEquals([store.attempts.size, store.runs.size], [0, 0]);
  }
});

Deno.test('submit-run: two submits without an attempt racing leave one run and one attempt', async () => {
  const store = new FakeStore();
  const replies = await Promise.all([
    submitRun(submission({ nickname: 'first' }), USER, at(DAY + 1, NOON), store),
    submitRun(submission({ nickname: 'second' }), USER, at(DAY + 1, NOON), store),
  ]);
  assertEquals(replies.map((reply) => [reply.code, reply.body.ticks]), [[200, driven.ticks], [200, driven.ticks]]);
  assertEquals(replies.map((reply) => reply.body.status).sort(), ['alreadyStored', 'stored']);
  assertEquals([store.attempts.size, store.runs.size], [1, 1]);
});

Deno.test('submit-run: a submit and a late start-attempt racing, either way round', async () => {
  for (const startFirst of [true, false]) {
    const store = new FakeStore();
    const submit = () => submitRun(submission(), USER, at(DAY, NOON), store);
    const start = () => startAttempt({ day: DAY }, USER, at(DAY, NOON), store);
    const [first, second] = startFirst ? await Promise.all([start(), submit()]) : await Promise.all([submit(), start()]);
    const [started, submitted] = startFirst ? [first, second] : [second, first];
    assertEquals(submitted, { code: 200, body: { status: 'stored', ticks: driven.ticks } });
    assertEquals(started.code, 200);
    assertEquals([store.attempts.size, store.runs.size], [1, 1]);
  }
});

Deno.test('submit-run: a stored run is answered without looking at the log', async () => {
  const store = withAttempt();
  store.runs.set(`${USER}/${DAY}`, { userId: USER, day: DAY, ticks: 4321, nickname: 'first', version: 1, log: 'AQ' });
  assertEquals(await submitRun(submission({ log: 'not a log!' }), USER, at(DAY, NOON), store), {
    code: 200,
    body: { status: 'alreadyStored', ticks: 4321 },
  });
  assertEquals(store.runs.get(`${USER}/${DAY}`)?.nickname, 'first');
});

Deno.test('submit-run: logs that do not decode', async () => {
  const cases: [string, string][] = [
    ['', 'empty'],
    ['not base64!', 'text'],
    ['AA', 'version'],
    [driven.text.slice(0, -3), 'truncated'],
  ];
  for (const [log, fault] of cases) {
    const store = withAttempt();
    assertEquals(await submitRun(submission({ log }), USER, at(DAY, NOON), store), refused(422, 'badLog', { fault }));
    assertEquals(store.runs.size, 0);
  }
});

Deno.test('submit-run: a log that does not end on the finish', async () => {
  const cases: [Uint8Array, string][] = [
    [driven.log.slice(0, driven.log.length - 1), 'logEnded'],
    [driven.log.slice(0, 100), 'logEnded'],
    [new Uint8Array([...driven.log, driven.log[driven.log.length - 1]]), 'inputsAfterFinish'],
  ];
  for (const [log, reason] of cases) {
    const store = withAttempt();
    assertEquals(
      await submitRun(submission({ log: encodeLogText(log) }), USER, at(DAY, NOON), store),
      refused(422, reason),
    );
    assertEquals(store.runs.size, 0);
  }
});

Deno.test('submit-run: a finished run is stored with the ticks of the replay', async () => {
  const store = withAttempt();
  assertEquals(await submitRun(submission({ nickname: 'Racer 1' }), USER, at(DAY, NOON), store), {
    code: 200,
    body: { status: 'stored', ticks: driven.ticks },
  });
  assertEquals(store.runs.get(`${USER}/${DAY}`), {
    userId: USER,
    day: DAY,
    ticks: driven.ticks,
    nickname: 'Racer 1',
    version: SIMULATION_VERSION,
    log: driven.text,
  });
  assertEquals(await submitRun(submission(), USER, at(DAY, NOON), store), {
    code: 200,
    body: { status: 'alreadyStored', ticks: driven.ticks },
  });
});

Deno.test('submit-run: a run stored by a racing submit wins', async () => {
  const store = withAttempt();
  store.racedTicks = 5555;
  assertEquals(await submitRun(submission(), USER, at(DAY, NOON), store), {
    code: 200,
    body: { status: 'alreadyStored', ticks: 5555 },
  });
});

Deno.test('submit-run: the cheaper check answers first', async () => {
  const late = at(DAY + 2, NOON);
  const cases: [Record<string, unknown>, number, FakeStore, string][] = [
    [{ version: 99, nickname: 'x', log: '' }, late, new FakeStore(), 'versionMismatch'],
    [{ nickname: 'x', log: '' }, late, new FakeStore(), 'invalidNickname'],
    [{ log: '' }, late, new FakeStore(), 'tooLate'],
    [{ log: '' }, at(DAY, NOON), new FakeStore(), 'badLog'],
    [{ log: '' }, at(DAY, NOON), withAttempt(), 'badLog'],
    [{ log: '' }, at(DAY, NOON), atRefusalLimit(), 'tooManyRefusals'],
  ];
  for (const [overrides, now, store, error] of cases) {
    assertEquals((await submitRun(submission(overrides), USER, now, store)).body.error, error);
  }
});

const cutLog = encodeLogText(driven.log.slice(0, 100));
const overLog = encodeLogText(new Uint8Array([...driven.log, driven.log[driven.log.length - 1]]));
const TOO_MANY = refused(429, 'tooManyRefusals');

function atRefusalLimit(userId = USER, day = DAY): FakeStore {
  const store = new FakeStore();
  store.refused.set(`${userId}/${day}`, REFUSED_REPLAYS_MAX);
  return store;
}

Deno.test('submit-run: replays that do not finish are counted, then refused before replaying', async () => {
  const store = new FakeStore();
  for (let i = 1; i <= REFUSED_REPLAYS_MAX; i++) {
    const [log, reason] = i % 2 ? [cutLog, 'logEnded'] : [overLog, 'inputsAfterFinish'];
    assertEquals(await submitRun(submission({ log }), USER, at(DAY, NOON), store), refused(422, reason), `send ${i}`);
    assertEquals(store.refused.get(`${USER}/${DAY}`), i);
  }
  assertEquals(await submitRun(submission({ log: cutLog }), USER, at(DAY, NOON), store), TOO_MANY);
  // A log that would finish is not replayed either.
  assertEquals(await submitRun(submission(), USER, at(DAY, NOON), store), TOO_MANY);
  assertEquals(await submitRun(submission({ log: 'not base64!' }), USER, at(DAY, NOON), store), TOO_MANY);
  assertEquals(store.refused.get(`${USER}/${DAY}`), REFUSED_REPLAYS_MAX);
  assertEquals([store.attempts.size, store.runs.size], [0, 0]);
});

Deno.test('submit-run: a log that does not decode costs no replay and is not counted', async () => {
  const store = new FakeStore();
  for (let i = 0; i <= REFUSED_REPLAYS_MAX + 1; i++) {
    assertEquals(
      await submitRun(submission({ log: 'not base64!' }), USER, at(DAY, NOON), store),
      refused(422, 'badLog', { fault: 'text' }),
    );
  }
  assertEquals(store.refused.size, 0);
  assertEquals((await submitRun(submission(), USER, at(DAY, NOON), store)).body.status, 'stored');
});

Deno.test('submit-run: a finished run after one refusal less than the limit is stored, and not counted', async () => {
  const store = new FakeStore();
  for (let i = 1; i < REFUSED_REPLAYS_MAX; i++) {
    assertEquals(await submitRun(submission({ log: cutLog }), USER, at(DAY, NOON), store), refused(422, 'logEnded'));
  }
  assertEquals(await submitRun(submission(), USER, at(DAY, NOON), store), {
    code: 200,
    body: { status: 'stored', ticks: driven.ticks },
  });
  assertEquals(store.refused.get(`${USER}/${DAY}`), REFUSED_REPLAYS_MAX - 1);
});

Deno.test('submit-run: a stored run answers before the count, whatever it is', async () => {
  const store = new FakeStore();
  assertEquals((await submitRun(submission(), USER, at(DAY, NOON), store)).body.status, 'stored');
  store.refused.set(`${USER}/${DAY}`, REFUSED_REPLAYS_MAX + 3);
  store.readFails = true;
  for (const log of [driven.text, cutLog, 'not base64!']) {
    assertEquals(await submitRun(submission({ log }), USER, at(DAY, NOON), store), {
      code: 200,
      body: { status: 'alreadyStored', ticks: driven.ticks },
    });
  }
});

Deno.test('submit-run: the count is per identity and per day', async () => {
  const store = atRefusalLimit();
  assertEquals(await submitRun(submission({ log: cutLog }), USER, at(DAY, NOON), store), TOO_MANY);
  assertEquals(await submitRun(submission({ log: cutLog }), OTHER, at(DAY, NOON), store), refused(422, 'logEnded'));
  const yesterday = submission({ day: DAY - 1, log: encodeLogText(drivenDailyLog(DAY - 1).log.slice(0, 100)) });
  assertEquals(await submitRun(yesterday, USER, at(DAY, NOON), store), refused(422, 'logEnded'));
  assertEquals((await submitRun(submission(), OTHER, at(DAY, NOON), store)).body.status, 'stored');
  assertEquals(
    [...store.refused].sort(),
    [[`${USER}/${DAY - 1}`, 1], [`${USER}/${DAY}`, REFUSED_REPLAYS_MAX], [`${OTHER}/${DAY}`, 1]],
  );
});

Deno.test('submit-run: a count that cannot be written leaves the refusal as it is', async () => {
  const store = new FakeStore();
  store.countFails = true;
  const logged: unknown[] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => logged.push(args);
  try {
    assertEquals(await submitRun(submission({ log: cutLog }), USER, at(DAY, NOON), store), refused(422, 'logEnded'));
  } finally {
    console.error = consoleError;
  }
  assertEquals([store.refused.size, logged.length], [0, 1]);
});

Deno.test('submit-run: a count that cannot be read fails the request like any database error', async () => {
  const store = new FakeStore();
  store.readFails = true;
  await assertRejects(() => submitRun(submission(), USER, at(DAY, NOON), store));
  assertEquals(store.runs.size, 0);
});
