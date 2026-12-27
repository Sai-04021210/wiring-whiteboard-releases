// What each microcontroller board can do: voltage, number sizes, pins, and which pin is which number.
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const analog = (first, n) => Object.fromEntries(range(0, n - 1).map(i => [`A${i}`, first + i]));

const AVR = { small: true, ram: 2048, v: 5, adcBits: 10, maxmA: 40, loopCost: 5, defines: ['ARDUINO', '__AVR__', 'ARDUINO_ARCH_AVR'], pwm: [3, 5, 6, 9, 10, 11] };
const ESP32 = { small: false, ram: 320000, v: 3.3, adcBits: 12, maxmA: 40, loopCost: 5, defines: ['ARDUINO', 'ESP32', 'ARDUINO_ARCH_ESP32'] };
const ESP8266 = { small: false, ram: 80000, v: 3.3, adcBits: 10, maxmA: 12, loopCost: 5, defines: ['ARDUINO', 'ESP8266', 'ARDUINO_ARCH_ESP8266'], A: { A0: 17 }, adc: [17], i2c: [4, 5], led: 2, ledLow: true,
  D: { D0: 16, D1: 5, D2: 4, D3: 0, D4: 2, D5: 14, D6: 12, D7: 13, D8: 15 } };
const PICO = { small: false, ram: 264000, v: 3.3, adcBits: 10, maxmA: 12, loopCost: 5, defines: ['ARDUINO', 'PICO_RP2040', 'ARDUINO_ARCH_RP2040'], A: analog(26, 3), adc: [26, 27, 28], i2c: [4, 5], led: 25 };

const BOARDS = {
  uno: { ...AVR, A: analog(14, 6), i2c: [18, 19], led: 13, irq: { 2: 0, 3: 1 } },
  nano: { ...AVR, A: analog(14, 8), i2c: [18, 19], led: 13, irq: { 2: 0, 3: 1 } },
  pro_mini: { ...AVR, A: analog(14, 6), i2c: [18, 19], led: 13, irq: { 2: 0, 3: 1 } },
  mega: { ...AVR, ram: 8192, A: analog(54, 16), i2c: [20, 21], led: 13, irq: { 2: 0, 3: 1, 21: 2, 20: 3, 19: 4, 18: 5 }, pwm: [...range(2, 13), 44, 45, 46] },
  leonardo: { ...AVR, ram: 2560, A: analog(18, 6), i2c: [2, 3], led: 13, irq: { 3: 0, 2: 1, 0: 2, 1: 3, 7: 4 }, pwm: [3, 5, 6, 9, 10, 11, 13] },
  esp32: { ...ESP32, A: { A0: 36, A3: 39, A4: 32, A5: 33, A6: 34, A7: 35 }, adc: [0, 2, 4, 12, 13, 14, 15, 25, 26, 27, ...range(32, 39)], inputOnly: [34, 35, 36, 39], i2c: [21, 22], led: 2 },
  esp32s3: { ...ESP32, A: analog(1, 20), adc: range(1, 20), i2c: [8, 9], led: null },
  esp32c3: { ...ESP32, A: analog(0, 6), adc: range(0, 5), i2c: [8, 9], led: 8, ledLow: true },
  esp8266: ESP8266, d1mini: ESP8266, esp01: { ...ESP8266, A: {}, adc: [], i2c: [0, 2] },
  pico: PICO, pico_w: { ...PICO, led: 64 },
};

export const isBoard = type => Object.hasOwn(BOARDS, type);

/** The profile of a board, with the names a sketch may use for its pins. */
export function boardProfile(type, label) {
  const b = BOARDS[type]; if (!b) return null;
  const [sda, scl] = b.i2c;
  return { ...b, type, name: label, adc: new Set(b.adc || Object.values(b.A)), pwm: b.pwm && new Set(b.pwm), inputOnly: new Set(b.inputOnly),
    constants: { ...b.A, ...b.D, SDA: sda, SCL: scl, ...(b.led === null ? {} : { LED_BUILTIN: b.led }) } };
}

/** What a pin on the drawing is: {num}, {rail:'5V'|'3V3'|'GND'} or {}. `names` are the pin's names. */
export function pinRole(profile, names) {
  const has = re => names.map(n => re.exec(n)).find(Boolean);
  if (has(/^A?GND$/)) return { rail: 'GND' };
  if (has(/^(3V3|3\.3V|ADC_VREF)$/)) return { rail: '3V3' };
  if (has(/^(5V|VBUS|VSYS)$/) || (profile.v < 5 && has(/^VIN$/))) return { rail: '5V' };
  if (has(/^IOREF$/) || (profile.type === 'pro_mini' && has(/^VCC$/))) return { rail: profile.v === 5 ? '5V' : '3V3' };
  const io = has(/^(?:GPIO|GP|IO)(\d+)$/); if (io) return { num: +io[1] };
  const a = has(/^A\d+$/); if (a && a[0] in profile.A) return { num: profile.A[a[0]] };
  const d = has(/^D(\d+)$/); if (d) return { num: profile.D?.[d[0]] ?? +d[1] };
  if (has(/^SDA$/)) return { num: profile.i2c[0] };
  if (has(/^SCL$/)) return { num: profile.i2c[1] };
  return {};
}
