import { describe, expect, it } from 'vitest';
import { codeCharacter, JOIN_STATUS_TEXT, joinLobbyKey, joinLobbyPaste, joinLobbyScreen, shownCode } from './joinLobbyMenu.ts';
import { PASTE_MAX } from './settingsMenu.ts';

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

  it('says so when Enter finds the code short, until the code changes', () => {
    for (const code of ['', 'ABC23']) {
      const short = joinLobbyKey(type(code), 'enter');
      expect(short.join).toBeNull();
      expect(short.screen).toEqual({ code, status: 'short' });
      expect(JOIN_STATUS_TEXT.short).toBe('a code has 6 characters');
      expect(joinLobbyKey(short.screen, { char: 'x' }).screen).toEqual({ code: `${code}X`, status: null });
    }
    expect(joinLobbyKey(type('ABC23'), 'escape').leave).toBe(true);
  });

  it('takes a paste as typed characters: spaces, dashes and line breaks drop out, the code stops at six', () => {
    for (const text of ['ABC DEF', 'abc-def', ' abc def\n', 'ABCDEF', 'abc\tdef\r\n']) expect(joinLobbyPaste(joinLobbyScreen(), text), text).toEqual({ code: 'ABCDEF', status: null });
    expect(joinLobbyPaste(type('AB'), 'c-d-e-f-g-h')).toEqual({ code: 'ABCDEF', status: null });
    expect(joinLobbyPaste(joinLobbyScreen(), 'ABC\r\n')).toEqual({ code: 'ABC', status: null });
    expect(joinLobbyPaste(joinLobbyScreen(), 'AB\nC')).toEqual({ code: 'ABC', status: null });
    expect(joinLobbyPaste({ code: 'ABC23', status: 'short' }, '4').status).toBeNull();
    // A longer text gives its first code characters in order, harmless: the player sees them and can type over them.
    expect(joinLobbyPaste(joinLobbyScreen(), 'join my lobby: ABC DEF').code).toBe('JNMYBB');
    const joining = { code: 'ABC234', status: 'joining' as const };
    expect(joinLobbyPaste(joining, 'XYZ')).toBe(joining);
  });

  it('reads at most PASTE_MAX characters of a paste and never throws on anything', () => {
    expect(joinLobbyPaste(joinLobbyScreen(), `${'-'.repeat(PASTE_MAX)}ABC234`).code).toBe('');
    expect(joinLobbyPaste(joinLobbyScreen(), `${'-'.repeat(PASTE_MAX - 1)}ABC234`).code).toBe('A');
    expect(joinLobbyPaste(joinLobbyScreen(), 'x'.repeat(10_000_000)).code).toBe('XXXXXX');
    for (const text of [null, undefined, 42, {}, '', '\ud83d', '🏁🏁ab']) expect(() => joinLobbyPaste(joinLobbyScreen(), text)).not.toThrow();
    expect(joinLobbyPaste(joinLobbyScreen(), '🏁🏁ab').code).toBe('AB');
  });

  it('shows the code in two groups', () => {
    expect(shownCode('')).toBe('___ ___');
    expect(shownCode('ABC2')).toBe('ABC 2__');
  });
});
