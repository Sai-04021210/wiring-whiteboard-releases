// The blocks of the editor: the ones for parts and pins, and the drawers they come from.
// Loops, logic, math, text, variables and functions are Blockly's own blocks.
import { choices } from './devices.js';

export const COLOURS = { red: [255, 0, 0], orange: [255, 90, 0], yellow: [255, 190, 0], green: [0, 255, 0], cyan: [0, 255, 255], blue: [0, 0, 255], purple: [160, 0, 255], pink: [255, 40, 120], white: [255, 255, 255], off: [0, 0, 0] };
export const NOTES = { C4: 262, D4: 294, E4: 330, F4: 349, G4: 392, A4: 440, B4: 494, C5: 523, D5: 587, E5: 659, F5: 698, G5: 784, A5: 880, B5: 988, C6: 1047 };
const NONE = '(nothing here yet)', GONE = '(not on the board)';

const cap = s => s[0].toUpperCase() + s.slice(1);
const options = o => o.map(([text, value]) => [text, value]);
const part = (kind, name = 'PART') => ({ type: 'field_part', name, kind });
const pick = (name, list) => ({ type: 'field_dropdown', name, options: options(list) });
const number = name => ({ type: 'input_value', name, check: 'Number' });
const any = name => ({ type: 'input_value', name });
const does = (type, message0, args0, style, more) => ({ type, message0, args0, style, previousStatement: null, nextStatement: null, inputsInline: true, ...more });
const gives = (type, message0, args0, output, style, more) => ({ type, message0, args0, output, style, inputsInline: true, ...more });
/** A block that starts something: it wraps the blocks inside it and joins to nothing. */
const hat = (type, message0, args0, more) => ({ type, message0, args0, message1: 'do %1', args1: [{ type: 'input_statement', name: 'DO' }], style: 'event_blocks', inputsInline: true, ...more });

const DEFINITIONS = [
  hat('when_start', 'when the board starts', []),
  hat('forever', 'repeat forever', []),
  hat('when_is', 'when %1', [part('is')]),
  hat('every', 'every %1 seconds', [number('SECONDS')]),
  does('wait', 'wait %1 seconds', [number('SECONDS')], 'loop_blocks'),
  does('part_switch', 'turn %1 %2', [part('switch'), pick('TO', [['on', 'ON'], ['off', 'OFF'], ['the other way', 'FLIP']])], 'part_blocks'),
  does('part_dim', 'set %1 brightness to %2 %', [part('dim'), number('LEVEL')], 'part_blocks'),
  does('part_tone', 'play %1 Hz on %2 for %3 seconds', [number('HZ'), part('tone'), number('SECONDS')], 'part_blocks'),
  does('part_sound', 'start %1 Hz on %2', [number('HZ'), part('tone')], 'part_blocks'),
  does('part_quiet', 'stop the sound on %1', [part('tone')], 'part_blocks'),
  gives('note', 'note %1', [pick('NOTE', Object.keys(NOTES).map(n => [n, n]))], 'Number', 'part_blocks'),
  does('part_servo', 'turn %1 to %2 °', [part('servo'), number('ANGLE')], 'part_blocks'),
  does('part_colour', 'set %1 to %2', [part('colour'), pick('COLOUR', Object.keys(COLOURS).map(n => [n, n]))], 'part_blocks'),
  does('part_pixel', 'set light %1 of %2 to %3', [number('N'), part('strip'), pick('COLOUR', Object.keys(COLOURS).map(n => [n, n]))], 'part_blocks'),
  does('part_motor', 'run %1 %2 at %3 % speed', [part('motor'), pick('WAY', [['forward', 'FORWARD'], ['backward', 'BACKWARD']]), number('SPEED')], 'part_blocks'),
  does('part_motor_stop', 'stop %1', [part('motor')], 'part_blocks'),
  does('part_show', 'show %1 on %2 line %3', [any('TEXT'), part('display'), number('LINE')], 'part_blocks'),
  does('part_clear', 'clear %1', [part('display')], 'part_blocks'),
  gives('part_is', '%1', [part('is')], 'Boolean', 'part_blocks'),
  gives('part_read', '%1', [part('read')], 'Number', 'part_blocks'),
  does('board_led', 'turn the small light on the board %1', [pick('TO', [['on', 'ON'], ['off', 'OFF'], ['the other way', 'FLIP']])], 'pin_blocks'),
  does('pin_write', 'set pin %1 %2', [part('pin', 'PIN'), pick('TO', [['on', 'ON'], ['off', 'OFF'], ['the other way', 'FLIP']])], 'pin_blocks'),
  does('pin_pwm', 'set pin %1 to %2 %', [part('pwm', 'PIN'), number('LEVEL')], 'pin_blocks'),
  gives('pin_read', 'pin %1 is on', [part('pin', 'PIN')], 'Boolean', 'pin_blocks'),
  gives('pin_analog', 'reading of pin %1', [part('adc', 'PIN')], 'Number', 'pin_blocks'),
  gives('seconds', 'seconds since the start', [], 'Number', 'math_blocks'),
  gives('math_rescale', 'change %1 from %2 – %3 to %4 – %5', ['VALUE', 'A', 'B', 'C', 'D'].map(number), 'Number', 'math_blocks'),
  gives('text_decimals', '%1 with %2 decimals', [number('VALUE'), number('DECIMALS')], 'String', 'text_blocks'),
  does('serial_print', 'send %1 to the Serial tab', [any('TEXT')], 'text_blocks'),
];

let known = null;
/** Tells the part dropdowns what is on the board now. */
export function setDevices(dev) { known = dev; }

