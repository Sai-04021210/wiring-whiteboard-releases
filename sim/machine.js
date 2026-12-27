// The microcontroller: its clock, pins, interrupts and serial port, running a compiled sketch.
// Time is simulated in microseconds, so the same sketch always behaves the same.
import { compile } from './compile.js';
import { SketchError } from './lexer.js';
import { CLASSES, newObject } from './libraries.js';

const SLICE = 2000, NO_INTERRUPT = -1, MAX_WAITING = 32;
const HIGH_SHARE = 0.5, IO_COST = 4, ADC_COST = 100;

export class Machine {
  constructor(bench, { now = () => performance.now(), onSerial = () => {} } = {}) {
    Object.assign(this, { bench, now, onSerial, board: bench.profile, t: 0, stop: 0, wake: 0, line: 0, pins: new Map(), events: [], objects: new Map(), channels: new Map(), warnings: new Map(),
      irqs: new Map(), waiting: [], irqOff: false, adcBits: bench.profile.adcBits, pwmBits: 8, bus: [...bench.profile.i2c], error: null, seedState: 1 });
    bench.rt = this; bench.touch();
  }
  load(src) { this.program = compile(src, this.board, this); this.main = this.program.main(); }
  /** The board was rewired while running. */
  rewire(bench) { bench.rt = this; this.bench = bench; bench.touch(); this.levels(); }

  /* ---- running ---- */
  /** Runs until the simulated time `target` (µs) or until `wallMs` is used up. Returns false when it could not keep up. */
  run(target, wallMs = Infinity) {
    const from = this.now();
    try {
      while (this.t < target && !this.error) {
        while (this.events.length && this.events[0].at <= this.t) { this.events.shift().go(); this.levels(); }
        if (this.waiting.length && !this.irqOff) { this.program.interrupt(this.waiting.shift()); continue; }
        const next = this.events[0]?.at ?? Infinity;
        if (this.wake > this.t) { this.t = Math.min(this.wake, target, next); if (this.wake > this.t) continue; }
        this.stop = Math.min(target, next, this.t + SLICE);
        this.main.next();
        if (this.now() - from > wallMs) return false;
      }
    } catch (e) { this.fail(e); }
    return true;
  }
  fail(e) {
    if (e instanceof SketchError) this.error = { text: e.message, line: e.line };
    else if (e instanceof RangeError) this.error = { text: /call stack/i.test(e.message) ? 'The functions call each other too deeply' : e.message, line: this.line };
    else { this.error = { text: `The simulator itself failed: ${e.message}`, line: this.line }; }
  }
  *sleep(us) { this.wake = this.t + us; while (this.t < this.wake) yield; }
  at(at, go) { const e = { at, go }; let i = this.events.length; while (i && this.events[i - 1].at > at) i--; this.events.splice(i, 0, e); return e; }

