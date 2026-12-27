// Turns blocks into an Arduino sketch: for the simulator, and to copy onto a real board.
// Values carry a kind. A variable takes the widest kind that is ever put into it: yes/no, whole, decimal, text.
import { FUNCTIONS, CONSTANTS } from './builtins.js';
import { COLOURS, NOTES } from './blockdefs.js';

const RANK = { bool: 0, int: 1, float: 2, text: 3 }, CTYPE = { bool: 'bool', int: 'long', float: 'float', text: 'String' }, EMPTY = { bool: 'false', int: '0', float: '0', text: '""' };
const MAX_PASSES = 8, LONGEST = 2000000000, MAX_WHOLE = 2147483647, MAX_DECIMAL = 3e38;
const RESERVED = new Set([...Object.keys(FUNCTIONS), ...Object.keys(CONSTANTS), ...('setup loop wait checkEvents show percent distanceCm dim flip Serial Wire String LED_BUILTIN SDA SCL auto bool break byte case char class const continue default delete do double else enum extern false float for goto if inline int long namespace new operator private '
  + 'protected public register return short signed sizeof static struct switch template this throw true try typedef union unsigned using virtual void volatile while word boolean').split(' ')]);
const wider = (a, b) => (a === undefined ? b : b === undefined ? a : RANK[a] >= RANK[b] ? a : b);
const quote = s => `"${String(s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/["\\]/g, '\\$&')}"`;
const remark = s => String(s).replace(/[\u0000-\u001f\\]+/g, ' ').trim();

/* A value: {c: code, t: kind, one: needs no brackets, lit: written-out number or text}. */
const val = (c, t, more) => ({ c, t, ...more }), atom = (c, t, more) => val(c, t, { one: true, ...more });
const wrap = v => (v.one ? v.c : `(${v.c})`);

class Names {
  constructor() { this.taken = new Set(RESERVED); this.given = new Map(); }
  get(key, wish, upper) {
    if (this.given.has(key)) return this.given.get(key);
    let base = wish.normalize('NFKD').replace(/[^\w]+/g, '_').replace(/^_+|_+$/g, '') || 'thing'; if (/^\d/.test(base)) base = `n${base}`; if (upper) base = base.toUpperCase();
    if (/^(A|D|event|last|was|now)\d+$/.test(base)) base += '_'; let name = base; for (let i = 2; this.taken.has(name); i++) name = `${base}${/\d$/.test(base) ? '_' : ''}${i}`;
    this.taken.add(name); this.given.set(key, name); return name;
  }
}

class Pass {
  constructor(ws, dev, names, kinds) {
    Object.assign(this, { ws, dev, names, kinds, next: { vars: new Map(), rets: new Map() }, problems: new Map(), includes: new Set(), tops: new Map(), setups: new Map(), helpers: new Map(), used: new Set(), params: new Set(), slow: ws.getAllBlocks(false).some(b => ['when_is', 'every'].includes(b.type) && b.isEnabled()) });
  }

  /* ---- finding out what goes wrong ---- */
  problem(block, text, part) { this.problems.set(`${block.id}`, { id: `block-${block.id}`, block: block.id, text, part, bad: true }); }
  device(block, kind) {
    const key = block.getFieldValue('PART') || '', d = this.dev.list.find(x => x.key === key && x[kind]);
    if (!d) this.problem(block, key ? 'A block uses a part that is no longer on the board.' : 'A block has no part yet. Add the part to the board, then choose it in the block.');
    return d;
  }
  wired(block, d, ...pins) {
    if (pins.every(p => p !== null && p !== undefined)) return true;
    this.problem(block, `${d.label} is not wired to a pin of ${this.dev.board?.label || 'a board'} yet, so its block does nothing.`, d.id); return false;
  }

