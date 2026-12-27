// The Arduino libraries the simulator knows. Each talks to a part on the board through rt (machine.js),
// and only if that part is wired and powered: a wrong wire fails here the way it fails on a real bench.
import { show, readText } from './types.js';
import { format } from './builtins.js';
import { Screen } from './screen.js';

const none = { r: 'void', f: () => {} };
const optional = (...p) => ({ r: 'void', p, opt: p.length, f: () => {} });

/** print, println, printf and write for anything that takes text. */
const printing = put => ({
  print: { r: 'size_t', p: ['x', 'i'], opt: 1, f: (o, [v, f], t, rt) => { const s = show(v, t[0], f); put(o, s, rt); return s.length; } },
  println: { r: 'size_t', p: ['x', 'i'], opt: 2, f: (o, a, t, rt) => { const s = (a.length ? show(a[0], t[0], a[1]) : '') + '\r\n'; put(o, s, rt); return s.length; } },
  printf: { r: 'size_t', p: ['s', '...'], f: (o, [f, ...a], t, rt) => { const s = format(f, a, t.slice(1), rt.board.small); put(o, s, rt); return s.length; } },
  write: { r: 'size_t', p: ['x', 'i'], opt: 1, f: (o, [v, n], t, rt) => { put(o, t[0].k === 'num' ? String.fromCharCode(v & 255) : readText(v).slice(0, n), rt); return 1; } },
});

const take = (o, n) => { const s = o.rx.slice(0, n); o.rx = o.rx.slice(n); return s; };
const parseWith = (re, d) => o => { const m = re.exec(o.rx); if (!m) { o.rx = ''; return d; } take(o, m.index + m[0].length); return Number(m[0]); };
const Serial = {
  methods: {
    ...printing((o, s, rt) => rt.serialOut(o, s)),
    begin: { r: 'void', p: ['u', 'x', 'x', 'x'], opt: 3, f: (o, [baud]) => { o.open = true; o.baud = baud; } }, end: { r: 'void', f: o => { o.open = false; } },
    available: { r: 'int', f: o => o.rx.length }, peek: { r: 'int', f: o => (o.rx ? o.rx.charCodeAt(0) & 255 : -1) },
    read: { r: 'int', f: o => (o.rx ? take(o, 1).charCodeAt(0) & 255 : -1) },
    readString: { r: 'str', f: o => take(o, o.rx.length) },
    readStringUntil: { r: 'str', p: ['i'], f: (o, [c]) => { const i = o.rx.indexOf(String.fromCharCode(c)); if (i < 0) return take(o, o.rx.length); const s = take(o, i); take(o, 1); return s; } },
    parseInt: { r: 'long', f: parseWith(/-?\d+/, 0) }, parseFloat: { r: 'float', f: parseWith(/-?\d*\.?\d+/, 0) },
    setTimeout: optional('u'), flush: none, setDebugOutput: optional('i'),
  },
};

const Wire = {
  methods: {
    begin: { r: 'bool', p: ['i', 'i', 'u'], opt: 3, f: (_, [sda, scl], t, rt) => { if (sda >= 0 && scl >= 0) rt.setI2c(sda, scl); return 1; } },
    setSDA: { r: 'bool', p: ['i'], f: (_, [p], t, rt) => { rt.setI2c(p, undefined); return 1; } }, setSCL: { r: 'bool', p: ['i'], f: (_, [p], t, rt) => { rt.setI2c(undefined, p); return 1; } },
    setClock: optional('u'), end: none,
    beginTransmission: { r: 'void', p: ['i'], f: (o, [a]) => { o.addr = a; } }, write: { r: 'size_t', p: ['x', 'i'], opt: 1, f: () => 1 },
    endTransmission: { r: 'byte', p: ['i'], opt: 1, f: (o, a, t, rt) => { rt.t += 100; return rt.i2cAt(o.addr) ? 0 : 2; } },
    requestFrom: { r: 'byte', p: ['i', 'i'], f: () => 0 }, available: { r: 'int', f: () => 0 }, read: { r: 'int', f: () => -1 },
  },
};

