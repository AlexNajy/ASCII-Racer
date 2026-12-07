import { describe, expect, it } from 'vitest';
import { startAttempt, submitRun, type Store, type StoredRun } from '../../supabase/functions/_shared/handlers.ts';
import { drivenDailyLog } from '../../supabase/functions/tests/dailyLog.ts';
import { DAILY_EPOCH, MS_PER_DAY } from '../game/daily.ts';
import { DailyBackend, RETRY_DELAYS_MS, type Reply } from './dailyBackend.ts';
import { finishedRecord, mergeForStore, type DailyRecord } from './dailyRecord.ts';

// The client against the real handlers of the Edge Functions, a store in memory and a clock set by the test.

const DAY = 300;
const HOUR_MS = 3600 * 1000;

class MemoryStore implements Store {
  attempts = new Set<string>();
  runs = new Map<string, StoredRun>();
  async startAttempt(userId: string, day: number) {
    const key = `${userId}/${day}`;
    const isNew = !this.attempts.has(key);
    this.attempts.add(key);
    return isNew;
  }
  async runTicks(userId: string, day: number) {
    return this.runs.get(`${userId}/${day}`)?.ticks ?? null;
  }
  async storeRun(run: StoredRun) {
    const key = `${run.userId}/${run.day}`;
    const known = this.runs.get(key);
    if (known) return { stored: false, ticks: known.ticks };
    this.attempts.add(key);
    this.runs.set(key, run);
    return { stored: true, ticks: run.ticks };
  }
}

async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('a daily raced offline, sent the next day, against the real handlers', () => {
  it('is stored, with the attempt made then', async () => {
    const store = new MemoryStore();
    let online = false;
    let now = DAILY_EPOCH + DAY * MS_PER_DAY + 23 * HOUR_MS;
    const answers: string[] = [];
    let record: DailyRecord | null = null;
    const timers: (() => void)[] = [];
    const backend = new DailyBackend({
      transport: {
        async post(name, body): Promise<Reply> {
          if (!online) throw new TypeError('Failed to fetch');
          const reply = await (name === 'start-attempt' ? startAttempt : submitRun)(body, 'player', now, store);
          answers.push(`${name} ${reply.code} ${JSON.stringify(reply.body)}`);
          return { status: reply.code, body: reply.body };
        },
      },
      auth: { token: async () => 'token', refresh: async () => 'token' },
      timer: {
        set(callback) {
          timers.push(callback);
          return () => undefined;
        },
      },
      record: () => record,
      write: (next) => (record = mergeForStore(record, next, DAY)),
      nickname: () => 'racer one',
      log: () => undefined,
      today: () => Math.floor((now - DAILY_EPOCH) / MS_PER_DAY),
      attemptStarted: () => undefined,
    });

    backend.open();
    backend.startAttempt(DAY);
    await settle();
    const driven = drivenDailyLog(DAY);
    record = finishedRecord(DAY, driven.ticks, driven.text);
    backend.finished();
    await settle();
    for (let i = 0; i < RETRY_DELAYS_MS.length && timers.length > 0; i++) {
      timers.shift()!();
      await settle();
    }
    expect(record.sent).toBeNull();
    expect(backend.status(record, DAY)).toBe('unavailable');
    backend.close();

    now = DAILY_EPOCH + (DAY + 1) * MS_PER_DAY + HOUR_MS; // 01:00 UTC the next day, past start-attempt's grace
    online = true;
    backend.open();
    await settle();
    expect(answers).toEqual([
      'start-attempt 409 {"error":"dayOver"}', // sent beside the run, never waited for
      `submit-run 200 {"status":"stored","ticks":${driven.ticks}}`,
    ]);
    expect(record.sent).toEqual({ status: 'stored', ticks: driven.ticks });
    expect(backend.status(record, DAY)).toBe('stored');
    expect([...store.attempts]).toEqual([`player/${DAY}`]);
    expect(store.runs.get(`player/${DAY}`)?.nickname).toBe('racer one');
  });
});
