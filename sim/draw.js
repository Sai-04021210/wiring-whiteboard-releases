// What a running part looks like: SVG drawn over its picture, in the picture's own coordinates.
// Only numbers and fixed text go in here; labels from board files never do.
const n1 = v => Math.round(v * 10) / 10;
const hex = c => `#${c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
const halo = (x, y, r, colour, a) => `<circle cx="${x}" cy="${y}" r="${n1(r)}" fill="${colour}" opacity="${n1(a * 1.6) / 10}"/><circle cx="${x}" cy="${y}" r="${n1(r * 0.66)}" fill="${colour}" opacity="${n1(a * 2.6) / 10}"/>`;

const DOME = 'M43 19h12a16 16 0 0 1 0 32h-12z';
const led = s => `<path d="${DOME}" fill="#1c1210"/><path d="${DOME}" fill="${s.colour}" opacity="${s.burnt ? 0.1 : n1((0.3 + 0.7 * s.glow) * 10) / 10}"/>${s.glow ? `${halo(54, 35, 46, s.colour, s.glow)}<ellipse cx="54" cy="35" rx="8" ry="9" fill="#fff" opacity="${n1(s.glow * 7) / 10}"/>` : ''}`;
const rgb = s => { const top = Math.max(...s.rgb); if (!top) return ''; const c = hex(s.rgb.map(v => (255 * v) / top)); return `<path d="M41 14h14a25 25 0 0 1 0 50h-14z" fill="${c}" opacity="${n1(3 + top * 7) / 10}"/>${halo(58, 39, 56, c, top)}`; };

const BARS = ['M16 12h26', 'M44 14v22', 'M44 42v22', 'M16 66h26', 'M14 42v22', 'M14 14v22', 'M16 39h26'];
const seg7 = s => `<rect x="8" y="4" width="44" height="70" rx="3" fill="#1b1b1b"/><g stroke-width="5" stroke-linecap="round" transform="translate(3.5 0) scale(.9 1)">${BARS.map((d, i) => `<path d="${d}" stroke="#ff3b30" opacity="${n1(Math.max(0.12, s.seg[i] || 0) * 10) / 10}"/>`).join('')}</g><circle cx="49" cy="70" r="2.6" fill="#ff3b30" opacity="${s.seg[7] ? 1 : 0.12}"/>`;

/** Pixel rows become one path of short bars, so a full screen is a single element. */
const pixels = (px, w) => { let d = ''; for (let y = 0; y * w < px.length; y++) for (let x = 0; x < w; x++) if (px[y * w + x]) { let e = x; while (e < w && px[y * w + e]) e++; d += `M${x} ${y}h${e - x}v1h${x - e}z`; x = e; } return d; };
const screens = new WeakMap();
const oled = s => {
  const back = `<rect x="8" y="10" width="104" height="72" fill="#030506" stroke="#333"/>`; if (!s.px) return back;
  if (!screens.has(s.px)) screens.set(s.px, pixels(s.px, 128));
  return `${back}<g transform="translate(9.4 20.6) scale(.791)">${s.invert ? '<rect width="128" height="64" fill="#9fe8ff"/>' : ''}<path d="${screens.get(s.px)}" fill="${s.invert ? '#030506' : '#9fe8ff'}"/></g>`;
};
const CHARS = { 126: '→', 127: '←', 223: '°', 228: 'µ', 255: '█', 32: ' ' };
const lcd = (x, y, w, h, cols, first, pitch, size, on, off, ink) => s => {
  const step = (w - 12) / cols; let out = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${s.light ? on : off}"/>`;
  if (!s.on) return out;
  s.text.forEach((row, r) => {
    let text = '', at = [];
    row.slice(0, cols).forEach((c, i) => {
      const cx = x + 6 + i * step;
      if (c < 8 && s.glyphs[c]) { const u = step / 6; out += `<path d="${s.glyphs[c].map((bits, j) => [0, 1, 2, 3, 4].map(k => ((bits >> (4 - k)) & 1 ? `M${n1(cx + k * u)} ${n1(first + r * pitch - size * 0.78 + j * u)}h${n1(u)}v${n1(u)}h${n1(-u)}z` : '')).join('')).join('')}" fill="${ink}"/>`; return; }
      if (c <= 32) return;
      text += CHARS[c] || (c < 127 ? String.fromCharCode(c) : '?'); at.push(n1(cx));
    });
    if (text) out += `<text x="${at.join(' ')}" y="${first + r * pitch}" font-size="${size}" fill="${ink}" font-family="ui-monospace,Menlo,'Roboto Mono',monospace" font-weight="600">${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`;
  });
  return out;
};