/* ---- text displays ---- */
const COLS = 40;
const lcdState = o => (o.part?.live ? o.part.state : null);
const lcdPut = (o, s) => {
  const st = lcdState(o); if (!st) return;
  for (const ch of s) { const c = ch.charCodeAt(0); if (c > 255) continue; if (o.col < COLS && o.row < st.text.length) st.text[o.row][o.col] = c; o.col++; }
};
const lcdStart = (o, a, t, rt) => { o.part = rt.i2c(['lcd_i2c', 'lcd2004_i2c'], o.addr, 'The LCD'); const st = lcdState(o); if (st) { st.text.forEach(r => r.fill(32)); st.on = true; } o.row = o.col = 0; };
const LiquidCrystal_I2C = {
  make: { p: ['i', 'i', 'i'], f: ([addr]) => ({ addr, row: 0, col: 0, part: null }) },
  methods: {
    ...printing(lcdPut),
    init: { r: 'void', p: ['i', 'i'], opt: 2, f: lcdStart }, begin: { r: 'void', p: ['i', 'i', 'i'], opt: 3, f: lcdStart },
    backlight: { r: 'void', f: o => { const s = lcdState(o); if (s) s.light = true; } }, noBacklight: { r: 'void', f: o => { const s = lcdState(o); if (s) s.light = false; } },
    clear: { r: 'void', f: (o, a, t, rt) => { rt.t += 2000; lcdState(o)?.text.forEach(r => r.fill(32)); o.row = o.col = 0; } }, home: { r: 'void', f: o => { o.row = o.col = 0; } },
    setCursor: { r: 'void', p: ['i', 'i'], f: (o, [c, r]) => { o.col = Math.max(0, c); o.row = Math.max(0, r); } },
    display: { r: 'void', f: o => { const s = lcdState(o); if (s) s.on = true; } }, noDisplay: { r: 'void', f: o => { const s = lcdState(o); if (s) s.on = false; } },
    createChar: { r: 'void', p: ['i', 'p'], f: (o, [n, p]) => { const s = lcdState(o); if (s && p) s.glyphs[n & 7] = p.a.slice(p.i, p.i + 8); } },
    cursor: none, noCursor: none, blink: none, noBlink: none,
  },
};

/* ---- the pixel display ---- */
const draw = (p, go, opt = 0) => ({ r: 'void', p, opt, f: (o, a, t, rt) => { rt.t += 20; go(o.screen, ...a); } });
const oled = (types, label, at) => ({
  make: { p: ['i', 'i', 'p', 'i', 'x', 'x'], opt: 4, f: ([w, h]) => ({ screen: new Screen(w, h), part: null }) },
  methods: {
    ...printing((o, s) => o.screen.print(s)),
    begin: { r: 'bool', p: ['i', 'i', 'x', 'x'], opt: 4, f: (o, a, t, rt) => { o.part = rt.i2c(types, at(a), label); return o.part ? 1 : 0; } },
    display: { r: 'void', f: (o, a, t, rt) => { rt.t += 25000; if (o.part?.live) o.part.state.px = o.screen.px.slice(); } },
    clearDisplay: draw([], s => s.clear()), setTextSize: draw(['i', 'i'], (s, n) => { s.size = Math.max(1, n); }, 1), setTextColor: draw(['i', 'i'], (s, c, b) => { s.ink = c; s.paper = b; }, 1), setTextWrap: draw(['i'], (s, w) => { s.wrap = !!w; }),
    setCursor: draw(['i', 'i'], (s, x, y) => { s.x = x; s.y = y; }), cp437: draw(['i'], () => {}, 1), setRotation: draw(['i'], () => {}), setContrast: draw(['i'], () => {}), dim: draw(['i'], () => {}),
    invertDisplay: { r: 'void', p: ['i'], f: (o, [v]) => { if (o.part?.live) o.part.state.invert = !!v; } },
    drawPixel: draw(['i', 'i', 'i'], (s, x, y, c) => s.dot(x, y, c)), fillScreen: draw(['i'], (s, c) => s.fillRect(0, 0, s.w, s.h, c)),
    drawLine: draw(['i', 'i', 'i', 'i', 'i'], (s, ...a) => s.line(...a)), drawFastHLine: draw(['i', 'i', 'i', 'i'], (s, x, y, w, c) => s.fillRect(x, y, w, 1, c)), drawFastVLine: draw(['i', 'i', 'i', 'i'], (s, x, y, h, c) => s.fillRect(x, y, 1, h, c)),
    drawRect: draw(['i', 'i', 'i', 'i', 'i'], (s, ...a) => s.rect(...a)), fillRect: draw(['i', 'i', 'i', 'i', 'i'], (s, ...a) => s.fillRect(...a)),
    drawRoundRect: draw(['i', 'i', 'i', 'i', 'i', 'i'], (s, x, y, w, h, r, c) => s.rect(x, y, w, h, c)), fillRoundRect: draw(['i', 'i', 'i', 'i', 'i', 'i'], (s, x, y, w, h, r, c) => s.fillRect(x, y, w, h, c)),
    drawCircle: draw(['i', 'i', 'i', 'i'], (s, ...a) => s.circle(...a)), fillCircle: draw(['i', 'i', 'i', 'i'], (s, ...a) => s.disc(...a)),
    drawBitmap: draw(['i', 'i', 'p', 'i', 'i', 'i', 'i'], (s, ...a) => s.bitmap(...a), 1),
    width: { r: 'int', f: o => o.screen.w }, height: { r: 'int', f: o => o.screen.h },
  },
});

