// Sound and vibration: short cues for what you do, and lasting voices for parts that run.
// Everything is made here from waves and noise, so there are no sound files.
import { VOICES, rumbleOf } from './voices.js';

export const LEASE_MS = 1000; // the phone is never told to vibrate longer, so it stops by itself if the page does
const RENEW_MS = 800, STEP = 0.1, MIN_GAP_MS = 80, IDLE_MS = 4000, LATE_MS = 250, SAME_GAP_MS = 45, TAP_GAP_MS = 60, GAP_AFTER_TAP_MS = 10;
const LIGHT = 0, MEDIUM = 1, HEAVY = 2, TAP_MS = [10, 18, 35];

// cue: [vibration, then notes: [start s, hz from, hz to, length s, loudness, wave or 'noise']]
const CUES = {
  tick: [LIGHT],
  pick: [LIGHT, [0, 700, 900, 0.03, 0.05, 'sine']],
  drop: [MEDIUM, [0, 420, 210, 0.07, 0.14, 'triangle']],
  snap: [MEDIUM, [0, 900, 900, 0.025, 0.08, 'triangle'], [0.045, 1350, 1350, 0.05, 0.08, 'triangle']],
  bin: [HEAVY, [0, 380, 90, 0.16, 0.13, 'triangle'], [0, 900, 300, 0.1, 0.06, 'noise']],
  run: [MEDIUM, [0, 520, 520, 0.06, 0.08, 'triangle'], [0.07, 780, 780, 0.09, 0.08, 'triangle']],
  stop: [MEDIUM, [0, 620, 620, 0.06, 0.08, 'triangle'], [0.07, 410, 410, 0.09, 0.08, 'triangle']],
  error: [HEAVY, [0, 230, 220, 0.1, 0.12, 'triangle'], [0.13, 180, 165, 0.16, 0.12, 'triangle']],
  press: [MEDIUM, [0, 2600, 1800, 0.012, 0.12, 'noise']],
  release: [LIGHT, [0, 3400, 2600, 0.01, 0.08, 'noise']],
  flip: [MEDIUM, [0, 2200, 1300, 0.02, 0.14, 'noise']],
  relay: [MEDIUM, [0, 3000, 1600, 0.012, 0.2, 'noise'], [0.012, 1500, 900, 0.02, 0.12, 'noise']],
  thump: [HEAVY, [0, 260, 110, 0.07, 0.2, 'triangle'], [0, 1800, 900, 0.015, 0.14, 'noise']],
};

/** Turns a strength given on every frame into a few calls of send(ms, strength); 0 ms means stop. */
export function rumbler(send) {
  let level = 0, sent = -Infinity, wait = 0;
  return {
    set(want, now) {
      if (!want) { if (level) { level = 0; send(0, 0); } return; }
      if (now < wait) return;
      const since = now - sent; if (level && since < RENEW_MS && (Math.abs(want - level) < STEP || since < MIN_GAP_MS)) return;
      level = want; sent = now; send(LEASE_MS, want);
    },
    /** A tap of `ms` took over the vibration motor: start again after it. */
    interrupted(now, ms) { if (level) { sent = -Infinity; wait = now + ms; } },
  };
}

/** Without the Android app only on and off exist, so weaker is a shorter part of each 20 ms. */
function pulses(ms, level) { const on = Math.max(4, Math.round(20 * level)); return level >= 0.95 ? ms : Array.from({ length: Math.round(ms / 20) * 2 }, (_, i) => (i % 2 ? 20 - on : on)); }
function motorOf(phone) {
  if (phone?.tap && phone.rumble) return { tap: k => phone.tap(k), rumble: (ms, level) => phone.rumble(ms, Math.round(level * 255)) };
  if (!navigator.vibrate || !matchMedia('(pointer:coarse)').matches) return null;
  const go = v => { if (!navigator.userActivation || navigator.userActivation.hasBeenActive) navigator.vibrate(v); };
  return { tap: k => go(TAP_MS[k]), rumble: (ms, level) => go(ms ? pulses(ms, level) : 0) };
}

