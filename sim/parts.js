// How each part behaves. A model has
//   init(label)       its starting state (controls live here too)
//   ctl               sliders and switches: {key,label,min,max,step,unit}, log: true for a log slider, on: true for a switch
//   tap               'hold' (push button) or 'flip' (switch): what a tap on the part does to state.on
//   pow               [plus, minus, min volts, max volts, mA]; state.live tells whether it runs
//   build(c, s)       adds its elements; c.R/D/V/S take pin names
//   after(c, s)       reads the result; returns true when that changes the circuit (a relay clicks)
//   watch, edge       a pin whose fast changes matter, and what then happens
//   frame(s, dt, b)   movement over time
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const logMix = (a, b, f) => a * (b / a) ** f;

/** Reads "220 Ω", "4.7k", "10 kohm" or "9 V" out of a label. */
export function ohmsIn(label) { const m = /(\d+(?:[.,]\d+)?)\s*([kKmM]?)\s*(?:Ω|ohms?|R\b|$|\s)/i.exec(label || ''); return m && (m[2] || /Ω|ohm|\dR\b/i.test(label)) ? parseFloat(m[1].replace(',', '.')) * ({ k: 1e3, m: 1e6 }[m[2].toLowerCase()] || 1) : null; }
export function voltsIn(label) { const m = /(\d+(?:[.,]\d+)?)\s*V\b/i.exec(label || ''); return m ? parseFloat(m[1].replace(',', '.')) : null; }

const LED_COLOURS = [['blue', '#3b82ff', 3], ['green', '#2ee65a', 2.1], ['yellow', '#ffd21f', 2], ['amber', '#ffae1f', 2], ['orange', '#ff8a1f', 2], ['white', '#f4f8ff', 3], ['red', '#ff2a1a', 1.9]];
const ledColour = label => LED_COLOURS.find(([n]) => new RegExp(`\\b${n}\\b`, 'i').test(label || '')) || LED_COLOURS.at(-1);
const glow = i => (i > 1e-4 ? clamp((i / 0.012) ** 0.5, 0.08, 1) : 0);
export const LED_MAX = 0.03;

const slider = (key, label, min, max, step, unit) => ({ key, label, min, max, step, unit });
const flip = (key, label) => ({ key, label, on: true });

/* ---- families ---- */
const load = (a, b, r, volts, kind) => ({ kind, init: () => ({ speed: 0, turn: 0 }), build: c => c.R(a, b, r, 'i'), after: (c, s) => { s.speed = clamp(c.across(a, b) / volts, -1.5, 1.5); if (Math.abs(s.speed) < 0.15) s.speed = 0; }, frame: (s, dt) => { s.turn = (s.turn + s.speed * dt * 0.7) % 360; } });
const supply = v => ({ ctl: [slider('volts', 'Voltage', 1, 24, 0.1, 'V')], init: l => ({ volts: voltsIn(l) || v }), build: (c, s) => c.V('+', '-', s.volts, 0.2, 'i') });
const twoWay = { tap: 'flip', init: () => ({ on: false }), build: (c, s) => c.R('COM', s.on ? '2' : '1', 0.05) };
const contact = tap => ({ tap, init: () => ({ on: false }), build: (c, s) => { if (s.on) c.R('1', '2', 0.05); } });
const wire = (a, b, r) => ({ init: () => ({}), build: c => c.R(a, b, r) });
const idle = { init: () => ({}), build: () => {} };
/** A sensor board: analog output as a share of its supply, digital output 0 or 1. */
const sensor = (pow, ctl, start, { ao, share, dout, digital }) => ({
  pow, ctl, init: () => ({ ...start }),
  build: (c, s) => { if (!s.live) return; if (ao) c.V(ao, pow[1], clamp(share(s, s.volts), 0, 1) * s.volts, 1000); if (dout) c.V(dout, pow[1], digital(s) ? s.volts : 0, 1000); },
});
const VG = (min, max, mA) => ['VCC', 'GND', min, max, mA];
const percent = (key, label) => [slider(key, label, 0, 100, 1, '%')];
const trip = (key, label, low, name) => sensor(VG(3, 5.5, 10), [flip(key, label)], { [key]: false }, { dout: name, digital: s => (low ? !s[key] : s[key]) });

