// The Arduino functions every sketch can use.
// An entry is {r: result type, p: argument shapes, opt: how many may be left out, f(rt, args, types)}.
// `wait` instead of f marks functions that take time. Shapes: n number, i whole, u unsigned, f decimal,
// x anything, s text, p pointer, fn function, ... any number of anything.
import { common, isNum, readText, show, fitter } from './types.js';

export const CONSTANTS = {
  HIGH: 1, LOW: 0, INPUT: 0, OUTPUT: 1, INPUT_PULLUP: 2, INPUT_PULLDOWN: 3, true: 1, false: 0,
  CHANGE: 1, FALLING: 2, RISING: 3, LSBFIRST: 0, MSBFIRST: 1, DEC: 10, HEX: 16, OCT: 8, BIN: 2,
  PI: Math.PI, M_PI: Math.PI, HALF_PI: Math.PI / 2, TWO_PI: Math.PI * 2, DEG_TO_RAD: Math.PI / 180, RAD_TO_DEG: 180 / Math.PI, NAN: NaN, INFINITY: Infinity,
  SERIAL_8N1: 6, DHT11: 11, DHT12: 12, DHT21: 21, DHT22: 22, AM2302: 22, AM2301: 21,
  SSD1306_WHITE: 1, SSD1306_BLACK: 0, SSD1306_INVERSE: 2, SSD1306_SWITCHCAPVCC: 2, SSD1306_EXTERNALVCC: 1, SH110X_WHITE: 1, SH110X_BLACK: 0, WHITE: 1, BLACK: 0, INVERSE: 2,
  NEO_RGB: 6, NEO_GRB: 82, NEO_RGBW: 24, NEO_GRBW: 210, NEO_KHZ800: 0, NEO_KHZ400: 256,
};

const clampBase = (v, d) => v ?? d;
const widest = (types, T) => types.filter(isNum).reduce((a, b) => common(a, b, T));
const same = t => t[0];
const math = (go, n = 1) => ({ r: 'double', p: Array(n).fill('f'), f: (_, a) => go(...a) });
const test = re => ({ r: 'bool', p: ['i'], f: (_, [c]) => +re.test(String.fromCharCode(c & 255)) });

function writeText(p, s, max = Infinity) {
  if (!p) return;
  const n = Math.min(s.length, max - 1);
  if (p.i + n >= p.a.length) throw new RangeError(`This text needs ${n + 1} places, but the array has ${p.a.length - p.i}`);
  for (let i = 0; i < n; i++) p.a[p.i + i] = s.charCodeAt(i) & 255;
  p.a[p.i + n] = 0;
}

