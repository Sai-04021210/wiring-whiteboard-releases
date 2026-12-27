// The block editor: loads Blockly when it is first needed, puts it on the page, and turns saved blocks into a sketch.
import { defineBlocks, setDevices, refreshParts, partDrawer, TOOLBOX } from './blockdefs.js';
import { generate } from './blockgen.js';

const FILES = ['blockly_compressed.js', 'blocks_compressed.js', 'en.js'], HOME = new URL('../vendor/blockly/', import.meta.url).href;
const PHONE_SCALE = 0.8, DESK_SCALE = 0.9, MARGIN = 14, SCROLLBAR = 9, SNAP = { snapRadius: 48, connectingSnapRadius: 68 }; // generous, for fingers
const STYLES = { part: '#2e7d5b', event: '#b18e35', control: '#b18e35', loop: '#b18e35', logic: '#4f8f2f', math: '#3f71b5', text: '#b32d5e', variable: '#d05f2d', procedure: '#7c5385', pin: '#4b6b78', list: '#3f71b5' };

const script = file => new Promise((done, fail) => { const s = document.createElement('script'); s.src = HOME + file; s.onload = done; s.onerror = () => { s.remove(); fail(new Error(`${file} did not load`)); }; document.head.append(s); });
let loading = null;
/** Loads the library once. After a failure the next call tries again. */
export function loadBlockly() {
  return loading ||= (async () => { for (const f of FILES) await script(f); defineBlocks(window.Blockly); return window.Blockly; })().catch(e => { loading = null; throw e; });
}

/** Saved blocks to a sketch, without showing them. Needs loadBlockly() first. */
export function build(state, dev) {
  const { Blockly } = window, ws = new Blockly.Workspace(); setDevices(dev);
  try { Blockly.serialization.workspaces.load(JSON.parse(state), ws, { recordUndo: false }); return generate(ws, dev); } finally { ws.dispose(); }
}

/** Blockly asks for names and, on phones, for numbers and texts: our own dialog instead of the browser's. */
function dialogs(Blockly) {
  const box = document.createElement('dialog'); box.id = 'spAsk'; box.setAttribute('aria-labelledby', 'spAskT');
  box.innerHTML = '<form method="dialog"><div class="ask"><h2 id="spAskT"></h2><div class="ask-row"><input id="spAskI" type="text" autocomplete="off" autocapitalize="off" aria-labelledby="spAskT"><button type="button" id="spAskS" aria-label="Plus or minus">±</button></div></div><div class="dbar"><button type="button" id="spAskC">Cancel</button><button class="primary" value="ok">OK</button></div></form>';
  document.body.append(box); const $ = q => box.querySelector(q), input = $('#spAskI');
  let answer = null; const finish = v => { const f = answer; answer = null; if (box.open) box.close(); f?.(v); };
  box.addEventListener('close', () => finish(box.returnValue === 'ok' ? (input.hidden ? true : input.value) : null));
  $('#spAskC').addEventListener('click', () => { box.returnValue = ''; box.close(); });
  $('#spAskS').addEventListener('click', () => { input.value = input.value.startsWith('-') ? input.value.slice(1) : `-${input.value}`; input.focus(); });
  const ask = (title, start, done, extra = {}) => {
    answer = done; box.returnValue = ''; $('#spAskT').textContent = title; input.hidden = start === null; $('#spAskC').hidden = !!extra.only;
    const numeric = start !== null && start !== '' && Number.isFinite(Number(start)); $('#spAskS').hidden = !numeric; input.inputMode = numeric ? 'decimal' : 'text'; input.value = start ?? ''; box.showModal(); if (!input.hidden) { input.focus(); input.select(); }
  };
  Blockly.dialog.setPrompt((title, start, done) => ask(title, start ?? '', done));
  Blockly.dialog.setConfirm((title, done) => ask(title, null, v => done(!!v)));
  Blockly.dialog.setAlert((title, done) => ask(title, null, () => done?.(), { only: true }));
}

