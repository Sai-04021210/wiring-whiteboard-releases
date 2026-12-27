// What a running part sounds and feels like. Only decides; feel.js plays it.
//   VOICES  kind: wave (or noise), pitch when slow and fast, filter, loudness, how strongly it shakes the phone (0 to 1)
export const VOICES = {
  tone: { wave: 'square', gain: 0.035, glide: 0.004, shake: 0 },
  motor: { wave: 'sawtooth', from: 90, to: 260, filter: 1500, gain: 0.05, glide: 0.06, shake: 0.55 },
  fan: { noise: true, from: 350, to: 1100, gain: 0.11, glide: 0.12, shake: 0.3 },
  pump: { wave: 'sawtooth', from: 60, to: 115, filter: 800, gain: 0.08, glide: 0.08, shake: 0.45 },
  vibe: { wave: 'square', from: 110, to: 180, filter: 700, gain: 0.06, glide: 0.03, shake: 1 },
  servo: { wave: 'sawtooth', from: 280, to: 420, filter: 2200, gain: 0.035, glide: 0.03, shake: 0.35 },
};
const KIND_OF = { motor: 'motor', fan: 'fan', pump: 'pump', vib_motor: 'vibe' };
const MAX_HZ = 12000, SERVO_SPEED = 0.4 /* degrees per ms, as in parts.js */, SERVO_STILL = 0.05, PULLED = 0.3;
const pulled = s => Math.abs(s.speed || 0) > PULLED;

/** What has to be known about a part to hear a change in the next frame. */
export const remember = ({ state: s }) => ({ on: Array.isArray(s.on) ? s.on.join() : s.on, angle: s.angle, pulled: pulled(s) });

/** The lasting sound of a part, or null while it is quiet. */
export function voiceOf(p, before, dt) {
  const s = p.state;
  if (s.hz) return { kind: 'tone', level: 1, hz: Math.min(MAX_HZ, s.hz) };
  if (Object.hasOwn(KIND_OF, p.type)) return s.speed ? { kind: KIND_OF[p.type], level: Math.min(1, Math.abs(s.speed)) } : null;
  if (s.angle === undefined || before.angle === undefined) return null;
  const turning = Math.min(1, Math.abs(s.angle - before.angle) / (SERVO_SPEED * Math.max(1, dt)));
  return turning > SERVO_STILL ? { kind: 'servo', level: turning } : null;
}

/** The short sound of something that just switched, or null. */
export function clickOf(p, before) {
  const now = remember(p);
  if (p.model?.kind === 'pull') return now.pulled !== before.pulled ? 'thump' : null;
  if (now.on === before.on) return null;
  if (Array.isArray(p.state.on)) return 'relay';
  if (p.model?.tap === 'hold') return now.on ? 'press' : 'release';
  return p.model?.tap === 'flip' ? 'flip' : null;
}

/** How strongly the phone shakes with these voices: the strongest one counts. */
export const rumbleOf = voices => Math.max(0, ...voices.map(v => VOICES[v.kind].shake * (0.35 + 0.65 * v.level)));
