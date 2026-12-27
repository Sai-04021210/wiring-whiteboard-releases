// What the blocks can do with the parts on the board, worked out from the wires:
// which pin each part hangs on, whether it is on with HIGH or LOW, and what its readings mean.
import { Bench } from './bench.js';

const ANY_ROW = 4, STRIP_LEDS = 8, RING_LEDS = 12;
/** Parts that are switched on and off: [pin name, key, name after the label, on with LOW]. */
const SWITCHED = { relay: [['IN', '', '', false]], relay2: [['IN1', '#1', ' 1', true], ['IN2', '#2', ' 2', true]], laser: [['S', '', '', false]], mosfet_mod: [['SIG', '', '', false]] };
const SOUNDERS = { buzzer: 'POS', piezo: '+', speaker: '+', buzzer_mod: 'IO' };
/** Two-legged contacts, and how "closed" reads in a sentence. */
const CONTACTS = { button: ['1', '2', 'is pressed'], reed: ['1', '2', 'is closed'], tilt: ['1', '2', 'is tilted'], slide_sw: ['COM', '2', 'is on'], toggle: ['COM', '2', 'is on'], joystick: ['SW', null, 'is pressed'] };
/** Sensors with a yes/no output: [pin, sentence, yes is LOW]. */
const SIGNALS = { pir: ['OUT', 'sees movement', false], touch: ['SIG', 'is touched', false], ir_obstacle: ['OUT', 'sees something', true], hall: ['DO', 'sees a magnet', true] };
/** Sensors read as 0 to 100 %: [pin, supply pin, what, share of the supply at 0 %, at 100 %]. */
const PERCENT = {
  soil: [['AOUT', 'VCC', 'moisture %', 0.92, 0.3]], ldr_module: [['AO', 'VCC', 'light %', 1, 0.05]], mq2: [['AOUT', 'VCC', 'gas %', 0.05, 0.95]], mq135: [['AOUT', 'VCC', 'bad air %', 0.05, 0.95]],
  flame: [['AO', 'VCC', 'flame %', 1, 0.05]], rain: [['AO', 'VCC', 'rain %', 1, 0.15]], sound: [['AO', 'VCC', 'loudness %', 0.5, 0.95]], line_tracker: [['AO', 'VCC', 'darkness %', 0.05, 0.95]], water_level: [['S', 'VCC', 'water level %', 0, 0.6]],
  joystick: [['VRX', '+5V', 'left–right %', 0, 1], ['VRY', '+5V', 'up–down %', 0, 1]],
};
const TEMP = ['temp', 'temperature °C'], HUM = ['hum', 'humidity %'], PRESS = ['press', 'air pressure hPa'];
const CLIMATE = { dht11: [TEMP, HUM], dht22: [TEMP, HUM], bme280: [TEMP, HUM, PRESS], bmp280: [TEMP, PRESS] };
const DISPLAYS = { lcd_i2c: { lcd: true, rows: 2, cols: 16 }, lcd2004_i2c: { lcd: true, rows: 4, cols: 20 }, oled_i2c: { rows: ANY_ROW }, oled_13: { rows: ANY_ROW, sh1106: true } };
/** Motor drivers: [side, pin A, pin B, enable pin]. */
const DRIVERS = { l298n: [['A', 'IN1', 'IN2', 'ENA'], ['B', 'IN3', 'IN4', 'ENB']], tb6612: [['A', 'AIN1', 'AIN2', 'PWMA'], ['B', 'BIN1', 'BIN2', 'PWMB']], l9110s: [['A', 'A-IA', 'A-IB', null], ['B', 'B-IA', 'B-IB', null]] };

const pick = (table, type) => (Object.hasOwn(table, type) ? table[type] : null);

/** Which numbered pin a leg reaches, directly or through one resistor; null when none. */
function finder(b) {
  const through = node => b.parts.filter(p => p.type === 'resistor').flatMap(p => { const x = b.net(p, '1'), y = b.net(p, '2'); return x === node ? [y] : y === node ? [x] : []; });
  const pinAt = nodes => { for (const n of b.numbered.keys()) if (nodes.includes(b.pinNode(n))) return n; return null; };
  const direct = (p, name) => (b.board && name && b.isWired(p, name) ? pinAt([b.net(p, name)]) : null);
  const pinOf = (p, name) => direct(p, name) ?? (b.board && name && b.isWired(p, name) ? pinAt(through(b.net(p, name))) : null);
  const on = (p, name, ...rails) => !!b.board && !!name && rails.some(r => b.node(b.rails[r]) === b.net(p, name));
  return { direct, pinOf, on };
}

/** A button or switch: pressed joins its pin to GND (read with a pull-up) or to plus. */
function contact(p, [a, c, verb], { pinOf, on }) {
  if (!c) return { verb, pin: pinOf(p, a), low: true, mode: 'INPUT_PULLUP' };
  const here = pinOf(p, a), pin = here ?? pinOf(p, c), other = here === null ? a : c, high = on(p, other, '5V', '3V3');
  return { verb, pin, low: !high, mode: high ? 'INPUT_PULLDOWN' : 'INPUT_PULLUP' };
}