export function createFeel({ phone, sound = true, buzz = true }) {
  const motor = motorOf(phone), voices = new Map(), shake = rumbler((ms, level) => motor?.rumble(ms, level));
  let audio = null, out = null, hiss = null, idle = 0, lastCue = -Infinity, lastName = '';

  /* ---- sound ---- */
  function ready() {
    if (audio) return audio;
    try { audio = new AudioContext(); } catch (e) { console.warn('sound:', e); sound = false; return null; }
    out = audio.createDynamicsCompressor(); out.connect(audio.destination); // many parts at once stay below clipping
    hiss = audio.createBuffer(1, audio.sampleRate, audio.sampleRate); const d = hiss.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return audio;
  }
  /** The speaker is switched off after a while without sound, to save the battery. */
  function rest() { clearTimeout(idle); idle = setTimeout(() => { if (audio && !voices.size) audio.suspend(); }, IDLE_MS); }
  function source(wave) { if (wave !== 'noise') { const o = audio.createOscillator(); o.type = wave; return { node: o, pitch: o.frequency, end: o }; } const b = audio.createBufferSource(), f = audio.createBiquadFilter(); b.buffer = hiss; b.loop = true; f.type = 'bandpass'; f.Q.value = 0.9; b.connect(f); return { node: b, pitch: f.frequency, end: f }; }
  function note([at, from, to, length, loud, wave]) {
    const t = audio.currentTime + at, s = source(wave), g = audio.createGain();
    s.pitch.setValueAtTime(from, t); s.pitch.exponentialRampToValueAtTime(to, t + length);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(loud, t + 0.003); g.gain.exponentialRampToValueAtTime(0.0005, t + length + 0.01);
    s.end.connect(g).connect(out); s.node.start(t); s.node.stop(t + length + 0.03);
  }
  function play(notes) {
    if (!sound || !notes.length || document.hidden || !ready()) return; rest();
    if (audio.state === 'running') { notes.forEach(note); return; }
    // The first touch wakes the speaker; a sound that would come too late is left out.
    const asked = performance.now(); audio.resume().then(() => { if (performance.now() - asked < LATE_MS) notes.forEach(note); }).catch(e => console.warn('sound:', e));
  }
  function voice(id, v) {
    const spec = VOICES[v.kind]; let it = voices.get(id);
    if (it && it.kind !== v.kind) { end(id); it = null; }
    if (!it) {
      const s = source(spec.noise ? 'noise' : spec.wave), g = audio.createGain(); g.gain.value = 0; let last = s.end;
      if (spec.filter) { const f = audio.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = spec.filter; last.connect(f); last = f; }
      last.connect(g).connect(out); s.pitch.value = v.hz || spec.from; s.node.start(); voices.set(id, it = { kind: v.kind, s, g });
    }
    const now = audio.currentTime, hz = v.hz || spec.from + (spec.to - spec.from) * v.level;
    if (v.hz) it.s.pitch.value = hz; else it.s.pitch.setTargetAtTime(hz, now, spec.glide);
    it.g.gain.setTargetAtTime(spec.gain * (0.4 + 0.6 * v.level), now, spec.glide);
  }
  function end(id) { const it = voices.get(id); if (!it) return; const { glide } = VOICES[it.kind]; it.g.gain.cancelScheduledValues(audio.currentTime); it.g.gain.setTargetAtTime(0, audio.currentTime, glide); it.s.node.stop(audio.currentTime + glide * 6); voices.delete(id); if (!voices.size) rest(); }
  function hush() { for (const id of [...voices.keys()]) end(id); }

  /* ---- both ---- */
  function cue(name) {
    const [strength, ...notes] = CUES[name], now = performance.now();
    if (name === lastName && now - lastCue < SAME_GAP_MS) return; // a chattering relay is not a machine gun
    lastCue = now; lastName = name;
    if (buzz && motor && !document.hidden) { motor.tap(strength); shake.interrupted(now, TAP_MS[strength] + GAP_AFTER_TAP_MS); }
    play(notes);
  }
  function quiet() { hush(); shake.set(0, performance.now()); }
  document.addEventListener('visibilitychange', () => { if (document.hidden) { quiet(); audio?.suspend(); } });

  return {
    cue, quiet, canBuzz: !!motor,
    /** A light tick for a tap that has no cue of its own. */
    tap() { if (performance.now() - lastCue > TAP_GAP_MS) cue('tick'); },
    /** The parts that run in this frame: a Map of part id to voice. */
    parts(now) {
      if (document.hidden) return;
      shake.set(buzz && motor ? rumbleOf([...now.values()]) : 0, performance.now());
      if (!sound) return;
      for (const id of [...voices.keys()]) if (!now.has(id)) end(id);
      if (!now.size || !ready()) return;
      if (audio.state !== 'running') { audio.resume().catch(e => console.warn('sound:', e)); return; }
      for (const [id, v] of now) voice(id, v);
    },
    setSound(on) { sound = on; if (!on) hush(); }, setBuzz(on) { buzz = on; if (!on) shake.set(0, performance.now()); },
  };
}
