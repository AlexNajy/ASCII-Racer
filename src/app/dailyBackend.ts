import { MAX_RUN_TICKS } from '../game/inputLog.ts';
import { SIMULATION_VERSION } from '../game/version.ts';
import type { DailyRecord, DailySent } from './dailyRecord.ts';
import { parseDailyResults, type DailyResults } from './dailyResults.ts';
import { validNickname } from './nickname.ts';
import { DEFAULT_PLAYER_SETTINGS } from './settings.ts';

// The daily's side of the server: start the attempt when the countdown starts, send the finished run, remember what
// the server made of it in the stored try. Pure: the network, the sign-in and the timers are given, so nothing here
// knows the browser, and nothing waits on it: the game never blocks on the network.

export interface BackendConfig {
  url: string; // the project's address, without a trailing slash
  key: string; // its publishable (or legacy anon) key, public by design
}

export interface BackendEnv {
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_KEY?: string;
}

// Null, so nothing is ever sent, when the build has no backend or the page load keeps the daily's try in memory only
// (dev URL states, shots): such a load must never sign in or send a run.
export function backendConfig(env: BackendEnv, dailyStorage: boolean): BackendConfig | null {
  const url = env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, '');
  const key = env.VITE_SUPABASE_KEY?.trim();
  if (!dailyStorage || !url || !key || !/^https?:\/\//.test(url)) return null;
  return { url, key };
}

export type FunctionName = 'start-attempt' | 'submit-run';

export interface Reply {
  status: number;
  body: unknown; // the JSON answer, null when there was none
}

// Rejects when no answer came back: no network, a timeout, a killed function.
export interface Transport {
  post(name: FunctionName, body: Record<string, unknown>, token: string): Promise<Reply>;
}

// Both settle in bounded time (withDeadline), so a sign-in that never answers can't hold the sending up.
export interface Auth {
  token(): Promise<string | null>; // the session's access token, signing in anonymously when there is none; null on failure
  refresh(): Promise<string | null>; // a fresh token after the server said unauthorized; null on failure
}

// Whether a failed refresh was refused by the auth server itself (the refresh token unknown, the session or user gone),
// as auth-js reports it: an AuthApiError or a session missing, with a 4xx but a timeout or a rate limit. No answer, a
// timeout, a 5xx or an answer that isn't the auth server's JSON are not.
export function refusedByAuth(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { name, status } = error as { name?: unknown; status?: unknown };
  if (name !== 'AuthApiError' && name !== 'AuthSessionMissingError') return false;
  return typeof status === 'number' && status >= 400 && status < 500 && status !== REQUEST_TIMEOUT && status !== TOO_MANY_REQUESTS;
}

export interface Timer {
  set(callback: () => void, ms: number): () => void; // returns its cancel
}

// What the results screen's status line says.
export type LeaderboardStatus = 'unavailable' | 'sending' | 'stored' | 'updateNeeded';

// The waits before each new try after a temporary failure, while the results are open; after the last one the run
// waits for the next time the daily is opened.
export const RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 20_000, 40_000];

// Refusals that sending again can never change. An older server's noAttempt is not one: the server now makes the
// attempt with a run that has none, so it is tried again like any other answer it doesn't know.
export const FINAL_REFUSALS = [
  'versionMismatch',
  'tooLate',
  'dayOver',
  'badLog',
  'logEnded',
  'inputsAfterFinish',
  'invalidNickname',
  'malformed',
  'bodyTooLarge',
  'tooManyRefusals', // the server's limit on replays that did not finish; a gateway's bare 429 is tried again
] as const;

const UNAUTHORIZED = 401;
const REQUEST_TIMEOUT = 408;
const TOO_MANY_REQUESTS = 429;

// The promise's value, or `fallback` once `ms` have passed without one.
export function withDeadline<T>(promise: Promise<T>, ms: number, fallback: T, timer: Timer): Promise<T> {
  return new Promise((resolve) => {
    const cancel = timer.set(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        cancel();
        resolve(value);
      },
      () => {
        cancel();
        resolve(fallback);
      },
    );
  });
}

export function runNickname(nickname: string): string {
  return validNickname(nickname) ? nickname : DEFAULT_PLAYER_SETTINGS.nickname;
}

function errorOf(body: unknown): string | null {
  const error = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
  return typeof error === 'string' ? error : null;
}

export type Outcome = { final: DailySent } | { retry: string }; // retry: the reason, for the console