const look = Blockly => Blockly.Theme.defineTheme('whiteboard', {
  name: 'whiteboard', base: Blockly.Themes.Classic,
  blockStyles: Object.fromEntries(Object.entries(STYLES).map(([k, c]) => [`${k}_blocks`, { colourPrimary: c }])),
  categoryStyles: Object.fromEntries(Object.entries(STYLES).map(([k, c]) => [`${k}_category`, { colour: c }])),
  componentStyles: { workspaceBackgroundColour: 'var(--field)', toolboxBackgroundColour: 'var(--panel)', toolboxForegroundColour: 'var(--ink)', flyoutBackgroundColour: 'var(--hover)', flyoutForegroundColour: 'var(--ink)', flyoutOpacity: 1, scrollbarColour: 'var(--sub)', scrollbarOpacity: 0.35 },
  fontStyle: { family: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', weight: '500', size: 11.5 },
});

/** Puts the editor into `host`. `changed(state)` is called after each edit by the person, never after load(). `cue(name)` plays what a block does. */
export function blockEditor(host, { small, changed, cue }) {
  const { Blockly } = window; let dev = null, shown = '', place = 'home'; // where to scroll to when it is next on the screen
  dialogs(Blockly); Blockly.Scrollbar.scrollbarThickness = SCROLLBAR; Object.assign(Blockly.config, SNAP);
  const ws = Blockly.inject(host, { toolbox: TOOLBOX, theme: look(Blockly), renderer: 'thrasos', media: `${HOME}media/`, sounds: false, trashcan: true, move: { scrollbars: true, drag: true, wheel: true },
    zoom: { controls: false, wheel: false, pinch: true, startScale: small ? PHONE_SCALE : DESK_SCALE, minScale: 0.35, maxScale: 2 } });
  ws.registerToolboxCategoryCallback('MY_PARTS', () => partDrawer(dev || { list: [] }));
  const state = () => JSON.stringify(Blockly.serialization.workspaces.save(ws));
  ws.addChangeListener(e => { if (e.isUiEvent || ws.isDragging()) return; const now = state(); if (now !== shown) { shown = now; changed(now); } });
  ws.addChangeListener(e => {
    const { Events } = Blockly;
    if (e.type === Events.BLOCK_DRAG && e.isStart) cue('pick');
    else if (e.type === Events.BLOCK_MOVE && e.newParentId && e.newParentId !== e.oldParentId && e.reason?.includes('connect')) cue('snap');
    else if (e.type === Events.BLOCK_DELETE) cue('bin');
  });
  const home = () => { const b = ws.getBlocksBoundingBox(); ws.scroll(MARGIN - b.left * ws.scale, MARGIN - b.top * ws.scale); };
  return {
    load(text) {
      Blockly.hideChaff(); Blockly.Events.disable();
      try { Blockly.serialization.workspaces.load(JSON.parse(text), ws, { recordUndo: false }); } finally { Blockly.Events.enable(); shown = state(); ws.clearUndo(); }
      place = 'home';
    },
    devices(next) { dev = next; setDevices(next); Blockly.Events.disable(); try { refreshParts(ws); } finally { Blockly.Events.enable(); } if (ws.getFlyout()?.isVisible()) ws.getToolbox().clearSelection(); },
    resize() { Blockly.svgResize(ws); }, undo() { ws.undo(false); },
    /** On the screen again. Hidden, the library shrinks to nothing and forgets its place, so it is put back. */
    show() { Blockly.svgResize(ws); if (place === 'home') home(); else if (place) ws.scroll(place.x, place.y); place = null; },
    /** Call before it is hidden. */
    hide() { Blockly.hideChaff(); ws.getToolbox()?.clearSelection(); place ||= { x: ws.scrollX, y: ws.scrollY }; },
    mark(id) { const b = id && ws.getBlockById(id); if (!b) return false; ws.centerOnBlock(id); ws.scroll(MARGIN - b.getRootBlock().getRelativeToSurfaceXY().x * ws.scale, ws.scrollY); Blockly.common.setSelected(b); return true; },
  };
}
