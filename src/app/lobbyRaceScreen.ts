import { TICKS_PER_SECOND } from '../game/clock.ts';
import { NO_TICK, racerTicks, type LobbyRace, type LobbyRaceEvents } from '../game/lobbyRace.ts';
import type { Race, RaceEvent } from '../game/race.ts';
import type { Route } from '../game/route.ts';
import { FINISH_SHOWN_TICKS } from '../hud/raceHud.ts';

// What a lobby race shows the player: its own part as single player's Race (gates, race HUD, guidance, sounds), the
// names of who raced and the results board. App flow and drawing only: it reads the lobby world, never changes it.

const raceKey = (race: LobbyRace) => `${race.startTick}:${race.seed}`;

// The player's racer as a single player race, one object per lobby race (sounds tell races apart by object), null
// when there is none to show: no race, the player not a racer (joined later, or left), or the race ended, unless the
// player's finish banner is still up.
export class OwnRaceView {
  private key: string | null = null;
  private view: Race | null = null;

  of(race: LobbyRace | null, route: Route | null, slot: number, tick: number): Race | null {
    const racer = slot >= 0 ? race?.racers[slot] : null;
    if (!race || !route || route.seed !== race.seed || !racer || racer.left) return null;
    const finished = racer.finishTick !== NO_TICK;
    if (race.phase === 'ended' && !(finished && tick - racer.finishTick < FINISH_SHOWN_TICKS)) return null;
    const key = raceKey(race);
    if (key !== this.key || !this.view) {
      this.key = key;
      this.view = { route, phase: 'countdown', startTick: race.startTick, nextGate: 0, finishTick: NO_TICK };
    }
    const view = this.view;
    view.route = route;
    view.nextGate = racer.nextGate;
    view.finishTick = racer.finishTick;
    view.phase = finished ? 'finished' : race.phase === 'countdown' ? 'countdown' : 'running';
    return view;
  }
}

// Whether a race counts down or runs: the host's Enter then asks to end it instead of starting one.
export function raceActive(race: LobbyRace | null): boolean {
  return race !== null && race.phase !== 'ended';
}

// True once for each race newly shown counting down or running: the cars jumped to the grid.
export class RaceStarts {
  private key: string | null = null;

  seen(race: LobbyRace | null): boolean {
    if (!race) return false;
    const key = raceKey(race);
    if (key === this.key) return false;
    this.key = key;
    return race.phase !== 'ended';
  }
}

// A shown step's report for the player's racer as single player's race event: go, a gate or the finish (which wins
// over its gate); nothing for a player who isn't racing. The countdown's numbers beep from the shown race itself.
export function ownRaceEvent(events: LobbyRaceEvents, race: LobbyRace | null, slot: number): RaceEvent | null {
  const racer = slot >= 0 ? race?.racers[slot] : null;
  if (!racer || racer.left) return null;
  if (events.finished[slot] >= 0) return { kind: 'finish', gate: events.gates[slot], ticks: events.finished[slot] };
  if (events.gates[slot] >= 0) return { kind: 'gate', gate: events.gates[slot] };
  return events.countdown === 0 ? { kind: 'go' } : null;
}

export interface RememberedName {
  nickname: string;
  color: number; // 0xRRGGBB, the name tag's
}

export const MAX_REMEMBERED_NAMES = 64;

// Nickname and car colour of every member seen while in the lobby, by peer id, so a racer who left keeps its name on
// the board. Bounded: past MAX_REMEMBERED_NAMES the one seen longest ago goes.
export class NameMemory {
  private readonly names = new Map<string, RememberedName>();
  private readonly limit: number;

  constructor(limit = MAX_REMEMBERED_NAMES) {
    this.limit = limit;
  }

  remember(members: readonly ({ peer: string } & RememberedName)[]): void {
    for (const { peer, nickname, color } of members) {
      this.names.delete(peer);
      this.names.set(peer, { nickname, color });
      if (this.names.size > this.limit) this.names.delete(this.names.keys().next().value!);
    }
  }