  /* ---- pins ---- */
  pin(n) { let s = this.pins.get(n); if (!s) this.pins.set(n, s = { mode: 0, level: 0, duty: null, hz: 0, us: null, set: false }); return s; }
  exists(n) { if (this.bench.hasPin(n)) return true; this.warn(`nopin-${n}`, `${this.board.name} has no pin ${n}.`); return false; }
  pinMode(n, mode) {
    if (!this.exists(n)) return;
    if (this.board.inputOnly.has(n) && mode !== 0) { this.warn(`inonly-${n}`, `Pin ${n} on ${this.board.name} can only read${mode === 1 ? ', it cannot be an output' : ' and has no pull-up inside. Add a 10 kΩ resistor'}.`); mode = 0; }
    const s = this.pin(n), keep = mode === 1 && s.mode === 1; s.mode = mode; s.set = true; if (!keep) { s.duty = null; s.hz = 0; s.us = null; if (this.board.small) s.level = mode === 2 ? 1 : mode === 1 ? s.level : 0; }
    this.t += IO_COST; this.changed(n);
  }
  digitalWrite(n, v) {
    this.t += IO_COST; if (!this.exists(n)) return;
    const s = this.pin(n), level = v ? 1 : 0;
    if (s.mode !== 1) {
      this.warn(`mode-${n}`, `Pin ${this.bench.pinName(n)} is written to, but the sketch never says pinMode(${n}, OUTPUT).`);
      if (this.board.small) s.mode = level ? 2 : 0; // on these chips that switches the pull-up
      s.level = level; this.changed(n); return;
    }
    if (s.level === level && s.duty === null && !s.hz && !s.us) return;
    s.level = level; s.duty = null; s.hz = 0; s.us = null; this.changed(n);
  }
  digitalRead(n) {
    this.t += IO_COST; if (!this.exists(n)) return 0;
    const s = this.pins.get(n), v = this.bench.pinVolts(n);
    if (v === null) { if (s?.mode === 1) return s.level; this.warn(`float-${n}`, `Pin ${this.bench.pinName(n)} is not held by anything, so it reads random values. Check the wire, or use INPUT_PULLUP.`); return Math.random() < 0.5 ? 1 : 0; }
    return v > this.board.v * HIGH_SHARE ? 1 : 0;
  }
  analogRead(n) {
    this.t += ADC_COST;
    if (this.board.small && n < 14 && n < Object.keys(this.board.A).length) n += this.board.A.A0;
    if (this.board.type.includes('8266') && n === 0) n = 17;
    if (!this.board.adc.has(n)) { this.warn(`adc-${n}`, `Pin ${n} on ${this.board.name} cannot measure voltages. analogRead() needs one of the analog pins.`); return 0; }
    const full = 2 ** this.adcBits - 1, v = this.bench.pinVolts(n);
    if (v === null) { this.warn(`afloat-${n}`, `Pin ${this.bench.pinName(n)} is not connected to anything, so analogRead() gives random values.`); return Math.floor(full * (0.2 + 0.4 * Math.random())); }
    return Math.max(0, Math.min(full, Math.round((v / this.board.v) * full)));
  }
  analogWrite(n, v) {
    this.t += IO_COST; if (!this.exists(n)) return;
    if (this.board.pwm && !this.board.pwm.has(n)) { this.warn(`pwm-${n}`, `Pin ${n} on ${this.board.name} has no PWM, so analogWrite() only switches it on or off. PWM pins: ${[...this.board.pwm].join(', ')}.`); this.pin(n).mode = 1; this.digitalWrite(n, v >= 128); return; }
    this.setPwm(n, v / (2 ** this.pwmBits - 1));
  }
  setPwm(n, share) { if (!this.exists(n)) return; if (this.board.inputOnly.has(n)) return this.pinMode(n, 1); const s = this.pin(n), d = Math.max(0, Math.min(1, share)); if (s.mode === 1 && s.duty === d && !s.hz) return; Object.assign(s, { mode: 1, duty: d, level: d >= 0.5 ? 1 : 0, hz: 0, us: null }); this.changed(n); }
  ledc(c) { if (!this.channels.has(c)) this.channels.set(c, {}); return this.channels.get(c); }
  tone(n, hz, ms) { if (!this.exists(n)) return; const s = this.pin(n); if (!hz) return this.noTone(n); Object.assign(s, { mode: 1, duty: 0.5, hz, us: null }); s.toneId = (s.toneId || 0) + 1; const id = s.toneId; if (ms) this.at(this.t + ms * 1000, () => { if (s.toneId === id) this.noTone(n); }); this.changed(n); }
  noTone(n) { const s = this.pins.get(n); if (!s?.hz) return; s.toneId++; Object.assign(s, { hz: 0, duty: null, level: 0 }); this.changed(n); }
  servo(n, us) { if (!this.exists(n)) return; Object.assign(this.pin(n), { mode: 1, us, duty: us ? us / 20000 : null, hz: 0, level: 0 }); this.bench.touch(); }
  changed(n) { this.bench.edge(n); this.levels(); }

