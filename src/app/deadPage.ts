// A page that can't draw says why in one plain HTML line: the glyph grid needs WebGL, so this is not the text layer.
export type DeadReason = 'noWebGL2' | 'startup' | 'lost';

export const DEAD_LINES: Record<DeadReason, string> = {
  noWebGL2: 'driftle needs WebGL2 and this browser has none. turn on graphics acceleration, or try another browser.',
  startup: "driftle couldn't start. try reloading, or another browser.",
  lost: 'the graphics were lost. reload the page.',
};

// What failed: no context at all, a context lost (its calls fail, so a throw then is the loss), or a throw at startup.
export function deadReason(failure: { webgl2: boolean; contextLost: boolean }): DeadReason {
  if (!failure.webgl2) return 'noWebGL2';
  if (failure.contextLost) return 'lost';
  return 'startup';
}

// An error event from the game's own scripts (built chunks, the dev server's modules) has a filename on the page's
// origin; extensions, other origins and the empty filename of a cross-origin "Script error." are not the game's.
export function isOwnScriptError(filename: string, origin: string): boolean {
  try {
    return !!filename && new URL(filename).origin === origin;
  } catch {
    return false;
  }
}

const LINE_COLOR = '#d0d0d0'; // the menu's entries
const LINE_ID = 'dead-page';

// Shows the line once; later calls change nothing. Never throws: it runs while startup may be half done.
export function showDeadPage(reason: DeadReason): void {
  try {
    if (document.getElementById(LINE_ID)) return;
    const line = document.createElement('div');
    line.id = LINE_ID;
    line.setAttribute('role', 'alert');
    line.textContent = DEAD_LINES[reason];
    Object.assign(line.style, {
      position: 'fixed',
      inset: '0',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '0 8vw',
      background: '#000',
      color: LINE_COLOR,
      font: '16px/1.6 Menlo, Monaco, monospace',
      textAlign: 'center',
      overflowWrap: 'anywhere',
      overflow: 'hidden',
      zIndex: '2',
    });
    document.body.appendChild(line);
  } catch {
    // Nothing more can be shown.
  }
}