// What an answer to submit-run means. A 401 left after the refresh is temporary: the next try signs in again.
export function submitOutcome(reply: Reply): Outcome {
  const { status, body } = reply;
  const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  if (status === 200 && (fields.status === 'stored' || fields.status === 'alreadyStored')) {
    const { ticks } = fields;
    if (typeof ticks === 'number' && Number.isInteger(ticks) && ticks >= 1 && ticks <= MAX_RUN_TICKS) {
      return { final: { status: 'stored', ticks } };
    }
    return { retry: 'bad answer' };
  }
  const error = errorOf(body);
  const final = FINAL_REFUSALS.find((name) => name === error);
  if (final && status >= 400 && status < 500) return { final: { status: 'refused', reason: final } };
  return { retry: error ?? `status ${status}` };
}

// start-attempt's own refusals that sending again can never change.
export const FINAL_START_REFUSALS = ['dayOver', 'malformed', 'bodyTooLarge'] as const;

// start-attempt: done when the function answered for good (started, already started, or one of its own refusals
// sending again can't change); anything else (no answer, an error of the server, a sign-in left unauthorized, a day
// not open yet, a 4xx of a gateway without the function's reason, a 200 that isn't the function's answer) is not.
export function attemptDone(reply: Reply): boolean {
  if (reply.status === 200) return startedReply(reply);
  const error = errorOf(reply.body);
  return reply.status >= 400 && reply.status < 500 && FINAL_START_REFUSALS.some((name) => name === error);
}

function startedReply(reply: Reply): boolean {
  const status = typeof reply.body === 'object' && reply.body !== null ? (reply.body as { status?: unknown }).status : undefined;
  return reply.status === 200 && (status === 'started' || status === 'alreadyStarted');
}

export interface DailyBackendDeps {
  transport: Transport;
  auth: Auth;
  timer: Timer;
  record(): DailyRecord | null; // the latest known try, memory and storage (another tab may have sent it)
  write(record: DailyRecord): void; // stores it by the record's rules (mergeForStore)
  nickname(): string; // the settings' nickname
  log(message: string): void; // reasons and statuses only, never a token or a log
  today(): number; // the day number of this browser's clock
  attemptStarted(day: number): void; // the server has the player's attempt of `day`: its board is open to them
}

// A finished run with a log that the server has not answered for good yet.
type Sendable = DailyRecord & { log: string; ticks: number; version: number };

function sendable(record: DailyRecord | null): record is Sendable {
  return record !== null && record.status === 'finished' && record.log !== null && record.ticks !== null && record.version !== null && record.sent === null;
}

function sameRun(a: DailyRecord, b: DailyRecord): boolean {
  return a.day === b.day && a.ticks === b.ticks && a.log === b.log;
}

export class DailyBackend {
  private readonly deps: DailyBackendDeps;
  private readonly attempts = new Map<number, Promise<boolean>>(); // per day: start-attempt on its way or through; a failed one is dropped
  private sending: Promise<void> | null = null;
  private current: DailyRecord | null = null; // the run being sent, or waiting for its retry
  private tries = 0;
  private cancelRetry: (() => void) | null = null;
  // Per day, the start-attempt series running until one gets through: the cancel of its next try's timer, null while
  // its request is on the way.
  private readonly starting = new Map<number, (() => void) | null>();
  private active = false;

  constructor(deps: DailyBackendDeps) {
    this.deps = deps;
  }

  // The daily is opened (pre-race screen or results): sign in in the background, send a run not sent yet, start the
  // attempt of a used try if no start got through on this page, and keep trying both while it stays open.
  open(): void {
    this.active = true;
    if (!this.sending && !this.cancelRetry) this.tries = 0; // a series of retries already running carries on
    const record = this.deps.record();
    if (!sendable(record)) {
      void this.deps.auth.token().catch(() => null);
      // A sendable run sends its start beside it; a stored run made its attempt on the server.
      if (record && record.sent?.status !== 'stored' && record.day >= this.deps.today() - 1) this.startSeries(record.day);
    }
    this.send();
  }

  // The daily is left: no more retries until it is opened again. A request already on its way still finishes.
  close(): void {
    this.active = false;
    this.cancelRetry?.();
    this.cancelRetry = null;
    for (const [day, cancel] of this.starting) {
      if (!cancel) continue; // its request still finishes, and the series ends there
      cancel();
      this.starting.delete(day);
    }
  }

  // The countdown started: the try is used, tell the server in the background.
  startAttempt(day: number): void {
    void this.attempt(day);
  }

  // The finishing tick stored the run: send it now.
  finished(): void {
    this.open();
  }