/* ---- sensors ---- */
const climate = (types, label) => {
  const read = go => ({ r: 'float', f: (o, a, t, rt) => { rt.t += 1000; return o.part?.live ? go(o.part.state, a) : NaN; } });
  return {
    make: { p: ['x'], opt: 1, f: () => ({ part: null }) },
    methods: {
      begin: { r: 'bool', p: ['i', 'x'], opt: 2, f: (o, [addr], t, rt) => { o.part = rt.i2c(types, addr ?? 0x77, label); return o.part ? 1 : 0; } },
      readTemperature: read(s => s.temp), readHumidity: read(s => s.hum), readPressure: read(s => s.press * 100),
      readAltitude: { ...read((s, [sea]) => 44330 * (1 - (s.press / sea) ** 0.1903)), p: ['f'] }, setSampling: optional('x', 'x', 'x', 'x', 'x', 'x'),
    },
  };
};
const dhtRead = (o, rt) => { rt.t += 5000; const p = rt.onPin(o.pin, 'DATA', ['dht11', 'dht22']); if (!p) { rt.warn('dht', `The DHT library reads pin ${o.pin}, but no powered DHT sensor is wired there.`); return null; }
  if (o.type !== (p.type === 'dht11' ? 11 : 22)) { rt.warn('dhttype', `${p.label} is a ${p.type.toUpperCase()}, but the sketch says DHT${o.type}. The readings fail.`, p.id); return null; } return p; };
const DHT = {
  make: { p: ['i', 'i', 'i'], opt: 1, f: ([pin, type]) => ({ pin, type }) },
  methods: {
    begin: optional('i'),
    readTemperature: { r: 'float', p: ['i', 'i'], opt: 2, f: (o, [f], t, rt) => { const p = dhtRead(o, rt); if (!p) return NaN; const c = o.type === 11 ? Math.round(p.state.temp) : Math.round(p.state.temp * 10) / 10; return f ? c * 1.8 + 32 : c; } },
    readHumidity: { r: 'float', p: ['i'], opt: 1, f: (o, a, t, rt) => { const p = dhtRead(o, rt); return !p ? NaN : o.type === 11 ? Math.round(p.state.hum) : Math.round(p.state.hum * 10) / 10; } },
  },
};

