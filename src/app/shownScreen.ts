import type { GameState } from './gameState.ts';

// Enter, and a click that picks an entry, act on a screen only once a frame has drawn it: a key queued behind a city
// build, or pressed again before the next frame, is dropped instead of acting on a screen the player has not seen.

export const ENTER_CODES: readonly string[] = ['Enter', 'NumpadEnter'];

export function isEnterCode(code: string): boolean {
  return ENTER_CODES.includes(code);
}

// The daily's give-up question or the lobby host's end-race question is up.
export function asksQuestion(state: GameState): boolean {
  if (state.kind === 'race') return state.mode === 'daily' && state.givingUp;
  return state.kind === 'lobby' && !state.settingsScreen && !!state.asking;
}

// What identifies the screen a state shows: states of one screen differ only in the entry selected or the text typed.
export function screenOf(state: GameState): string {
  switch (state.kind) {
    case 'preRace':
      return `preRace ${state.day}`;
    case 'race':
      return state.mode === 'daily' ? `race daily ${state.day}${state.givingUp ? ' question' : ''}` : 'race unlimited';
    case 'dailyResults': // a finished try has `share` first, so another time is another list
      return `dailyResults ${state.day} ${state.ticks}`;
    case 'lobby':
      return `lobby ${state.role} ${state.code}${state.settingsScreen ? ' settings' : state.asking ? ' question' : ''}`;
    case 'loading':
      return `loading ${state.mode}`;
    default:
      return state.kind;
  }
}

// The screen a frame drew of `state`; null when its question could not be drawn.
export function drawnScreen(state: GameState, questionShown: boolean): string | null {
  return asksQuestion(state) && !questionShown ? null : screenOf(state);
}

// Whether Enter or a click may act on `state`, given what the last frame drew.
export function screenDrawn(state: GameState, drawn: string | null): boolean {
  return drawn !== null && drawn === screenOf(state);
}

// A click's `detail` counts the clicks of one quick run (a double-click is 1 then 2; after the system's double-click
// time a click is 1 again). A later click of a run acts only on the screen its run began on, so the second click of
// a double-click on an entry does nothing on the screen the first opened, while fast clicks on one screen all act.
export class ClickRun {
  private screen: string | null = null;

  acts(detail: number, screen: string): boolean {
    if (!(detail > 1)) this.screen = screen;
    return this.screen === screen;
  }
}

// What a click does: nothing when a later click of its run lands on another screen; on a screen without a list (the
// pre-race screen, a race, the loading line, a lobby) it captures the pointer; on a list it picks.
export function clickAction(runActs: boolean, listShown: boolean, hasList: boolean): 'nothing' | 'capture' | 'list' {
  if (!runActs) return 'nothing';
  if (!listShown) return hasList ? 'nothing' : 'capture';
  return 'list';
}