  status(record: DailyRecord | null, day: number): LeaderboardStatus {
    if (!record || record.day !== day || record.status !== 'finished') return 'unavailable';
    if (record.sent?.status === 'stored') return 'stored';
    // A run the server refused for its version needs a newer page, unless this page is newer than the run: reloaded
    // since, the run stays unrecorded.
    if (record.sent) return record.sent.reason === 'versionMismatch' && (record.version ?? 0) >= SIMULATION_VERSION ? 'updateNeeded' : 'unavailable';
    const pending = (this.sending || this.cancelRetry) && this.current && sameRun(this.current, record);
    return sendable(record) && pending ? 'sending' : 'unavailable';
  }

  private attempt(day: number): Promise<boolean> {
    const known = this.attempts.get(day);
    if (known) return known;
    const trying = this.authorized((token) => this.deps.transport.post('start-attempt', { day }, token))
      .then((reply) => {
        if (reply !== null && startedReply(reply)) this.deps.attemptStarted(day);
        return reply !== null && attemptDone(reply);
      })
      .catch(() => false)
      .then((done) => {
        if (!done) this.attempts.delete(day);
        return done;
      });
    this.attempts.set(day, trying);
    return trying;
  }

  // The request with the session's token, once more with a refreshed one if the server says unauthorized; null
  // without a token. Rejects when no answer came back.
  private async authorized(request: (token: string) => Promise<Reply>): Promise<Reply | null> {
    const token = await this.deps.auth.token();
    if (!token) return null;
    const reply = await request(token);
    if (reply.status !== UNAUTHORIZED) return reply;
    const fresh = await this.deps.auth.refresh();
    return fresh ? request(fresh) : reply;
  }

  private send(): void {
    if (this.sending) return;
    const record = this.deps.record();
    if (this.cancelRetry) {
      if (sendable(record) && this.current && sameRun(this.current, record)) return; // its retry is on the way
      this.cancelRetry();
      this.cancelRetry = null;
    }
    if (!sendable(record)) return;
    // Driven with an older simulation version than this page's: the server, never older than the site, can't take it.
    if (record.version < SIMULATION_VERSION) {
      this.deps.log('daily: run of an older simulation version, not sent');
      this.deps.write({ ...record, sent: { status: 'refused', reason: 'oldVersion' } });
      return;
    }
    if (record.version > SIMULATION_VERSION) {
      this.deps.log('daily: run of a newer simulation version, left for a newer page');
      return;
    }
    if (!this.current || !sameRun(this.current, record)) this.tries = 0;
    this.current = record;
    this.sending = this.sendRun(record)
      .catch(() => undefined)
      .then(() => {
        this.sending = null;
        // Another run came in while this one was on its way (a day's finish while the day before's was sent): send it now.
        const next = this.deps.record();
        if (this.active && sendable(next) && !sameRun(next, record)) this.send();
      });
  }

  private async sendRun(record: Sendable): Promise<void> {
    let outcome: Outcome;
    // start-attempt beside the run, never before it: the server makes the attempt with a stored run, but not with a
    // refused one. Nothing is sent again once one got through on this page.
    void this.attempt(record.day);
    try {
      const body = { day: record.day, log: record.log, nickname: runNickname(this.deps.nickname()), version: record.version };
      const reply = await this.authorized((token) => this.deps.transport.post('submit-run', body, token));
      outcome = reply ? submitOutcome(reply) : { retry: 'not signed in' };
    } catch {
      outcome = { retry: 'no answer' };
    }
    if ('final' in outcome) {
      const sent = outcome.final;
      if (sent.status === 'stored' && sent.ticks !== record.ticks) {
        this.deps.log(`daily: the server's time is ${sent.ticks} ticks, this browser's ${record.ticks}; the server's counts`);
      }
      this.deps.log(sent.status === 'stored' ? 'daily: run stored' : `daily: run refused (${sent.reason})`);
      this.deps.write({ ...record, sent });
      if (sent.status === 'refused') this.startSeries(record.day);
      return;
    }
    this.tries++;
    this.deps.log(`daily: run not sent (${outcome.retry})`);
    if (!this.active || this.tries > RETRY_DELAYS_MS.length) return;
    this.cancelRetry = this.deps.timer.set(() => {
      this.cancelRetry = null;
      if (this.active) this.send();
    }, RETRY_DELAYS_MS[this.tries - 1]);
  }