/** Motor drivers: each output is joined to plus or minus by its input, while enabled. */
const bridge = (pow, motor, sides) => ({
  pow, init: () => ({}),
  build: (c, s) => { if (!s.live) return; const gnd = c.pin(pow[1]);
    for (const [input, out, enables] of sides) {
      const high = (V, name) => V[c.pin(name)] - V[gnd] > 1.5, on = V => enables.every(e => !c.wired(e) || high(V, e));
      c.S(motor, out, 1.5, V => on(V) && high(V, input)); c.S(out, pow[1], 1.5, V => on(V) && !high(V, input));
    } },
});
const regulator = (inp, gnd, out, volts, drop) => ({ init: () => ({ on: false }), build: (c, s) => { if (s.on) c.V(out, gnd, volts, 0.2); }, after: (c, s) => { const on = c.across(inp, gnd) > volts + drop; const was = s.on; s.on = on; return on !== was; } });
const strip = { pow: ['5V', 'GND', 3.5, 5.5, 60], init: () => ({ px: [] }), build: () => {}, after: (c, s) => { if (!s.live) s.px = []; } };
const servo = { pow: ['V+', 'GND', 4, 7.2, 60], init: () => ({ angle: 90 }), build: () => {}, frame: (s, dt, b, p) => { const us = s.live ? b.servoPulse(p) : null; if (us == null) return; const want = clamp(((us - 544) / 1856) * 180, 0, 180), step = 0.4 * dt; s.angle += clamp(want - s.angle, -step, step); } };
const sounder = (a, b, r, active) => ({ init: () => ({ hz: 0 }), build: c => c.R(a, b, r, 'i'), after: (c, s) => { const v = c.peak(a, b), hz = c.toneOn(a); s.hz = v < 1.5 ? 0 : hz || (active ? 2300 : 0); } });
const relayOf = (channels, low) => ({
  pow: VG(4, 6, 20), init: () => ({ on: channels.map(() => false) }),
  build: (c, s) => channels.forEach(([, com, no, nc], i) => { c.R(com, s.on[i] ? no : nc, 0.05); if (s.on[i]) c.R('VCC', 'GND', 70); }),
  after: (c, s) => { let clicked = false; channels.forEach(([input], i) => { const v = c.volts(input, 'GND'), on = !!s.live && c.wired(input) && (low ? v < 1.5 && c.driven(input) : v > 2); if (on !== s.on[i]) { s.on[i] = on; clicked = true; } }); return clicked; },
});
const lcd = (rows, cols) => ({ pow: VG(4.5, 5.5, 25), addr: 0x27, rows, cols, init: () => ({ text: Array.from({ length: rows }, () => new Array(40).fill(32)), light: false, on: false, glyphs: [] }), build: () => {}, after: (c, s) => { if (!s.live) { s.on = s.light = false; } } });
const oled = { pow: VG(3, 5.5, 20), addr: 0x3c, init: () => ({ px: null, invert: false }), build: () => {}, after: (c, s) => { if (!s.live) s.px = null; } };
const TEMP = slider('temp', 'Temperature', -20, 60, 0.1, '°C'), HUM = slider('hum', 'Humidity', 0, 100, 1, '%'), PRESS = slider('press', 'Air pressure', 950, 1050, 1, 'hPa');
const dht = start => ({ pow: VG(3, 5.5, 2), ctl: [TEMP, HUM], init: () => ({ ...start }), build: (c, s) => { if (s.live) c.R('DATA', 'VCC', 10000); } });
const ECHO_DELAY = 460, US_PER_CM = 58.3, NO_ECHO = 38000;

