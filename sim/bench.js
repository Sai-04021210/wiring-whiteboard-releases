// The bench: the board's parts and wires as one live circuit, with the microcontroller's pins driving it.
import { solve, connected } from './circuit.js';
import { MODELS, LED_MAX } from './parts.js';
import { boardProfile, isBoard, pinRole } from './boards.js';

const PIN_OHMS = 25, PULL_OHMS = 35000, SHORT_AMPS = 1.5, MAX_SETTLE = 5, MAX_PHASES = 6, PWM_PERIOD = 2040;
const norm = s => String(s).toUpperCase().replace(/\s+/g, '');

export class Bench {
  /** parts: [{id,type,label,pins:[[names…]…]}], wires: [[partId,pin,partId,pin]…]; `old` keeps knobs and displays. */
  constructor({ parts, wires }, old) {
    this.parts = parts.map(p => {
      const model = Object.hasOwn(MODELS, p.type) ? MODELS[p.type] : null, was = old?.byId.get(p.id);
      const names = new Map(); p.pins.forEach((list, i) => list.forEach(n => { const k = norm(n); if (!names.has(k)) names.set(k, i); }));
      return { id: p.id, type: p.type, label: p.label, pins: p.pins, names, model, state: was && was.type === p.type ? was.state : model ? model.init(p.label) : {}, get live() { return !!this.state.live; } };
    });
    this.byId = new Map(this.parts.map(p => [p.id, p]));
    this.wires = wires.filter(([a, i, b, j]) => this.byId.get(a)?.pins[i] && this.byId.get(b)?.pins[j]);
    const count = id => this.wires.filter(w => w[0] === id || w[2] === id).length;
    this.boards = this.parts.filter(p => isBoard(p.type)).sort((a, b) => count(b.id) - count(a.id));
    this.board = this.boards[0] || null;
    this.profile = this.board && boardProfile(this.board.type, this.board.label);
    this.rt = null; this.dirty = true; this.result = null;
    this.join();
  }

  /** Every pin gets a net; wired pins share one. */
  join() {
    const up = new Map(), key = (id, i) => `${id}|${i}`;
    const root = k => { let r = k; while (up.has(r)) r = up.get(r); return r; };
    const tie = (a, b) => { const x = root(a), y = root(b); if (x !== y) up.set(x, y); };
    this.used = new Set();
    for (const [a, i, b, j] of this.wires) { tie(key(a, i), key(b, j)); this.used.add(key(a, i)).add(key(b, j)); }
    this.numbered = new Map(); this.rails = {};
    if (this.board) {
      this.board.pins.forEach((names, i) => {
        const { num, rail } = pinRole(this.profile, names), k = key(this.board.id, i);
        if (rail) { if (this.rails[rail]) tie(k, this.rails[rail]); else this.rails[rail] = k; }
        if (num !== undefined) { if (this.numbered.has(num)) tie(k, this.numbered.get(num)); else this.numbered.set(num, k); }
      });
      for (const r of ['GND', '5V', '3V3']) this.rails[r] ||= `rail|${r}`;
    }
    this.ids = new Map();
    this.node = k => { const r = root(k); if (!this.ids.has(r)) this.ids.set(r, this.ids.size); return this.ids.get(r); };
    this.net = (p, name) => { const i = p.names.get(norm(name)); return i === undefined ? this.node(`${p.id}|no ${name}`) : this.node(key(p.id, i)); };
    this.isWired = (p, name) => { const i = p.names.get(norm(name)); return i !== undefined && this.used.has(key(p.id, i)); };
    this.anyWire = p => p.pins.some((_, i) => this.used.has(key(p.id, i)));
    this.gnd = this.board ? this.node(this.rails.GND) : null;
    this.pinNode = n => (this.numbered.has(n) ? this.node(this.numbered.get(n)) : this.node(`pin|${n}`));
    this.hasPin = n => this.numbered.has(n) || n === this.profile.led;
    this.watchers = this.parts.filter(p => p.model?.watch && this.anyWire(p));
  }

  touch() { this.dirty = true; }