/* ---- things that move and glow ---- */
const servoTo = (o, us, rt) => { o.us = Math.max(o.min, Math.min(o.max, us)); if (o.pin >= 0) rt.servo(o.pin, o.us); };
const Servo = {
  make: { f: () => ({ pin: -1, min: 544, max: 2400, us: 1500 }) },
  methods: {
    attach: { r: 'byte', p: ['i', 'i', 'i'], opt: 2, f: (o, [pin, lo, hi], t, rt) => { o.pin = pin; o.min = lo ?? 544; o.max = hi ?? 2400; servoTo(o, o.us, rt); return 1; } },
    write: { r: 'void', p: ['i'], f: (o, [v], t, rt) => servoTo(o, v < 200 ? o.min + ((o.max - o.min) * Math.max(0, Math.min(180, v))) / 180 : v, rt) },
    writeMicroseconds: { r: 'void', p: ['i'], f: (o, [us], t, rt) => servoTo(o, us, rt) },
    read: { r: 'int', f: o => Math.round(((o.us - o.min) * 180) / (o.max - o.min)) }, attached: { r: 'bool', f: o => +(o.pin >= 0) },
    detach: { r: 'void', f: (o, a, t, rt) => { if (o.pin >= 0) rt.servo(o.pin, null); o.pin = -1; } }, setPeriodHertz: optional('i'),
  },
};
const MAX_PIXELS = 1024;
const setPixel = (o, i, c) => { if (i >= 0 && i < o.px.length) o.px[i] = c >>> 0; };
const Adafruit_NeoPixel = {
  make: { p: ['i', 'i', 'i'], opt: 1, f: ([n, pin]) => ({ px: new Array(Math.max(0, Math.min(MAX_PIXELS, n))).fill(0), pin, bright: 255 }) },
  methods: {
    begin: { r: 'void', f: (o, a, t, rt) => rt.pinMode(o.pin, 1) }, clear: { r: 'void', f: o => { o.px.fill(0); } }, numPixels: { r: 'unsigned int', f: o => o.px.length },
    show: { r: 'void', f: (o, a, t, rt) => { rt.t += 30 * o.px.length; const p = rt.onPin(o.pin, 'DIN', ['ws2812', 'neopixel_ring']); if (p) p.state.px = o.px.map(c => [16, 8, 0].map(s => Math.round((((c >>> s) & 255) * o.bright) / 255))); else rt.warn('neo', `The NeoPixel library sends on pin ${o.pin}, but no powered LED strip is wired there.`); } },
    setBrightness: { r: 'void', p: ['i'], f: (o, [b]) => { o.bright = b & 255; } }, setPixelColor: { r: 'void', p: ['i', 'u', 'i', 'i'], opt: 2, f: (o, [i, r, g, b]) => setPixel(o, i, g === undefined ? r : ((r & 255) << 16) | ((g & 255) << 8) | (b & 255)) },
    getPixelColor: { r: 'unsigned long', p: ['i'], f: (o, [i]) => o.px[i] ?? 0 }, Color: { r: 'unsigned long', p: ['i', 'i', 'i'], f: (o, [r, g, b]) => (((r & 255) << 16) | ((g & 255) << 8) | (b & 255)) >>> 0 },
    fill: { r: 'void', p: ['u', 'i', 'i'], opt: 3, f: (o, [c = 0, from = 0, n = 0]) => { for (let i = from; i < Math.min(o.px.length, n ? from + n : Infinity); i++) setPixel(o, i, c); } },
  },
};

export const CLASSES = {
  HardwareSerial: Serial, TwoWire: Wire, LiquidCrystal_I2C, DHT, Servo, Adafruit_NeoPixel,
  Adafruit_SSD1306: oled(['oled_i2c'], 'The OLED', a => a[1] || 0x3c), Adafruit_SH1106G: oled(['oled_13'], 'The OLED', a => a[0] || 0x3c),
  Adafruit_BME280: climate(['bme280'], 'The BME280'), Adafruit_BMP280: climate(['bmp280'], 'The BMP280'),
};
export const OBJECTS = { Serial: 'HardwareSerial', Serial1: 'HardwareSerial', Serial2: 'HardwareSerial', Wire: 'TwoWire' };
export const newObject = name => (OBJECTS[name] === 'HardwareSerial' ? { name, rx: '', open: false, baud: 0 } : { name, addr: 0 });
/** Header names, lower case, that are known (their functions are always available). */
export const HEADERS = new Set(['arduino.h', 'wire.h', 'spi.h', 'math.h', 'string.h', 'stdio.h', 'stdlib.h', 'stdint.h', 'stdbool.h', 'cmath', 'avr/pgmspace.h',
  'liquidcrystal_i2c.h', 'dht.h', 'dht_u.h', 'adafruit_sensor.h', 'servo.h', 'esp32servo.h', 'adafruit_neopixel.h', 'adafruit_gfx.h', 'adafruit_ssd1306.h', 'adafruit_sh110x.h', 'adafruit_bme280.h', 'adafruit_bmp280.h']);
