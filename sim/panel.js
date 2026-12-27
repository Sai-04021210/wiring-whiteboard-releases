// The simulator on the page: blocks and code, Run and Stop, serial monitor, wiring checks,
// sliders for sensors, and the moving pictures on the board. index.html passes in what it needs (see `api`).
import { Bench } from './bench.js';
import { Machine } from './machine.js';
import { isBoard } from './boards.js';
import { emptyProgram, exampleProgram, programFromWiring } from './blocksamples.js';
import { describe } from './devices.js';
import { loadBlockly, build, blockEditor } from './workspace.js';
import { picture, badge, showValue } from './draw.js';
import { voiceOf, clickOf, remember } from './voices.js';

const FRAME_MAX = 50, WALL_MS = 11, LOG_MAX = 20000, SAVE_WAIT = 500, CHECK_EVERY = 250, SLOW_FRAMES = 30, BLUR_WAIT = 250, KEYBOARD_MIN = 120;

const HTML = ico => `
<div class="sp-top"><div class="sp-tabs" role="tablist" aria-label="Simulator">
  <button role="tab" id="spT-code" data-tab="code" aria-controls="sp-code">Blocks</button><button role="tab" id="spT-serial" data-tab="serial" aria-controls="sp-serial">Serial</button><button role="tab" id="spT-checks" data-tab="checks" aria-controls="sp-checks">Checks<span id="spN" hidden></span></button></div>
  <button class="ib" id="spMute" aria-label="Sound" aria-pressed="true" title="Sound on or off">${ico('sound')}</button><button class="primary sp-run" data-run></button><button class="ib" id="spX" aria-label="Close the simulator panel" title="Close">${ico('x')}</button></div>
<div id="spErr" role="alert" hidden></div>
<div class="sp-page" id="sp-code" role="tabpanel" aria-labelledby="spT-code">
  <div id="spBlk"><p class="hint">Loading the blocks…</p></div><div class="sp-ed" hidden><pre id="spLines" aria-hidden="true"></pre><div class="sp-view"><pre id="spHl" aria-hidden="true"></pre><textarea id="spCode" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" wrap="off" aria-label="Sketch"></textarea></div></div>
  <div class="sp-foot"><button class="ib" id="spUndo" aria-label="Undo in the blocks" title="Undo in the blocks">${ico('undo')}</button><button id="spShow" aria-pressed="false"></button><button id="spCopy" hidden>Copy</button><select id="spSample" aria-label="Load blocks"></select><button id="spToBlocks" hidden>Use blocks</button><span id="spBoard"></span></div></div>
<div class="sp-page" id="sp-serial" role="tabpanel" aria-labelledby="spT-serial" hidden><pre id="spLog" tabindex="0" aria-label="Serial output"></pre>
  <form class="sp-foot" id="spForm"><input id="spIn" type="text" placeholder="Send to the board" aria-label="Send to the board" autocomplete="off" autocapitalize="off"><button>Send</button><button type="button" id="spClear">Clear</button></form></div>
<div class="sp-page" id="sp-checks" role="tabpanel" aria-labelledby="spT-checks" hidden><ul id="spList"></ul><p class="hint">The simulator works out voltages and currents, but not electrical noise, heat or exact timing. Check a real circuit before you power it.</p></div>`;