  // Until start-attempt gets through, on the retry waits while the daily stays open: after a refused run (which makes
  // no attempt) and for a try opened without a run to send (a did-not-finish whose countdown start was lost). One
  // series per day; a day whose series is running keeps it.
  private startSeries(day: number): void {
    if (this.starting.has(day)) return;
    this.starting.set(day, null);
    void this.keepStarting(day, 0);
  }

  private async keepStarting(day: number, tries: number): Promise<void> {
    if ((await this.attempt(day)) || !this.active || tries >= RETRY_DELAYS_MS.length) {
      this.starting.delete(day);
      return;
    }
    this.starting.set(
      day,
      this.deps.timer.set(() => {
        if (!this.active) {
          this.starting.delete(day);
          return;
        }
        this.starting.set(day, null);
        void this.keepStarting(day, tries + 1);
      }, RETRY_DELAYS_MS[tries]),
    );
  }
}

// Nothing of the backend exists without a configuration: no deps are made, nothing is loaded or sent.
export function createDailyBackend(config: BackendConfig | null, deps: (config: BackendConfig) => DailyBackendDeps): DailyBackend | null {
  return config ? new DailyBackend(deps(config)) : null;
}

// The daily results screen's board: fetched when the screen opens for a day, again as soon as the player's run is
// stored, and every RESULTS_REFRESH_MS while it stays open. A failure or an answer that isn't a board leaves what is
// shown and waits for the next refresh; an answer for another day, after leaving, or older than one already taken is
// dropped. Kept in memory only, the last day's, so reopening that day shows it while fetching again.
export const RESULTS_REFRESH_MS = 60_000;

// What the database's daily_results call gave: its HTTP status, the answer, and the error when it failed.
export interface BoardReply {
  status: number;
  data: unknown;
  error: unknown;
}

// The board as the signed-in player. A 401 (a token the server no longer takes while the sign-in still holds it
// valid: this clock behind, a revoked session, new signing keys) refreshes the session once and asks again; any other
// failure, or a second one, is null.
export async function fetchBoard(auth: Auth, call: () => Promise<BoardReply>): Promise<unknown> {
  if (!(await auth.token())) return null;
  let reply = await call();
  if (reply.status === UNAUTHORIZED) {
    if (!(await auth.refresh())) return null;
    reply = await call();
  }
  return reply.error ? null : reply.data;
}

export interface ResultsBoardDeps {
  fetch(day: number): Promise<unknown>; // the answer of daily_results; rejects (or gives null) when there is none
  timer: Timer;
  changed(): void; // the board shown changed
}

export class ResultsBoard {
  private readonly deps: ResultsBoardDeps;
  private shown: number | null = null; // the day whose screen is open
  private day: number | null = null; // the day of `board`
  private board: DailyResults | null = null;
  private boardText = 'null';
  private sent = 0; // requests made
  private taken = 0; // the request whose answer is shown
  private opened = 0; // times the screen was opened
  private cancelRefresh: (() => void) | null = null;

  constructor(deps: ResultsBoardDeps) {
    this.deps = deps;
  }

  // The results screen is open for `day`; nothing when it already was.
  show(day: number): void {
    if (this.shown === day) return;
    this.hide();
    this.shown = day;
    this.opened++;
    if (this.day !== day) {
      const had = this.board !== null;
      this.day = day;
      this.board = null;
      this.boardText = 'null';
      if (had) this.deps.changed();
    }
    this.request();
  }

  // The screen is left: no more requests, answers still on their way are dropped.
  hide(): void {
    this.shown = null;
    this.cancelRefresh?.();
    this.cancelRefresh = null;
  }

  // The player's run of `day` was stored, or their attempt reached the server: the board has them now.
  stored(day: number): void {
    if (this.shown === day) this.request();
  }

  results(day: number): DailyResults | null {
    return this.day === day ? this.board : null;
  }

  private request(): void {
    const day = this.shown;
    if (day === null) return;
    this.cancelRefresh?.();
    this.cancelRefresh = this.deps.timer.set(() => {
      this.cancelRefresh = null;
      this.request();
    }, RESULTS_REFRESH_MS);
    const id = ++this.sent;
    const opened = this.opened;
    this.deps.fetch(day).then(
      (answer) => this.take(day, opened, id, answer),
      () => undefined,
    );
  }

  private take(day: number, opened: number, id: number, answer: unknown): void {
    if (this.shown !== day || this.opened !== opened || id < this.taken) return;
    const board = parseDailyResults(answer);
    if (!board) return;
    this.taken = id;
    const text = JSON.stringify(board);
    if (text === this.boardText) return;
    this.board = board;
    this.boardText = text;
    this.deps.changed();
  }
}
