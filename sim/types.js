// C++ number types the way the real chips have them: int is 16 bits on an Uno, 32 on an ESP32 or Pico.
const num = (name, bits, signed, float = false) => ({ k: 'num', name, bits, signed, float });

export const VOID = { k: 'void', name: 'void' };
export const STR = { k: 'str', name: 'String' };
export const NULLT = { k: 'null', name: 'nullptr' };
export const BOOL = num('bool', 1, false);
export const CHAR = num('char', 8, true);
export const ptrTo = to => ({ k: 'ptr', to, name: `${to.name}*` });
export const CSTR = ptrTo(CHAR);

/** Number types by name for a board. `small` is true for the 8-bit AVR boards. */
export function numberTypes(small) {
  const int = num('int', small ? 16 : 32, true), uint = num('unsigned int', small ? 16 : 32, false);
  const long = num('long', 32, true), ulong = num('unsigned long', 32, false);
  const float = num('float', 32, true, true), double = small ? float : num('double', 64, true, true);
  const byte = num('byte', 8, false), i8 = num('int8_t', 8, true), i16 = num('short', 16, true), u16 = num('unsigned short', 16, false);
  const i64 = num('long long', 64, true), u64 = num('unsigned long long', 64, false);
  return {
    bool: BOOL, boolean: BOOL, char: CHAR, 'unsigned char': byte, 'signed char': i8, byte, uint8_t: byte, int8_t: i8,
    short: i16, int16_t: i16, 'unsigned short': u16, uint16_t: u16, word: u16, int, 'unsigned int': uint, uint,
    long, int32_t: long, 'unsigned long': ulong, uint32_t: ulong, 'long long': i64, int64_t: i64, 'unsigned long long': u64, uint64_t: u64,
    size_t: uint, float, double,
  };
}

/** A function that squeezes a value into the type, wrapping round like the chip does. */
export function fitter(t) {
  if (t.float) return t.bits === 32 ? Math.fround : v => +v;
  if (t.bits === 1) return v => (v ? 1 : 0);
  if (t.bits === 64) return Math.trunc;
  if (t.bits === 32) return t.signed ? v => v | 0 : v => v >>> 0;
  const s = 32 - t.bits;
  return t.signed ? v => (v << s) >> s : v => (v << s) >>> s;
}

/** The type two numbers are worked out in, following the C++ rules. */
export function common(a, b, T) {
  if (a.float || b.float) return (a.float && a.bits === 64) || (b.float && b.bits === 64) ? T.double : T.float;
  const up = t => (t.bits < T.int.bits ? T.int : t);
  const x = up(a), y = up(b);
  if (x.bits !== y.bits) return x.bits > y.bits ? x : y;
  return x.signed ? y : x;
}

export const isNum = t => t.k === 'num';
export const isText = t => t.k === 'ptr' && t.to.k === 'num' && t.to.bits === 8;

export function zero(t) {
  if (t.k === 'num') return 0;
  if (t.k === 'str') return '';
  if (t.k === 'arr') return Array.from({ length: t.n }, () => zero(t.of));
  if (t.k === 'struct') return t.fields.map(f => zero(f.ty));
  return null;
}
/** Structs are copied when assigned, like in C++. */
export const copyOf = (t, v) => (t.k === 'struct' ? v.map((x, i) => copyOf(t.fields[i].ty, x)) : t.k === 'arr' ? v.map(x => copyOf(t.of, x)) : v);

export const textPtr = s => ({ a: [...Array.from(s, c => c.charCodeAt(0)), 0], i: 0 });
export function readText(p, max = 4096) {
  if (!p) return '';
  let s = '';
  for (let i = p.i; i < p.a.length && s.length < max; i++) { const c = p.a[i]; if (!c) break; s += String.fromCharCode(c & 0xffff); }
  return s;
}

/** What Serial.print and lcd.print show for a value. */
export function show(v, t, fmt) {
  if (t.k === 'str') return v;
  if (t.k === 'ptr') return isText(t) ? readText(v) : v ? '0x100' : '0x0';
  if (t.k === 'arr') return readText({ a: v, i: 0 });
  if (t.k !== 'num') return '';
  if (t.float) return Number.isNaN(v) ? 'nan' : !Number.isFinite(v) ? 'inf' : v.toFixed(Math.max(0, Math.min(20, fmt ?? 2)));
  if (t.name === 'char' && fmt === undefined) return String.fromCharCode(v & 0xff);
  const base = fmt >= 2 && fmt <= 36 ? fmt : 10;
  return (base !== 10 && v < 0 ? v >>> 0 : v).toString(base).toUpperCase();
}