const waves = (x, y) => s => (s.hz ? [14, 22, 30].map((r, i) => `<path d="M${x + r} ${y - r * 0.6}a${r} ${r} 0 0 1 0 ${n1(r * 1.2)}" fill="none" stroke="#ffb020" stroke-width="3" stroke-linecap="round" opacity="${[0.95, 0.65, 0.35][i]}"/>`).join('') : '');
const horn = body => s => `<circle cx="106" cy="40" r="29" fill="${body[0]}"/><circle cx="106" cy="40" r="18" fill="${body[1]}"/><g transform="rotate(${n1(90 - s.angle)} 106 40)"><path d="M106 40H132" stroke="#fafafa" stroke-width="10" stroke-linecap="round"/><path d="M106 40H92" stroke="#fafafa" stroke-width="8" stroke-linecap="round"/></g><circle cx="106" cy="40" r="6" fill="#ddd"/>`;
const spinner = (x, y, r) => s => (s.speed ? `<g transform="rotate(${n1(s.turn)} ${x} ${y})">${[0, 120, 240].map(a => `<path d="M${x} ${y}q${n1(r * 0.55)} ${n1(-r * 0.5)} ${r} 0q${n1(-r * 0.4)} ${n1(r * 0.3)} ${-r} 0z" fill="#5ad1ff" opacity=".85" transform="rotate(${a} ${x} ${y})"/>`).join('')}</g><circle cx="${x}" cy="${y}" r="3.5" fill="#eee"/>` : '');
const water = s => (s.speed ? `<path d="M138 35c16 0 20 8 20 26" fill="none" stroke="#38b6ff" stroke-width="6" stroke-linecap="round" stroke-dasharray="9 7" stroke-dashoffset="${n1(-((s.turn * 0.5) % 16))}"/><circle cx="58" cy="22" r="4" fill="#38e07b"/>` : '');
const lamp = (x, y, on, colour) => `<circle cx="${x}" cy="${y}" r="3.4" fill="${on ? colour : '#3a1512'}"/>${on ? `<circle cx="${x}" cy="${y}" r="8" fill="${colour}" opacity=".3"/>` : ''}`;
const cap = (x, y, r) => s => (s.on ? `<circle cx="${x}" cy="${y}" r="${r + 5}" fill="none" stroke="#ff6f59" stroke-width="3"/><circle cx="${x}" cy="${y}" r="${r}" fill="#ff6f59" opacity=".75"/>` : '');
const PIXEL = c => (c && Math.max(...c) ? hex(c.map(v => 255 * (v / 255) ** 0.45)) : '#23262a');
const strip = s => { const list = s.px.length ? s.px : [0, 0, 0, 0], n = Math.min(list.length, 16), gap = 184 / n, r = Math.min(9, gap * 0.4); return `<rect x="0" y="4" width="190" height="36" rx="3" fill="#161616"/>${list.slice(0, n).map((c, i) => { const x = n1(3 + gap * (i + 0.5)), k = PIXEL(c); return `${k === '#23262a' ? '' : `<circle cx="${x}" cy="22" r="${n1(r * 2)}" fill="${k}" opacity=".28"/>`}<circle cx="${x}" cy="22" r="${n1(r)}" fill="${k}"/>`; }).join('')}`; };
const ring = s => { const n = Math.max(12, Math.min(24, s.px.length)); return `<circle cx="55" cy="55" r="41" fill="none" stroke="#161616" stroke-width="18"/>${Array.from({ length: n }, (_, i) => { const a = (i * 2 * Math.PI) / n, x = n1(55 + 41 * Math.cos(a)), y = n1(55 + 41 * Math.sin(a)), k = PIXEL(s.px[i]); return `${k === '#23262a' ? '' : `<circle cx="${x}" cy="${y}" r="13" fill="${k}" opacity=".28"/>`}<circle cx="${x}" cy="${y}" r="6" fill="${k}"/>`; }).join('')}`; };
const knob = (x, y, r) => s => `<circle cx="${x}" cy="${y}" r="${r}" fill="#dfe4e8" stroke="#6d757c"/><path d="M${x} ${y}V${y - r}" stroke="#ff6f59" stroke-width="4" stroke-linecap="round" transform="rotate(${n1(-135 + s.pos * 2.7)} ${x} ${y})"/>`;