  /* ---- the circuit now ---- */
  context(p, els, tags) {
    const pin = n => this.net(p, n), add = (e, tag) => { if (e.a === e.b) return; if (tag) tags.set(tag, els.length); els.push({ ...e, part: p.id }); };
    return { pin, wired: n => this.isWired(p, n), R: (a, b, r, tag) => add({ k: 'R', a: pin(a), b: pin(b), r }, tag), D: (a, b, vf, r, tag) => add({ k: 'D', a: pin(a), b: pin(b), vf, r }, tag),
      V: (a, b, v, r, tag) => add({ k: 'V', a: pin(a), b: pin(b), v, r }, tag), S: (a, b, r, test) => add({ k: 'S', a: pin(a), b: pin(b), r, test }) };
  }
  elements(phase) {
    const els = [], tags = new Map();
    if (this.board) {
      const g = this.gnd, five = this.node(this.rails['5V']), three = this.node(this.rails['3V3']), rail = this.profile.v === 5 ? five : three;
      const src = (a, v, r, what) => { if (a !== g) els.push({ k: 'V', a, b: g, v, r, ...what }); };
      src(five, 5, 0.2, { rail: '5V' }); if (three !== five) src(three, 3.3, 0.2, { rail: '3V3' });
      for (const [n, s] of this.rt?.pins || []) {
        const a = this.pinNode(n);
        if (s.mode === 1) src(a, (s.duty == null ? s.level : s.duty > phase) ? this.profile.v : 0, PIN_OHMS, { gpio: n });
        else if (s.mode === 2 && a !== rail) els.push({ k: 'R', a, b: rail, r: PULL_OHMS });
        else if (s.mode === 3 && a !== g) els.push({ k: 'R', a, b: g, r: PULL_OHMS });
      }
    }
    for (const p of this.parts) {
      if (!p.model || !this.anyWire(p)) continue;
      const mine = new Map(), c = this.context(p, els, mine), pow = p.model.pow;
      if (pow) c.R(pow[0], pow[1], (pow[2] / pow[4]) * 1000);
      p.model.build(c, p.state); tags.set(p.id, mine);
    }
    return { els, tags };
  }
  /** Solves the circuit if anything changed: once per PWM phase, again while relays or sensors react. */
  settle() {
    if (!this.dirty) return this.result;
    for (let round = 0; round < MAX_SETTLE; round++) {
      const duties = [...new Set([...(this.rt?.pins.values() || [])].filter(s => s.mode === 1 && s.duty != null && s.duty > 0 && s.duty < 1).map(s => s.duty))].sort((a, b) => a - b).slice(0, MAX_PHASES);
      const cuts = [0, ...duties, 1];
      const phases = cuts.slice(1).map((end, k) => { const { els, tags } = this.elements((cuts[k] + end) / 2); return { from: cuts[k], share: end - cuts[k], tags, els }; });
      const n = this.ids.size;
      for (const ph of phases) Object.assign(ph, solve(n, ph.els));
      this.result = { phases, n, reach: null }; this.dirty = false;
      if (!this.react()) break;
    }
    return this.result;
  }
  react() {
    const { phases } = this.result; let again = false;
    const mean = f => phases.reduce((s, ph) => s + ph.share * f(ph), 0);
    for (const p of this.parts) {
      if (!p.model) continue;
      const s = p.state, at = (ph, a, b) => ph.V[this.net(p, a)] - ph.V[this.net(p, b)];
      const wired = this.anyWire(p);
      if (p.model.pow) {
        const [plus, minus, min, max] = p.model.pow, v = wired ? this.known(p, plus) && this.known(p, minus) ? mean(ph => at(ph, plus, minus)) : 0 : 0, live = v >= min * 0.93 && v <= max * 1.1;
        if (live !== !!s.live || (live && Math.abs(v - s.volts) > 0.05)) again = true;
        s.volts = v; s.live = live;
      }
      if (!p.model.after || (!wired && !p.model.pow)) continue;
      const c = { wired: n => this.isWired(p, n), across: (a, b) => mean(ph => at(ph, a, b)), volts: (a, b) => mean(ph => at(ph, a, b)), peak: (a, b) => Math.max(...phases.map(ph => Math.abs(at(ph, a, b)))),
        current: tag => mean(ph => { const i = ph.tags.get(p.id)?.get(tag); return i === undefined ? 0 : ph.i[i]; }), toneOn: a => this.toneOn(this.net(p, a)), driven: a => this.reach().has(this.net(p, a)) };
      if (p.model.after(c, s)) again = true;
    }
    if (again) this.dirty = true;
    return again;
  }
  known(p, name) { return this.net(p, name) < this.result.n; }
  reach() { const r = this.result; return r.reach ||= connected(r.n, r.phases[0].els, this.gnd ?? 0); }

