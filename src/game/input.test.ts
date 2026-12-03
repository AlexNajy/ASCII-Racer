import { afterEach, describe, expect, it, vi } from 'vitest';
import { trackFullscreenKey } from './input.ts';

// The browser's part faked: a window that keeps its keydown listeners and a document that can go fullscreen.
function fakePage() {
  const listeners: ((event: { code: string; repeat: boolean }) => void)[] = [];
  const page = { requests: 0, exits: 0, fullscreenElement: null as object | null };
  vi.stubGlobal('window', { addEventListener: (type: string, listener: (typeof listeners)[number]) => type === 'keydown' && listeners.push(listener) });
  vi.stubGlobal('document', {
    fullscreenEnabled: true,
    get fullscreenElement() {
      return page.fullscreenElement;
    },
    exitFullscreen: () => {
      page.exits++;
      page.fullscreenElement = null;
      return Promise.resolve();
    },
  });
  const element = {
    requestFullscreen: () => {
      page.requests++;
      page.fullscreenElement = element;
      return Promise.resolve();
    },
  } as unknown as HTMLElement;
  const key = (code: string, repeat: boolean) => listeners.forEach((listener) => listener({ code, repeat }));
  return { page, element, key };
}

afterEach(() => vi.unstubAllGlobals());

describe('the fullscreen key', () => {
  it('switches once per press: a held F (its repeats) does nothing more', () => {
    const { page, element, key } = fakePage();
    trackFullscreenKey(element);
    key('KeyF', false);
    for (let i = 0; i < 60; i++) key('KeyF', true);
    expect(page).toMatchObject({ requests: 1, exits: 0 });
    key('KeyF', false);
    expect(page).toMatchObject({ requests: 1, exits: 1 });
    key('KeyG', false);
    expect(page).toMatchObject({ requests: 1, exits: 1 });
  });
});
