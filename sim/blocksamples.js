// Blocks to begin with: an empty pair, the example boards, and a first program made from the wiring.
const NEXT_ROW = 40;

/* A small way to write blocks down. `chain` hangs statements under each other. */
let count = 0;
const id = () => `s${++count}`;
const B = (type, fields, inputs) => ({ type, id: id(), ...(fields && { fields }), ...(inputs && { inputs: Object.fromEntries(Object.entries(inputs).filter(([, v]) => v).map(([k, v]) => [k, { [v.shadow ? 'shadow' : 'block']: v.shadow || v }])) }) });
const chain = list => list.reduceRight((next, b) => (next ? { ...b, next: { block: next } } : b), null);
const n = NUM => ({ shadow: { type: 'math_number', id: id(), fields: { NUM } } }), t = TEXT => ({ shadow: { type: 'text', id: id(), fields: { TEXT } } });
const V = name => ({ id: `v_${name}` }), get = name => B('variables_get', { VAR: V(name) }), set = (name, v) => B('variables_set', { VAR: V(name) }, { VALUE: v });
const read = (part, key) => B('part_read', { PART: `${part}|${key}` }), turn = (part, TO) => B('part_switch', { PART: part, TO }), wait = s => B('wait', null, { SECONDS: n(s) });
const show = (part, line, v) => B('part_show', { PART: part }, { TEXT: v, LINE: n(line) }), say = v => B('serial_print', null, { TEXT: v }), beep = (part, hz, s) => B('part_tone', { PART: part }, { HZ: n(hz), SECONDS: n(s) });
const join = (...v) => ({ ...B('text_join', null, Object.fromEntries(v.map((x, i) => [`ADD${i}`, x]))), extraState: { itemCount: v.length } });
const is = (a, OP, b) => B('logic_compare', { OP }, { A: a, B: b });
const when = (cond, yes, no) => ({ ...B('controls_if', null, { IF0: cond, DO0: chain(yes), ELSE: no && chain(no) }), ...(no && { extraState: { hasElse: true } }) });
const decimals = (v, d) => B('text_decimals', null, { VALUE: v, DECIMALS: n(d) });

function program(tops, vars = []) {
  let y = 30; const height = b => (b ? 1 + Object.values(b.inputs || {}).reduce((s, i) => s + (i.block && !['part_read', 'variables_get'].includes(i.block.type) ? height(i.block) : 0), 0) + height(b.next?.block) : 0);
  const blocks = tops.map(b => { const at = { ...b, x: 20, y }; y += 60 + height(b) * NEXT_ROW; return at; });
  return JSON.stringify({ blocks: { languageVersion: 0, blocks }, ...(vars.length && { variables: vars.map(name => ({ name, id: `v_${name}` })) }) });
}
const hat = (type, list = [], fields, inputs) => B(type, fields, { ...inputs, DO: chain(list) });