  get(peer: string | null): RememberedName | null {
    return (peer !== null && this.names.get(peer)) || null;
  }

  get size(): number {
    return this.names.size;
  }

  clear(): void {
    this.names.clear();
  }
}

export const FALLBACK_NAME_COLOR = 0x909090;
export function fallbackName(slot: number): string {
  return `player ${slot + 1}`;
}

export interface BoardRow {
  place: number | null; // null: did not finish
  nickname: string;
  color: number;
  ticks: number | null; // race ticks, null for did not finish
  own: boolean;
}

// The racers in the order they finished, then those who did not finish in slot order; equal times share a place.
export function resultRows(race: LobbyRace, peers: readonly (string | null)[], names: NameMemory, self: string): BoardRow[] {
  const rows: (BoardRow & { slot: number })[] = [];
  race.racers.forEach((racer, slot) => {
    if (!racer) return;
    const peer = peers[slot] ?? null;
    const name = names.get(peer);
    rows.push({ slot, place: null, nickname: name?.nickname ?? fallbackName(slot), color: name?.color ?? FALLBACK_NAME_COLOR, ticks: racerTicks(race, slot), own: peer === self });
  });
  rows.sort((a, b) => (a.ticks ?? Infinity) - (b.ticks ?? Infinity) || a.slot - b.slot);
  rows.forEach((row, i) => {
    if (row.ticks === null) return;
    row.place = i > 0 && rows[i - 1].ticks === row.ticks ? rows[i - 1].place : i + 1;
  });
  return rows.map(({ place, nickname, color, ticks, own }) => ({ place, nickname, color, ticks, own }));
}

export const RESULTS_SHOWN_TICKS = 12 * TICKS_PER_SECOND; // the board's time on screen, unless the next race starts first

// The results of the races this page saw before their end, from the confirmed race only. `observe` after every
// confirmed change of the race; it copies out what it keeps, as the race object is reused. The board comes up at the
// end, or once the player's own finish banner has gone when that is later (the last to finish).
export class LobbyResults {
  private key: string | null = null;
  private seenRunning = false;
  private rows: BoardRow[] | null = null;
  private from = NO_TICK;

  observe(race: LobbyRace | null, peers: readonly (string | null)[], names: NameMemory, self: string): void {
    if (!race) return;
    const key = raceKey(race);
    if (key !== this.key) {
      this.key = key;
      this.rows = null;
      this.seenRunning = race.phase !== 'ended'; // a page arriving after the end shows no board
    }
    if (race.phase !== 'ended' || !this.seenRunning || this.rows) return;
    this.rows = resultRows(race, peers, names, self);
    const ownSlot = peers.indexOf(self);
    const own = ownSlot >= 0 ? race.racers[ownSlot] : null;
    const ownFinish = own && !own.left && own.finishTick !== NO_TICK ? own.finishTick + FINISH_SHOWN_TICKS : NO_TICK;
    this.from = Math.max(race.endTick, ownFinish);
  }

  // The board at the confirmed tick, or null.
  board(tick: number): readonly BoardRow[] | null {
    if (!this.rows) return null;
    const since = tick - this.from;
    return since >= 0 && since < RESULTS_SHOWN_TICKS ? this.rows : null;
  }

  reset(): void {
    this.key = null;
    this.rows = null;
    this.seenRunning = false;
    this.from = NO_TICK;
  }
}

const ORDINALS = ['th', 'st', 'nd', 'rd'];
export function ordinal(place: number): string {
  const tens = place % 100;
  return `${place}${tens >= 11 && tens <= 13 ? 'th' : (ORDINALS[place % 10] ?? 'th')}`;
}

export const RACE_RUNNING_TEXT = 'race on: you join the next one';

// The line for a player with a car that isn't racing while a race counts down or runs; null otherwise.
export function raceLine(shown: LobbyRace | null, own: Race | null, slot: number): string | null {
  return raceActive(shown) && !own && slot >= 0 ? RACE_RUNNING_TEXT : null;
}
