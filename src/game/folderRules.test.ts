import { afterEach, describe, expect, it, vi } from 'vitest';

// The rules of CLAUDE.md for src/game/ and src/math/: no WebGL or DOM, no clocks, nothing of app flow, drawing or sound,
// and only the Math that is the same in every engine (the rest is math/deterministic.ts).
//
// What the scan does not catch: a name built from strings (`window['Da' + 'te']`), `eval`, a global reached by a name not
// listed here, a type from the DOM lib used without an import, an import path built at run time, a division the
// regular-expression detection takes for a regex (after `)` or `}` a literal is read as a division, the other way round),
// and a `**` that is exact only by luck of the operands (only a literal 2 to a whole-number literal passes, plus the
// listed one).
//
// A listed global is flagged where it is used, not where it is a property key (`{ Date: 1 }`), a member (`x.Date`),
// or a name the same file declares itself (a variable, parameter, function, class, type, import or class field of that
// name: the file's own, in all of the file). That is a text scan, so it is crude on purpose and fails safe: honest code
// that declares a name in one function and reads the global of that name in another is not seen, and honest code that
// uses such a name some way the scan does not recognise as a declaration (a parameter whose type holds parentheses, a
// method named `fetch`) is flagged. Then rename the name; do not loosen the scan.

const sources = import.meta.glob<string>(['/src/{game,math,render}/**/*.ts', '!/src/**/*.test.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

// What is the same in every engine: the integer and rounding functions, sqrt (IEEE 754 requires it exactly rounded) and the
// constants. The ECMAScript spec only says "implementation-approximated" for the rest: sin, cos, tan, asin, acos, atan,
// atan2, sinh and its like, exp, expm1, log and its like, pow, cbrt and hypot, and random is not repeatable at all.
const EXACT_MATH = new Set([
  'abs', 'ceil', 'floor', 'round', 'trunc', 'sign', 'min', 'max', 'sqrt', 'imul', 'fround', 'clz32',
  'PI', 'E', 'SQRT2', 'SQRT1_2', 'LN2', 'LN10', 'LOG2E', 'LOG10E',
]);

// Clocks, the environment and other things the simulation takes no part in. Time comes from the world tick; the lobby code
// gets its clock and timers through passed-in dependencies (`lobbyNet.ts`'s `now()`), never a global.
const ENVIRONMENT = [
  'Date', 'performance', 'window', 'document', 'navigator', 'location', 'history', 'self', 'screen', 'requestAnimationFrame',
  'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'localStorage', 'sessionStorage', 'indexedDB',
  'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'setImmediate', 'queueMicrotask', 'globalThis', 'crypto',
  'process', 'Deno', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker', 'SharedWorker', 'BroadcastChannel',
  'MessageChannel', 'RTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription', 'AudioContext', 'Audio', 'Image',
  'HTMLElement', 'matchMedia', 'getComputedStyle', 'addEventListener', 'removeEventListener', 'dispatchEvent',
  'postMessage', 'alert', 'confirm', 'prompt', 'Notification', 'Intl', 'eval', 'Function',
];
const ENVIRONMENT_PATTERN = new RegExp(`(?<![.\\w$])(${ENVIRONMENT.join('|')})(?![\\w$])`, 'g');
const ENVIRONMENT_OTHER = /\btoLocale\w*|\bimport\.meta\b/g;

// Folders a simulation file never imports from. `game` and `math` are the only ones it may.
const OUTSIDE = ['app', 'hud', 'audio', 'dev', 'gl', 'input', 'render'];

// Each exception names its reason.
const MATH_EXCEPTIONS: Record<string, string> = {
  'math/mat4.ts': "the renderer's matrices (Math trig inside); the simulation imports only its Vec3 type",
};
// The one `**` that is not a literal 2 to a whole-number literal, as its text.
const POWER_EXCEPTIONS: Record<string, Record<string, string>> = {
  'game/inputLog.ts': { '2 ** (7 * i)': 'the place value of a varint byte, i a whole number below 8: exact' },
};
const IMPORT_EXCEPTIONS: Record<string, Record<string, string>> = {
  'game/world.ts': {
    'render/models/spawn.ts': 'the building models give the colliders',
    'render/models/model.ts': 'the building models give the colliders (type only)',
    'render/shapes.ts': 'the building models give the colliders (withoutVertices)',
  },
};
// The render files the building models run through; Math trig only for vertices, checked below.
const MODEL_MATH_EXCEPTIONS: Record<string, string> = {
  'render/shapes.ts': 'cylinders, cones, domes: vertices and their normals, never a collider',
  'render/models/props/openLots.ts': "where the park's paths end at the pond: vertices of a path, which has no collider",
};

interface Finding {
  file: string;
  line: number;
  what: string;
}

// Whether a `/` after this text opens a regular expression rather than divides: after an operator, an opening bracket or
// `return` and the like, not after a value.
function startsRegex(before: string): boolean {
  const text = before.trimEnd();
  return text === '' || /[=(,:;!&|?{[+\-*%<>~^]$/.test(text) || /(?<![\w$.])(?:return|typeof|case|in|of)$/.test(text);
}

// Blanks comments and, unless kept, the text of strings (a template's `${}` expressions stay), keeping line breaks.
function strip(code: string, keepStrings: boolean): string {
  let out = '';
  const templates: number[] = []; // brace depth at each open `${`
  let depth = 0;
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    const next = code[i + 1];
    if (c === '/' && next === '/') {
      while (i < code.length && code[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      const stop = end < 0 ? code.length : end + 2;
      out += code.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop - 1;
    } else if (c === '/' && startsRegex(out)) {
      let j = i + 1;
      let inClass = false;
      while (j < code.length && code[j] !== '\n' && (inClass || code[j] !== '/')) {
        if (code[j] === '\\') j++;
        else if (code[j] === '[') inClass = true;
        else if (code[j] === ']') inClass = false;
        j++;
      }
      const text = code.slice(i, j + 1);
      out += keepStrings ? text : text.replace(/[^\n]/g, ' ');
      i = j;
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      let text = c;
      while (j < code.length && code[j] !== c) {
        if (code[j] === '\\') {
          text += code[j]! + (code[j + 1] ?? '');
          j += 2;
        } else if (c === '`' && code[j] === '$' && code[j + 1] === '{') {
          break;
        } else {
          text += code[j];
          j++;
        }
      }
      if (c === '`' && code[j] === '$') {
        out += keepStrings ? text + '${' : text.replace(/[^\n]/g, ' ') + '  ';
        templates.push(depth);
        depth++;
        i = j + 1;
      } else {
        out += keepStrings ? text + c : text.replace(/[^\n]/g, ' ') + ' ';
        i = j;
      }
    } else if (c === '{') {
      depth++;
      out += c;
    } else if (c === '}') {
      depth--;
      if (templates.length > 0 && templates[templates.length - 1] === depth) {
        templates.pop();
        let j = i + 1;
        let text = '';
        while (j < code.length && code[j] !== '`' && !(code[j] === '$' && code[j + 1] === '{')) {
          text += code[j] === '\\' ? code[j]! + (code[++j] ?? '') : code[j];
          j++;
        }
        const more = code[j] === '$';
        out += keepStrings ? '}' + text + (more ? '${' : '`') : ' ' + text.replace(/[^\n]/g, ' ') + (more ? '  ' : ' ');
        if (more) {
          templates.push(depth);
          depth++;
        }
        i = j + (more ? 1 : 0);
      } else {
        out += c;
      }
    } else {
      out += c;
    }
  }
  return out;
}

function lineOf(code: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (code[i] === '\n') line++;
  return line;
}

function importsOf(code: string): { path: string; line: number }[] {
  const found: { path: string; line: number }[] = [];
  const pattern = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"])([^'"\n]+)\1/g;
  for (const match of stripComments(code).matchAll(pattern)) found.push({ path: match[2]!, line: lineOf(code, match.index!) });
  return found;
}

function stripComments(code: string): string {
  return strip(code, true);
}

// The path of an import relative to src/, without `?raw` and the like, or null for a bare specifier.
function resolveImport(file: string, path: string): string | null {
  if (!path.startsWith('.')) return null;
  const parts = file.split('/').slice(0, -1);
  for (const part of path.replace(/[?#].*$/, '').split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.') parts.push(part);
  }
  return parts.join('/');
}

function scanMath(file: string, code: string): Finding[] {
  const findings: Finding[] = [];
  const clean = strip(code, false);
  for (const match of clean.matchAll(/\bMath\b(\s*\.\s*(\w+))?/g)) {
    if (match[2] !== undefined && EXACT_MATH.has(match[2])) continue;
    const what = match[2] !== undefined ? `Math.${match[2]}` : 'Math used as a value, not as a member';
    findings.push({ file, line: lineOf(clean, match.index!), what });
  }
  for (const match of clean.matchAll(/\*\*=?/g)) {
    const before = clean.slice(0, match.index).trimEnd();
    const rest = clean.slice(match.index! + match[0].length).trimStart();
    const exponent = rest.startsWith('(') ? balanced(rest) : (/^[\w.$]*/.exec(rest)?.[0] ?? '');
    const text = `${/[\w.$]*$/.exec(before)?.[0] ?? ''} ** ${exponent.replace(/\s+/g, ' ')}`;
    const exact = match[0] === '**' && /^2 \*\* \d+$/.test(text);
    if (!exact && POWER_EXCEPTIONS[file]?.[text] === undefined) findings.push({ file, line: lineOf(clean, match.index!), what: `${text}: ** only as 2 to a whole number written out` });
  }
  return findings;
}

// The text from the opening parenthesis to its partner.
function balanced(text: string): string {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(0, i + 1);
  }
  return text;
}

// Names a file declares itself, wherever in the file: those are not the global.
function declaredNames(clean: string): Set<string> {
  const declared = new Set<string>();
  const add = (name: string | undefined) => name && declared.add(name);
  for (const m of clean.matchAll(/\b(?:const|let|var|function\*?|class|interface|type|enum|namespace|catch\s*\()\s*([\w$]+)/g)) add(m[1]);
  for (const m of clean.matchAll(/\b(?:private|public|protected|readonly|static|declare)\s+(?:readonly\s+|static\s+)*([\w$]+)\s*[?!]?\s*[:=;(]/g)) add(m[1]);
  for (const m of clean.matchAll(/\b(?:const|let|var)\s*[{[]([^}\]]*)[}\]]/g)) {
    for (const part of m[1]!.split(',')) add(/(?:(?:as|:)\s*)?([\w$]+)\s*(?:=[^,]*)?$/.exec(part.trim())?.[1]);
  }
  for (const m of clean.matchAll(/\bimport\b([^;]*?)\bfrom\b/gs)) {
    for (const part of m[1]!.replace(/\btype\b/g, '').split(/[{},*]/)) add(/([\w$]+)\s*$/.exec(part.trim())?.[1]);
  }
  for (const m of clean.matchAll(/\(([^()]*)\)\s*(?::[^;{=()]*)?(?:=>|\{)/g)) {
    for (const part of m[1]!.split(',')) add(/^\s*(?:\.\.\.)?(?:readonly\s+)?([\w$]+)\s*[?:=]?/.exec(part)?.[1]);
  }
  for (const m of clean.matchAll(/(?<![\w$.])([\w$]+)\s*=>/g)) add(m[1]);
  return declared;
}

function scanEnvironment(file: string, code: string): Finding[] {
  const clean = strip(code, false);
  const declared = declaredNames(clean);
  const findings: Finding[] = [];
  for (const match of clean.matchAll(ENVIRONMENT_PATTERN)) {
    const name = match[1]!;
    if (declared.has(name)) continue;
    const before = clean.slice(0, match.index).trimEnd();
    const after = clean.slice(match.index! + name.length).trimStart();
    if (/[{,;]$/.test(before) && /^\??:/.test(after)) continue;
    findings.push({ file, line: lineOf(clean, match.index!), what: name });
  }
  for (const match of clean.matchAll(ENVIRONMENT_OTHER)) findings.push({ file, line: lineOf(clean, match.index!), what: match[0] });
  return findings.sort((a, b) => a.line - b.line);
}

function scanImports(file: string, code: string): Finding[] {
  const findings: Finding[] = [];
  for (const { path, line } of importsOf(code)) {
    const target = resolveImport(file, path);
    if (target === null) {
      findings.push({ file, line, what: `bare import '${path}'` });
    } else if (target === 'main.ts' || OUTSIDE.includes(target.split('/')[0]!)) {
      findings.push({ file, line, what: `import of ${target}` });
    }
  }
  return findings;
}

function names(findings: Finding[]): string[] {
  return findings.map((f) => `${f.file}:${f.line} ${f.what}`);
}

const files = Object.entries(sources).map(([path, code]) => [path.slice('/src/'.length), code] as const);
const simulation = files.filter(([file]) => file.startsWith('game/') || file.startsWith('math/'));

function allowedImports(file: string, findings: Finding[], used: Set<string>): Finding[] {
  return findings.filter((finding) => {
    const target = finding.what.replace('import of ', '');
    if (IMPORT_EXCEPTIONS[file]?.[target] === undefined) return true;
    used.add(`${file} -> ${target}`);
    return false;
  });
}

describe('src/game and src/math', () => {
  it('finds the files', () => {
    expect(simulation.length).toBeGreaterThan(30);
    expect(simulation.map(([file]) => file)).toContain('game/world.ts');
    expect(simulation.map(([file]) => file)).toContain('math/mat4.ts');
  });

  it('use only the Math that is the same in every engine', () => {
    const findings = simulation.filter(([file]) => !(file in MATH_EXCEPTIONS)).flatMap(([file, code]) => scanMath(file, code));
    expect(names(findings)).toEqual([]);
  });

  it('read no clock, no browser and no environment', () => {
    expect(names(simulation.flatMap(([file, code]) => scanEnvironment(file, code)))).toEqual([]);
  });

  it('import nothing of app flow, drawing, sound or the browser, except the named exceptions', () => {
    const used = new Set<string>();
    const findings = simulation.flatMap(([file, code]) => allowedImports(file, scanImports(file, code), used));
    expect(names(findings)).toEqual([]);
    const listed = Object.entries(IMPORT_EXCEPTIONS).flatMap(([file, targets]) => Object.keys(targets).map((target) => `${file} -> ${target}`));
    expect([...used].sort()).toEqual(listed.sort());
  });

  it('keep every exception to the ** rule in use', () => {
    for (const [file, entries] of Object.entries(POWER_EXCEPTIONS)) {
      const code = strip(simulation.find(([name]) => name === file)?.[1] ?? '', false);
      for (const text of Object.keys(entries)) expect(code, `${file}: ${text}`).toContain(text);
    }
  });

  it('keep every Math exception in use', () => {
    for (const file of Object.keys(MATH_EXCEPTIONS)) {
      const code = simulation.find(([name]) => name === file)?.[1] ?? '';
      expect(scanMath(file, code).length, file).toBeGreaterThan(0);
    }
  });
});

// The files a world's colliders come from: what world.ts imports from render/, and what those import, apart from types.
function reachableFromWorld(): string[] {
  const seen = new Set<string>();
  const queue = Object.keys(IMPORT_EXCEPTIONS['game/world.ts']!);
  const code = new Map(files);
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = code.get(file);
    if (text === undefined) continue;
    const clean = strip(text, true);
    for (const match of clean.matchAll(/^(?:import|export)\s+(type\s+)?[^;]*?\bfrom\s*'([^']+)'/gms)) {
      if (match[1] !== undefined) continue;
      const target = resolveImport(file, match[2]!);
      if (target !== null) queue.push(target);
    }
  }
  return [...seen].sort();
}

describe('the building models that give world.ts its colliders', () => {
  const reached = reachableFromWorld().filter((file) => file.startsWith('render/'));
  const code = new Map(files);

  it('are found', () => {
    expect(reached.length).toBeGreaterThan(15);
    expect(reached).toContain('render/models/props/openLots.ts');
    expect(reached).toContain('render/shapes.ts');
  });

  it('read no clock and no browser, and import no drawing, sound or app code', () => {
    const findings = reached.flatMap((file) => [...scanEnvironment(file, code.get(file)!), ...scanImports(file, code.get(file)!).filter((f) => !/import of render\//.test(f.what))]);
    expect(names(findings)).toEqual([]);
  });

  it('use Math trig only in the two files that make vertices from it', () => {
    const findings = reached.filter((file) => !(file in MODEL_MATH_EXCEPTIONS)).flatMap((file) => scanMath(file, code.get(file)!));
    expect(names(findings)).toEqual([]);
    for (const file of Object.keys(MODEL_MATH_EXCEPTIONS)) expect(reached, file).toContain(file);
    for (const file of Object.keys(MODEL_MATH_EXCEPTIONS)) expect(scanMath(file, code.get(file)!).length, file).toBeGreaterThan(0);
  });
});

describe('the colliders of a city', () => {
  const approximated = ['sin', 'cos', 'tan', 'atan2', 'hypot'] as const;
  const original = Object.fromEntries(approximated.map((name) => [name, Math[name]])) as Record<(typeof approximated)[number], (...args: number[]) => number>;

  afterEach(() => {
    for (const name of approximated) Math[name] = original[name] as never;
    vi.resetModules();
  });

  // Seeds 1 to 4 of the default city, then a small city with a small downtown and few avenues and a large one with a
  // large downtown and many: every kind of zone is in one of them (checked below).
  const CITIES = [
    ...[1, 2, 3, 4].map((seed) => ({ seed })),
    { seed: 5, size: 'small', downtown: 'small', avenues: 'few' },
    { seed: 6, size: 'large', downtown: 'large', avenues: 'many' },
  ] as const;

  async function build(skewed: boolean, vertices: boolean) {
    vi.resetModules();
    for (const name of approximated) Math[name] = (skewed ? (...args: number[]) => original[name](...args) + 1e-3 : original[name]) as never;
    const [{ generateCityData }, { DEFAULT_CITY_SETTINGS }, { lobbyCitySettings, defaultLobbySettings }] = await Promise.all([
      import('./world.ts'),
      import('./city.ts'),
      import('./lobbySettings.ts'),
    ]);
    return CITIES.map((city) => {
      const settings = 'size' in city ? lobbyCitySettings({ ...defaultLobbySettings(city.seed), ...city }) : { ...DEFAULT_CITY_SETTINGS, seed: city.seed };
      const data = generateCityData(settings, vertices);
      return { colliders: data.colliders, zones: new Set(data.city.blocks.map((block) => block.zone)) };
    });
  }

  it('do not depend on the trig and hypot of the engine, drawn or not', async () => {
    const plain = await build(false, true);
    expect(plain.every((city) => city.colliders.length > 100)).toBe(true);
    const { Zone } = await import('./city.ts');
    expect(new Set(plain.flatMap((city) => [...city.zones]))).toEqual(new Set(Object.values(Zone)));
    expect((await build(true, true)).map((city) => city.colliders)).toEqual(plain.map((city) => city.colliders));
    expect((await build(true, false)).map((city) => city.colliders)).toEqual(plain.map((city) => city.colliders));
  });
});

describe('the scans', () => {
  const only = (findings: Finding[]) => findings.map((f) => `${f.line} ${f.what}`);

  it('name the line of Math that is not exact', () => {
    expect(only(scanMath('x.ts', 'const a = 1;\nconst b = Math.sin(1);\n'))).toEqual(['2 Math.sin']);
    expect(only(scanMath('x.ts', 'const { sin } = Math;\nconst m = Math["cos"];'))).toEqual([
      '1 Math used as a value, not as a member',
      '2 Math used as a value, not as a member',
    ]);
    expect(only(scanMath('x.ts', 'Math.hypot(1, 2) + Math.pow(2, 3) + Math.random() + 3 ** 0.5'))).toHaveLength(4);
  });

  it('let exact arithmetic, comments and strings pass', () => {
    const code = '// Math.sin here\n/* Math.cos\n */\nconst s = "Math.tan(1) Date.now()";\nconst t = `Math.sin ${Math.max(1, 2)} ${1 + Math.floor(2)}`;\nconst u = 2 ** 30 + Math.sqrt(Math.PI);';
    expect(scanMath('x.ts', code)).toEqual([]);
    expect(scanEnvironment('x.ts', code)).toEqual([]);
  });

  it('see inside a template expression', () => {
    expect(only(scanMath('x.ts', 'const t = `a ${Math.sin(1)} b ${Date.now()} c`;'))).toEqual(['1 Math.sin']);
    expect(only(scanEnvironment('x.ts', 'const t = `a ${Math.max(1)} b ${Date.now()} c`;'))).toEqual(['1 Date']);
  });

  it('take ** only as 2 to a whole number written out, or as listed', () => {
    expect(scanMath('x.ts', 'const a = 2 ** 30; const b = 2 ** 8 + 1;')).toEqual([]);
    expect(only(scanMath('x.ts', 'const o = 2 ** 0.5;\nconst p = 2 ** (ticks / HALF_LIFE);\nconst q = 3 ** 2;\nlet r = 2; r **= 2;'))).toHaveLength(4);
    expect(scanMath('game/inputLog.ts', 'value += (byte & 0x7f) * 2 ** (7 * i);')).toEqual([]);
    expect(scanMath('game/other.ts', 'value += (byte & 0x7f) * 2 ** (7 * i);')).toHaveLength(1);
    expect(scanMath('game/inputLog.ts', 'value += 2 ** (8 * i);')).toHaveLength(1);
  });

  it('are not fooled by a regular expression holding comment marks or quotes', () => {
    expect(only(scanEnvironment('x.ts', "const re = /\\/\\//; const t = Date.now();"))).toEqual(['1 Date']);
    expect(only(scanEnvironment('x.ts', "const re = /'/g; const t = performance.now();"))).toEqual(['1 performance']);
    expect(only(scanEnvironment('x.ts', 'const re = /a[/*]b/; const t = Date.now();'))).toEqual(['1 Date']);
    expect(scanEnvironment('x.ts', "const re = /Date.now()/; const half = 4 / 2; const s = 'Date';")).toEqual([]);
  });

  it('flag a use of a browser global, not a name the file has for itself', () => {
    const bad = ['Date.now()', 'new Date()', 'performance.now()', 'addEventListener("x", f)', 'self.postMessage(1)', 'location.href', 'globalThis.document', 'new RTCPeerConnection()', 'new Image()', 'new Audio()', 'requestIdleCallback(f)', 'const { Date: D } = globalThis'];
    for (const code of bad) expect(scanEnvironment('x.ts', `const x = ${code};`).length, code).toBeGreaterThan(0);
    const good = [
      'function process(a: number) { return a; } process(1);',
      'const crypto = 1; crypto + 1;',
      'const o = { performance: 1, fetch: 2 };',
      'const o = { Date: 1 }.Date;',
      'interface Deps {\n  self: string;\n  history?: number;\n}',
      'class A { private history: number[] = []; m() { return this.history; } }',
      'function f(location: string, ...history: number[]) { return location; }',
      'const g = (self) => self.x; const h = history => history;',
      'import { Image } from "./image.ts"; new Image();',
      'type Audio = number; const a: Audio = 1;',
      'const { location, fetch: f } = world; location;',
      'catch (screen) { screen; }',
      'const o = x.location.href + y?.history;',
    ];
    for (const code of good) expect(scanEnvironment('x.ts', code), code).toEqual([]);
  });

  it('name the clock or the environment', () => {
    expect(only(scanEnvironment('x.ts', 'a;\nconst t = Date.now();\nwindow.x; globalThis.Date; document.title; performance.now();'))).toEqual([
      '2 Date',
      '3 window',
      '3 globalThis',
      '3 document',
      '3 performance',
    ]);
    expect(scanEnvironment('x.ts', 'const o = { time: 1 }; o.performance; const dateOf = 1;')).toEqual([]);
  });

  it('name an import of app flow, drawing or sound, in any form', () => {
    const code = "import '../hud/textGrid.ts';\nimport { a } from '../render/camera.ts';\nexport { b } from '../audio/x.ts';\nconst c = await import('../gl/y.ts');\nimport { d } from './car.ts';\nimport e from 'vitest';\nimport f from '../main.ts';";
    expect(only(scanImports('game/x.ts', code))).toEqual([
      '1 import of hud/textGrid.ts',
      '2 import of render/camera.ts',
      '3 import of audio/x.ts',
      '4 import of gl/y.ts',
      "6 bare import 'vitest'",
      '7 import of main.ts',
    ]);
  });
});
