// Turns a sketch into closures that run it. No eval: only what is written here can ever happen.
//
// Every value lives in an array at an index: globals in G, locals in the call's frame, struct fields
// and array items in their own array. So a pointer is simply {a: array, i: index}.
// A node is {ty, gen, ev(frame), lv?, cv?}. `gen` marks nodes that may have to wait (delay, loops):
// their ev is a generator. Everything else is a plain function, which keeps sketches fast.
import { tokenize, SketchError } from './lexer.js';
import { parse } from './parser.js';
import { VOID, STR, NULLT, BOOL, CHAR, CSTR, ptrTo, numberTypes, fitter, common, isNum, isText, zero, copyOf, textPtr, readText, show } from './types.js';
import { FUNCTIONS, CONSTANTS, STRING_METHODS } from './builtins.js';
import { CLASSES, OBJECTS, HEADERS } from './libraries.js';

const BRK = 1, CNT = 2, RET = 3, MAX_CALLS = 400, MAX_ITEMS = 100000, FLASH = 1000000;
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : undefined);
const FNT = { k: 'fn', name: 'function' };

export function compile(src, board, rt) {
  const { tokens, includes } = tokenize(src, board.defines);
  for (const inc of includes) if (!HEADERS.has(inc.name.toLowerCase())) throw new SketchError(`The simulator does not know the library ${inc.name} yet`, inc.line);
  const ast = parse(tokens, new Set(Object.keys(CLASSES)));
  const T = numberTypes(board.small), G = [null], named = new Map(), funcs = new Map();
  const stmtCost = board.small ? 1 : 0.2;
  let scope = new Map(), scopes = [scope], fn = null, memory = 0;

  const fail = (msg, line) => { throw new SketchError(msg, line); };
  const crash = msg => { throw new SketchError(msg, rt.line); };

  /* ---- nodes ---- */
  const lit = (ty, v) => ({ ty, gen: false, ev: () => v, cv: v });
  const val = function* (n, f) { return n.gen ? yield* n.ev(f) : n.ev(f); };
  function mk(ty, kids, go) {
    if (kids.some(k => k.gen)) return { ty, gen: true, ev: function* (f) { const v = []; for (const k of kids) v.push(k.gen ? yield* k.ev(f) : k.ev(f)); return go(...v); } };
    const [a, b, c] = kids.map(k => k.ev);
    const ev = kids.length === 0 ? () => go() : kids.length === 1 ? f => go(a(f)) : kids.length === 2 ? f => go(a(f), b(f)) : kids.length === 3 ? f => go(a(f), b(f), c(f)) : f => go(...kids.map(k => k.ev(f)));
    return { ty, gen: false, ev };
  }
  const slotNode = i => lit(T.int, i);
  const cell = (a, i) => {
    if (a == null) crash('This pointer points at nothing (NULL)');
    if (i < 0 || i >= a.length) crash(`Position ${i} is outside the array, which has ${a.length} places (0 to ${a.length - 1})`);
    return a[i];
  };
  /** A place that can be read and written. */
  function place(ty, base, idx, safe) {
    const b = base.ev, i = idx.ev;
    const n = safe && !base.gen && !idx.gen ? { ty, gen: false, ev: f => b(f)[i(f)] } : mk(ty, [base, idx], cell);
    n.lv = { base, idx };
    return n;
  }
  const store = (n, value, line, back) => {
    if (n.isConst) fail('This is const, so it cannot be changed', line);
    if (!n.lv) fail('Only a variable can be changed here', line);
    return mk(n.ty, [n.lv.base, n.lv.idx, value], (a, i, v) => { cell(a, i); a[i] = v; return back ? back(v) : v; });
  };
  const update = (n, kid, go, line) => {
    if (n.isConst) fail('This is const, so it cannot be changed', line);
    if (!n.lv) fail('Only a variable can be changed here', line);
    return mk(n.ty, [n.lv.base, n.lv.idx, ...kid], (a, i, v) => { const old = cell(a, i); return go(old, v, x => { a[i] = x; return x; }); });
  };

  /* ---- types ---- */
  function resolve(t, line = t.line, count) {
    let ty = own(T, t.base) || (t.base === 'void' ? VOID : t.base === 'String' ? STR : named.get(t.base));
    if (!ty && own(ast.typedefs, t.base)) ty = resolve(ast.typedefs[t.base], line);
    if (!ty && own(CLASSES, t.base)) ty = { k: 'obj', name: t.base, cls: CLASSES[t.base] };
    if (!ty) fail(`Unknown type "${t.base}"`, line);
    for (let i = 0; i < (t.ptr || 0); i++) ty = ptrTo(ty);
    for (const d of [...(t.dims || [])].reverse()) {
      const first = d === t.dims[0];
      const n = d ? constant(d, 'The size of an array has to be a fixed number') : first ? count ?? -1 : fail('Only the first [ ] can be left empty', line);
      if (d && (n < 1 || n > MAX_ITEMS)) fail(`An array cannot have ${n} places here`, line);
      ty = { k: 'arr', of: ty, n, name: `${ty.name}[]` };
      if (sizeOf(ty) > FLASH) fail('This array is too big for any of these boards', line);
    }
    return ty;
  }
  const constant = (e, msg) => { const n = expr(e); if (n.cv === undefined || !isNum(n.ty)) fail(msg, e.line); return Math.trunc(n.cv); };

  function conv(n, ty, line) {
    const a = n.ty;
    if (a === ty) return ty.k === 'struct' ? mk(ty, [n], v => copyOf(ty, v)) : n;
    if (ty.k === 'num') {
      if (a.k === 'num') { const fit = fitter(ty); return n.cv !== undefined ? lit(ty, fit(n.cv)) : mk(ty, [n], fit); }
      if (ty === BOOL && ['ptr', 'fn', 'obj', 'null', 'arr'].includes(a.k)) return truth(n, line);
      if (a.k === 'str') fail(`A String cannot be used as a ${ty.name}. Use .toInt() or .toFloat()`, line);
    }
    if (ty.k === 'str') {
      if (isText(a) || (a.k === 'arr' && isText(ptrTo(a.of)))) return mk(STR, [decay(n)], v => readText(v));
      if (a === CHAR) return mk(STR, [n], v => String.fromCharCode(v & 255));
      if (isNum(a)) fail('Use String(number) to turn a number into text', line);
    }
    if (ty.k === 'ptr') {
      if (a.k === 'null' || (isNum(a) && n.cv === 0)) return lit(ty, null);
      if (a.k === 'arr') return { ...decay(n), ty };
      if (a.k === 'ptr' || a.k === 'fn') return { ...n, ty };
      if (a.k === 'str') fail('A String is not a char*. Add .c_str()', line);
    }
    if (ty.k === 'fn' && (a.k === 'fn' || a.k === 'null')) return n;
    if (ty.k === a.k && ty.name === a.name) return ty.k === 'struct' ? mk(ty, [n], v => copyOf(ty, v)) : n;
    return fail(`Cannot use a ${a.name} as a ${ty.name}`, line);
  }
  const decay = n => (n.ty.k === 'arr' ? mk(ptrTo(n.ty.of), [n], a => ({ a, i: 0 })) : n);
  function truth(n, line) {
    const k = n.ty.k;
    if (n.ty === BOOL) return n;
    if (k === 'num') return n.cv !== undefined ? lit(BOOL, n.cv ? 1 : 0) : mk(BOOL, [n], v => (v ? 1 : 0));
    if (k === 'ptr' || k === 'null') return mk(BOOL, [n], v => (v ? 1 : 0));
    if (k === 'obj' || k === 'fn' || k === 'arr') return lit(BOOL, 1);
    return fail(`A ${n.ty.name} cannot be true or false. Compare it with something`, line);
  }

  /* ---- operators ---- */
  const big = go => (a, b) => Number(BigInt.asIntN(64, go(BigInt(Math.trunc(a)), BigInt(Math.trunc(b)))));
  const MATH = {
    '+': () => (a, b) => a + b, '-': () => (a, b) => a - b,
    '*': t => (!t.float && t.bits === 32 ? Math.imul : (a, b) => a * b),
    '/': t => (t.float ? (a, b) => a / b : (a, b) => (b === 0 ? (board.small ? -1 : crash('Division by zero. A real board restarts here')) : Math.trunc(a / b))),
    '%': () => (a, b) => (b === 0 ? (board.small ? a : crash('Division by zero. A real board restarts here')) : a % b),
    '&': t => (t.bits === 64 ? big((a, b) => a & b) : (a, b) => a & b), '|': t => (t.bits === 64 ? big((a, b) => a | b) : (a, b) => a | b), '^': t => (t.bits === 64 ? big((a, b) => a ^ b) : (a, b) => a ^ b),
  };
  const COMPARE = { '==': (a, b) => +(a === b), '!=': (a, b) => +(a !== b), '<': (a, b) => +(a < b), '>': (a, b) => +(a > b), '<=': (a, b) => +(a <= b), '>=': (a, b) => +(a >= b) };
  function arith(op, a, b, line) {
    if (op === '<<' || op === '>>') {
      if (a.ty.float || b.ty.float) fail(`${op} only works with whole numbers`, line);
      const t = common(a.ty, T.int, T), fit = fitter(t);
      const go = t.bits === 64 ? (op === '<<' ? (x, s) => x * 2 ** s : (x, s) => Math.floor(x / 2 ** s)) : op === '<<' ? (x, s) => fit(s > 31 ? 0 : x << s) : t.signed ? (x, s) => x >> Math.min(s, 31) : (x, s) => (s > 31 ? 0 : fit(x >>> s));
      return fold(t, a, b, go);
    }
    const t = common(a.ty, b.ty, T);
    if (t.float && '%&|^'.includes(op)) fail(`${op} only works with whole numbers${op === '%' ? '. Use fmod()' : ''}`, line);
    const fit = fitter(t), raw = MATH[op](t);
    return fold(t, conv(a, t, line), conv(b, t, line), (x, y) => fit(raw(x, y)));
  }
  const fold = (ty, a, b, go) => { if (a.cv === undefined || b.cv === undefined) return mk(ty, [a, b], go); try { return lit(ty, go(a.cv, b.cv)); } catch { return mk(ty, [a, b], go); } };
  const textual = n => n.ty.k === 'str';
  function binary(op, a, b, line) {
    if (textual(a) || textual(b)) {
      const s = n => (textual(n) ? n : isNum(n.ty) || isText(decay(n).ty) ? mk(STR, [decay(n)], v => show(v, decay(n).ty)) : fail(`A ${n.ty.name} cannot be joined to a String`, line));
      if (op === '+') return mk(STR, [s(a), s(b)], (x, y) => roomFor(x + y));
      if (own(COMPARE, op)) { if (isNum(a.ty) || isNum(b.ty)) fail('A String cannot be compared with a number', line); return mk(BOOL, [s(a), s(b)], COMPARE[op]); }
      fail(`${op} does not work with a String`, line);
    }
    a = decay(a); b = decay(b);
    if (isNum(a.ty) && isNum(b.ty)) {
      const c = own(COMPARE, op); if (!c) return arith(op, a, b, line);
      const t = common(a.ty, b.ty, T); return fold(BOOL, conv(a, t, line), conv(b, t, line), c);
    }
    const isP = n => n.ty.k === 'ptr' || n.ty.k === 'null';
    if (isP(a) && isNum(b.ty) && (op === '+' || op === '-') && a.ty.to) return mk(a.ty, [a, b], (p, n) => (p ? { a: p.a, i: p.i + (op === '+' ? n : -n) } : crash('This pointer points at nothing (NULL)')));
    if (isNum(a.ty) && isP(b) && op === '+') return binary('+', b, a, line);
    if (isP(a) && isP(b) && op === '-') return mk(T.int, [a, b], (p, q) => p.i - q.i);
    if ((isP(a) || a.cv === 0) && (isP(b) || b.cv === 0) && own(COMPARE, op)) {
      const same = (p, q) => (!p || !q ? !p && !q : p.a === q.a && p.i === q.i);
      if (op === '==') return mk(BOOL, [a, b], (p, q) => +same(p, q));
      if (op === '!=') return mk(BOOL, [a, b], (p, q) => +!same(p, q));
      return mk(BOOL, [a, b], (p, q) => COMPARE[op](p.i, q.i));
    }
    return fail(`${op} does not work between a ${a.ty.name} and a ${b.ty.name}`, line);
  }

  /* ---- expressions ---- */
  const find = name => { for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(name)) return scopes[i].get(name); return null; };
  const EXPR = {
    num: e => { const L = e.suffix.replace(/[^L]/g, '').length, U = e.suffix.includes('U');
      if (e.float) return lit(e.suffix.includes('F') ? T.float : T.double, fitter(T.double)(e.v));
      const order = L > 1 ? [] : L ? [[T.long, 31], [T['unsigned long'], 32]] : [[T.int, T.int.bits - 1], [T['unsigned int'], T.int.bits], [T.long, 31], [T['unsigned long'], 32]];
      const hit = order.find(([t, bits]) => e.v < 2 ** bits && (!U || !t.signed)); return lit(hit ? hit[0] : T['long long'], e.v); },
    chr: e => lit(CHAR, fitter(CHAR)(e.v)),
    str: e => { const p = textPtr(e.v); return { ty: CSTR, gen: false, ev: () => p, text: e.v }; },
    comma: e => mk(expr(e.b).ty, [expr(e.a), expr(e.b)], (_, b) => b),
    id: e => {
      const v = find(e.name);
      if (v) {
        if (v.cv !== undefined) return { ...lit(v.ty, v.cv), isConst: true };
        const base = v.global ? { gen: false, ev: () => G } : { gen: false, ev: f => f }, idx = slotNode(v.slot);
        const n = v.ref ? place(v.ty, { gen: false, ev: f => f[v.slot].a }, { gen: false, ev: f => f[v.slot].i }, true) : place(v.ty, base, idx, true);
        if (!v.ref) { const s = v.slot; n.ev = v.global ? () => G[s] : f => f[s]; }
        n.isConst = v.isConst && isNum(v.ty); return n;
      }
      if (funcs.has(e.name)) { const r = funcs.get(e.name)[0]; return { ty: FNT, gen: false, ev: () => r, fn: r }; }
      const c = own(board.constants, e.name) ?? own(CONSTANTS, e.name);
      if (c !== undefined) return lit(Number.isInteger(c) ? (Math.abs(c) < 2 ** (T.int.bits - 1) ? T.int : T.long) : T.double, c);
      if (e.name === 'nullptr' || e.name === 'NULL') return lit(NULLT, null);
      if (own(OBJECTS, e.name)) { const o = rt.object(e.name), cls = OBJECTS[e.name]; return { ty: { k: 'obj', name: cls, cls: CLASSES[cls] }, gen: false, ev: () => o }; }
      if (own(FUNCTIONS, e.name)) fail(`${e.name} is a function: write ${e.name}(…)`, e.line);
      return fail(/^(A|D|GPIO|GP)\d+$/.test(e.name) ? `${board.name} has no pin called ${e.name}` : `"${e.name}" is not declared. Check the spelling, or declare it first`, e.line);
    },
    un: e => {
      if (e.op === '&') { const n = expr(e.e); if (n.ty.k === 'fn') return n; return n.lv ? mk(ptrTo(n.ty), [n.lv.base, n.lv.idx], (a, i) => ({ a, i })) : mk(ptrTo(n.ty), [n], v => ({ a: [v], i: 0 })); }
      const n = decay(expr(e.e));
      if (e.op === '*') { if (n.ty.k !== 'ptr') fail(`* needs a pointer, not a ${n.ty.name}`, e.line); return place(n.ty.to, mk(n.ty, [n], p => p && p.a), mk(T.int, [n], p => (p ? p.i : 0))); }
      if (e.op === '!') { const t = truth(n, e.line); return t.cv !== undefined ? lit(BOOL, t.cv ? 0 : 1) : mk(BOOL, [t], v => (v ? 0 : 1)); }
      if (!isNum(n.ty)) fail(`${e.op} does not work with a ${n.ty.name}`, e.line);
      const t = common(n.ty, T.int, T), fit = fitter(t), x = conv(n, t, e.line);
      if (e.op === '~' && t.float) fail('~ only works with whole numbers', e.line);
      const go = e.op === '-' ? v => fit(-v) : e.op === '~' ? v => fit(~v) : v => v;
      return x.cv !== undefined ? lit(t, go(x.cv)) : mk(t, [x], go);
    },
    inc: e => {
      const n = expr(e.e), d = e.op === '++' ? 1 : -1;
      if (n.ty.k === 'ptr') return update(n, [], (p, _, set) => { const q = set({ a: p.a, i: p.i + d }); return e.pre ? q : p; }, e.line);
      if (!isNum(n.ty)) fail(`${e.op} does not work with a ${n.ty.name}`, e.line);
      const fit = fitter(n.ty); return update(n, [], (v, _, set) => { const x = set(fit(v + d)); return e.pre ? x : v; }, e.line);
    },
    bin: e => {
      if (e.op !== '&&' && e.op !== '||') return binary(e.op, expr(e.a), expr(e.b), e.line);
      const a = truth(expr(e.a), e.line), b = truth(expr(e.b), e.line), and = e.op === '&&', x = a.ev, y = b.ev;
      if (!a.gen && !b.gen) return { ty: BOOL, gen: false, ev: and ? f => (x(f) ? y(f) : 0) : f => (x(f) ? 1 : y(f)) };
      return { ty: BOOL, gen: true, ev: function* (f) { const v = yield* val(a, f); return and ? (v ? yield* val(b, f) : 0) : v ? 1 : yield* val(b, f); } };
    },
    cond: e => {
      const c = truth(expr(e.c), e.line); let a = decay(expr(e.a)), b = decay(expr(e.b));
      if (isNum(a.ty) && isNum(b.ty)) { const t = a.ty === b.ty ? a.ty : common(a.ty, b.ty, T); a = conv(a, t, e.line); b = conv(b, t, e.line); } else if (a.ty.k === 'str' || b.ty.k === 'str') { a = conv(a, STR, e.line); b = conv(b, STR, e.line); } else if (a.ty.k === 'null') a = conv(a, b.ty, e.line); else if (a.ty.k !== 'void') b = conv(b, a.ty, e.line);
      if (!c.gen && !a.gen && !b.gen) return { ty: a.ty, gen: false, ev: f => (c.ev(f) ? a.ev(f) : b.ev(f)) };
      return { ty: a.ty, gen: true, ev: function* (f) { return (yield* val(c, f)) ? yield* val(a, f) : yield* val(b, f); } };
    },
    asg: e => {
      const l = expr(e.l);
      if (l.index) fail('A character of a String cannot be set with [ ]. Use setCharAt()', e.line);
      if (!e.op) { if (l.ty.k === 'arr') fail('A whole array cannot be assigned. Copy the items one by one', e.line); return store(l, initial(l.ty, e.r, e.line), e.line); }
      const r = expr(e.r);
      if (l.ty.k === 'str') { if (e.op !== '+') fail(`${e.op}= does not work with a String`, e.line); const d = decay(r); if (!isNum(d.ty) && !textual(d) && !isText(d.ty)) fail(`A ${d.ty.name} cannot be added to a String`, e.line); return update(l, [d], (s, v, set) => set(roomFor(s + show(v, d.ty))), e.line); }
      const slot = { ty: l.ty, gen: false, ev: f => f[0] }, rhs = { ty: r.ty, gen: false, ev: f => f[1], cv: undefined };
      const calc = conv(binary(e.op, slot, rhs, e.line), l.ty, e.line).ev;
      return update(l, [r], (old, v, set) => set(calc([old, v])), e.line);
    },
    cast: e => { const ty = resolve(e.ty, e.line), n = expr(e.e); return ty.k === 'void' ? { ...n, ty } : ty.k === 'num' && n.ty.k === 'ptr' ? mk(ty, [n], p => (p ? 0x100 + p.i : 0)) : conv(n, ty, e.line); },
    sizeof: e => lit(T.size_t, sizeOf(e.ty ? resolve(e.ty, e.line) : expr(e.e))),
    make: e => {
      const ty = resolve(e.ty, e.line);
      if (ty.k === 'str') { if (!e.args.length) return lit(STR, ''); const a = decay(expr(e.args[0])), b = e.args[1] ? conv(expr(e.args[1]), T.int, e.line) : lit(T.int, undefined); return mk(STR, [a, b], (v, f) => show(v, a.ty, f)); }
      if (ty.k === 'obj') return construct(ty, e.args, e.line);
      if (ty.k === 'struct') return initial(ty, { k: 'init', list: e.args, line: e.line }, e.line);
      if (e.args.length > 1) fail(`${ty.name}( ) takes one value`, e.line);
      return e.args.length ? conv(expr(e.args[0]), ty, e.line) : lit(ty, zero(ty));
    },
    idx: e => {
      const a = expr(e.e), i = expr(e.i);
      if (!isNum(i.ty) || i.ty.float) fail('The position in [ ] has to be a whole number', e.line);
      if (a.ty.k === 'str') return { ...mk(CHAR, [a, i], (s, k) => (k >= 0 && k < s.length ? s.charCodeAt(k) : 0)), index: true };
      if (a.ty.k === 'arr') return place(a.ty.of, a, i);
      if (a.ty.k !== 'ptr') fail(`A ${a.ty.name} is not an array`, e.line);
      return place(a.ty.to, mk(a.ty, [a], p => p && p.a), mk(T.int, [a, i], (p, k) => (p ? p.i + k : k)));
    },
    mem: e => {
      let o = expr(e.e);
      if (e.arrow) { if (o.ty.k !== 'ptr') fail(`Use . instead of -> here`, e.line); o = place(o.ty.to, mk(o.ty, [o], p => p && p.a), mk(T.int, [o], p => (p ? p.i : 0))); } else if (o.ty.k === 'ptr') fail('Use -> instead of . for a pointer', e.line);
      if (o.ty.k !== 'struct') fail(`${o.ty.name} has no part called ${e.name}`, e.line);
      const k = o.ty.fields.findIndex(f => f.name === e.name);
      if (k < 0) fail(`${o.ty.name} has no field called ${e.name}`, e.line);
      return place(o.ty.fields[k].ty, o, slotNode(k), true);
    },
    init: e => fail('{ } cannot be used here', e.line),
    call: e => call(e),
  };
  function sizeOf(x) {
    const ty = x.ty || x; if (x.text !== undefined) return x.text.length + 1;
    if (ty.k === 'num') return Math.max(1, ty.bits / 8); if (ty.k === 'arr') return ty.n * sizeOf(ty.of);
    if (ty.k === 'struct') return ty.fields.reduce((s, f) => s + sizeOf(f.ty), 0); return board.small ? 2 : 4;
  }
  const expr = e => EXPR[e.k](e);

  /* ---- calls ---- */
  const SHAPES = {
    n: (n, l) => (isNum(n.ty) ? n : fail(`Expected a number, not a ${n.ty.name}`, l)), i: (n, l) => conv(n, T.long, l), u: (n, l) => conv(n, T['unsigned long'], l), f: (n, l) => conv(n, T.double, l),
    x: n => decay(n), p: (n, l) => { const d = decay(n); return ['ptr', 'null'].includes(d.ty.k) ? d : d.cv === 0 ? lit(NULLT, null) : fail(`Expected an array or pointer, not a ${n.ty.name}`, l); },
    s: (n, l) => conv(n, STR, l), fn: (n, l) => (n.ty.k === 'fn' ? n : fail('Expected the name of a function', l)),
  };
  /** Checks and converts the arguments of a built-in function or library method. */
  function shaped(name, def, list, line) {
    const p = def.p || [], rest = p.at(-1) === '...', max = rest ? Infinity : p.length, min = p.length - (def.opt || 0) - (rest ? 1 : 0);
    if (list.length < min || list.length > max) fail(`${name}( ) takes ${min === max ? min : `${min} to ${max}`} value${max === 1 ? '' : 's'}, not ${list.length}`, line);
    return list.map((a, i) => { const shape = rest && i >= p.length - 1 ? 'x' : p[i]; return SHAPES[shape](expr(a), line); });
  }
  const retType = (r, types) => (typeof r === 'function' ? r(types, T) : r === 'str' ? STR : r === 'text' ? CSTR : own(T, r) || (r && own(CLASSES, r) ? { k: 'obj', name: r, cls: CLASSES[r] } : VOID));
  function construct(ty, list, line) {
    const kids = shaped(ty.name, ty.cls.make || {}, list, line), types = kids.map(k => k.ty);
    return mk(ty, kids, (...a) => rt.make(ty.name, a, types));
  }
  function call(e) {
    if (e.f.k === 'mem') return method(e);
    if (e.f.k !== 'id') fail('This cannot be called', e.line);
    const name = e.f.name, v = find(name);
    if (v && v.ty.k !== 'fn') fail(`${name} is a variable, not a function`, e.line);
    if (!v && funcs.has(name)) return userCall(funcs.get(name), e);
    const def = own(FUNCTIONS, name);
    if (!def) return fail(own(CLASSES, name) ? `Give this ${name} a name first` : `There is no function called ${name}. Check the spelling (capitals matter)`, e.line);
    const kids = shaped(name, def, e.args, e.line), types = kids.map(k => k.ty), ty = retType(def.r, types), fit = ty.k === 'num' ? fitter(ty) : v2 => v2;
    if (def.wait) return { ty, gen: true, ev: function* (f) { const a = []; for (const k of kids) a.push(k.gen ? yield* k.ev(f) : k.ev(f)); return fit(yield* def.wait(rt, a, types)); } };
    const go = def.f; return mk(ty, kids, (...a) => fit(go(rt, a, types)));
  }
  function userCall(list, e) {
    const r = list.find(x => e.args.length <= x.params.length && e.args.length >= x.params.filter(p => !p.def).length);
    if (!r) fail(`${e.f.name}( ) takes ${list[0].params.length} value${list[0].params.length === 1 ? '' : 's'}, not ${e.args.length}`, e.line);
    const kids = r.params.map((p, i) => {
      const n = expr(e.args[i] ?? p.def);
      if (!p.ref) return conv(n, p.type, e.line);
      if (n.lv && (n.ty === p.type || n.ty.k === p.type.k && n.ty.name === p.type.name)) return mk(p.type, [n.lv.base, n.lv.idx], (a, k) => ({ a, i: k }));
      if (!p.isConst && p.type.k !== 'obj') fail(`${p.name} is a reference (&), so give it a ${p.type.name} variable`, e.line);
      return mk(p.type, [conv(n, p.type, e.line)], x => ({ a: [x], i: 0 }));
    });
    const fit = r.type;
    if (r.pure && !kids.some(k => k.gen)) return { ty: fit, gen: false, ev: f => r.quick(kids.map(k => k.ev(f))) };
    return { ty: fit, gen: true, ev: function* (f) { const a = []; for (const k of kids) a.push(k.gen ? yield* k.ev(f) : k.ev(f)); return r.pure ? r.quick(a) : yield* r.run(a); } };
  }
  function method(e) {
    let o = expr(e.f.e); const name = e.f.name;
    if (e.f.arrow && o.ty.k === 'ptr') o = place(o.ty.to, mk(o.ty, [o], p => p && p.a), mk(T.int, [o], p => (p ? p.i : 0)));
    if (o.ty.k === 'str') {
      const def = own(STRING_METHODS, name); if (!def) fail(`A String has no function called ${name}`, e.line);
      const kids = shaped(name, def, e.args, e.line), types = kids.map(k => k.ty), ty = retType(def.r, types);
      if (!def.set) return mk(ty, [o, ...kids], (s, ...a) => def.f(s, a, types));
      if (!o.lv) fail(`${name}() changes the String, so it needs a String variable`, e.line);
      return { ...update(o, [mk(VOID, kids, (...a) => a)], (s, a, set) => { set(roomFor(def.set(s, a, types))); return 1; }, e.line), ty: BOOL };
    }
    if (o.ty.k !== 'obj') fail(`${o.ty.name} has no functions`, e.line);
    const def = own(o.ty.cls.methods, name);
    if (!def) fail(`${o.ty.name} has no function called ${name} in the simulator`, e.line);
    const kids = shaped(name, def, e.args, e.line), types = kids.map(k => k.ty), ty = retType(def.r, types), fit = ty.k === 'num' ? fitter(ty) : x => x;
    return mk(ty, [o, ...kids], (self, ...a) => fit(def.f(self, a, types, rt)));
  }

  /* ---- starting values ---- */
  function initial(ty, e, line) {
    if (!e) return ty.k === 'num' || ty.k === 'str' || ty.k === 'ptr' ? lit(ty, zero(ty)) : ty.k === 'obj' ? construct(ty, [], line) : mk(ty, [], () => zero(ty));
    if (ty.k === 'arr' && e.k === 'str' && isText(ptrTo(ty.of))) { if (e.v.length + 1 > ty.n) fail(`This text needs ${e.v.length + 1} places, the array has ${ty.n}`, line); return mk(ty, [], () => { const a = zero(ty); textPtr(e.v).a.forEach((c, i) => a[i] = c); return a; }); }
    if (e.k !== 'init') return ty.k === 'arr' ? fail('Fill an array with { }', line) : conv(expr(e), ty, line);
    if (ty.k !== 'arr' && ty.k !== 'struct') { if (ty.k === 'obj') return construct(ty, e.list, line); if (e.list.length > 1) fail(`Only one value fits in a ${ty.name}`, line); return initial(ty, e.list[0], line); }
    const n = ty.k === 'arr' ? ty.n : ty.fields.length, of = i => (ty.k === 'arr' ? ty.of : ty.fields[i].ty);
    if (e.list.length > n) fail(`Too many values: there is room for ${n}`, line);
    const kids = e.list.map((x, i) => initial(of(i), x, line));
    return mk(ty, kids, (...v) => { for (let i = v.length; i < n; i++) v.push(zero(of(i))); return v; });
  }
  const countOf = v => (v.init?.k === 'init' ? v.init.list.length : v.init?.k === 'str' ? v.init.v.length + 1 : undefined);

  /** Declares a variable and returns the statement that sets it up. */
  function declare(v, global) {
    if (scope.has(v.name)) fail(`"${v.name}" is declared twice`, v.line);
    let ty, init;
    if (v.ty.base === 'auto') { if (!v.init) fail('auto needs a starting value', v.line); init = decay(expr(v.init)); ty = init.ty; if (v.ty.ref) fail('auto& is not supported here yet', v.line); } else {
      ty = resolve(v.ty, v.line, countOf(v));
      if (ty.k === 'void') fail('A variable cannot be void', v.line);
      if (ty.k === 'arr' && ty.n < 0) fail(`How big is ${v.name}? Put a number in the [ ]`, v.line);
      if (v.ty.ref) { const n = expr(v.init); if (!n.lv) fail('A reference (&) needs a variable', v.line); const slot = fn ? fn.slots++ : fail('References outside functions are not supported yet', v.line); scope.set(v.name, { ty, slot, ref: true }); return { gen: false, ex: f => { f[slot] = { a: n.lv.base.ev(f), i: n.lv.idx.ev(f) }; } }; }
      init = v.ctor ? (ty.k === 'obj' ? construct(ty, v.ctor, v.line) : ty.k === 'str' ? EXPR.make({ ty: v.ty, args: v.ctor, line: v.line }) : conv(expr(v.ctor[0]), ty, v.line)) : initial(ty, v.init, v.line);
    }
    if (v.isConst && isNum(ty) && init.cv !== undefined) { scope.set(v.name, { ty, cv: init.cv }); return { gen: false, ex: () => {} }; }
    if (!v.ty.isFlash) { const size = sizeOf(ty); if (global || v.isStatic) memory += size; if (Math.max(memory, size) > board.ram) fail(`${v.name} does not fit: ${board.name} has ${board.ram} bytes of memory for variables`, v.line); }
    const everywhere = global || v.isStatic, slot = everywhere ? G.push(zero(ty)) - 1 : fn.slots++;
    scope.set(v.name, { ty, slot, global: everywhere, isConst: v.isConst });
    const line = v.line, put = everywhere ? (f, x) => { G[slot] = x; } : (f, x) => { f[slot] = x; };
    let done = false; const skip = () => v.isStatic && !global && (done || !(done = true));
    if (init.gen) return { gen: true, ex: function* (f) { if (skip()) return; rt.line = line; put(f, yield* init.ev(f)); } };
    return { gen: false, ex: f => { if (skip()) return; rt.line = line; rt.t += stmtCost; put(f, init.ev(f)); } };
  }

  /* ---- statements ---- */
  /** Text that outgrows the memory stops the sketch, as it would crash the board. */
  const roomFor = s => (s.length > board.ram ? crash(`The text has grown past the ${board.ram} bytes of memory on ${board.name}`) : s);
  const inScope = go => { const s = new Map(); scopes.push(s); scope = s; const r = go(); scopes.pop(); scope = scopes.at(-1); return r; };
  const step = function* (s, f) { return s.gen ? yield* s.ex(f) : s.ex(f); };
  function sequence(list) {
    if (list.length === 1) return list[0];
    if (!list.some(s => s.gen)) { const ex = list.map(s => s.ex), n = ex.length; return { gen: false, ex: f => { for (let i = 0; i < n; i++) { const r = ex[i](f); if (r) return r; } return 0; } }; }
    return { gen: true, ex: function* (f) { for (const s of list) { const r = s.gen ? yield* s.ex(f) : s.ex(f); if (r) return r; } return 0; } };
  }
  function loop({ first, c, next, body, after, line }) {
    const cost = stmtCost;
    return { gen: true, ex: function* (f) {
      if (first) yield* step(first, f);
      let start = after;
      for (;;) {
        rt.line = line;
        if ((rt.t += cost) >= rt.stop) yield;
        if (!start && c && !(c.gen ? yield* c.ev(f) : c.ev(f))) return 0;
        start = false;
        const r = body.gen ? yield* body.ex(f) : body.ex(f);
        if (r === BRK) return 0;
        if (r === RET) return RET;
        if (next) next.gen ? yield* next.ex(f) : next.ex(f);
      }
    } };
  }
  const STMT = {
    block: s => inScope(() => sequence(s.list.map(stmt))),
    decl: s => sequence(s.vars.map(v => declare(v, false))),
    expr: s => {
      const n = expr(s.e), line = s.line, ev = n.ev;
      if (n.gen) return { gen: true, ex: function* (f) { rt.line = line; rt.t += stmtCost; yield* ev(f); return 0; } };
      return { gen: false, ex: f => { rt.line = line; rt.t += stmtCost; ev(f); return 0; } };
    },
    if: s => {
      const c = truth(expr(s.c), s.line), a = inScope(() => stmt(s.a)), b = s.b ? inScope(() => stmt(s.b)) : { gen: false, ex: () => 0 }, line = s.line;
      if (!c.gen && !a.gen && !b.gen) return { gen: false, ex: f => { rt.line = line; rt.t += stmtCost; return c.ev(f) ? a.ex(f) : b.ex(f); } };
      return { gen: true, ex: function* (f) { rt.line = line; rt.t += stmtCost; return (c.gen ? yield* c.ev(f) : c.ev(f)) ? yield* step(a, f) : yield* step(b, f); } };
    },
    while: s => loop({ c: truth(expr(s.c), s.line), body: inScope(() => stmt(s.body)), line: s.line }),
    do: s => loop({ c: truth(expr(s.c), s.line), body: inScope(() => stmt(s.body)), after: true, line: s.line }),
    for: s => inScope(() => loop({ first: s.init && stmt(s.init), c: s.c && truth(expr(s.c), s.line), next: s.step && stmt(s.step), body: inScope(() => stmt(s.body)), line: s.line })),
    each: s => inScope(() => {
      const list = expr(s.e); if (list.ty.k !== 'arr') fail('for ( : ) needs an array', s.line);
      const ty = s.v.ty.base === 'auto' ? list.ty.of : resolve(s.v.ty, s.line), arr = fn.slots++, i = fn.slots++, slot = fn.slots++;
      scope.set(s.v.name, { ty, slot, ref: true }); const fit = isNum(ty) ? fitter(ty) : x => x;
      const n = list.ty.n;
      return loop({ first: { gen: list.gen, ex: list.gen ? function* (f) { f[arr] = yield* list.ev(f); f[i] = 0; } : f => { f[arr] = list.ev(f); f[i] = 0; } },
        c: { gen: false, ev: f => { if (f[i] >= n) return 0; f[slot] = s.v.ty.ref ? { a: f[arr], i: f[i] } : { a: [fit(f[arr][f[i]])], i: 0 }; return 1; } }, next: { gen: false, ex: f => { f[i]++; } }, body: inScope(() => stmt(s.body)), line: s.line });
    }),
    switch: s => inScope(() => {
      const e = expr(s.e); if (!isNum(e.ty) || e.ty.float) fail('switch needs a whole number', s.line);
      const at = new Map(); let other = -1;
      const lists = s.cases.map((c, i) => { if (c.v === null) other = i; else { const v = constant(c.v, 'A case has to be a fixed number'); if (at.has(v)) fail(`case ${v} is there twice`, c.line); at.set(v, i); } return sequence(c.list.map(stmt)); });
      const go = function* (f) { rt.line = s.line; const v = yield* val(e, f); for (let i = at.get(v) ?? other; i >= 0 && i < lists.length; i++) { const r = yield* step(lists[i], f); if (r === BRK) return 0; if (r) return r; } return 0; };
      if (e.gen || lists.some(l => l.gen)) return { gen: true, ex: go };
      return { gen: false, ex: f => { rt.line = s.line; for (let i = at.get(e.ev(f)) ?? other; i >= 0 && i < lists.length; i++) { const r = lists[i].ex(f); if (r === BRK) return 0; if (r) return r; } return 0; } };
    }),
    ret: s => {
      if (!s.e) { if (fn.type.k !== 'void') fail(`${fn.name} has to return a ${fn.type.name}`, s.line); return { gen: false, ex: () => RET }; }
      if (fn.type.k === 'void') fail(`${fn.name} is void, so it cannot return a value`, s.line);
      const n = initial(fn.type, s.e, s.line);
      if (n.gen) return { gen: true, ex: function* (f) { f[0] = yield* n.ev(f); return RET; } };
      return { gen: false, ex: f => { f[0] = n.ev(f); return RET; } };
    },
    brk: () => ({ gen: false, ex: () => BRK }),
    cnt: () => ({ gen: false, ex: () => CNT }),
  };
  const stmt = s => STMT[s.k](s);

  /* ---- which functions never have to wait ---- */
  const LOOPS = new Set(['for', 'while', 'do', 'each']);
  const pure = new Map();
  function isPure(name, seen = new Set()) {
    if (pure.has(name)) return pure.get(name);
    if (seen.has(name)) return false;
    seen.add(name);
    const ok = x => {
      if (!x || typeof x !== 'object') return true;
      if (Array.isArray(x)) return x.every(ok);
      if (LOOPS.has(x.k)) return false;
      if (x.k === 'call' && x.f.k === 'id') { const n = x.f.name; if (ast.funcs.some(d => d.name === n) ? !isPure(n, seen) : own(FUNCTIONS, n)?.wait) return false; }
      return Object.values(x).every(ok);
    };
    const r = ast.funcs.filter(d => d.name === name).every(d => ok(d.body) && ok(d.params));
    pure.set(name, r); return r;
  }

  /* ---- the whole sketch ---- */
  for (const en of ast.enums) { let next = 0; const ty = own(T, en.base) || T.int; if (en.name) named.set(en.name, ty); for (const it of en.items) { const v = it.v ? constant(it.v, 'An enum value has to be a fixed number') : next; scope.set(en.scoped ? `${en.name}::${it.name}` : it.name, { ty, cv: v }); next = v + 1; } }
  const setup = [];
  const structs = new Map(ast.structs.map(s => [s.name, s]));
  for (const s of ast.structs) named.set(s.name, { k: 'struct', name: s.name, fields: [] });
  // Constants come first, so array sizes inside structs can use them.
  const early = new Set(ast.vars.filter(v => v.isConst && !v.ty.dims && !v.ty.ptr && own(T, v.ty.base)));
  for (const v of early) setup.push(declare(v, true));
  for (const [name, s] of structs) for (const f of s.fields) { if (f.init) fail('Starting values inside a struct are not supported yet', f.line); const ty = resolve(f.ty, f.line); if (ty === named.get(name)) fail('A struct cannot contain itself', f.line); named.get(name).fields.push({ name: f.name, ty }); }
  let depth = 0;
  for (const d of ast.funcs) {
    const r = { name: d.name, d, type: resolve(d.ret, d.line), pure: isPure(d.name), slots: 1, params: d.params.map(p => { let type = resolve(p.ty, p.line); if (type.k === 'arr') type = ptrTo(type.of); return { name: p.name, type, ref: !!p.ty.ref, isConst: p.ty.isConst, def: p.def, line: p.line }; }) };
    const enter = args => { if (++depth > MAX_CALLS) crash(`${r.name}() keeps calling itself until the memory is full`); const f = new Array(r.slots); f[0] = zero(r.type); args.forEach((a, i) => f[i + 1] = a); return f; };
    r.quick = args => { const f = enter(args); r.body.ex(f); depth--; return f[0]; };
    r.run = function* (args) { const f = enter(args); if ((rt.t += stmtCost) >= rt.stop) yield; if (r.body.gen) yield* r.body.ex(f); else r.body.ex(f); depth--; return f[0]; };
    const same = funcs.get(d.name) || []; if (same.some(x => x.params.length === r.params.length)) fail(`The function ${d.name} is there twice`, d.line);
    funcs.set(d.name, [...same, r]);
  }
  for (const v of ast.vars) if (!early.has(v)) setup.push(declare(v, true));
  for (const list of funcs.values()) for (const r of list) {
    fn = r;
    r.body = inScope(() => { r.params.forEach(p => { if (scope.has(p.name)) fail(`"${p.name}" is there twice`, p.line); scope.set(p.name, { ty: p.type, slot: r.slots++, ref: p.ref }); }); return inScope(() => sequence([{ gen: false, ex: () => 0 }, ...r.d.body.list.map(stmt)])); });
    fn = null;
  }
  for (const n of ['setup', 'loop']) if (!funcs.has(n)) fail(`The sketch needs a function: void ${n}() { }`, 1);
  const [start] = funcs.get('setup'), [again] = funcs.get('loop');
  return {
    includes: includes.map(i => i.name),
    *main() {
      for (const s of setup) yield* step(s, []);
      yield* start.run([]);
      for (;;) { yield* again.run([]); if ((rt.t += board.loopCost) >= rt.stop) yield; }
    },
    /** Runs an interrupt function; it must not wait. */
    interrupt(r) { const g = r.run([]); for (let i = 0; i < 10000; i++) if (g.next().done) return; crash(`The interrupt function ${r.name}() takes too long`); },
  };
}