const DRAW = {
  led, rgb_led: rgb, seg7, oled_i2c: oled, oled_13: oled,
  lcd_i2c: lcd(14, 20, 162, 50, 16, 41, 21, 15, '#a6cf3b', '#5d7424', '#1f3305'), lcd2004_i2c: lcd(14, 20, 202, 80, 20, 37, 19, 14, '#3d7fe0', '#1f3f73', '#eef4ff'),
  buzzer: waves(42, 35), buzzer_mod: waves(35, 28), piezo: waves(42, 35), speaker: waves(62, 45),
  servo: horn(['#3d85e0', '#2a5ea3']), servo_mg996r: horn(['#262626', '#333']),
  motor: spinner(132, 40, 24), fan: spinner(61, 45, 30), vib_motor: spinner(54, 30, 15), pump: water, solenoid: s => (s.speed ? '<rect x="100" y="22" width="30" height="26" rx="3" fill="#ff6f59" opacity=".8"/>' : ''),
  relay: s => lamp(100, 82, s.on[0], '#ff3b30'), relay2: s => lamp(133, 32, s.on[0], '#ff3b30') + lamp(133, 82, s.on[1], '#ff3b30'),
  button: cap(34, 30, 9), touch: cap(35, 30, 12), joystick: s => `<circle cx="50" cy="50" r="28" fill="#111"/><circle cx="${n1(50 + (s.x - 50) * 0.24)}" cy="${n1(50 + (s.y - 50) * 0.24)}" r="17" fill="${s.on ? '#ff6f59' : '#444'}" stroke="#777" stroke-width="3"/>`,
  toggle: s => `<rect x="30" y="8" width="36" height="44" rx="2" fill="#1d1d1d"/><path d="M48 30l22 ${s.on ? 14 : -14}" stroke="#dfe4e8" stroke-width="8" stroke-linecap="round"/>`, slide_sw: s => `<rect x="74" y="10" width="12" height="40" fill="#8a9299"/><rect x="74" y="${s.on ? 34 : 12}" width="12" height="14" fill="#222"/>`,
  pot: knob(35, 35, 18), ws2812: strip, neopixel_ring: ring,
  laser: s => (s.glow ? `<path d="M84 25H240" stroke="#ff2a1a" stroke-width="3" opacity="${n1(s.glow * 9) / 10}"/>${halo(84, 25, 16, '#ff2a1a', s.glow)}` : ''),
};
export const picture = p => (Object.hasOwn(DRAW, p.type) && p.model ? DRAW[p.type](p.state) : '');

export const showValue = (c, v) => (c.on ? (v ? 'yes' : 'no') : c.key === 'ohms' ? (v >= 1e6 ? `${+(v / 1e6).toFixed(2)} MΩ` : v >= 1000 ? `${+(v / 1000).toFixed(1)} kΩ` : `${Math.round(v)} Ω`) : `${+v.toFixed(c.step < 1 ? 1 : 0)}${c.unit === '%' ? '' : ' '}${c.unit}`);
const QUIET = new Set(['resistor', 'battery', 'lipo', 'battery9v', 'aa_pack', 'barrel_jack', 'solar']);
/** The small label under a part: [text, colour], or null. */
export function badge(p, wired) {
  if (!wired) return null;
  if (!p.model) return ['not simulated yet', '#5b6670'];
  if (p.model.pow && !p.state.live) return ['no power', '#b3341f'];
  if ((p.type === 'reed' || p.type === 'tilt') && p.model.tap) return [p.state.on ? 'closed' : 'open', '#00594c'];
  const c = p.model.ctl?.[0]; if (!c || QUIET.has(p.type)) return null;
  return [c.on ? `${c.label}: ${showValue(c, p.state[c.key])}` : showValue(c, p.state[c.key]), '#00594c'];
}