  /* ---- what the sketch needs at the top and in setup() ---- */
  constant(d, pin, what = '') { const n = this.names.get(`pin ${d.key}${what}`, `${d.label}${what}`, true); this.tops.set(n, `const int ${n} = ${this.pinText(pin)};${what ? '' : `  // ${remark(d.label)}`}`); return n; }
  pinText(n) { const p = this.dev.profile, a = p.small && Object.entries(p.A).find(([, v]) => v === n); return a ? a[0] : String(n); }
  output(d, pin, what) { const c = this.constant(d, pin, what); this.setups.set(`mode ${c}`, `pinMode(${c}, OUTPUT);`); return c; }
  input(d, pin, mode, what) { const c = this.constant(d, pin, what), can = mode !== 'INPUT_PULLDOWN' || (!this.dev.profile.small && !this.dev.profile.D); this.setups.set(`mode ${c}`, `pinMode(${c}, ${can ? mode : 'INPUT'});`); return c; }
  barePin(block, mode) { const n = Number(block.getFieldValue('PIN')); if (!block.getFieldValue('PIN') || !Number.isInteger(n)) { this.problem(block, 'A pin block needs a board with pins.'); return null; } if (mode) this.setups.set(`mode ${n}`, `pinMode(${this.pinText(n)}, ${mode});`); return this.pinText(n); }
  bus(d, block) {
    this.includes.add('Wire.h'); const [sda, scl] = this.dev.bus(d.id), p = this.dev.profile, fixed = p.small || (sda === p.i2c[0] && scl === p.i2c[1]);
    if (sda === null || scl === null) { this.problem(block, `${d.label} needs its SDA and SCL wired to the board.`, d.id); return; }
    if (fixed) return;
    if (p.type.startsWith('pico')) { this.setups.set('bus', `Wire.setSDA(${sda});`); this.setups.set('bus2', `Wire.setSCL(${scl});`); } else this.setups.set('bus', `Wire.begin(${sda}, ${scl});`);
  }
  object(d, make, start) { const n = this.names.get(`object ${d.key}`, d.label.toLowerCase()); this.tops.set(n, make(n)); [start(n)].flat().forEach((l, i) => this.setups.set(`start ${n} ${i}`, l)); return n; }
  screen(d, block) {
    this.bus(d, block); const { lcd, rows, cols, sh1106 } = d.display;
    if (lcd) { this.includes.add('LiquidCrystal_I2C.h'); return this.object(d, n => `LiquidCrystal_I2C ${n}(0x27, ${cols}, ${rows});`, n => [`${n}.init();`, `${n}.backlight();`]); }
    this.includes.add('Adafruit_GFX.h').add(sh1106 ? 'Adafruit_SH110X.h' : 'Adafruit_SSD1306.h');
    return this.object(d, n => `${sh1106 ? 'Adafruit_SH1106G' : 'Adafruit_SSD1306'} ${n}(128, 64, &Wire, -1);`, n => [sh1106 ? `${n}.begin(0x3C, true);` : `${n}.begin(SSD1306_SWITCHCAPVCC, 0x3C);`, `${n}.clearDisplay();`, `${n}.setTextColor(${sh1106 ? 'SH110X' : 'SSD1306'}_WHITE);`]);
  }
  strip(d) { this.includes.add('Adafruit_NeoPixel.h'); return this.object(d, n => `Adafruit_NeoPixel ${n}(${(d.strip).count}, ${this.pinText(d.strip.pin)}, NEO_GRB + NEO_KHZ800);`, n => `${n}.begin();`); }
  help(name, lines) { this.helpers.set(name, lines); return name; }

  /* ---- from one kind to another ---- */
  as(v, t) {
    if (v.t === t || (t === 'float' && v.t === 'int')) return v;
    if (t === 'text') { if (v.t === 'float') return atom(`${this.showHelper()}(${v.c})`, t); return v.t === 'bool' ? atom(`String(${wrap(v)} ? "yes" : "no")`, t) : atom(`String(${v.c})`, t); }
    if (v.t === 'text') { const s = v.lit ? `String(${v.c})` : wrap(v); return t === 'bool' ? val(`${s}.length() > 0`, t) : atom(`${s}.${t === 'int' ? 'toInt' : 'toFloat'}()`, t); }
    if (t === 'bool') return val(`${wrap(v)} != 0`, t);
    return v.t === 'float' ? atom(`(long)${wrap(v)}`, 'int') : val(v.c, t, v);
  }
  showHelper() { return this.help('show', ['// A number as text without needless zeros: 23.40 becomes 23.4', 'String show(float number) {', '  String text = String(number, 2);', '  while (text.endsWith("0")) text.remove(text.length() - 1);', '  if (text.endsWith(".")) text.remove(text.length() - 1);', '  return text;', '}']); }

  /* ---- values ---- */
  value(block, input, t, empty = t && t !== 'text' ? EMPTY[t] : undefined) {
    const b = block.getInputTargetBlock(input);
    if (!b || !b.isEnabled()) return atom(empty ?? (t === 'text' ? '""' : '0'), t || 'int', { lit: true, none: true });
    const make = VALUES[b.type], v = make ? make(this, b) : atom('0', 'int', { lit: true });
    return t ? this.as(v, t) : v;
  }
  number(block, input) { const v = this.value(block, input); return RANK[v.t] > 2 ? this.as(v, 'float') : v.t === 'bool' ? this.as(v, 'int') : v; }
  /** Written-out whole numbers get an L in sums: on an Uno 200 * 200 would not fit otherwise. */
  term(v) { return v.lit && v.t === 'int' ? `${v.c.startsWith('-') ? `(${v.c}L)` : `${v.c}L`}` : wrap(v); }
  text(block, input) { const v = this.value(block, input, 'text', '""'); return v.lit ? atom(`String(${v.c})`, 'text') : v; }
  variable(block) {
    const id = block.getFieldValue('VAR'), m = this.ws.getVariableMap().getVariableById(id); if (!this.params.has(id)) this.used.add(id);
    return { id, name: this.names.get(`var ${id}`, m?.getName() || 'value'), t: this.kinds.vars.get(id) || 'int' };
  }
  widen(id, t) { this.next.vars.set(id, wider(this.next.vars.get(id), t)); }

  /* ---- statements: [line, id of its block] ---- */
  body(block, input, pad) {
    const out = [];
    for (let b = block.getInputTargetBlock(input); b; b = b.getNextBlock()) {
      if (!b.isEnabled()) continue;
      const make = STATEMENTS[b.type]; if (!make) continue;
      for (const l of [make(this, b, pad + 1)].flat(2)) out.push(typeof l === 'string' ? ['  '.repeat(pad) + l, b.id] : l);
    }
    return pair(out);
  }
  wait(ms) {
    if (!this.slow) return `delay(${ms});`;
    this.help('wait', ['// Waits, but still notices buttons and timers.', 'void wait(unsigned long ms) {', '  unsigned long start = millis();', '  while (millis() - start < ms) {', '    checkEvents();', '    delay(1);', '  }', '}']);
    return `wait(${ms});`;
  }
  millis(block, input) { const v = this.number(block, input); if (v.lit) return String(Math.max(0, Math.round(Number(v.c) * 1000))); return v.t === 'float' ? `constrain(${wrap(v)} * 1000, 0, ${LONGEST})` : `1000L * constrain(${v.c}, 0, ${LONGEST / 1000})`; }
  switched(c, low, to) { return to === 'FLIP' ? `digitalWrite(${c}, !digitalRead(${c}));` : `digitalWrite(${c}, ${(to === 'ON') !== !!low ? 'HIGH' : 'LOW'});`; }
  level(block, pin, c, low) {
    const p = this.dev.profile, v = this.number(block, 'LEVEL');
    if (p.pwm && !p.pwm.has(pin)) this.problem(block, `Pin ${this.dev.pins.find(x => x.num === pin)?.name ?? pin} can only be on or off. For brightness use ${[...p.pwm].slice(0, 6).map(n => `D${n}`).join(', ')}.`);
    this.help('dim', ['void dim(int pin, long level, bool turned) {', '  long duty = constrain(level, 0, 100) * 255 / 100;', '  analogWrite(pin, turned ? 255 - duty : duty);', '}']);
    return `dim(${c}, ${this.as(v, 'int').c}, ${!!low});`;
  }
  isOn(block) {
    const d = this.device(block, 'is'); if (!d || !this.wired(block, d, d.is.pin)) return atom('false', 'bool', { lit: true });
    return val(`digitalRead(${this.input(d, d.is.pin, d.is.mode)}) == ${d.is.low ? 'LOW' : 'HIGH'}`, 'bool');
  }
  analog(block, pin, c) { const p = this.dev.profile; if (!p.adc.has(pin)) this.problem(block, `Pin ${this.dev.pins.find(x => x.num === pin)?.name ?? pin} cannot measure. Use ${this.dev.pins.filter(x => p.adc.has(x.num)).slice(0, 6).map(x => x.name).join(', ') || 'another board'}.`); return `analogRead(${c})`; }
  reading(block) {
    const [part, key] = split(block.getFieldValue('PART') || ''), d = this.dev.list.find(x => x.key === part && x.read), r = d?.read.find(x => x.key === key), none = atom('0', 'int', { lit: true });
    if (!r) { this.problem(block, part ? 'A block uses a part that is no longer on the board.' : 'A block has no sensor yet. Add one to the board, then choose it in the block.'); return none; }
    if (r.climate) {
      if (!r.i2c && !this.wired(block, d, r.pin)) return none;
      const kind = d.type.startsWith('dht') ? 'DHT' : `Adafruit_${d.type.toUpperCase()}`; this.includes.add(r.i2c ? `${kind}.h` : 'DHT.h'); if (r.i2c) this.bus(d, block);
      const n = this.object(d, x => (r.i2c ? `${kind} ${x};` : `DHT ${x}(${this.pinText(r.pin)}, ${d.type.toUpperCase()});`), x => (r.i2c ? `${x}.begin(0x76);` : `${x}.begin();`));
      return r.key === 'press' ? val(`${n}.readPressure() / 100`, 'float') : atom(`${n}.${r.key === 'temp' ? 'readTemperature' : 'readHumidity'}()`, 'float');
    }
    if (r.sonar) {
      if (!this.wired(block, d, r.pin, r.echo)) return none;
      const t = this.output(d, r.pin, ' trig'), e = this.input(d, r.echo, 'INPUT', ' echo');
      return atom(`${this.help('distanceCm', ['// Sends a click and times its echo. 400 means nothing is near.', 'long distanceCm(int trig, int echo) {', '  digitalWrite(trig, LOW);', '  delayMicroseconds(2);', '  digitalWrite(trig, HIGH);', '  delayMicroseconds(10);', '  digitalWrite(trig, LOW);', '  long time = pulseIn(echo, HIGH, 30000);', '  return time == 0 ? 400 : time / 58;', '}'])}(${t}, ${e})`, 'int');
    }
    if (!this.wired(block, d, r.pin)) return none;
    const read = this.analog(block, r.pin, this.constant(d, r.pin, d.type === 'joystick' ? ` ${r.key}` : ''));
    if (r.raw) return atom(`(long)${read}`, 'int');
    const p = this.dev.profile; if (r.lm35) return val(`${read} * ${(p.v * 100).toFixed(1)} / ${2 ** p.adcBits - 1}`, 'float');
    return atom(`${this.help('percent', ['// What the sensor reads at 0 % and at 100 % becomes 0 to 100.', 'long percent(long reading, long at0, long at100) {', '  return constrain(map(reading, at0, at100, 0, 100), 0, 100);', '}'])}(${read}, ${r.lo}, ${r.hi})`, 'int');
  }
  call(block) {
    const [name, args] = block.getProcedureCall() ? [block.getProcedureCall(), block.arguments_ || []] : ['', []], def = this.ws.getAllBlocks(false).find(b => b.getProcedureDef?.()[0] === name);
    if (!def) { this.problem(block, `There is no function called "${name}".`); return atom('0', 'int'); }
    const ids = paramIds(def), list = args.map((_, i) => { const v = this.value(block, `ARG${i}`), id = ids[i]; if (!v.none) this.widen(id, v.t); return this.as(v, this.kinds.vars.get(id) || 'int').c; });
    return atom(`${this.names.get(`fn ${def.id}`, name)}(${list.join(', ')})`, this.kinds.rets.get(def.id) || 'int');
  }
}
const split = s => { const i = s.lastIndexOf('|'); return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]; };
const paramIds = def => (def.getVarModels?.() || []).map(v => v.getId());
const pair = lines => lines.map(l => (typeof l === 'string' ? [l, null] : l));

/* ---- blocks that give a value ---- */
const COMPARE = { EQ: '==', NEQ: '!=', LT: '<', LTE: '<=', GT: '>', GTE: '>=' }, SUM = { ADD: '+', MINUS: '-', MULTIPLY: '*' };
const SINGLE = { ROOT: 'sqrt', ABS: 'abs', LN: 'log', LOG10: 'log10', EXP: 'exp' };
const VALUES = {
  math_number: (g, b) => { const n = Math.max(-MAX_DECIMAL, Math.min(MAX_DECIMAL, Number(b.getFieldValue('NUM')) || 0)), whole = Number.isInteger(n) && Math.abs(n) <= MAX_WHOLE; return atom(whole ? String(n) : /[.e]/.test(String(n)) ? String(n) : `${n}.0`, whole ? 'int' : 'float', { lit: true, one: n >= 0 }); },
  text: (g, b) => atom(quote(b.getFieldValue('TEXT')), 'text', { lit: true }),
  logic_boolean: (g, b) => atom(b.getFieldValue('BOOL') === 'TRUE' ? 'true' : 'false', 'bool', { lit: true }),
  logic_compare: (g, b) => { const x = g.value(b, 'A'), y = g.value(b, 'B'), op = COMPARE[b.getFieldValue('OP')]; return x.t === 'text' || y.t === 'text' ? val(`${g.text(b, 'A').c} ${op} ${g.text(b, 'B').c}`, 'bool') : val(`${wrap(x)} ${op} ${wrap(y)}`, 'bool'); },
  logic_operation: (g, b) => { const and = b.getFieldValue('OP') === 'AND', e = and ? 'true' : 'false'; return val(`${wrap(g.value(b, 'A', 'bool', e))} ${and ? '&&' : '||'} ${wrap(g.value(b, 'B', 'bool', e))}`, 'bool'); },
  logic_negate: (g, b) => atom(`!${wrap(g.value(b, 'BOOL', 'bool', 'true'))}`, 'bool'),
  logic_ternary: (g, b) => { const x = g.value(b, 'THEN'), y = g.value(b, 'ELSE'), t = wider(x.t, y.t), side = v => (t === 'text' && v.lit && v.t === 'text' ? `String(${v.c})` : wrap(g.as(v, t))); return val(`${wrap(g.value(b, 'IF', 'bool'))} ? ${side(x)} : ${side(y)}`, t); },
  math_arithmetic: (g, b) => {
    const x = g.number(b, 'A'), y = g.number(b, 'B'), op = b.getFieldValue('OP');
    if (op === 'DIVIDE') return val(`(float)${wrap(x)} / ${wrap(y)}`, 'float'); if (op === 'POWER') return atom(`pow(${x.c}, ${y.c})`, 'float');
    return val(`${g.term(x)} ${SUM[op]} ${g.term(y)}`, wider(x.t, y.t));
  },
  math_single: (g, b) => { const x = g.number(b, 'NUM'), op = b.getFieldValue('OP'); if (op === 'NEG') return val(`-${wrap(x)}`, x.t); if (op === 'POW10') return atom(`pow(10, ${x.c})`, 'float'); return atom(`${SINGLE[op] || ''}(${x.c})`, op === 'ABS' ? x.t : 'float'); },
  math_round: (g, b) => { const x = g.number(b, 'NUM'), f = { ROUND: 'round', ROUNDUP: 'ceil', ROUNDDOWN: 'floor' }[b.getFieldValue('OP')]; return x.t === 'int' ? x : atom(`(long)${f}(${x.c})`, 'int'); },
  math_modulo: (g, b) => { const x = g.number(b, 'DIVIDEND'), y = g.number(b, 'DIVISOR'); return wider(x.t, y.t) === 'float' ? atom(`fmod(${x.c}, ${y.c})`, 'float') : val(`${wrap(x)} % ${wrap(y)}`, 'int'); },
  math_constrain: (g, b) => { const v = ['VALUE', 'LOW', 'HIGH'].map(n => g.number(b, n)); return atom(`constrain(${v.map(x => x.c).join(', ')})`, v.reduce((t, x) => wider(t, x.t), 'int')); },
  math_random_int: (g, b) => atom(`random(${g.as(g.number(b, 'FROM'), 'int').c}, ${wrap(g.as(g.number(b, 'TO'), 'int'))} + 1)`, 'int'),
  math_rescale: (g, b) => { const v = ['VALUE', 'A', 'B', 'C', 'D'].map(n => g.as(g.number(b, n), 'float').c); g.help('rescale', ['float rescale(float value, float from1, float from2, float to1, float to2) {', '  if (from1 == from2) return to1;', '  return to1 + (value - from1) * (to2 - to1) / (from2 - from1);', '}']); return atom(`rescale(${v.join(', ')})`, 'float'); },
  seconds: () => val('millis() / 1000.0', 'float'),
  text_join: (g, b) => { const n = b.inputList.filter(i => i.name.startsWith('ADD')).length; return n ? val(Array.from({ length: n }, (_, i) => wrap(g.text(b, `ADD${i}`))).join(' + '), 'text') : atom('String("")', 'text'); },
  text_length: (g, b) => atom(`(long)${wrap(g.text(b, 'VALUE'))}.length()`, 'int'),
  text_decimals: (g, b) => atom(`String((float)${wrap(g.number(b, 'VALUE'))}, (int)constrain(${g.as(g.number(b, 'DECIMALS'), 'int').c}, 0, 6))`, 'text'),
  variables_get: (g, b) => { const v = g.variable(b); return atom(v.name, v.t); },
  procedures_callreturn: (g, b) => g.call(b),
  note: (g, b) => atom(String(NOTES[b.getFieldValue('NOTE')] ?? 440), 'int', { lit: true }),
  part_is: (g, b) => g.isOn(b), part_read: (g, b) => g.reading(b),
  pin_read: (g, b) => { const p = g.barePin(b, 'INPUT'); return p === null ? atom('false', 'bool') : val(`digitalRead(${p}) == HIGH`, 'bool'); },
  pin_analog: (g, b) => { const p = g.barePin(b); return p === null ? atom('0', 'int') : atom(`(long)${g.analog(b, Number(b.getFieldValue('PIN')), p)}`, 'int'); },
};

/* ---- blocks that do something ---- */
const loop = (g, b, head, pad) => [`${head} {`, g.body(b, 'DO', pad), '}'];
const colour = b => COLOURS[b.getFieldValue('COLOUR')] || COLOURS.off;
const tone = (g, b, more) => { const d = g.device(b, 'tone'); if (!d || !g.wired(b, d, d.tone.pin)) return []; return more(g.output(d, d.tone.pin)); };
const hz = (g, b) => `constrain(${g.as(g.number(b, 'HZ'), 'int').c}, 31, 20000)`;
const STATEMENTS = {
  wait: (g, b) => g.wait(g.millis(b, 'SECONDS')),
  controls_if: (g, b, pad) => {
    const out = []; let i = 0;
    for (; b.getInput(`IF${i}`); i++) out.push(`${i ? '} else ' : ''}if (${g.value(b, `IF${i}`, 'bool').c}) {`, g.body(b, `DO${i}`, pad));
    if (b.getInput('ELSE')) out.push('} else {', g.body(b, 'ELSE', pad)); return [...out, '}'];
  },
  controls_repeat_ext: (g, b, pad) => { const n = g.names.get(`count ${b.id}`, 'i'); return loop(g, b, `for (long ${n} = 0; ${n} < ${wrap(g.as(g.number(b, 'TIMES'), 'int'))}; ${n}++)`, pad); },
  controls_whileUntil: (g, b, pad) => { const v = g.value(b, 'BOOL', 'bool'); return loop(g, b, `while (${b.getFieldValue('MODE') === 'UNTIL' ? `!${wrap(v)}` : v.c})`, pad); },
  controls_for: (g, b, pad) => {
    const v = g.variable(b), [from, to, by] = ['FROM', 'TO', 'BY'].map(n => g.number(b, n)); g.widen(v.id, wider(from.t, by.t));
    const step = by.lit ? String(Math.abs(Number(by.c)) || 1) : `constrain(abs(${by.c}), ${by.t === 'float' ? '0.001' : '1'}, ${MAX_WHOLE})`;
    if (from.lit && to.lit) { const up = Number(from.c) <= Number(to.c); return loop(g, b, `for (${v.name} = ${from.c}; ${v.name} ${up ? '<=' : '>='} ${to.c}; ${v.name} ${up ? '+=' : '-='} ${step})`, pad); }
    const end = g.names.get(`end ${b.id}`, `${v.name}_end`), up = g.names.get(`up ${b.id}`, `${v.name}_up`);
    return [`{`, `  ${v.name} = ${g.as(from, v.t).c};`, `  ${CTYPE[wider(to.t, 'int')]} ${end} = ${to.c};`, `  bool ${up} = ${v.name} <= ${end};`, `  for (; ${up} ? ${v.name} <= ${end} : ${v.name} >= ${end}; ${v.name} += ${up} ? ${step} : -${step}) {`, g.body(b, 'DO', pad + 1), '  }', '}'];
  },
  controls_flow_statements: (g, b) => {
    for (let p = b.getSurroundParent(); p; p = p.getSurroundParent()) if (/^controls_(repeat_ext|whileUntil|for)$/.test(p.type)) return b.getFieldValue('FLOW') === 'BREAK' ? 'break;' : 'continue;';
    g.problem(b, '"Break out" works only inside a repeat, while or count block.'); return [];
  },
  variables_set: (g, b) => { const v = g.variable(b), x = g.value(b, 'VALUE'); if (!x.none) g.widen(v.id, x.t); return `${v.name} = ${x.none ? EMPTY[v.t] : g.as(x, v.t).c};`; },
  math_change: (g, b) => { const v = g.variable(b), x = g.number(b, 'DELTA'); g.widen(v.id, wider('int', x.t)); return v.t === 'text' ? `${v.name} = ${g.as(val(`${v.name}.toFloat() + ${wrap(x)}`, 'float'), 'text').c};` : `${v.name} += ${x.c};`; },
  procedures_callnoreturn: (g, b) => `${g.call(b).c};`,
  serial_print: (g, b) => `Serial.println(${g.value(b, 'TEXT', 'text', '""').c});`,
  part_switch: (g, b) => { const d = g.device(b, 'switch'); return !d || !g.wired(b, d, d.switch.pin) ? [] : g.switched(g.output(d, d.switch.pin), d.switch.low, b.getFieldValue('TO')); },
  part_dim: (g, b) => { const d = g.device(b, 'dim'); return !d || !g.wired(b, d, d.dim.pin) ? [] : g.level(b, d.dim.pin, g.output(d, d.dim.pin), d.dim.low); },
  part_tone: (g, b) => tone(g, b, c => [`tone(${c}, ${hz(g, b)});`, g.wait(g.millis(b, 'SECONDS')), `noTone(${c});`]),
  part_sound: (g, b) => tone(g, b, c => `tone(${c}, ${hz(g, b)});`), part_quiet: (g, b) => tone(g, b, c => `noTone(${c});`),
  part_servo: (g, b) => {
    const d = g.device(b, 'servo'); if (!d || !g.wired(b, d, d.servo.pin)) return [];
    g.includes.add(g.dev.profile.type.startsWith('esp32') ? 'ESP32Servo.h' : 'Servo.h'); const n = g.object(d, x => `Servo ${x};`, x => `${x}.attach(${g.pinText(d.servo.pin)});`);
    return `${n}.write(constrain(${g.as(g.number(b, 'ANGLE'), 'int').c}, 0, 180));`;
  },
  part_colour: (g, b) => {
    const d = g.device(b, 'colour'), rgb = colour(b); if (!d) return [];
    if (d.strip) { if (!g.wired(b, d, d.strip.pin)) return []; const n = g.strip(d); return [`${n}.fill(${n}.Color(${rgb.join(', ')}));`, `${n}.show();`]; }
    if (!g.wired(b, d, ...d.colour.pins)) return [];
    const pwm = g.dev.profile.pwm, smooth = !pwm || d.colour.pins.every(p => pwm.has(p));
    return d.colour.pins.map((p, i) => { const c = g.output(d, p, ` ${['red', 'green', 'blue'][i]}`); return smooth ? `analogWrite(${c}, ${rgb[i]});` : `digitalWrite(${c}, ${rgb[i] > 80 ? 'HIGH' : 'LOW'});`; });
  },
  part_pixel: (g, b) => { const d = g.device(b, 'strip'); if (!d || !g.wired(b, d, d.strip.pin)) return []; const n = g.strip(d); return [`${n}.setPixelColor(${wrap(g.as(g.number(b, 'N'), 'int'))} - 1, ${n}.Color(${colour(b).join(', ')}));`, `${n}.show();`]; },
  part_motor: (g, b) => motor(g, b, b.getFieldValue('WAY') === 'BACKWARD' ? ['LOW', 'HIGH'] : ['HIGH', 'LOW']), part_motor_stop: (g, b) => motor(g, b, ['LOW', 'LOW']),
  part_show: (g, b) => { const d = g.device(b, 'display'); if (!d) return []; const n = g.screen(d, b); return `${showOn(g, d, n)}(${g.as(g.number(b, 'LINE'), 'int').c}, ${g.value(b, 'TEXT', 'text', '""').c});`; },
  part_clear: (g, b) => { const d = g.device(b, 'display'); if (!d) return []; const n = g.screen(d, b); return d.display.lcd ? `${n}.clear();` : [`${n}.clearDisplay();`, `${n}.display();`]; },
  board_led: (g, b) => {
    const p = g.dev.profile; if (!p || p.led === null) { g.problem(b, p ? `${g.dev.board.label} has no simple light of its own.` : 'There is no board yet.'); return []; }
    g.setups.set('mode LED_BUILTIN', 'pinMode(LED_BUILTIN, OUTPUT);'); return g.switched('LED_BUILTIN', p.ledLow, b.getFieldValue('TO'));
  },
  pin_write: (g, b) => { const p = g.barePin(b, 'OUTPUT'); return p === null ? [] : g.switched(p, false, b.getFieldValue('TO')); },
  pin_pwm: (g, b) => { const p = g.barePin(b, 'OUTPUT'); return p === null ? [] : g.level(b, Number(b.getFieldValue('PIN')), p, false); },
};
function motor(g, b, [a, c]) {
  const d = g.device(b, 'motor'); if (!d || !g.wired(b, d, d.motor.a, d.motor.b)) return [];
  const m = d.motor, out = []; if (m.stby !== null) out.push(`digitalWrite(${g.output(d, m.stby, ' standby')}, HIGH);`);
  out.push(`digitalWrite(${g.output(d, m.a, ' 1')}, ${a});`, `digitalWrite(${g.output(d, m.b, ' 2')}, ${c});`);
  if (m.en !== null) { const e = g.output(d, m.en, ' speed'); out.push(b.getInput('SPEED') ? `analogWrite(${e}, constrain(${g.as(g.number(b, 'SPEED'), 'int').c}, 0, 100) * 255L / 100);` : `analogWrite(${e}, 0);`); }
  return out;
}
function showOn(g, d, n) {
  const { lcd, rows, cols, sh1106 } = d.display, name = g.names.get(`show ${d.key}`, `show_on_${n}`), black = `${sh1106 ? 'SH110X' : 'SSD1306'}_BLACK`;
  g.help(name, lcd ? [`void ${name}(int line, String text) {`, `  ${n}.setCursor(0, constrain(line, 1, ${rows}) - 1);`, `  while (text.length() < ${cols}) text += " ";`, `  ${n}.print(text.substring(0, ${cols}));`, '}']
    : ['// Four lines. Texts of more than 10 letters are written small.', `void ${name}(int line, String text) {`, `  int y = (constrain(line, 1, ${rows}) - 1) * 16;`, `  ${n}.fillRect(0, y, 128, 16, ${black});`, `  ${n}.setTextSize(text.length() > 10 ? 1 : 2);`, `  ${n}.setCursor(0, y);`, `  ${n}.print(text.substring(0, 21));`, `  ${n}.display();`, '}']);
  return name;
}

/* ---- the whole sketch ---- */
function events(g, hats) {
  const lines = ['// Looks for button presses and timers, and runs their blocks.', 'void checkEvents() {', '  static bool busy = false;', '  if (busy) return;', '  busy = true;'], bodies = [];
  hats.forEach((h, i) => {
    const run = `event${i + 1}`; bodies.push([`void ${run}() {`, h.id], ...g.body(h, 'DO', 1), '}', '');
    if (h.type === 'every') { lines.push([`  static unsigned long last${i} = 0;`, h.id], [`  if (millis() - last${i} >= (unsigned long)(${g.millis(h, 'SECONDS')})) {`, h.id], `    last${i} = millis();`, `    ${run}();`, '  }'); return; }
    const on = g.isOn(h); lines.push([`  static bool was${i} = false;`, h.id], [`  bool now${i} = ${on.c};`, h.id], `  if (now${i} != was${i}) {`, `    was${i} = now${i};`, '    delay(20);  // a real button chatters for a moment', `    if (now${i}) ${run}();`, '  }');
  });
  return [...bodies, ...lines, '  busy = false;', '}', ''];
}
function sketch(g) {
  const top = g.ws.getTopBlocks(true).filter(b => b.isEnabled()), of = t => top.filter(b => b.type === t), defs = top.filter(b => b.getProcedureDef);
  const functions = [], heads = [];
  for (const d of defs) {
    const ids = paramIds(d); g.params = new Set(ids);
    const args = ids.map(id => `${CTYPE[g.kinds.vars.get(id) || 'int']} ${g.names.get(`var ${id}`, g.ws.getVariableMap().getVariableById(id)?.getName() || 'value')}`).join(', ');
    const body = g.body(d, 'STACK', 1); let type = 'void', end = [];
    if (d.getInput('RETURN')) { const v = g.value(d, 'RETURN'); g.next.rets.set(d.id, v.t); const t = g.kinds.rets.get(d.id) || 'int'; type = CTYPE[t]; end = [[`  return ${v.none ? EMPTY[t] : g.as(v, t).c};`, d.id]]; }
    const head = `${type} ${g.names.get(`fn ${d.id}`, d.getProcedureDef()[0])}(${args})`; heads.push(`${head};`); functions.push([`${head} {`, d.id], ...body, ...end, '}', '');
  }
  g.params = new Set();
  const start = of('when_start').flatMap(b => g.body(b, 'DO', 1)), forever = of('forever').flatMap(b => g.body(b, 'DO', 1)), hats = top.filter(b => b.type === 'when_is' || b.type === 'every'), ev = hats.length ? events(g, hats) : [];
  const loose = top.filter(b => !b.getProcedureDef && !['when_start', 'forever', 'when_is', 'every'].includes(b.type));
  if (loose.length) g.problems.set('loose', { id: 'loose', block: loose[0].id, text: `${loose.length === 1 ? 'One block lies' : `${loose.length} blocks lie`} loose. Put ${loose.length === 1 ? 'it' : 'them'} inside "when the board starts" or "repeat forever", or nothing happens.` });
  const vars = [...g.used].map(id => { const t = g.kinds.vars.get(id) || 'int'; return `${CTYPE[t]} ${g.names.get(`var ${id}`, '')} = ${EMPTY[t]};`; });
  const gap = list => (list.length ? [...list, ''] : []), text = [...g.helpers.values()].flatMap(h => [...h, '']);
  const need = ev.length ? ['void checkEvents();'] : [];
  return pair([
    '// Made from blocks with Wiring Whiteboard.', ...gap([...g.includes].map(h => `#include <${h}>`)), ...gap([...g.tops.values()]), ...gap(vars), ...gap([...need, ...heads]), ...text, ...functions, ...ev,
    'void setup() {', `  Serial.begin(${!g.dev.profile || g.dev.profile.small ? 9600 : 115200});`, ...[...g.setups.values()].map(l => `  ${l}`), ...start, '}', '',
    'void loop() {', ...(ev.length ? ['  checkEvents();'] : []), ...forever, '}',
  ]);
}

const same = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
/** Blocks to sketch: {code, blockAt(line), problems}. `ws` may be a workspace without a page. */
export function generate(ws, dev) {
  const names = new Names(); let kinds = { vars: new Map(), rets: new Map() }, g, lines;
  for (let i = 0; i < MAX_PASSES; i++) { g = new Pass(ws, dev, names, kinds); lines = sketch(g); if (same(kinds.vars, g.next.vars) && same(kinds.rets, g.next.rets)) break; kinds = g.next; }
  return { code: `${lines.map(l => l[0]).join('\n')}\n`, blockAt: n => lines[n - 1]?.[1] || null, problems: [...g.problems.values()] };
}