  *pulseIn(n, want, timeout) {
    const end = this.t + timeout, is = () => { const v = this.bench.pinVolts(n); return v !== null && +(v > this.board.v * HIGH_SHARE) === +!!want; };
    if (!this.exists(n)) return 0;
    const until = function* (rt, state) { while (is() !== state) { if (rt.t >= end) return false; const next = rt.events[0]?.at ?? Infinity; rt.wake = Math.min(end, Math.max(rt.t + 1, next)); yield; } return true; };
    if (!(yield* until(this, false)) || !(yield* until(this, true))) { if (this.bench.pinVolts(n) === null) this.warn(`pulse-${n}`, `pulseIn() listens on pin ${this.bench.pinName(n)}, but nothing is connected there.`); return 0; }
    const from = this.t;
    return (yield* until(this, false)) ? Math.round(this.t - from) : 0;
  }

  /* ---- interrupts ---- */
  interruptOf(n) { return this.board.irq ? this.board.irq[n] ?? NO_INTERRUPT : n; }
  attachInterrupt(num, fn, mode) {
    const n = this.board.irq ? Number(Object.keys(this.board.irq).find(k => this.board.irq[k] === num) ?? NO_INTERRUPT) : num;
    if (n < 0) { this.warn(`irq-${num}`, `That pin on ${this.board.name} has no interrupt. Use pin ${Object.keys(this.board.irq).join(' or ')}.`); return; }
    this.irqs.set(n, { fn, mode, last: this.level(n) });
  }
  detachInterrupt(num) { const n = this.board.irq ? Number(Object.keys(this.board.irq).find(k => this.board.irq[k] === num)) : num; this.irqs.delete(n); }
  level(n) { const v = this.bench.pinVolts(n); return v === null ? null : v > this.board.v * HIGH_SHARE ? 1 : 0; }
  /** Something outside changed: queue interrupts for pins that flipped. */
  levels() { for (const [n, q] of this.irqs) { const v = this.level(n); if (v === null || v === q.last) continue; const hit = q.last !== null && (q.mode === 1 || (q.mode === 3 ? v === 1 : v === 0)); q.last = v; if (hit && this.waiting.length < MAX_WAITING) this.waiting.push(q.fn); } }

  /* ---- libraries ---- */
  object(name) { if (!this.objects.has(name)) this.objects.set(name, newObject(name)); return this.objects.get(name); }
  make(name, args, types) { return CLASSES[name].make?.f(args, types) ?? {}; }
  setI2c(sda, scl) { this.bus = [sda ?? this.bus[0], scl ?? this.bus[1]]; }
  i2cAt(addr) { return this.bench.i2cAt(addr, this.bus); }
  i2c(types, addr, label) { const r = this.bench.i2c(types, addr, label, this.bus); if (r.why) this.warn(`i2c-${types[0]}`, r.why, r.part); return r.why ? null : this.handle(r.part); }
  /** Keeps working after a rewire: looks the part up again each time. */
  handle(p) { const rt = this, { id } = p; return { get live() { const q = rt.bench.byId.get(id); rt.bench.settle(); return !!q?.live && rt.bench.onBus(q, rt.bus); }, get state() { return rt.bench.byId.get(id).state; } }; }
  onPin(n, name, types) { return this.bench.onPin(n, name, types); }
  serialOut(o, s) {
    if (o.name !== 'Serial') return;
    if (!o.open) { this.warn('serial', 'The sketch prints before Serial.begin(…), so nothing appears.'); return; }
    this.t += s.length;
    this.onSerial(s);
  }
  serialIn(s) { const o = this.object('Serial'); if (o.open) o.rx = (o.rx + s).slice(-1024); }
  warn(id, text, part) { if (!this.warnings.has(id)) this.warnings.set(id, { id, text, part, bad: true }); }

  /* ---- chance: the small boards repeat the same numbers after every restart, like the real ones ---- */
  random() { if (!this.board.small) return Math.random(); this.seedState = (this.seedState * 16807) % 2147483647; return this.seedState / 2147483647; }
  seed(s) { if (s) this.seedState = s % 2147483647 || 1; }
}