/** printf-style text. On the small AVR boards %d is 16 bits and %f is not built in, like the real thing. */
export function format(fmt, args, types, small) {
  let k = 0;
  return fmt.replace(/%([-+ 0#]*)(\*|\d*)(?:\.(\*|\d+))?(hh|h|ll|l|z)?([diuxXcsfFeEgGp%])/g, (all, flags, w, prec, len, c) => {
    if (c === '%') return '%';
    if (w === '*') w = args[k++];
    if (prec === '*') prec = args[k++];
    if (k >= args.length) return '';
    const v = args[k], t = types[k++]; let s;
    const whole = x => { const long = len === 'l' || len === 'll', bits = small && !long ? 16 : 32; return 'di'.includes(c) ? (bits === 16 ? (x << 16) >> 16 : len === 'll' ? Math.trunc(x) : x | 0) : bits === 16 ? x & 0xffff : len === 'll' ? Math.trunc(x) : x >>> 0; };
    if ('fFeEgG'.includes(c)) { if (small) s = '?'; else s = 'eE'.includes(c) ? (+v).toExponential(prec === undefined ? 6 : +prec) : 'gG'.includes(c) ? String(+(+v).toPrecision(prec === undefined ? 6 : +prec || 1)) : show(+v, { k: 'num', float: true }, prec === undefined ? 6 : +prec); }
    else if (c === 's') { s = isNum(t) ? '?' : show(v, t); if (prec !== undefined) s = s.slice(0, +prec); }
    else if (c === 'c') s = String.fromCharCode(v & 255);
    else if (c === 'p') s = '0x100';
    else { const x = isNum(t) ? whole(v) : 0; s = 'xX'.includes(c) ? (x >>> 0).toString(16) : String(x); if (c === 'X') s = s.toUpperCase(); if (prec !== undefined) prec = Math.min(200, prec); if (prec !== undefined) s = s.replace(/^(-?)(.*)$/, (_, m, d) => m + d.padStart(+prec, '0')); }
    if (!'xXcs'.includes(c) && !s.startsWith('-') && s !== '?') s = flags.includes('+') ? `+${s}` : flags.includes(' ') ? ` ${s}` : s;
    const width = Math.min(200, +w || 0);
    if (flags.includes('-')) return s.padEnd(width);
    if (flags.includes('0') && !'cs'.includes(c)) { const m = /^[-+ ]?/.exec(s)[0]; return m + s.slice(m.length).padStart(width - m.length, '0'); }
    return s.padStart(width);
  });
}

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export const FUNCTIONS = {
  pinMode: { r: 'void', p: ['i', 'i'], f: (rt, [p, m]) => rt.pinMode(p, m) },
  digitalWrite: { r: 'void', p: ['i', 'n'], f: (rt, [p, v]) => rt.digitalWrite(p, v) },
  digitalRead: { r: 'int', p: ['i'], f: (rt, [p]) => rt.digitalRead(p) },
  analogRead: { r: 'int', p: ['i'], f: (rt, [p]) => rt.analogRead(p) },
  analogWrite: { r: 'void', p: ['i', 'i'], f: (rt, [p, v]) => rt.analogWrite(p, v) },
  analogReadResolution: { r: 'void', p: ['i'], f: (rt, [b]) => { rt.adcBits = Math.max(1, Math.min(16, b)); } },
  analogWriteResolution: { r: 'void', p: ['i'], f: (rt, [b]) => { rt.pwmBits = Math.max(1, Math.min(16, b)); } },
  analogReference: { r: 'void', p: ['x'], f: () => {} }, analogSetAttenuation: { r: 'void', p: ['x'], f: () => {} },
  ledcSetup: { r: 'double', p: ['i', 'f', 'i'], f: (rt, [c, hz, bits]) => { rt.ledc(c).bits = bits; rt.ledc(c).hz = hz; return hz; } },
  ledcAttachPin: { r: 'void', p: ['i', 'i'], f: (rt, [pin, c]) => { rt.ledc(c).pin = pin; rt.pinMode(pin, 1); } },
  ledcAttach: { r: 'bool', p: ['i', 'f', 'i'], f: (rt, [pin, hz, bits]) => { Object.assign(rt.ledc(pin), { pin, hz, bits }); rt.pinMode(pin, 1); return 1; } },
  ledcWrite: { r: 'void', p: ['i', 'u'], f: (rt, [c, duty]) => { const ch = rt.ledc(c); if (ch.pin !== undefined) rt.setPwm(ch.pin, duty / (2 ** (ch.bits || 8) - 1)); } },
  ledcWriteTone: { r: 'void', p: ['i', 'f'], f: (rt, [c, hz]) => { const ch = rt.ledc(c); if (ch.pin !== undefined) (hz ? rt.tone(ch.pin, hz) : rt.noTone(ch.pin)); } },
  tone: { r: 'void', p: ['i', 'u', 'u'], opt: 1, f: (rt, [p, hz, ms]) => rt.tone(p, hz, ms) },
  noTone: { r: 'void', p: ['i'], f: (rt, [p]) => rt.noTone(p) },
  delay: { r: 'void', p: ['u'], wait: (rt, [ms]) => rt.sleep(ms * 1000) },
  delayMicroseconds: { r: 'void', p: ['u'], wait: (rt, [us]) => rt.sleep(us) },
  pulseIn: { r: 'unsigned long', p: ['i', 'i', 'u'], opt: 1, wait: (rt, [p, v, us]) => rt.pulseIn(p, v, us ?? 1000000) },
  pulseInLong: { r: 'unsigned long', p: ['i', 'i', 'u'], opt: 1, wait: (rt, [p, v, us]) => rt.pulseIn(p, v, us ?? 1000000) },
  millis: { r: 'unsigned long', f: rt => Math.floor(rt.t / 1000) },
  micros: { r: 'unsigned long', f: rt => { rt.t += 1; return Math.floor(rt.t / 4) * 4; } },
  yield: { r: 'void', f: () => {} }, interrupts: { r: 'void', f: rt => { rt.irqOff = false; } }, noInterrupts: { r: 'void', f: rt => { rt.irqOff = true; } },
  sei: { r: 'void', f: rt => { rt.irqOff = false; } }, cli: { r: 'void', f: rt => { rt.irqOff = true; } },
  digitalPinToInterrupt: { r: 'int', p: ['i'], f: (rt, [p]) => rt.interruptOf(p) },
  attachInterrupt: { r: 'void', p: ['i', 'fn', 'i'], f: (rt, [n, fn, mode]) => rt.attachInterrupt(n, fn, mode) },
  detachInterrupt: { r: 'void', p: ['i'], f: (rt, [n]) => rt.detachInterrupt(n) },
  shiftOut: { r: 'void', p: ['i', 'i', 'i', 'i'], f: (rt, [d, c, order, v]) => { for (let i = 0; i < 8; i++) { rt.digitalWrite(d, (v >> (order ? 7 - i : i)) & 1); rt.digitalWrite(c, 1); rt.digitalWrite(c, 0); } } },
  random: { r: 'long', p: ['i', 'i'], opt: 1, f: (rt, [a, b]) => { const [lo, hi] = b === undefined ? [0, a] : [a, b]; return hi <= lo ? lo : lo + Math.floor(rt.random() * (hi - lo)); } },
  randomSeed: { r: 'void', p: ['u'], f: (rt, [s]) => rt.seed(s) },
  map: { r: 'long', p: ['i', 'i', 'i', 'i', 'i'], f: (_, [x, a, b, c, d]) => (b === a ? -1 : Math.trunc(((x - a) * (d - c)) / (b - a)) + c) },
  constrain: { r: widest, p: ['n', 'n', 'n'], f: (_, [x, a, b]) => (x < a ? a : x > b ? b : x) },
  min: { r: widest, p: ['n', 'n'], f: (_, [a, b]) => Math.min(a, b) }, max: { r: widest, p: ['n', 'n'], f: (_, [a, b]) => Math.max(a, b) },
  abs: { r: same, p: ['n'], f: (_, [a]) => Math.abs(a) }, sq: { r: same, p: ['n'], f: (_, [a]) => a * a },
  round: { r: 'long', p: ['f'], f: (_, [a]) => (a < 0 ? -Math.round(-a) : Math.round(a)) }, lround: { r: 'long', p: ['f'], f: (_, [a]) => (a < 0 ? -Math.round(-a) : Math.round(a)) },
  sqrt: math(Math.sqrt), pow: math(Math.pow, 2), sin: math(Math.sin), cos: math(Math.cos), tan: math(Math.tan), asin: math(Math.asin), acos: math(Math.acos), atan: math(Math.atan), atan2: math(Math.atan2, 2),
  exp: math(Math.exp), log: math(Math.log), log10: math(Math.log10), floor: math(Math.floor), ceil: math(Math.ceil), trunc: math(Math.trunc), fabs: math(Math.abs), fmod: math((a, b) => a % b, 2), hypot: math(Math.hypot, 2),
  fmin: math(Math.min, 2), fmax: math(Math.max, 2), radians: math(a => (a * Math.PI) / 180), degrees: math(a => (a * 180) / Math.PI),
  isnan: { r: 'bool', p: ['f'], f: (_, [a]) => +Number.isNaN(a) }, isinf: { r: 'bool', p: ['f'], f: (_, [a]) => +(Math.abs(a) === Infinity) },
  bit: { r: 'unsigned long', p: ['i'], f: (_, [n]) => (1 << n) >>> 0 }, bitRead: { r: 'int', p: ['i', 'i'], f: (_, [x, n]) => (x >> n) & 1 },
  lowByte: { r: 'byte', p: ['i'], f: (_, [x]) => x & 255 }, highByte: { r: 'byte', p: ['i'], f: (_, [x]) => (x >> 8) & 255 },
  F: { r: same, p: ['x'], f: (_, [a]) => a }, PSTR: { r: same, p: ['x'], f: (_, [a]) => a },
  isDigit: test(/\d/), isdigit: test(/\d/), isAlpha: test(/[A-Za-z]/), isalpha: test(/[A-Za-z]/), isAlphaNumeric: test(/[A-Za-z0-9]/), isSpace: test(/\s/), isspace: test(/\s/), isUpperCase: test(/[A-Z]/), isLowerCase: test(/[a-z]/),
  toupper: { r: 'int', p: ['i'], f: (_, [c]) => (c > 96 && c < 123 ? c - 32 : c) }, tolower: { r: 'int', p: ['i'], f: (_, [c]) => (c > 64 && c < 91 ? c + 32 : c) },
  strlen: { r: 'size_t', p: ['s'], f: (_, [s]) => s.length }, strcmp: { r: 'int', p: ['s', 's'], f: (_, [a, b]) => compareText(a, b) }, strncmp: { r: 'int', p: ['s', 's', 'i'], f: (_, [a, b, n]) => compareText(a.slice(0, n), b.slice(0, n)) },
  strcpy: { r: same, p: ['p', 's'], f: (_, [p, s]) => { writeText(p, s); return p; } }, strncpy: { r: same, p: ['p', 's', 'i'], f: (_, [p, s, n]) => { writeText(p, s.slice(0, n - 1), n); return p; } },
  strcat: { r: same, p: ['p', 's'], f: (_, [p, s]) => { writeText(p, readText(p) + s); return p; } },
  atoi: { r: 'int', p: ['s'], f: (_, [s]) => parseInt(s, 10) || 0 }, atol: { r: 'long', p: ['s'], f: (_, [s]) => parseInt(s, 10) || 0 }, atof: { r: 'double', p: ['s'], f: (_, [s]) => parseFloat(s) || 0 },
  sprintf: { r: 'int', p: ['p', 's', '...'], f: (rt, [p, f, ...a], t) => { const s = format(f, a, t.slice(2), rt.board.small); writeText(p, s); return s.length; } },
  snprintf: { r: 'int', p: ['p', 'i', 's', '...'], f: (rt, [p, n, f, ...a], t) => { const s = format(f, a, t.slice(3), rt.board.small); if (n > 0) writeText(p, s.slice(0, n - 1), n); return s.length; } },
  dtostrf: { r: same3, p: ['f', 'i', 'i', 'p'], f: (_, [v, w, d, p]) => { const s = show(v, { k: 'num', float: true }, d); writeText(p, w < 0 ? s.padEnd(-w) : s.padStart(w)); return p; } },
  itoa: { r: t => t[1], p: ['i', 'p', 'i'], f: (_, [v, p, b]) => { writeText(p, v.toString(clampBase(b, 10))); return p; } },
  memset: { r: 'void', p: ['p', 'i', 'i'], f: (_, [p, v, n]) => { for (let i = p.i; i < Math.min(p.a.length, p.i + n); i++) if (typeof p.a[i] === 'number') p.a[i] = v; } },
};
function same3(t) { return t[3]; }

const whole = s => fitter({ bits: 32, signed: true })(parseInt(s.trim(), 10) || 0);
/** `set` marks functions that change the String. */
export const STRING_METHODS = {
  length: { r: 'unsigned int', f: s => s.length }, isEmpty: { r: 'bool', f: s => +!s }, charAt: { r: 'char', p: ['i'], f: (s, [i]) => (i >= 0 && i < s.length ? s.charCodeAt(i) : 0) },
  indexOf: { r: 'int', p: ['x', 'i'], opt: 1, f: (s, [x, from], t) => s.indexOf(show(x, t[0]), from) }, lastIndexOf: { r: 'int', p: ['x'], f: (s, [x], t) => s.lastIndexOf(show(x, t[0])) },
  substring: { r: 'str', p: ['i', 'i'], opt: 1, f: (s, [a, b]) => s.substring(a, b) }, startsWith: { r: 'bool', p: ['s'], f: (s, [x]) => +s.startsWith(x) }, endsWith: { r: 'bool', p: ['s'], f: (s, [x]) => +s.endsWith(x) },
  equals: { r: 'bool', p: ['s'], f: (s, [x]) => +(s === x) }, equalsIgnoreCase: { r: 'bool', p: ['s'], f: (s, [x]) => +(s.toLowerCase() === x.toLowerCase()) }, compareTo: { r: 'int', p: ['s'], f: (s, [x]) => compareText(s, x) },
  toInt: { r: 'long', f: whole }, toFloat: { r: 'float', f: s => Math.fround(parseFloat(s) || 0) }, toDouble: { r: 'double', f: s => parseFloat(s) || 0 },
  c_str: { r: 'text', f: s => ({ a: [...Array.from(s, c => c.charCodeAt(0)), 0], i: 0 }) },
  toCharArray: { r: 'void', p: ['p', 'i'], f: (s, [p, n]) => writeText(p, s.slice(0, n - 1), n) },
  trim: { set: s => s.trim() }, toUpperCase: { set: s => s.toUpperCase() }, toLowerCase: { set: s => s.toLowerCase() }, reserve: { p: ['i'], set: s => s },
  replace: { p: ['x', 'x'], set: (s, [a, b], t) => s.replaceAll(show(a, t[0]), () => show(b, t[1])) }, concat: { p: ['x'], set: (s, [x], t) => s + show(x, t[0]) },
  remove: { p: ['i', 'i'], opt: 1, set: (s, [i, n]) => s.slice(0, i) + (n === undefined ? '' : s.slice(i + n)) }, setCharAt: { p: ['i', 'i'], set: (s, [i, c]) => (i < s.length ? s.slice(0, i) + String.fromCharCode(c) + s.slice(i + 1) : s) },
};
