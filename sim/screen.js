// A one-colour pixel screen with the drawing functions of the Adafruit GFX library.

// The classic 5x7 font, characters 32 to 126: five columns each, lowest bit at the top.
const FONT = ('0000000000 00005F0000 0007000700 147F147F14 242A7F2A12 2313086462 3649562050 0008070300 001C224100 0041221C00 2A1C7F1C2A 08083E0808 0080703000 0808080808 0000606000 2010080402 '
  + '3E5149453E 00427F4000 7249494946 2141494D33 1814127F10 2745454539 3C4A494931 4121110907 3649494936 464949291E 0000140000 0040340000 0008142241 1414141414 0041221408 0201590906 '
  + '3E415D594E 7C1211127C 7F49494936 3E41414122 7F4141413E 7F49494941 7F09090901 3E41415173 7F0808087F 00417F4100 2040413F01 7F08142241 7F40404040 7F021C027F 7F0408107F 3E4141413E '
  + '7F09090906 3E4151215E 7F09192946 2649494932 03017F0103 3F4040403F 1F2040201F 3F4038403F 6314081463 0304780403 6159494D43 007F414141 0204081020 004141417F 0402010204 4040404040 '
  + '0003070800 2054547840 7F28444438 3844444428 384444287F 3854545418 00087E0902 18A4A49C78 7F08040478 00447D4000 2040403D00 7F10284400 00417F4000 7C04780478 7C08040478 3844444438 '
  + 'FC18242418 18242418FC 7C08040408 4854545424 04043F4424 3C4040207C 1C2040201C 3C4030403C 4428102844 4C9090907C 4464544C44 0008364100 0000770000 0041360800 0201020402')
  .split(' ').map(h => h.match(/../g).map(x => parseInt(x, 16)));
const DEGREE = [0, 6, 9, 9, 6];
const CELL_W = 6, CELL_H = 8, INVERT = 2;

export class Screen {
  constructor(w, h) {
    this.w = Math.max(1, Math.min(256, w)); this.h = Math.max(1, Math.min(256, h));
    this.px = new Uint8Array(this.w * this.h);
    Object.assign(this, { x: 0, y: 0, size: 1, ink: 1, paper: undefined, wrap: true });
  }
  clear() { this.px.fill(0); }
  dot(x, y, c) { if (x < 0 || y < 0 || x >= this.w || y >= this.h) return; const i = y * this.w + x; this.px[i] = c === INVERT ? 1 - this.px[i] : c ? 1 : 0; }
  fillRect(x, y, w, h, c) {
    for (let j = Math.max(0, y); j < Math.min(this.h, y + h); j++) for (let i = Math.max(0, x); i < Math.min(this.w, x + w); i++) this.dot(i, j, c);
  }
  rect(x, y, w, h, c) { this.fillRect(x, y, w, 1, c); this.fillRect(x, y + h - 1, w, 1, c); this.fillRect(x, y + 1, 1, h - 2, c); this.fillRect(x + w - 1, y + 1, 1, h - 2, c); }
  line(x0, y0, x1, y1, c) {
    const n = Math.min(4096, Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)));
    for (let i = 0; i <= n; i++) this.dot(Math.round(x0 + ((x1 - x0) * i) / (n || 1)), Math.round(y0 + ((y1 - y0) * i) / (n || 1)), c);
  }
  circle(cx, cy, r, c) { this.round(cx, cy, r, c, false); }
  disc(cx, cy, r, c) { this.round(cx, cy, r, c, true); }
  round(cx, cy, r, c, full) {
    const R = Math.min(512, r), inside = (x, y) => x * x + y * y <= R * R + R * 0.8;
    for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) if (inside(x, y) && (full || !inside(x + Math.sign(x || 1), y) || !inside(x, y + Math.sign(y || 1)))) this.dot(cx + x, cy + y, c);
  }
  bitmap(x, y, p, w, h, c, back) {
    if (!p) return;
    w = Math.min(w, 1024); h = Math.min(h, 1024);
    const row = (w + 7) >> 3;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const on = ((p.a[p.i + j * row + (i >> 3)] ?? 0) >> (7 - (i & 7))) & 1; if (on) this.dot(x + i, y + j, c); else if (back !== undefined) this.dot(x + i, y + j, back); }
  }
  print(text) {
    const s = this.size;
    for (const ch of text) {
      if (ch === '\n') { this.x = 0; this.y += CELL_H * s; continue; }
      if (ch === '\r') continue;
      if (this.wrap && this.x + CELL_W * s > this.w) { this.x = 0; this.y += CELL_H * s; }
      const code = ch.charCodeAt(0), g = FONT[code - 32] || (code === 247 || code === 248 ? DEGREE : null);
      if (g) for (let i = 0; i < CELL_W; i++) for (let j = 0; j < CELL_H; j++) {
        if (((g[i] ?? 0) >> j) & 1) this.fillRect(this.x + i * s, this.y + j * s, s, s, this.ink);
        else if (this.paper !== undefined && this.paper !== this.ink) this.fillRect(this.x + i * s, this.y + j * s, s, s, this.paper);
      }
      this.x += CELL_W * s;
    }
  }
}