  /** The voltage on a numbered pin right now, or null when nothing holds it (it floats). */
  pinVolts(num) {
    const node = this.pinNode(num), r = this.settle();
    if (node >= r.n || !this.reach().has(node)) return null;
    const s = this.rt.pins.get(num), period = s?.hz ? 1e6 / s.hz : PWM_PERIOD, f = (this.rt.t % period) / period;
    const ph = r.phases.findLast(x => x.from <= f) || r.phases[0];
    return ph.V[node] - ph.V[this.gnd];
  }
  /** Tone frequency reaching a net, straight from a pin or through a resistor. */
  toneOn(node) {
    if (!this.rt) return 0;
    const near = new Set([node]); for (const e of this.result.phases[0].els) if (e.k === 'R' && e.r <= 5000 && e.part) { if (e.a === node) near.add(e.b); if (e.b === node) near.add(e.a); }
    for (const [n, s] of this.rt.pins) if (s.hz && s.mode === 1 && near.has(this.pinNode(n))) return s.hz;
    return 0;
  }
  /** A pin changed level: tell parts that react to fast edges (the ultrasonic sensor's TRIG). */
  edge(num) {
    this.touch(); const node = this.pinNode(num);
    for (const p of this.watchers) if (this.net(p, p.model.watch) === node) { const r = this.settle(), ph = r.phases[0]; p.model.edge(p.state, ph.V[node] - ph.V[this.net(p, 'GND')] > 2, this.rt, () => this.touch()); }
  }

  /* ---- finding parts for the libraries ---- */
  onPin(num, name, types) { this.settle(); const node = this.pinNode(num); return this.parts.find(p => types.includes(p.type) && this.net(p, name) === node && p.live) || null; }
  servoPulse(p) { const node = this.net(p, 'SIG'); for (const [n, s] of this.rt?.pins || []) if (s.us && this.pinNode(n) === node) return s.us; return null; }
  pumping() { return this.parts.some(p => p.type === 'pump' && p.state.speed > 0.3); }
  onBus(p, [sda, scl]) { return this.net(p, 'SDA') === this.pinNode(sda) && this.net(p, 'SCL') === this.pinNode(scl); }
  i2cAt(addr, bus) { this.settle(); return this.parts.find(p => p.model?.addr === addr && p.live && this.onBus(p, bus)) || null; }
  /** The part a library talks to, or null with the reason why it cannot be reached. */
  i2c(types, addr, label, bus) {
    this.settle();
    const all = this.parts.filter(p => types.includes(p.type)), good = all.find(p => p.live && this.onBus(p, bus) && p.model.addr === addr);
    if (good) return { part: good };
    const p = all[0], hex = n => `0x${n.toString(16).toUpperCase()}`, [sda, scl] = bus.map(n => this.pinName(n));
    if (!p) return { why: `${label} library is used, but that part is not on the board.` };
    if (!p.live) return { why: `${p.label} has no power, so the sketch cannot reach it.`, part: p.id };
    if (this.net(p, 'SDA') === this.pinNode(bus[1]) && this.net(p, 'SCL') === this.pinNode(bus[0])) return { why: `${p.label}: SDA and SCL are swapped.`, part: p.id };
    if (!this.onBus(p, bus)) return { why: `${p.label} is not reached: connect SDA to ${sda} and SCL to ${scl}.`, part: p.id };
    return { why: `${p.label} answers at address ${hex(p.model.addr)}, but the sketch uses ${hex(addr)}.`, part: p.id };
  }
  pinName(num) { const k = this.numbered.get(num); if (!k) return `pin ${num}`; return this.board.pins[+k.slice(k.lastIndexOf('|') + 1)][0]; }