const EXAMPLES = {
  'Arduino parking sensor': { needs: { sonar: 'hcsr04', lcd: 'lcd_i2c', bz: 'buzzer', led: 'led' }, make: ({ sonar, lcd, bz, led }) => program([
    hat('when_start', [show(lcd, 1, t('Parking sensor')), wait(1)]),
    hat('forever', [
      set('distance', read(sonar, 'cm')), show(lcd, 1, t('Distance:')), show(lcd, 2, join(get('distance'), t(' cm'))), say(join(t('Distance: '), get('distance'))),
      when(is(get('distance'), 'LT', n(100)),
        [turn(led, 'ON'), beep(bz, 1000, 0.06), turn(led, 'OFF'), B('wait', null, { SECONDS: B('math_arithmetic', { OP: 'DIVIDE' }, { A: get('distance'), B: n(150) }) })],
        [wait(0.2)]),
    ])], ['distance']) },
  'ESP32 weather station': { needs: { scr: 'oled_i2c', env: 'bme280', led: 'led', btn: 'button' }, make: ({ scr, env, led, btn }) => program([
    hat('when_start', [set('page', n(1))]),
    hat('when_is', [B('math_change', { VAR: V('page') }, { DELTA: n(1) }), when(is(get('page'), 'GT', n(3)), [set('page', n(1))])], { PART: btn }),
    hat('forever', [
      when(is(get('page'), 'EQ', n(1)), [show(scr, 1, t('Temperature')), show(scr, 3, join(decimals(read(env, 'temp'), 1), t(' C')))]),
      when(is(get('page'), 'EQ', n(2)), [show(scr, 1, t('Humidity')), show(scr, 3, join(decimals(read(env, 'hum'), 0), t(' %')))]),
      when(is(get('page'), 'EQ', n(3)), [show(scr, 1, t('Pressure')), show(scr, 3, join(decimals(read(env, 'press'), 0), t(' hPa')))]),
      when(is(read(env, 'temp'), 'GT', n(28)), [turn(led, 'ON')], [turn(led, 'OFF')]), wait(0.3),
    ])], ['page']) },
  'Pico plant waterer': { needs: { soil: 'soil', rly: 'relay', scr: 'oled_i2c' }, make: ({ soil, rly, scr }) => program([
    hat('forever', [
      set('moisture', read(soil, 'AOUT')), show(scr, 1, t('Soil moisture')), show(scr, 2, join(get('moisture'), t('%'))), say(join(t('Moisture: '), get('moisture'))),
      when(is(get('moisture'), 'LT', n(35)), [turn(rly, 'ON'), show(scr, 4, t('Watering...'))]),
      when(is(get('moisture'), 'GT', n(60)), [turn(rly, 'OFF'), show(scr, 4, t('Pump off'))]), wait(0.5),
    ])], ['moisture']) },
};

/** The two blocks every new project starts with. */
export function emptyProgram() { count = 0; return program([hat('when_start'), hat('forever')]); }

/** The program of an example, if its parts are still on the board; otherwise null. */
export function exampleProgram(title, parts) {
  if (!Object.hasOwn(EXAMPLES, title)) return null;
  const { needs, make } = EXAMPLES[title], ids = Object.fromEntries(Object.entries(needs).map(([k, type]) => [k, parts.find(p => p.type === type)?.id]));
  if (Object.values(ids).some(v => v === undefined)) return null;
  count = 0; return make(ids);
}

/** A first program that shows every part on the board at work. */
export function programFromWiring(dev) {
  count = 0; const start = [], on = [], off = [], hats = []; let line = 0;
  const display = dev.list.find(d => d.display), rows = display ? display.display.rows : 0;
  for (const d of dev.list) {
    if (d.is) hats.push(hat('when_is', [say(t(`${d.label} ${d.is.verb}`))], { PART: d.key }));
    const r = d.read?.[0]; if (r) on.push(line < rows ? show(display.key, ++line, join(t(`${r.what.split(' ')[0]} `), read(d.key, r.key))) : say(join(t(`${d.label}: `), read(d.key, r.key))));
    if (d.switch) { on.push(turn(d.key, 'ON')); off.push(turn(d.key, 'OFF')); }
    if (d.tone) start.push(beep(d.key, 1000, 0.2));
    if (d.servo) { on.push(B('part_servo', { PART: d.key }, { ANGLE: n(160) })); off.push(B('part_servo', { PART: d.key }, { ANGLE: n(20) })); }
    if (d.colour) { on.push(B('part_colour', { PART: d.key, COLOUR: 'green' })); off.push(B('part_colour', { PART: d.key, COLOUR: 'blue' })); }
    if (d.motor) { on.push(B('part_motor', { PART: d.key, WAY: 'FORWARD' }, { SPEED: n(100) })); off.push(B('part_motor_stop', { PART: d.key })); }
  }
  if (display && !line) start.push(show(display.key, 1, t('Hello!')));
  if (!on.length && !off.length && dev.profile && dev.profile.led !== null) { on.push(B('board_led', { TO: 'ON' })); off.push(B('board_led', { TO: 'OFF' })); }
  return program([hat('when_start', start), hat('forever', [...on, wait(0.5), ...off, wait(0.5)]), ...hats]);
}