function readings(p, b, { direct, pinOf, on }) {
  const list = [], volts = name => (on(p, name, '5V') ? 5 : 3.3) / (b.profile?.v || 5), full = 2 ** (b.profile?.adcBits || 10) - 1;
  const raw = (pin, what = 'raw reading') => list.push({ key: `raw${list.length}`, what, pin, raw: true });
  for (const [name, plus, what, lo, hi] of pick(PERCENT, p.type) || []) { const at = share => Math.min(full, Math.round(share * volts(plus) * full)); list.push({ key: name, what, pin: pinOf(p, name), lo: at(lo), hi: at(hi) }); }
  if (pick(PERCENT, p.type) && p.type !== 'joystick') raw(pinOf(p, PERCENT[p.type][0][0]));
  if (p.type === 'pot') { const turned = on(p, 'P3', 'GND'), top = Math.min(full, Math.round(volts(turned ? 'P1' : 'P3') * full)), pin = pinOf(p, 'WIPER'); list.push({ key: 'pos', what: 'position %', pin, lo: turned ? top : 0, hi: turned ? 0 : top }); raw(pin); }
  if (p.type === 'ldr' || p.type === 'thermistor') raw(direct(p, '1') ?? direct(p, '2'));
  if (p.type === 'lm35') list.push({ key: 'temp', what: TEMP[1], pin: pinOf(p, 'VOUT'), lm35: true });
  if (p.type === 'hcsr04') list.push({ key: 'cm', what: 'distance cm', pin: pinOf(p, 'TRIG'), echo: pinOf(p, 'ECHO'), sonar: true });
  for (const [key, what] of pick(CLIMATE, p.type) || []) list.push({ key, what, climate: true, pin: p.type.startsWith('dht') ? pinOf(p, 'DATA') : null, i2c: !p.type.startsWith('dht') });
  return list;
}

function abilities(p, b, find) {
  const { pinOf } = find, out = [], add = (key, name, can) => out.push({ key: p.id + key, id: p.id, type: p.type, label: p.label + name, ...can });
  for (const [pin, key, name, low] of pick(SWITCHED, p.type) || []) add(key, name, { switch: { pin: pinOf(p, pin), low } });
  if (p.type === 'led') { const plus = pinOf(p, 'ANODE'), pin = plus ?? pinOf(p, 'CATHODE'), how = { pin, low: plus === null && pin !== null }; add('', '', { switch: how, dim: how }); }
  if (pick(SOUNDERS, p.type)) add('', '', { tone: { pin: pinOf(p, SOUNDERS[p.type]) } });
  if (p.type.startsWith('servo')) add('', '', { servo: { pin: pinOf(p, 'SIG') } });
  if (p.type === 'rgb_led') add('', '', { colour: { pins: ['R', 'G', 'B'].map(n => pinOf(p, n)) } });
  if (p.type === 'ws2812' || p.type === 'neopixel_ring') { const strip = { pin: pinOf(p, 'DIN'), count: Math.min(144, +(/\d+/.exec(p.label) || [p.type === 'ws2812' ? STRIP_LEDS : RING_LEDS])[0] || 1) }; add('', '', { colour: { strip }, strip }); }
  for (const [side, a, c, en] of pick(DRIVERS, p.type) || []) add(`#${side}`, ` motor ${side}`, { motor: { a: pinOf(p, a), b: pinOf(p, c), en: pinOf(p, en), stby: p.type === 'tb6612' ? pinOf(p, 'STBY') : null } });
  if (pick(DISPLAYS, p.type)) add('', '', { display: DISPLAYS[p.type] });
  const c = pick(CONTACTS, p.type), s = pick(SIGNALS, p.type), read = readings(p, b, find);
  const is = c ? contact(p, c, find) : s ? { verb: s[1], pin: pinOf(p, s[0]), low: s[2], mode: 'INPUT' } : null;
  if (is || read.length) add('', '', { ...(is && { is }), ...(read.length && { read }) });
  return out;
}

/** Everything the blocks need to know about a board: {board, profile, list, pins, sda, scl}. */
export function describe(board) {
  const b = new Bench(board), find = finder(b), list = b.parts.filter(p => p !== b.board).flatMap(p => abilities(p, b, find));
  return { board: b.board && { id: b.board.id, label: b.board.label }, profile: b.profile, list,
    pins: [...b.numbered.keys()].sort((x, y) => x - y).map(n => ({ num: n, name: b.pinName(n) })),
    bus: id => { const p = b.byId.get(id); return [find.direct(p, 'SDA'), find.direct(p, 'SCL')]; } };
}

/** The choices of a dropdown: [text, value] for every part that can do `kind`. */
export function choices(dev, kind) {
  const { list, pins, profile } = dev, pin = ok => pins.filter(p => ok(p.num)).map(p => [p.name, String(p.num)]);
  if (kind === 'pin') return pin(() => true);
  if (kind === 'pwm') return pin(n => !profile.pwm || profile.pwm.has(n));
  if (kind === 'adc') return pin(n => profile.adc.has(n));
  if (kind === 'is') return list.filter(d => d.is).map(d => [`${d.label} ${d.is.verb}`, d.key]);
  if (kind === 'read') return list.filter(d => d.read).flatMap(d => d.read.map(r => [`${d.label} ${r.what}`, `${d.key}|${r.key}`]));
  return list.filter(d => d[kind]).map(d => [d.label, d.key]);
}