  /* ---- things that are wrong ---- */
  issues() {
    const out = [], say = (id, text, part, bad) => out.push({ id, text, part, bad: !!bad }), r = this.settle();
    if (this.boards.length > 1) say('boards', `Only ${this.board.label} runs the sketch. The other boards stay off.`, this.boards[1].id);
    for (const p of this.parts) {
      if (!this.anyWire(p) || p === this.board || isBoard(p.type)) continue;
      const s = p.state, m = p.model;
      if (!m) { say(`no-${p.id}`, `${p.label} is not simulated yet. It does nothing here.`, p.id); continue; }
      if (m.pow) {
        const [plus, minus, min, max] = m.pow, V = `${s.volts.toFixed(1)} V`;
        if (!this.isWired(p, plus) || !this.isWired(p, minus)) say(`pow-${p.id}`, `${p.label} has no power: connect ${[plus, minus].filter(n => !this.isWired(p, n)).join(' and ')}.`, p.id, true);
        else if (s.volts < -0.5) say(`rev-${p.id}`, `${p.label}: plus and minus are swapped. That can destroy the real part.`, p.id, true);
        else if (s.volts > max * 1.1) say(`over-${p.id}`, `${p.label} gets ${V}, but takes at most ${max} V. The real part would be damaged.`, p.id, true);
        else if (!s.live) say(`low-${p.id}`, s.volts < 0.5 ? `${p.label} gets no voltage on ${plus}.` : `${p.label} gets ${V}, but needs at least ${min} V.`, p.id, true);
      }
      if (s.i > LED_MAX) say(`led-${p.id}`, `${p.label} gets ${Math.round(s.i * 1000)} mA. Put a resistor (220 Ω) in its line, or the real one burns out.`, p.id, true);
      if (s.back) say(`back-${p.id}`, `${p.label} is the wrong way round: the anode (+) has to face the plus side.`, p.id, true);
    }
    if (this.board) for (const r5 of ['5V', '3V3']) if (this.node(this.rails[r5]) === this.gnd) say(`short-${r5}`, `Short circuit: ${r5} on ${this.board.label} is joined to GND.`, this.board.id, true);
    for (const p of this.parts) if (p.type !== 'solar' && p.model?.build && /battery|lipo|aa_pack|barrel/.test(p.type) && this.anyWire(p) && this.net(p, '+') === this.net(p, '-')) say(`short-${p.id}`, `Short circuit: plus and minus of ${p.label} are joined.`, p.id, true);
    const pins = new Map();
    for (const ph of r.phases) ph.els.forEach((e, k) => {
      const amps = Math.abs(ph.i[k]);
      if (e.gpio !== undefined) pins.set(e.gpio, Math.max(pins.get(e.gpio) || 0, amps));
      else if (e.k === 'V' && amps > SHORT_AMPS) say(`short-${e.rail || e.part}`, e.rail ? `Short circuit: ${e.rail} on ${this.board.label} is joined to GND.` : `Short circuit at ${this.byId.get(e.part).label}.`, e.rail ? this.board.id : e.part, true);
    });
    for (const [n, amps] of pins) if (amps * 1000 > this.profile.maxmA) say(`amps-${n}`, `Pin ${this.pinName(n)} has to give ${Math.round(amps * 1000)} mA. More than ${this.profile.maxmA} mA can break the real board. Use a transistor, relay or driver.`, this.board.id, true);
    if (this.profile?.v < 5) for (const [n, k] of this.numbered) { const node = this.node(k); if (!this.used.has(k) || node >= r.n) continue; const v = Math.max(...r.phases.map(ph => ph.V[node] - ph.V[this.gnd])); if (v > 3.9 && this.reach().has(node)) say(`five-${n}`, `Pin ${this.pinName(n)} gets ${v.toFixed(1)} V, but ${this.board.label} takes 3.3 V. Use a voltage divider or level shifter.`, this.board.id, true); }
    return [...new Map(out.map(x => [x.id, x])).values()];
  }

  frame(dt) { this.settle(); for (const p of this.parts) p.model?.frame?.(p.state, dt, this, p); if (this.parts.some(p => p.type === 'soil')) this.touch(); }
}
