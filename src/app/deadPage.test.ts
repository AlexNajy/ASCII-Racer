import { describe, expect, it } from 'vitest';
import { DEAD_LINES, deadReason, isOwnScriptError, showDeadPage } from './deadPage.ts';

describe('deadReason', () => {
  it('says no WebGL2 when there is no context, whatever else', () => {
    expect(deadReason({ webgl2: false, contextLost: false })).toBe('noWebGL2');
    expect(deadReason({ webgl2: false, contextLost: true })).toBe('noWebGL2');
  });

  it('takes a throw with the context lost for the loss', () => {
    expect(deadReason({ webgl2: true, contextLost: true })).toBe('lost');
  });

  it('calls any other throw a startup failure', () => {
    expect(deadReason({ webgl2: true, contextLost: false })).toBe('startup');
  });
});

describe('isOwnScriptError', () => {
  const origin = 'https://alexnajy.github.io';
  it("takes the game's own chunk as fatal, with a query or hash too", () => {
    expect(isOwnScriptError('https://alexnajy.github.io/ASCII-Racer/assets/index-abc.js', origin)).toBe(true);
    expect(isOwnScriptError('https://alexnajy.github.io/ASCII-Racer/assets/index-abc.js?v=2#x', origin)).toBe(true);
    expect(isOwnScriptError('http://localhost:5173/src/main.ts?t=1', 'http://localhost:5173')).toBe(true);
  });
  it('ignores extensions, other origins, an empty filename and nonsense', () => {
    expect(isOwnScriptError('chrome-extension://abcdef/content.js', origin)).toBe(false);
    expect(isOwnScriptError('moz-extension://abcdef/content.js', origin)).toBe(false);
    expect(isOwnScriptError('https://cdn.example.com/x.js', origin)).toBe(false);
    expect(isOwnScriptError('', origin)).toBe(false);
    expect(isOwnScriptError('not a url', origin)).toBe(false);
  });
});

describe('dead lines', () => {
  it('are one lower case line each, saying what to do', () => {
    for (const line of Object.values(DEAD_LINES)) {
      expect(line).not.toContain('\n');
      expect(line[0]).toBe(line[0].toLowerCase());
      expect(line).toMatch(/reload|browser/);
    }
  });

  it('showing one never throws, even with no page', () => {
    expect(() => showDeadPage('startup')).not.toThrow();
  });
});
