// Turns sketch text into tokens and applies #define, #include and #ifdef.
// Token: {t:'id'|'num'|'str'|'chr'|'p'|'eof', v, line, float?, suffix?}

/** A mistake in the sketch, with the line it is on. */
export class SketchError extends Error {
  constructor(message, line) { super(message); this.name = 'SketchError'; this.line = line; }
}

const PUNCT = ['<<=', '>>=', '...', '->', '++', '--', '<<', '>>', '<=', '>=', '==', '!=', '&&', '||', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '::'];
const SINGLE = new Set('+-*/%=<>!&|^~?:;,.(){}[]');
const ESC = { n: 10, t: 9, r: 13, 0: 0, '\\': 92, "'": 39, '"': 34, a: 7, b: 8, f: 12, v: 11 };
const MAX_TOKENS = 200000, MAX_DEPTH = 40;

function scan(src, line0 = 1) {
  const out = [];
  let i = 0, line = line0, bol = true;
  const n = src.length;
  const readEscaped = quote => {
    const codes = [];
    i++;
    while (src[i] !== quote) {
      if (i >= n || src[i] === '\n') throw new SketchError(`Missing closing ${quote}`, line);
      if (src[i] !== '\\') { codes.push(src.charCodeAt(i++)); continue; }
      const c = src[++i];
      if (c === 'x') { const m = /^[0-9a-fA-F]{1,2}/.exec(src.slice(i + 1, i + 3)); if (!m) throw new SketchError('Bad \\x code in text', line); codes.push(parseInt(m[0], 16)); i += 1 + m[0].length; continue; }
      const o = /^[0-7]{1,3}/.exec(src.slice(i, i + 3));
      if (o) { codes.push(parseInt(o[0], 8) & 255); i += o[0].length; continue; }
      codes.push(c in ESC ? ESC[c] : c.charCodeAt(0)); i++;
    }
    i++;
    return codes;
  };
  while (i < n) {
    const c = src[i];
    if (c === '\n') { line++; i++; bol = true; continue; }
    if (c === '\\' && /^\\\r?\n/.test(src.slice(i, i + 3))) { i = src.indexOf('\n', i) + 1; line++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2);
      if (e < 0) throw new SketchError('This /* comment is never closed with */', line);
      line += src.slice(i, e).split('\n').length - 1; i = e + 2; continue;
    }
    if (c === '#' && bol) { // the whole directive line, joined over backslash line ends
      let text = ''; const at = line;
      while (i < n && src[i] !== '\n') {
        if (src[i] === '\\' && /^\\\r?\n/.test(src.slice(i, i + 3))) { i = src.indexOf('\n', i) + 1; line++; text += ' '; continue; }
        text += src[i++];
      }
      out.push({ t: '#', v: text.replace(/\/\*.*?\*\//g, ' ').trim(), line: at }); continue;
    }
    bol = false;
    if (/[A-Za-z_]/.test(c)) { const m = /^\w+/.exec(src.slice(i, i + 256)); out.push({ t: 'id', v: m[0], line }); i += m[0].length; continue; }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const m = /^(0[xX][0-9a-fA-F']+|0[bB][01']+|(?:\d[\d']*)?\.?\d*(?:[eE][+-]?\d+)?)([uUlLfF]*)/.exec(src.slice(i, i + 80));
      const raw = m[1].replace(/'/g, ''), suffix = m[2].toUpperCase(), hex = /^0x/i.test(raw), bin = /^0b/i.test(raw);
      const float = !hex && !bin && (/[.eE]/.test(raw) || suffix.includes('F'));
      const v = bin ? parseInt(raw.slice(2), 2) : hex ? parseInt(raw, 16) : !float && /^0\d/.test(raw) ? parseInt(raw, 8) : Number(raw);
      if (Number.isNaN(v)) throw new SketchError(`"${m[0]}" is not a number`, line);
      i += m[0].length;
      if (/\w/.test(src[i] || '')) throw new SketchError(`"${m[0]}${src[i]}" is not a number`, line);
      out.push({ t: 'num', v, float, suffix, line }); continue;
    }
    if (c === '"') { const at = line; out.push({ t: 'str', v: String.fromCharCode(...readEscaped('"')), line: at }); continue; }
    if (c === "'") { const codes = readEscaped("'"); if (codes.length !== 1) throw new SketchError("Single quotes hold one character. Use \"double quotes\" for text", line); out.push({ t: 'chr', v: codes[0], line }); continue; }
    const p = PUNCT.find(x => src.startsWith(x, i));
    if (p) { out.push({ t: 'p', v: p, line }); i += p.length; continue; }
    if (SINGLE.has(c)) { out.push({ t: 'p', v: c, line }); i++; continue; }
    throw new SketchError(`Unexpected character "${c}"`, line);
  }
  return out;
}

const isP = (t, v) => t && t.t === 'p' && t.v === v;

function expand(tokens, macros, hidden = new Set(), depth = 0) {
  if (depth > MAX_DEPTH) throw new SketchError('This #define refers to itself too deeply', tokens[0]?.line);
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i], m = tk.t === 'id' && !hidden.has(tk.v) ? macros.get(tk.v) : null;
    if (!m || (m.params && !isP(tokens[i + 1], '('))) { out.push(tk); continue; }
    let body = m.body;
    if (m.params) {
      const args = [[]]; let level = 0; i++;
      for (i++; ; i++) {
        const a = tokens[i];
        if (!a) throw new SketchError(`Missing ) after ${tk.v}(`, tk.line);
        if (isP(a, ')') && level === 0) break;
        if (isP(a, ',') && level === 0) { args.push([]); continue; }
        if (a.t === 'p' && '([{'.includes(a.v)) level++;
        if (a.t === 'p' && ')]}'.includes(a.v)) level--;
        args.at(-1).push(a);
      }
      const given = m.params.length === 0 && args.length === 1 && !args[0].length ? 0 : args.length;
      if (given !== m.params.length) throw new SketchError(`${tk.v} takes ${m.params.length} values, not ${given}`, tk.line);
      const done = args.map(a => expand(a, macros, hidden, depth + 1));
      body = body.flatMap(b => { const k = b.t === 'id' ? m.params.indexOf(b.v) : -1; return k >= 0 ? done[k] : [b]; });
    }
    out.push(...expand(body.map(b => ({ ...b, line: tk.line })), macros, new Set([...hidden, tk.v]), depth + 1));
    if (out.length > MAX_TOKENS) throw new SketchError('The sketch gets too big after its #defines are filled in', tk.line);
  }
  return out;
}

/** #if with defined(), numbers, names and the usual operators. */
function condition(text, macros, line) {
  const raw = scan(text, line).flatMap((t, i, all) => {
    const prev = all[i - 1], prev2 = all[i - 2];
    if (t.v === 'defined' || (isP(t, '(') && prev?.v === 'defined')) return [];
    if (prev?.v === 'defined' || (isP(prev, '(') && prev2?.v === 'defined')) return [{ t: 'num', v: macros.has(t.v) ? 1 : 0, line }];
    if (isP(t, ')') && isP(prev2, '(') && all[i - 3]?.v === 'defined') return [];
    return [t];
  });
  const toks = expand(raw, macros); let i = 0;
  const LEVELS = [['||'], ['&&'], ['==', '!='], ['<', '>', '<=', '>='], ['+', '-'], ['*', '/', '%']];
  const OPS = { '||': (a, b) => +(a || b), '&&': (a, b) => +(a && b), '==': (a, b) => +(a === b), '!=': (a, b) => +(a !== b), '<': (a, b) => +(a < b), '>': (a, b) => +(a > b), '<=': (a, b) => +(a <= b), '>=': (a, b) => +(a >= b), '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => Math.trunc(a / b), '%': (a, b) => a % b };
  const unary = () => {
    const t = toks[i++];
    if (!t) throw new SketchError('This #if is not finished', line);
    if (isP(t, '!')) return +!unary();
    if (isP(t, '-')) return -unary();
    if (isP(t, '(')) { const v = level(0); if (!isP(toks[i++], ')')) throw new SketchError('Missing ) in #if', line); return v; }
    if (t.t === 'num') return t.v;
    if (t.t === 'id') return 0;
    throw new SketchError('This #if is too complicated for the simulator', line);
  };
  const level = n => { if (n === LEVELS.length) return unary(); let a = level(n + 1); while (toks[i]?.t === 'p' && LEVELS[n].includes(toks[i].v)) { const op = toks[i++].v; a = OPS[op](a, level(n + 1)); } return a; };
  const v = level(0);
  if (i < toks.length) throw new SketchError('This #if is too complicated for the simulator', line);
  return v;
}

/** Returns {tokens, includes:[{name,line}]}. `defined` lists names that exist for the chosen board. */
export function tokenize(src, defined = []) {
  const macros = new Map(defined.map(d => [d, { body: [{ t: 'num', v: 1, line: 0 }] }]));
  const includes = [], out = [], stack = [];
  let run = [];
  const live = () => stack.every(s => s.on);
  const flush = () => { if (run.length) out.push(...expand(run, macros)); run = []; };
  for (const tk of scan(src)) {
    if (tk.t !== '#') { if (live()) run.push(tk); continue; }
    const m = /^#\s*(\w*)\s*(.*)$/s.exec(tk.v), dir = m[1], rest = m[2].replace(/\/\/.*$/, '').trim(), line = tk.line;
    if (dir === 'ifdef' || dir === 'ifndef') { const on = macros.has(rest.split(/\s/)[0]) === (dir === 'ifdef'); stack.push({ on, used: on }); continue; }
    if (dir === 'if') { const on = live() ? !!condition(rest, macros, line) : false; stack.push({ on, used: on }); continue; }
    if (dir === 'elif' || dir === 'else' || dir === 'endif') {
      const s = stack.at(-1); if (!s) throw new SketchError(`#${dir} without #if`, line);
      flush();
      if (dir === 'endif') stack.pop();
      else { s.on = false; const on = !s.used && live0(stack) && (dir === 'else' || !!condition(rest, macros, line)); s.on = on; s.used ||= on; }
      continue;
    }
    if (!live()) continue;
    flush();
    if (dir === 'include') { const f = /^[<"]([^>"]+)[>"]/.exec(rest); if (!f) throw new SketchError('Write #include <Name.h>', line); includes.push({ name: f[1], line }); }
    else if (dir === 'define') {
      const d = /^(\w+)(\(([^)]*)\))?\s*(.*)$/s.exec(rest); if (!d) throw new SketchError('#define needs a name', line);
      macros.set(d[1], { params: d[2] ? d[3].split(',').map(s => s.trim()).filter(Boolean) : null, body: scan(d[4], line) });
    } else if (dir === 'undef') macros.delete(rest);
    else if (dir === 'error') throw new SketchError(rest || '#error', line);
    else if (dir && dir !== 'pragma' && dir !== 'warning' && dir !== 'line') throw new SketchError(`#${dir} is not known`, line);
  }
  if (stack.length) throw new SketchError('An #if or #ifdef is never closed with #endif', src.split('\n').length);
  flush();
  out.push({ t: 'eof', v: 'the end of the sketch', line: out.at(-1)?.line ?? 1 });
  return { tokens: out, includes };
}
const live0 = stack => stack.slice(0, -1).every(s => s.on);