/** Teaches Blockly our blocks. Call once per loaded copy of the library. */
export function defineBlocks(Blockly) {
  if (Blockly.Blocks.part_switch) return;
  /** A dropdown of parts. It keeps a part that has left the board, so taking a part away never breaks a sketch. */
  class FieldPart extends Blockly.FieldDropdown {
    constructor(kind) {
      super(function () {
        const list = known ? choices(known, kind) : [], v = this?.wanted;
        if (v && !list.some(o => o[1] === v)) list.push([GONE, v]);
        return list.length ? list : [[NONE, '']];
      });
      this.kind = kind;
    }
    static fromJson(o) { return new this(o.kind); }
    doClassValidation_(v) { if (typeof v !== 'string') return null; this.wanted = v; return v; }
    doValueUpdate_(v) { this.wanted = v; this.getOptions(false); super.doValueUpdate_(v); }
    refresh() {
      if (!this.wanted && known) { const first = choices(known, this.kind)[0]; if (first) { this.setValue(first[1]); return; } }
      this.doValueUpdate_(this.getValue()); this.forceRerender();
    }
  }
  Blockly.fieldRegistry.register('field_part', FieldPart);
  Blockly.common.defineBlocksWithJsonArray(DEFINITIONS);
  delete Blockly.Blocks.procedures_ifreturn; // an early way out of a function: more confusing than useful here
}

/** Shows new names and new parts in the blocks that are already there. */
export function refreshParts(ws) { for (const b of ws.getAllBlocks(false)) for (const i of b.inputList) for (const f of i.fieldRow) f.refresh?.(); }

/* ---- the drawers ---- */
const num = NUM => ({ shadow: { type: 'math_number', fields: { NUM } } });
const txt = TEXT => ({ shadow: { type: 'text', fields: { TEXT } } });
const block = (type, inputs, fields, extraState) => ({ kind: 'block', type, ...(inputs && { inputs }), ...(fields && { fields }), ...(extraState && { extraState }) });
const label = text => ({ kind: 'label', text });
const drawer = (name, categorystyle, contents) => ({ kind: 'category', name, categorystyle, contents });

export const TOOLBOX = { kind: 'categoryToolbox', contents: [
  { kind: 'category', name: 'My parts', categorystyle: 'part_category', custom: 'MY_PARTS' },
  drawer('Control', 'control_category', [
    block('when_start'), block('forever'), block('every', { SECONDS: num(5) }), block('wait', { SECONDS: num(1) }),
    block('controls_if'), block('controls_if', undefined, undefined, { hasElse: true }), block('controls_repeat_ext', { TIMES: num(10) }), block('controls_whileUntil'),
    block('controls_for', { FROM: num(1), TO: num(10), BY: num(1) }), block('controls_flow_statements')]),
  drawer('Logic', 'logic_category', [block('logic_compare', { A: num(0), B: num(0) }), block('logic_operation'), block('logic_negate'), block('logic_boolean'), block('logic_ternary')]),
  drawer('Math', 'math_category', [block('math_number'), block('math_arithmetic', { A: num(1), B: num(1) }), block('math_random_int', { FROM: num(1), TO: num(10) }), block('math_round', { NUM: num(3.7) }), block('math_single', { NUM: num(9) }),
    block('math_modulo', { DIVIDEND: num(10), DIVISOR: num(3) }), block('math_constrain', { VALUE: num(50), LOW: num(0), HIGH: num(100) }), block('math_rescale', { VALUE: num(50), A: num(0), B: num(100), C: num(0), D: num(180) }), block('seconds')]),
  drawer('Text', 'text_category', [block('text'), block('text_join', { ADD0: txt('Hello '), ADD1: txt('world') }, undefined, { itemCount: 2 }), block('text_length', { VALUE: txt('abc') }), block('text_decimals', { VALUE: num(3.14159), DECIMALS: num(1) }), block('serial_print', { TEXT: txt('Hello') })]),
  { kind: 'category', name: 'Variables', categorystyle: 'variable_category', custom: 'VARIABLE' },
  { kind: 'category', name: 'Functions', categorystyle: 'procedure_category', custom: 'PROCEDURE' },
  drawer('Pins', 'pin_category', [block('board_led'), block('pin_write'), block('pin_pwm', { LEVEL: num(50) }), block('pin_read'), block('pin_analog')]),
] };

/** The first drawer: each part on the board with the blocks that fit it. */
export function partDrawer(dev) {
  const out = [], seen = new Map();
  for (const d of dev.list) {
    const P = { PART: d.key }, b = [];
    if (d.is) b.push(block('when_is', undefined, P), block('part_is', undefined, P));
    for (const r of d.read || []) b.push(block('part_read', undefined, { PART: `${d.key}|${r.key}` }));
    if (d.switch) b.push(block('part_switch', undefined, P));
    if (d.dim) b.push(block('part_dim', { LEVEL: num(50) }, P));
    if (d.tone) b.push(block('part_tone', { HZ: num(1000), SECONDS: num(0.2) }, P), block('part_sound', { HZ: num(1000) }, P), block('part_quiet', undefined, P), block('note'));
    if (d.servo) b.push(block('part_servo', { ANGLE: num(90) }, P));
    if (d.colour) b.push(block('part_colour', undefined, P));
    if (d.strip) b.push(block('part_pixel', { N: num(1) }, P));
    if (d.motor) b.push(block('part_motor', { SPEED: num(100) }, P), block('part_motor_stop', undefined, P));
    if (d.display) b.push(block('part_show', { TEXT: txt('Hello'), LINE: num(1) }, P), block('part_clear', undefined, P));
    if (!seen.has(d.id)) { seen.set(d.id, true); out.push(label(cap(d.label || d.type))); }
    out.push(...b);
  }
  return out.length ? out : [label('Add parts to the board'), label('and wire them up.'), label('Their blocks appear here.')];
}
