import { describe, expect, it } from 'vitest';
import { codeCharacter, joinLobbyKey, joinLobbyScreen, shownCode } from './joinLobbyMenu.ts';

const type = (text: string) => {
  let screen = joinLobbyScreen();
  for (const char of text) screen = joinLobbyKey(screen, { char }).screen;
  return screen;
};

describe('join lobby screen keys', () => {
  it('takes ASCII letters and digits of the code alphabet, upper-cased, up to six', () => {
    expect(type('abc234xyz').code).toBe('ABC234');
    expect(type('a-b c').code).toBe('ABC');
    expect(type('o0i1lQ').code).toBe('Q');
    expect(codeCharacter('ß')).toBeNull();
    expect(codeCharacter('é')).toBeNull();
    expect(codeCharacter('ﬀ')).toBeNull();
  });

  it('joins on Enter only when complete', () => {
    expect(joinLobbyKey(type('ABC23'), 'enter').join).toBeNull();
    const change = joinLobbyKey(type('ABC234'), 'enter');
    expect(change.join).toBe('ABC234');
    expect(change.screen.status).toBe('joining');
  });

  it('while joining only Esc acts, and it leaves', () => {
    const joining = joinLobbyKey(type('ABC234'), 'enter').screen;
    expect(joinLobbyKey(joining, 'backspace').screen).toBe(joining);
    expect(joinLobbyKey(joining, { char: 'x' }).screen).toBe(joining);
    expect(joinLobbyKey(joining, 'escape').leave).toBe(true);
  });

  it('a change of the code clears a status; backspace removes one', () => {
    const failed = { code: 'ABC234', status: 'notFound' as const };
    expect(joinLobbyKey(failed, 'backspace').screen).toEqual({ code: 'ABC23', status: null });
    expect(joinLobbyKey(failed, { char: 'x' }).screen).toBe(failed);
    expect(joinLobbyKey(failed, 'enter').join).toBe('ABC234');
    expect(joinLobbyKey(joinLobbyScreen(), 'escape').leave).toBe(true);
  });

  it('shows the code in two groups', () => {
    expect(shownCode('')).toBe('___ ___');
    expect(shownCode('ABC2')).toBe('ABC 2__');
  });
});
