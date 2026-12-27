// Tokens to a syntax tree. Types stay as {base, ptr, ref, dims} here; compile.js gives them meaning.
import { SketchError } from './lexer.js';

const NUMERIC = new Set(['bool', 'boolean', 'char', 'byte', 'word', 'short', 'int', 'long', 'unsigned', 'signed', 'float', 'double', 'size_t', 'uint',
  'uint8_t', 'int8_t', 'uint16_t', 'int16_t', 'uint32_t', 'int32_t', 'uint64_t', 'int64_t']);
const QUALS = new Set(['const', 'static', 'volatile', 'constexpr', 'inline', 'extern', 'register', 'PROGMEM', 'IRAM_ATTR', 'ICACHE_RAM_ATTR', 'mutable']);
const COMBINE = new Set(['unsigned', 'signed', 'long', 'short', 'int', 'char', 'double']);
const UNSUPPORTED = { __proto__: null, class: 'Your own classes', template: 'Templates', new: '"new"', delete: '"delete"', goto: '"goto"', try: '"try"', throw: '"throw"', union: 'Unions', operator: 'Operators for your own types' };
const BINARY = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=']);
const MAX_NEST = 200;

export function parse(tokens, classNames) {
  let i = 0, nest = 0;
  const types = new Set([...NUMERIC, 'void', 'String', 'auto', ...classNames]);
  const program = { structs: [], enums: [], typedefs: Object.create(null), vars: [], funcs: [] };
  const cur = () => tokens[i], at = n => tokens[Math.min(i + n, tokens.length - 1)];
  const is = (v, n = 0) => { const t = at(n); return t.t === 'p' && t.v === v; };
  const word = (v, n = 0) => { const t = at(n); return t.t === 'id' && t.v === v; };
  const fail = (msg, line = cur().line) => { throw new SketchError(msg, line); };
  const what = t => (t.t === 'eof' ? 'the end of the sketch' : `"${t.t === 'chr' ? String.fromCharCode(t.v) : t.v}"`);
  const eat = v => { if (is(v)) { i++; return true; } return false; };
  const need = v => {
    if (eat(v)) return;
    // A missing semicolon belongs to the line before, where the statement ended.
    if (v === ';') fail(`Missing ; before ${what(cur())}`, tokens[Math.max(0, i - 1)].line);
    fail(`Expected ${v} but found ${what(cur())}`);
  };
  const name = () => { const t = cur(); if (t.t !== 'id') fail(`Expected a name but found ${what(t)}`); i++; return t.v; };
  const deeper = f => { if (++nest > MAX_NEST) fail('This is nested too deeply'); const r = f(); nest--; return r; };

  /* ---- types ---- */
  const typeAhead = () => {
    let n = 0;
    while (at(n).t === 'id' && (QUALS.has(at(n).v) || at(n).v === 'struct' || at(n).v === 'enum')) n++;
    const t = at(n);
    if (t.t !== 'id' || !types.has(t.v)) return false;
    if (n) return true;
    const nx = at(1);
    return nx.t === 'id' || (nx.t === 'p' && (nx.v === '*' || nx.v === '&' || (nx.v === '<' && t.v === 'std')));
  };
  function typeSpec() {
    const q = new Set(), line = cur().line; const words = []; let base = null;
    for (;;) {
      const t = cur();
      if (t.t !== 'id') break;
      if (QUALS.has(t.v)) { q.add(t.v); i++; continue; }
      if (t.v === 'struct' || t.v === 'enum') { i++; continue; }
      if (COMBINE.has(t.v)) { if (base) break; words.push(t.v); i++; continue; }
      if (!base && !words.length && types.has(t.v)) { base = t.v; i++; continue; }
      break;
    }
    if (words.length) {
      const c = w => words.filter(x => x === w).length;
      const u = c('unsigned') ? 'unsigned ' : '';
      base = c('char') ? (u ? 'unsigned char' : c('signed') ? 'signed char' : 'char') : c('double') ? 'double' : c('short') ? u + 'short' : c('long') > 1 ? u + 'long long' : c('long') ? u + 'long' : u + 'int';
    }
    if (!base) fail(`Expected a type but found ${what(cur())}`);
    return { base, ptr: 0, line, isConst: q.has('const') || q.has('constexpr'), isStatic: q.has('static'), isFlash: q.has('PROGMEM') };
  }
  function stars(ty) { const t = { ...ty }; for (;;) { if (eat('*')) t.ptr++; else if (eat('&')) t.ref = true; else if (word('const')) i++; else return t; } }
  function dims(ty) { if (!is('[')) return ty; const d = []; while (eat('[')) { d.push(is(']') ? null : expr()); need(']'); } return { ...ty, dims: d }; }

  /* ---- expressions ---- */
  const expr = () => { let e = assign(); while (is(',')) { const line = cur().line; i++; e = { k: 'comma', a: e, b: assign(), line }; } return e; };
  function assign() {
    return deeper(() => {
      if (is('[')) fail('Lambda functions are not supported yet. Write a normal function');
      const l = ternary(), t = cur();
      if (t.t !== 'p' || !ASSIGN.has(t.v)) return l;
      i++;
      return { k: 'asg', op: t.v.slice(0, -1), l, r: is('{') ? initList() : assign(), line: t.line };
    });
  }
  function ternary() {
    const c = binary(0); if (!is('?')) return c;
    const line = cur().line; i++;
    const a = assign(); need(':');
    return { k: 'cond', c, a, b: assign(), line };
  }
  function binary(level) {
    if (level === BINARY.length) return unary();
    let a = binary(level + 1);
    while (cur().t === 'p' && BINARY[level].includes(cur().v)) { const t = cur(); i++; a = { k: 'bin', op: t.v, a, b: binary(level + 1), line: t.line }; }
    return a;
  }
  const castAhead = () => is('(') && at(1).t === 'id' && (types.has(at(1).v) || QUALS.has(at(1).v)) && (() => { let n = 2; while (at(n).t === 'id' && (types.has(at(n).v) || COMBINE.has(at(n).v))) n++; while (is('*', n)) n++; return is(')', n); })();
  function unary() {
    return deeper(() => {
      const t = cur();
      if (t.t === 'p') {
        if (['!', '~', '-', '+', '*', '&'].includes(t.v)) { i++; return { k: 'un', op: t.v, e: unary(), line: t.line }; }
        if (t.v === '++' || t.v === '--') { i++; return { k: 'inc', op: t.v, pre: true, e: unary(), line: t.line }; }
        if (castAhead()) { i++; const ty = stars(typeSpec()); need(')'); return { k: 'cast', ty, e: unary(), line: t.line }; }
      }
      if (word('sizeof')) {
        i++; need('(');
        const first = cur(), isType = first.t === 'id' && (types.has(first.v) || QUALS.has(first.v));
        const n = isType ? { k: 'sizeof', ty: stars(typeSpec()), line: t.line } : { k: 'sizeof', e: expr(), line: t.line };
        need(')'); return n;
      }
      return postfix(primary());
    });
  }
  const args = () => { const a = []; if (!is(')')) do a.push(is('{') ? initList() : assign()); while (eat(',')); need(')'); return a; };
  const initList = () => { const line = cur().line, list = []; need('{'); while (!is('}')) { if (is('.')) fail('Named fields in { } are not supported yet. List the values in order'); list.push(is('{') ? initList() : assign()); if (!eat(',')) break; } need('}'); return { k: 'init', list, line }; };
  function postfix(e) {
    for (;;) {
      const line = cur().line;
      if (eat('(')) e = { k: 'call', f: e, args: args(), line };
      else if (eat('[')) { e = { k: 'idx', e, i: expr(), line }; need(']'); }
      else if (is('.') || is('->')) { const arrow = cur().v === '->'; i++; e = { k: 'mem', e, name: name(), arrow, line }; }
      else if (is('++') || is('--')) { e = { k: 'inc', op: cur().v, pre: false, e, line }; i++; }
      else return e;
    }
  }
  function primary() {
    const t = cur(), line = t.line;
    if (t.t === 'num') { i++; return { k: 'num', v: t.v, float: t.float, suffix: t.suffix, line }; }
    if (t.t === 'chr') { i++; return { k: 'chr', v: t.v, line }; }
    if (t.t === 'str') { let v = ''; while (cur().t === 'str') { v += cur().v; i++; } return { k: 'str', v, line }; }
    if (eat('(')) { const e = expr(); need(')'); return e; }
    if (t.t === 'id') {
      if (t.v in UNSUPPORTED && t.v !== 'delete') fail(`${UNSUPPORTED[t.v]} cannot be used in the simulator yet`);
      if (COMBINE.has(t.v) || (types.has(t.v) && t.v !== 'void')) {
        const ty = typeSpec();
        if (is('{')) return { k: 'make', ty, args: initList().list, line };
        need('('); return { k: 'make', ty, args: args(), line };
      }
      i++;
      if (is('::')) { i++; return { k: 'id', name: `${t.v}::${name()}`, line }; }
      return { k: 'id', name: t.v, line };
    }
    return fail(`Did not expect ${what(t)} here`);
  }

  /* ---- statements ---- */
  function declarators(ty0, first, where) {
    const vars = [];
    for (let one = first; ; one = null) {
      const ty1 = one ? one.ty : stars(ty0), line = cur().line, nm = one ? one.name : name(), ty = dims(ty1);
      if (word('PROGMEM')) { i++; ty.isFlash = true; }
      const v = { name: nm, ty, line: one ? one.line : line, isStatic: ty0.isStatic, isConst: ty0.isConst };
      if (eat('=')) v.init = is('{') ? initList() : assign();
      else if (is('{')) v.init = initList();
      else if (eat('(')) v.ctor = args();
      if (is(':') && where === 'struct') fail('Bit fields are not supported yet');
      vars.push(v);
      if (!eat(',')) return vars;
    }
  }
  const block = () => { const line = cur().line, list = []; need('{'); while (!is('}')) { if (cur().t === 'eof') fail('A { is never closed with }', line); list.push(statement()); } i++; return { k: 'block', list, line }; };
  function statement() {
    return deeper(() => {
      const t = cur(), line = t.line;
      if (is('{')) return block();
      if (eat(';')) return { k: 'block', list: [], line };
      if (t.t === 'id') {
        const kw = STATEMENTS[t.v];
        if (kw) { i++; return kw(line); }
        if (t.v in UNSUPPORTED) fail(`${UNSUPPORTED[t.v]} cannot be used in the simulator yet`);
        if (t.v === 'struct' && (is('{', 2) || is('{', 1))) { structDef(); return { k: 'block', list: [], line }; }
        if (t.v === 'enum' && (is('{', 1) || is('{', 2) || is('{', 3))) { enumDef(); return { k: 'block', list: [], line }; }
        if (typeAhead()) { const ty = typeSpec(), vars = declarators(ty); need(';'); return { k: 'decl', vars, line }; }
      }
      const e = expr(); need(';'); return { k: 'expr', e, line };
    });
  }
  const STATEMENTS = {
    __proto__: null,
    if: line => { need('('); const c = expr(); need(')'); const a = statement(); let b = null; if (word('else')) { i++; b = statement(); } return { k: 'if', c, a, b, line }; },
    while: line => { need('('); const c = expr(); need(')'); return { k: 'while', c, body: statement(), line }; },
    do: line => { const body = statement(); if (!word('while')) fail('Expected while after do { }'); i++; need('('); const c = expr(); need(')'); need(';'); return { k: 'do', c, body, line }; },
    for: line => {
      need('(');
      let init = null;
      if (typeAhead()) {
        const ty = typeSpec(), one = { ty: stars(ty), line: cur().line, name: name() };
        if (eat(':')) { const e = expr(); need(')'); return { k: 'each', v: one, e, body: statement(), line }; }
        init = { k: 'decl', vars: declarators(ty, one), line };
      } else if (!is(';')) init = { k: 'expr', e: expr(), line };
      need(';');
      const c = is(';') ? null : expr(); need(';');
      const step = is(')') ? null : { k: 'expr', e: expr(), line }; need(')');
      return { k: 'for', init, c, step, body: statement(), line };
    },
    switch: line => {
      need('('); const e = expr(); need(')'); need('{');
      const cases = [];
      while (!eat('}')) {
        if (cur().t === 'eof') fail('A { is never closed with }', line);
        if (word('case')) { i++; cases.push({ v: ternary(), list: [], line: cur().line }); need(':'); } else if (word('default')) { i++; need(':'); cases.push({ v: null, list: [] }); } else if (!cases.length) fail('Expected case or default'); else cases.at(-1).list.push(statement());
      }
      return { k: 'switch', e, cases, line };
    },
    return: line => { const e = is(';') ? null : is('{') ? initList() : expr(); need(';'); return { k: 'ret', e, line }; },
    break: line => { need(';'); return { k: 'brk', line }; },
    continue: line => { need(';'); return { k: 'cnt', line }; },
  };

  /* ---- top level ---- */
  function structDef() {
    const line = cur().line; i++;
    const nm = cur().t === 'id' ? name() : `struct at line ${line}`; types.add(nm); need('{');
    const fields = [];
    while (!eat('}')) {
      const ty = typeSpec();
      if (cur().t === 'id' && is('(', 1)) fail('Functions inside a struct are not supported yet. Use a normal function');
      fields.push(...declarators(ty, null, 'struct')); need(';');
    }
    program.structs.push({ name: nm, fields, line });
    if (is(';')) { i++; return null; }
    return nm;
  }
  function enumDef() {
    const line = cur().line; i++;
    const scoped = word('class') || word('struct'); if (scoped) i++;
    const nm = cur().t === 'id' ? name() : null; if (nm) types.add(nm);
    let base = 'int'; if (eat(':')) base = typeSpec().base;
    need('{'); const items = [];
    while (!is('}')) { const it = { name: name(), line: cur().line }; if (eat('=')) it.v = ternary(); items.push(it); if (!eat(',')) break; }
    need('}');
    program.enums.push({ name: nm, items, scoped, base, line });
    if (is(';')) { i++; return null; }
    return nm || 'int';
  }
  function params() {
    const list = []; if (word('void') && is(')', 1)) i++;
    if (!is(')')) do { const ty = stars(typeSpec()), line = cur().line, nm = cur().t === 'id' ? name() : `unnamed ${list.length}`; const p = { ty: dims(ty), name: nm, line }; if (eat('=')) p.def = assign(); list.push(p); } while (eat(','));
    need(')'); return list;
  }
  const paramsAhead = () => is(')', 1) || (at(1).t === 'id' && (types.has(at(1).v) || QUALS.has(at(1).v)) && !is('(', 2));
  function topLevel() {
    const t = cur();
    if (eat(';')) return;
    if (word('using') || word('namespace')) { if (word('namespace', 1) || word('using')) { while (!is(';') && cur().t !== 'eof') i++; need(';'); return; } }
    if (word('typedef')) { i++; const ty = word('struct') && !(at(1).t === 'id' && !is('{', 2)) ? { base: structDef() } : word('enum') ? { base: enumDef() } : typeSpec(); const full = stars({ ptr: 0, ...ty }), nm = name(); types.add(nm); program.typedefs[nm] = dims(full); need(';'); return; }
    let ty = null;
    if (word('struct') && (is('{', 1) || is('{', 2))) { const nm = structDef(); if (!nm) return; ty = { base: nm, ptr: 0 }; }
    else if (word('enum') && (is('{', 1) || is('{', 2) || is('{', 3) || is(':', 2))) { const nm = enumDef(); if (!nm) return; ty = { base: nm, ptr: 0 }; }
    else if (t.t === 'id' && t.v in UNSUPPORTED) fail(`${UNSUPPORTED[t.v]} cannot be used in the simulator yet`);
    else if (t.t === 'id' && !types.has(t.v) && !QUALS.has(t.v)) fail(at(1).t === 'id' ? `"${t.v}" is not a type the simulator knows. Is its #include missing, or is that library not supported yet?` : `Did not expect "${t.v}" here. Code has to be inside a function such as setup() or loop()`);
    else if (t.t !== 'id') fail(is('}') ? 'There is a } too many' : `Did not expect ${what(t)} here`);
    ty ||= typeSpec();
    const full = stars(ty);
    while (cur().t === 'id' && QUALS.has(cur().v)) i++;
    const line = cur().line, nm = name();
    if (is('(') && (!classNames.has(ty.base) || paramsAhead())) {
      i++; const ps = params();
      if (eat(';')) return; // a prototype: every function is known everywhere anyway
      if (!is('{')) fail(`Expected { to start the function ${nm}`);
      program.funcs.push({ name: nm, ret: full, params: ps, body: block(), line });
      return;
    }
    program.vars.push(...declarators(ty, { ty: full, name: nm, line })); need(';');
  }
  while (cur().t !== 'eof') topLevel();
  return program;
}