const WORDS = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|(?![\s\S])))|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|(^[ \t]*#[^\n]*)|\b(void|int|long|float|double|bool|boolean|byte|char|unsigned|signed|short|const|static|volatile|struct|enum|String|u?int(?:8|16|32|64)_t|size_t|if|else|for|while|do|switch|case|default|break|continue|return|true|false)\b|\b(\d[\w.]*|HIGH|LOW|OUTPUT|INPUT|INPUT_PULLUP|LED_BUILTIN|A\d+)\b|\b([A-Za-z_]\w*)(?=\s*\()/gm;
const KINDS = ['c', 's', 'p', 'k', 'n', 'f'];

export function mount(api) {
  const { esc, ico, S, feel } = api, $ = id => document.getElementById(id);
  const panel = $('simP'), pill = $('simPill'), card = $('simCtl'), layer = $('simL');
  panel.innerHTML = HTML(ico); pill.innerHTML = `<button data-act="code" aria-label="Open the blocks">${ico('blocks')}<span>Blocks</span></button><button class="primary sp-run" data-run></button>`;
  const code = $('spCode');
  let bench = null, machine = null, running = false, raf = 0, last = 0, shape = '', shown = null, tab = 'code', log = '', logNew = false, slow = 0, checked = 0, badLine = 0, held = null, editor = null, made = null, loaded = null, peek = false, starting = false, known = '', dev = null, saveT = 0, told = new Set();
  const drawn = new Map(), heard = new Map();

  /* ---- the sketch ---- */
  // A board carries blocks (S.blocks) or, from before there were blocks, a typed sketch (S.code), which can still be edited.
  const typed = () => !!S.code;
  const program = () => S.blocks || emptyProgram();
  /** An example board gets its blocks once; from then on they belong to the board. */
  function adopt() { if (!S.blocks && !S.code) S.blocks = exampleProgram(S.title, S.parts) || ''; }
  function compile() { try { made = build(program(), dev); } catch (e) { console.warn('blocks:', e); made = null; throw new Error('These blocks could not be read. Undo the last change, or load other blocks.'); } return made; }
  const later = () => { clearTimeout(saveT); saveT = setTimeout(() => { saveT = 0; api.save(); }, SAVE_WAIT); };
  function edited(state) { S.blocks = loaded = state; clearError(); later(); if (peek) showCode(); if (tab === 'checks' || !running) checks(); }
  function fill() { if (!editor || loaded === program()) return; try { editor.load(program()); } catch (e) { console.warn('blocks:', e); editor.load(emptyProgram()); api.status('The blocks of this board could not be read.'); } loaded = program(); }
  function showCode() { try { show(compile().code); } catch (e) { show(`// ${e.message}\n`); } }
  /** Shows the blocks, the sketch made from them, or a typed sketch. */
  function page() {
    const own = typed(), blocks = !own && !peek; $('spBlk').hidden = !blocks; $('spBlk').nextElementSibling.hidden = blocks; code.readOnly = !own;
    $('spT-code').textContent = own ? 'Code' : 'Blocks'; $('spUndo').hidden = !blocks; $('spShow').hidden = own; $('spShow').textContent = peek ? 'Show blocks' : 'Show code'; $('spShow').setAttribute('aria-pressed', String(peek)); $('spCopy').hidden = !peek || own; $('spSample').hidden = own || peek; $('spToBlocks').hidden = !own;
    document.body.classList.toggle('simfull', !panel.hidden && tab === 'code' && !own);
    if (own) { if (shown !== S.code) show(S.code); return; }
    if (panel.hidden || tab !== 'code') return;
    loadBlockly().then(() => {
      if (typed() || panel.hidden || tab !== 'code') return; if (peek) { showCode(); return; }
      if (!editor) { $('spBlk').innerHTML = ''; editor = blockEditor($('spBlk'), { small: api.small.matches, changed: edited, cue: feel.cue }); editor.devices(dev); }
      fill(); requestAnimationFrame(() => { if (!panel.hidden && !$('spBlk').hidden && tab === 'code') editor.show(); });
    }).catch(e => { console.warn('blocks:', e); $('spBlk').innerHTML = '<p class="hint">The blocks did not load. Close this panel and open it again.</p>'; });
  }
  function show(text) { code.value = shown = text; paint(); }
  function paint() {
    let out = '', at = 0; const t = code.value;
    for (const m of t.matchAll(WORDS)) { out += esc(t.slice(at, m.index)) + `<i class="${KINDS[m.slice(1).findIndex(x => x !== undefined)]}">${esc(m[0])}</i>`; at = m.index + m[0].length; }
    $('spHl').innerHTML = `${out}${esc(t.slice(at))}\n`;
    $('spLines').innerHTML = t.split('\n').map((_, i) => (i + 1 === badLine ? `<b>${i + 1}</b>` : i + 1)).join('\n');
    follow();
  }
  function follow() { $('spHl').style.transform = `translate(${-code.scrollLeft}px,${-code.scrollTop}px)`; $('spLines').style.transform = `translateY(${-code.scrollTop}px)`; }
  function changed() {
    shown = code.value; S.code = shown; if (badLine) { badLine = 0; $('spErr').hidden = true; }
    paint(); later();
  }
  function samples() {
    $('spSample').innerHTML = `<option value="">Load blocks…</option>${exampleProgram(S.title, S.parts) ? '<option value="own">Example for this board</option>' : ''}<option value="wiring">Make them from my wiring</option><option value="empty">Start again, empty</option>`;
    const b = S.parts.find(p => isBoard(p.type)), other = S.parts.find(p => api.kind(p.type) === 'board' && !isBoard(p.type));
    $('spBoard').textContent = b ? b.label : other ? `${other.label} cannot run programs here yet` : 'No board yet';
  }
  $('spSample').addEventListener('change', e => {
    const v = e.target.value; e.target.value = ''; if (!v) return;
    replace({ blocks: v === 'own' ? exampleProgram(S.title, S.parts) : v === 'wiring' ? programFromWiring(dev) : emptyProgram(), code: '' });
  });
  $('spToBlocks').addEventListener('click', () => replace({ blocks: '', code: '' }));
  function replace(next) {
    const old = { blocks: S.blocks, code: S.code }, fresh = !old.code && (!old.blocks || old.blocks === emptyProgram()); if (running) stop(); clearError(); Object.assign(S, next); adopt(); api.save(); page(); samples(); checks();
    if (fresh) return;
    const e = $('spErr'); e.className = 'info'; e.innerHTML = `<span>Your ${old.code ? 'sketch was' : 'blocks were'} replaced.</span><button>Put ${old.code ? 'it' : 'them'} back</button>`; e.hidden = false; e.onclick = () => { e.hidden = true; Object.assign(S, old); api.save(); page(); samples(); checks(); };
  }
  $('spShow').addEventListener('click', () => { peek = !peek; editor?.hide(); page(); });
  $('spUndo').addEventListener('click', () => editor?.undo());
  $('spCopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(code.value); api.status('The code is copied. Paste it into the Arduino app.'); $('spCopy').textContent = 'Copied'; } catch { code.focus(); code.select(); $('spCopy').textContent = 'Press copy'; } setTimeout(() => { $('spCopy').textContent = 'Copy'; }, 1500); });

  /* ---- running ---- */
  async function start() {
    if (starting || running) return; starting = true;
    try { await begin(); } catch (e) { console.warn('simulator:', e); api.status('The simulator could not start. Try again.'); } finally { starting = false; }
  }
  async function begin() {
    api.stopPlay(); clearError(); told = new Set(); log = ''; logNew = true; slow = 0; checked = 0; shape = '';
    if (!S.parts.length) { api.status('Put some parts on the board first, or load an example.'); return; }
    adopt(); look(); heard.clear(); bench = new Bench(api.board()); machine = null; made = null;
    if (bench.board) {
      machine = new Machine(bench, { onSerial: s => { log = (log + s.replaceAll('\r', '')).slice(-LOG_MAX); logNew = true; } });
      let text = S.code;
      if (!text) {
        try { await loadBlockly(); } catch (e) { console.warn('blocks:', e); api.status('The blocks did not load. Close the app and open it again.'); return; }
        try { text = compile().code; } catch (e) { oops(e.message); return; }
      }
      try { machine.load(text); } catch (e) { machine.fail(e); return failed(); }
    } else if (S.parts.some(p => api.kind(p.type) === 'board')) { api.status('That board cannot run programs here yet. Uno, Nano, Mega, ESP32, ESP8266 and Pico can.'); return; }
    feel.cue('run'); shape = signature(); running = true; last = performance.now(); document.body.classList.add('simrun');
    buttons(); if (api.small.matches && document.body.classList.contains('simfull')) close(); page();
    api.status(made?.problems.length ? made.problems[0].text : machine ? 'Running. Tap buttons to press them, tap a sensor to set what it measures.' : 'Running the circuit. Tap a switch to flip it.');
    raf = requestAnimationFrame(tick); select();
  }
  function stop() {
    if (!running) return;
    running = false; cancelAnimationFrame(raf); document.body.classList.remove('simrun'); release(); feel.quiet(); layer.innerHTML = ''; drawn.clear(); card.hidden = true; document.body.classList.remove('simcard'); buttons(); api.status('Stopped.');
  }
  function failed() {
    const { text, line } = machine.error; if (running) stop();
    if (typed()) feel.cue('error'); else { const id = made?.blockAt(line); oops(text, id); api.status(id ? 'The program stopped at the marked block.' : 'The program stopped.'); return; }
    badLine = line || 0; const e = $('spErr'); e.className = ''; e.innerHTML = `${line ? `<b>Line ${line}</b>` : ''}<span>${esc(text)}</span>`; e.hidden = false;
    e.onclick = () => { open('code'); toLine(line); }; open('code'); paint(); toLine(line, false); api.status(line ? `The sketch stopped at line ${line}.` : 'The sketch stopped.');
  }
  /** Something is wrong with the blocks: say it, and show the block. */
  function oops(text, id) { feel.cue('error'); const e = $('spErr'); e.className = ''; e.innerHTML = `<span>${esc(text)}</span>`; e.hidden = false; e.onclick = () => toBlock(id); toBlock(id); }
  function toBlock(id) { peek = false; open('code'); if (id) loadBlockly().then(() => setTimeout(() => editor?.mark(id), 120)).catch(() => {}); }
  function clearError() { badLine = 0; $('spErr').hidden = true; if (shown !== null) paint(); }
  function toLine(n, focus = true) {
    if (!n) return; const lines = code.value.split('\n'), at = lines.slice(0, n - 1).reduce((s, l) => s + l.length + 1, 0);
    if (focus) { code.focus(); code.setSelectionRange(at, at + (lines[n - 1] || '').length); }
    const h = parseFloat(getComputedStyle(code).lineHeight); code.scrollTop = Math.max(0, (n - 4) * h); follow();
  }
  function tick(now) {
    if (!running) return;
    const dt = Math.min(FRAME_MAX, now - last); last = now;
    if (machine) {
      slow = machine.run(machine.t + dt * 1000, WALL_MS) ? Math.max(0, slow - 1) : slow + 1;
      if (machine.error) return failed();
      if (slow === SLOW_FRAMES) api.status('This program works so hard that it runs slower than real time.');
    }
    bench.frame(dt); draw(); sound(dt);
    if (now - checked > CHECK_EVERY) { checked = now; checks(); moveCard(); }
    if (logNew) paintLog();
    raf = requestAnimationFrame(tick);
  }
  function poke() { bench.touch(); if (machine) machine.levels(); }

  /* ---- pictures on the board ---- */
  function draw() {
    const seen = new Set();
    for (const p of bench.parts) {
      const at = api.place(p.id); if (!at) continue;
      const art = picture(p), b = isBoard(p.type) ? (p === bench.board ? null : ['off', '#5b6670']) : badge(p, bench.anyWire(p)), lit = p === bench.board && onBoardLed();
      let html = '';
      if (art) html += `<g transform="translate(${at.flip ? at.x + at.w : at.x} ${at.y}) scale(${at.flip ? -1 : 1} 1)">${at.under || ''}${art}</g>`;
      if (lit) html += `<circle cx="${at.pw - 16}" cy="16" r="11" fill="#ffc21a" opacity=".35"/><circle cx="${at.pw - 16}" cy="16" r="4.5" fill="#ffd45a"/>`;
      if (b) { const w = b[0].length * 6.6 + 20; html += `<g transform="translate(${at.pw / 2} ${at.ph + 14 + (art && at.under ? at.h + 8 : 0)})"><rect x="${-w / 2}" y="-10" width="${w}" height="20" rx="10" fill="${b[1]}"/><text y="4" font-size="11.5" font-weight="600" fill="#fff" text-anchor="middle">${esc(b[0])}</text></g>`; }
      const key = html && `<g data-p="${esc(p.id)}" data-sp transform="${at.xf}">${html}</g>`;
      if (!key) continue;
      seen.add(p.id); const old = drawn.get(p.id); if (old && old.key === key) continue;
      const t = document.createElementNS('http://www.w3.org/2000/svg', 'g'); t.innerHTML = key;
      if (old) old.el.replaceWith(t); else layer.append(t); drawn.set(p.id, { key, el: t });
    }
    for (const [id, d] of drawn) if (!seen.has(id)) { d.el.remove(); drawn.delete(id); }
  }
  function onBoardLed() { const { led, ledLow } = bench.profile, s = led === null ? null : machine.pins.get(led); return !!s && s.mode === 1 && (s.duty ?? s.level) > 0 !== !!ledLow; }

  /* ---- sound and vibration ---- */
  function sound(dt) {
    const voices = new Map();
    for (const p of bench.parts) {
      const before = heard.get(p.id) || remember(p), v = voiceOf(p, before, dt), click = clickOf(p, before);
      if (v) voices.set(p.id, v); if (click) feel.cue(click); heard.set(p.id, remember(p));
    }
    feel.parts(voices);
  }

  /* ---- buttons, switches and sliders ---- */
  function press(id) {
    const p = running && bench.byId.get(id); if (!p?.model?.tap || p.model.tap !== 'hold') return false;
    held = p.id; p.state.on = true; poke(); return true;
  }
  function release() { if (held === null) return; const p = bench.byId.get(held); held = null; if (p) { p.state.on = false; if (running) poke(); } }
  function tapped(id) { const p = running && bench.byId.get(id); if (p?.model?.tap !== 'flip') return; p.state.on = !p.state.on; poke(); }
  let cardFor = '';
  function select() {
    const p = running && bench.byId.get(api.selected()), list = p?.model?.ctl; card.hidden = !list?.length; document.body.classList.toggle('simcard', !card.hidden); cardFor = list?.length ? p.id : ''; if (!cardFor) return;
    card.innerHTML = `<b>${esc(p.label)}</b>${list.map((c, i) => (c.on ? `<label class="sw-row"><span>${c.label}</span><input type="checkbox" role="switch" data-c="${i}"></label>` : `<label><span>${c.label}<output data-o="${i}"></output></span><input aria-label="${c.label}" type="range" data-c="${i}" min="${c.log ? Math.log(c.min) : c.min}" max="${c.log ? Math.log(c.max) : c.max}" step="${c.log ? 0.01 : c.step}"></label>`)).join('')}`;
    moveCard();
  }
  function moveCard() {
    const p = cardFor && bench.byId.get(cardFor); if (!p) return;
    p.model.ctl.forEach((c, i) => { const el = card.querySelector(`[data-c="${i}"]`), v = p.state[c.key]; if (c.on) el.checked = !!v; else { if (document.activeElement !== el || !el.matches(':active')) el.value = c.log ? Math.log(v) : v; card.querySelector(`[data-o="${i}"]`).textContent = showValue(c, v); } });
  }
  card.addEventListener('input', e => {
    const p = bench?.byId.get(cardFor), c = p?.model.ctl[e.target.dataset.c]; if (!c) return;
    const v = c.on ? e.target.checked : Number(e.target.value); p.state[c.key] = c.log ? Number(Math.exp(v).toPrecision(2)) : v; poke(); moveCard();
  });

  /* ---- serial and checks ---- */
  function paintLog() { if (panel.hidden || tab !== 'serial') return; logNew = false; const l = $('spLog'), end = l.scrollTop + l.clientHeight > l.scrollHeight - 30; l.textContent = log || (running ? '' : 'What your program sends to the Serial tab appears here.'); if (end) l.scrollTop = l.scrollHeight; }
  let listed = '';
  function checks() {
    if (!running && !typed() && window.Blockly?.Blocks.part_switch) try { compile(); } catch { /* said when it is run */ }
    const b = running ? bench : new Bench(api.board()), own = typed() || !made ? [] : made.problems, list = [...own, ...(b.issues()), ...(running && machine ? machine.warnings.values() : [])].filter((x, i, a) => a.findIndex(y => y.text === x.text) === i);
    for (const x of list) if (running && !told.has(x.id)) { told.add(x.id); if (x.bad) api.status(x.text); }
    const n = list.length; $('spN').hidden = !n; $('spN').textContent = n;
    const key = JSON.stringify(list.map(x => [x.text, x.bad])); if (key === listed) return; listed = key;
    $('spList').innerHTML = n ? list.map(x => `<li><button data-part="${esc(x.part || '')}" data-block="${esc(x.block || '')}" class="${x.bad ? 'bad' : ''}">${esc(x.text)}</button></li>`).join('') : '<li class="fine">Nothing wrong found.</li>';
  }
  $('spList').addEventListener('click', e => { const b = e.target.closest('[data-part]'); if (!b) return; if (b.dataset.block) toBlock(b.dataset.block); else if (b.dataset.part) api.choose(b.dataset.part); });
  $('spForm').addEventListener('submit', e => { e.preventDefault(); const v = $('spIn').value; if (!running || !machine) { api.status('Press Run first, then send.'); return; } machine.serialIn(`${v}\n`); $('spIn').value = ''; });
  $('spClear').addEventListener('click', () => { log = ''; logNew = true; paintLog(); });

  /* ---- the panel ---- */
  function open(which = tab, focus = false) {
    tab = which; const was = panel.hidden; panel.hidden = false; document.body.classList.add('simopen'); api.catchBack();
    for (const t of ['code', 'serial', 'checks']) { $(`sp-${t}`).hidden = t !== tab; $(`spT-${t}`).setAttribute('aria-selected', String(t === tab)); $(`spT-${t}`).tabIndex = t === tab ? 0 : -1; }
    adopt(); look(); if (which !== 'code') editor?.hide(); page();
    if (tab === 'checks') checks(); if (tab === 'serial') { logNew = true; paintLog(); } if (tab === 'code') follow();
    if (focus) $(`spT-${tab}`).focus(); if (was) { samples(); checks(); api.fit(); }
  }
  function close() { editor?.hide(); panel.hidden = true; document.body.classList.remove('simopen', 'typing', 'simfull'); api.catchBack(); api.fit(); pill.querySelector('[data-act=code]').focus({ preventScroll: true }); }
  function buttons() { document.querySelectorAll('[data-run]').forEach(b => { b.innerHTML = running ? `${ico('stop')}<span>Stop</span>` : `${ico('play')}<span>Run</span>`; b.classList.toggle('on', running); }); }
  document.addEventListener('click', e => { if (!e.target.closest('[data-run]')) return; if (running) { stop(); feel.cue('stop'); } else start(); });
  pill.addEventListener('click', e => { if (e.target.closest('[data-act=code]')) panel.hidden ? open() : close(); });
  panel.querySelector('.sp-tabs').addEventListener('click', e => { const t = e.target.closest('[data-tab]'); if (t) open(t.dataset.tab); });
  panel.querySelector('.sp-tabs').addEventListener('keydown', e => { const d = { ArrowRight: 1, ArrowLeft: 2 }[e.key]; if (!d) return; const l = ['code', 'serial', 'checks']; open(l[(l.indexOf(tab) + d) % 3], true); });
  $('spX').addEventListener('click', close);
  $('spMute').addEventListener('click', () => api.setSound($('spMute').getAttribute('aria-pressed') !== 'true'));
  function showSound(on) { $('spMute').innerHTML = ico(on ? 'sound' : 'mute'); $('spMute').setAttribute('aria-pressed', String(on)); }
  addEventListener('pagehide', () => { if (saveT) api.save(); }); document.addEventListener('visibilitychange', () => { if (document.hidden && saveT) api.save(); });
  code.addEventListener('input', changed); code.addEventListener('scroll', follow);
  code.addEventListener('keydown', e => {
    if (code.readOnly) return; const put = t => { e.preventDefault(); code.setRangeText(t, code.selectionStart, code.selectionEnd, 'end'); changed(); };
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (running) stop(); start(); return; }
    if (e.key === 'Escape') { $('spT-code').focus(); return; } // the way out for keyboard users, as Tab indents
    if (e.key === 'Tab' && !e.shiftKey) put('  ');
    if (e.key === 'Enter' && !e.isComposing) { const before = code.value.slice(0, code.selectionStart), line = before.slice(before.lastIndexOf('\n') + 1); put(`\n${/^\s*/.exec(line)[0]}${/\{\s*$/.test(line) ? '  ' : ''}`); }
  });
  /* While typing on a phone the board makes room for the keyboard. */
  let blurT = 0; const room = () => { const v = window.visualViewport; document.body.style.height = v && document.body.classList.contains('typing') && innerHeight - v.height > KEYBOARD_MIN ? `${v.height}px` : ''; };
  code.addEventListener('focus', () => { clearTimeout(blurT); if (api.small.matches && !code.readOnly) document.body.classList.add('typing'); room(); });
  code.addEventListener('blur', () => { blurT = setTimeout(() => { document.body.classList.remove('typing'); room(); }, BLUR_WAIT); });
  window.visualViewport?.addEventListener('resize', room);
  // Turning the phone changes the board's shape completely, so the circuit is fitted again.
  screen.orientation?.addEventListener?.('change', () => { if (!panel.hidden) requestAnimationFrame(() => requestAnimationFrame(api.fit)); });

  /* ---- the page tells us things ---- */
  const signature = () => JSON.stringify([S.parts.map(p => [p.id, p.type, p.label, p.extra]), S.wires.map(w => [w.a, w.b])]);
  /** Works out again what the blocks can do, when parts or wires have changed. */
  function look() { const now = signature(); if (dev && now === known) return; known = now; dev = describe(api.board()); editor?.devices(dev); if (peek && !panel.hidden && !typed()) showCode(); }
  let was = null;
  function boardChanged() {
    adopt(); look();
    if (was && (was.code !== S.code || (was.blocks !== S.blocks && S.blocks !== loaded))) { if (running) stop(); clearError(); page(); }
    was = { code: S.code, blocks: S.blocks };
    if (!panel.hidden) samples();
    if (!running) { if (!panel.hidden) checks(); return; }
    if (!S.parts.length) { stop(); return; }
    const now = signature(); if (now === shape) { select(); return; }
    shape = now; const old = bench; bench = new Bench(api.board(), old);
    if (machine && bench.board && old.board && bench.board.id === old.board.id && bench.board.type === old.board.type) machine.rewire(bench); else if (machine || bench.board) { stop(); api.status('The microcontroller changed, so the program stopped.'); return; }
    select();
  }
  adopt(); look(); was = { code: S.code, blocks: S.blocks }; buttons(); samples(); page();
  (window.requestIdleCallback || setTimeout)(() => loadBlockly().catch(e => console.warn('blocks:', e))); // so the first Run is quick
  new ResizeObserver(() => { if (editor && !$('spBlk').hidden && !panel.hidden) editor.resize(); }).observe($('spBlk'));
  return { boardChanged, press, release, tapped, stop, get running() { return running; }, open, close, showSound };
}