export const MODELS = {
  /* passive */
  resistor: { ctl: [{ ...slider('ohms', 'Resistance', 10, 1000000, 1, 'Ω'), log: true }], init: l => ({ ohms: ohmsIn(l) || 220 }), build: (c, s) => c.R('1', '2', s.ohms) },
  diode: { init: () => ({}), build: c => c.D('A', 'K', 0.7, 0.1) }, zener: { init: () => ({}), build: c => c.D('A', 'K', 0.7, 0.1) },
  fuse: wire('1', '2', 0.05), inductor: wire('1', '2', 1), cap_cer: idle, cap_el: idle,
  npn: { init: () => ({}), build: c => { c.D('B', 'E', 0.7, 50); c.S('C', 'E', 0.5, V => V[c.pin('B')] - V[c.pin('E')] > 0.68); } },
  pnp: { init: () => ({}), build: c => { c.D('E', 'B', 0.7, 50); c.S('E', 'C', 0.5, V => V[c.pin('E')] - V[c.pin('B')] > 0.68); } },
  mosfet: { init: () => ({}), build: c => { c.D('S', 'D', 0.8, 0.1); c.S('D', 'S', 0.05, V => V[c.pin('G')] - V[c.pin('S')] > 2); } },
  /* light and sound */
  led: { init: l => { const [, colour, vf] = ledColour(l); return { colour, vf, glow: 0, burnt: false }; }, build: (c, s) => { if (!s.burnt) c.D('ANODE', 'CATHODE', s.vf, 8, 'i'); }, after: (c, s) => { s.i = c.current('i'); s.glow = glow(s.i); s.back = c.across('ANODE', 'CATHODE') < -1.5; } },
  rgb_led: { init: () => ({ rgb: [0, 0, 0] }), build: c => { c.D('R', 'GND', 2, 8, 'R'); c.D('G', 'GND', 3, 8, 'G'); c.D('B', 'GND', 3, 8, 'B'); }, after: (c, s) => { s.rgb = ['R', 'G', 'B'].map(k => glow(c.current(k))); s.i = Math.max(...['R', 'G', 'B'].map(k => c.current(k))); } },
  seg7: { init: () => ({ seg: [] }), build: c => { for (const k of SEGMENTS) c.D(k, 'COM', 1.9, 8, k); }, after: (c, s) => { s.seg = SEGMENTS.map(k => glow(c.current(k))); s.i = Math.max(...SEGMENTS.map(k => c.current(k))); } },
  laser: { init: () => ({ glow: 0 }), build: c => c.R('S', 'GND', 200, 'i'), after: (c, s) => { s.glow = glow(c.current('i')); } },
  ws2812: strip, neopixel_ring: strip,
  buzzer: sounder('POS', 'NEG', 200, true), piezo: sounder('+', '-', 10000, false), speaker: sounder('+', '-', 100, false),
  buzzer_mod: { pow: VG(3, 5.5, 5), init: () => ({ hz: 0 }), build: () => {}, after: (c, s) => { s.hz = s.live && c.peak('IO', 'GND') > 2 ? c.toneOn('IO') || 2300 : 0; } },
  /* buttons and knobs */
  button: contact('hold'), reed: contact('flip'), tilt: contact('flip'), slide_sw: twoWay, toggle: twoWay,
  pot: { ctl: percent('pos', 'Knob'), init: () => ({ pos: 50 }), build: (c, s) => { c.R('P1', 'WIPER', 20 + 100 * s.pos); c.R('WIPER', 'P3', 20 + 100 * (100 - s.pos)); } },
  joystick: { pow: ['+5V', 'GND', 3, 5.5, 1], tap: 'hold', ctl: [slider('x', 'Left – right', 0, 100, 1, '%'), slider('y', 'Up – down', 0, 100, 1, '%')], init: () => ({ x: 50, y: 50, on: false }), build: (c, s) => { for (const [k, v] of [['VRX', s.x], ['VRY', s.y]]) { c.R('+5V', k, 20 + 100 * (100 - v)); c.R(k, 'GND', 20 + 100 * v); } if (s.on) c.R('SW', 'GND', 0.05); } },
  touch: { ...sensor(VG(2, 5.5, 1), [], { on: false }, { dout: 'SIG', digital: s => s.on }), tap: 'hold' },
  /* sensors */
  ldr: { ctl: percent('light', 'Light'), init: () => ({ light: 60 }), build: (c, s) => c.R('1', '2', logMix(200000, 300, s.light / 100)) },
  thermistor: { ctl: [TEMP], init: () => ({ temp: 25 }), build: (c, s) => c.R('1', '2', 10000 * Math.exp(3950 * (1 / (s.temp + 273.15) - 1 / 298.15))) },
  soil: { ...sensor(VG(3, 5.5, 10), percent('wet', 'Soil moisture'), { wet: 30 }, { ao: 'AOUT', share: s => 0.92 - 0.0062 * s.wet, dout: 'DOUT', digital: s => s.wet < 50 }), frame: (s, dt, b) => { if (b.pumping()) s.wet = Math.min(100, s.wet + dt * 0.006); } },
  hcsr04: { pow: VG(4.5, 5.5, 15), ctl: [slider('cm', 'Distance', 2, 400, 1, 'cm')], init: () => ({ cm: 80, echo: false, up: null }), watch: 'TRIG',
    build: (c, s) => { if (s.live) c.V('ECHO', 'GND', s.echo ? s.volts : 0, 100); c.R('TRIG', 'GND', 100000); },
    edge: (s, high, rt, changed) => { if (!s.live) return; if (high) { s.up = rt.t; return; } if (s.up === null || rt.t - s.up < 8 || s.busy) return; s.up = null; s.busy = true; const at = rt.t + ECHO_DELAY; rt.at(at, () => { s.echo = true; changed(); }); rt.at(at + (s.cm >= 400 ? NO_ECHO : s.cm * US_PER_CM), () => { s.echo = s.busy = false; changed(); }); } },
  pir: sensor(VG(4.5, 12, 1), [flip('motion', 'Movement')], { motion: false }, { dout: 'OUT', digital: s => s.motion }),
  dht22: dht({ temp: 23.4, hum: 55 }), dht11: dht({ temp: 23, hum: 55 }),
  bme280: { pow: VG(3, 5.5, 1), addr: 0x76, ctl: [TEMP, HUM, PRESS], init: () => ({ temp: 23.4, hum: 55, press: 1013 }), build: () => {} },
  bmp280: { pow: VG(3, 5.5, 1), addr: 0x76, ctl: [TEMP, PRESS], init: () => ({ temp: 23.4, press: 1013 }), build: () => {} },
  lm35: sensor(VG(4, 20, 1), [{ ...TEMP, min: 2, max: 100 }], { temp: 23.4 }, { ao: 'VOUT', share: (s, v) => (s.temp * 0.01) / v }),
  mq2: sensor(VG(4.5, 5.5, 150), percent('gas', 'Gas'), { gas: 10 }, { ao: 'AOUT', share: s => 0.05 + s.gas * 0.009, dout: 'DOUT', digital: s => s.gas < 50 }),
  mq135: sensor(VG(4.5, 5.5, 150), percent('gas', 'Bad air'), { gas: 10 }, { ao: 'AOUT', share: s => 0.05 + s.gas * 0.009, dout: 'DOUT', digital: s => s.gas < 50 }),
  ldr_module: sensor(VG(3, 5.5, 1), percent('light', 'Light'), { light: 60 }, { ao: 'AO', share: s => 1 - s.light * 0.0095, dout: 'DO', digital: s => s.light < 50 }),
  flame: sensor(VG(3, 5.5, 5), percent('fire', 'Flame'), { fire: 0 }, { ao: 'AO', share: s => 1 - s.fire * 0.0095, dout: 'DO', digital: s => s.fire < 50 }),
  rain: sensor(VG(3, 5.5, 5), percent('wet', 'Rain'), { wet: 0 }, { ao: 'AO', share: s => 1 - s.wet * 0.0085, dout: 'DO', digital: s => s.wet < 50 }),
  sound: sensor(VG(3, 5.5, 5), percent('loud', 'Loudness'), { loud: 10 }, { ao: 'AO', share: s => 0.5 + s.loud * 0.0045, dout: 'DO', digital: s => s.loud > 50 }),
  line_tracker: sensor(VG(3, 5.5, 20), percent('dark', 'Darkness below'), { dark: 0 }, { ao: 'AO', share: s => 0.05 + s.dark * 0.009, dout: 'DO', digital: s => s.dark > 50 }),
  water_level: sensor(VG(3, 5.5, 5), percent('deep', 'Water level'), { deep: 0 }, { ao: 'S', share: s => s.deep * 0.006 }),
  ir_obstacle: trip('near', 'Something in front', true, 'OUT'), hall: trip('magnet', 'Magnet near', true, 'DO'),
  /* displays */
  oled_i2c: oled, oled_13: oled, lcd_i2c: lcd(2, 16), lcd2004_i2c: lcd(4, 20),
  /* things that move */
  servo, servo_mg996r: servo, motor: load('M+', 'M-', 25, 5, 'motor'), fan: load('+', '-', 60, 5, 'motor'), vib_motor: load('+', '-', 50, 3, 'motor'), pump: load('+', '-', 25, 5, 'pump'), solenoid: load('+', '-', 20, 5, 'pull'),
  relay: relayOf([['IN', 'COM', 'NO', 'NC']], false), relay2: relayOf([['IN1', 'COM1', 'NO1', 'NC1'], ['IN2', 'COM2', 'NO2', 'NC2']], true),
  mosfet_mod: { init: () => ({}), build: c => { c.R('VIN', 'V+', 0.05); c.S('V-', 'GND', 0.1, V => V[c.pin('SIG')] - V[c.pin('GND')] > 2); } },
  l298n: bridge(['12V', 'GND', 5, 35, 20], '12V', [['IN1', 'OUT1', ['ENA']], ['IN2', 'OUT2', ['ENA']], ['IN3', 'OUT3', ['ENB']], ['IN4', 'OUT4', ['ENB']]]),
  l9110s: bridge(VG(2.5, 12, 2), 'VCC', [['A-IA', 'MA1', []], ['A-IB', 'MA2', []], ['B-IA', 'MB1', []], ['B-IB', 'MB2', []]]),
  tb6612: bridge(VG(2.7, 5.5, 2), 'VM', [['AIN1', 'AO1', ['PWMA', 'STBY']], ['AIN2', 'AO2', ['PWMA', 'STBY']], ['BIN1', 'BO1', ['PWMB', 'STBY']], ['BIN2', 'BO2', ['PWMB', 'STBY']]]),
  /* power */
  battery: supply(3.7), lipo: supply(3.7), battery9v: supply(9), aa_pack: supply(6), barrel_jack: supply(9), solar: supply(5),
  usb_breakout: { init: () => ({}), build: c => c.V('VBUS', 'GND', 5, 0.2, 'i') }, mb102: { init: () => ({}), build: c => { c.V('5V', 'GND', 5, 0.2, 'i'); c.V('3V3', 'GND', 3.3, 0.2, 'j'); } },
  reg7805: regulator('IN', 'GND', 'OUT', 5, 1.5), ams1117: regulator('VIN', 'GND', 'VOUT', 3.3, 1),
};
const SEGMENTS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'DP'];
