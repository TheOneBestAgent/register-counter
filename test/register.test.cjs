const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
const script = id => html.match(new RegExp(`<script id="${id}">([\\s\\S]*?)</script>`))[1];
function model() {
  const context = vm.createContext({});
  vm.runInContext(script('model'), context);
  return context.RegisterModel;
}
const M = model();
function counted(entries) {
  const count = M.emptyCount();
  for (const [id, value] of Object.entries(entries)) count.rows[id].count = String(value);
  return count;
}
function snapshotRaw(revision, entries) {
  return JSON.stringify({ v: 1, revision, count: counted(entries), floatText: '300.00', expectedPlusFloat: false });
}
function plan(entries, float) { return M.compute(counted(entries), float).deposit; }
function pulls(plan) { return Object.fromEntries(plan.pulls.map(p => [p.id, p.pieces])); }

// A small DOM adapter runs the actual inline UI, listeners, storage and reload path.
// It deliberately has no copy of the application math or state transitions.
function app(storage = new Map(), options = {}) {
  const elements = new Map();
  const document = { activeElement: null };
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag; this.children = []; this.value = ''; this.hidden = false;
      this.dataset = {}; this.attributes = {}; this.listeners = {}; this._text = '';
      this.textAssignments = 0;
      const classes = new Set();
      this.classList = { add: x => classes.add(x), remove: x => classes.delete(x),
        toggle: (x, yes) => yes ? classes.add(x) : classes.delete(x) };
    }
    get textContent() { return this._text; }
    set textContent(value) {
      this.textAssignments += 1;
      this._text = String(value);
    }
    set id(value) { this._id = value; elements.set(value, this); }
    get id() { return this._id; }
    set innerHTML(value) { this.tbody = new Element('tbody'); this.append(this.tbody); }
    querySelector(selector) { return selector === 'tbody' ? this.tbody : null; }
    get rows() { return this.children; }
    append(child) { child.parent = this; this.children.push(child); }
    replaceChildren() { this.children = []; }
    insertRow() { const row = new Element('tr'); this.append(row); return row; }
    insertCell() { const cell = new Element('td'); this.append(cell); return cell; }
    setAttribute(key, value) { this.attributes[key] = value; }
    removeAttribute(key) { delete this.attributes[key]; }
    addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
    click() { this.fire('click'); }
    remove() {
      if (!this.parent) return;
      this.parent.children = this.parent.children.filter(child => child !== this);
    }
    fire(type, extra = {}) {
      const event = { currentTarget: this, target: this, preventDefault() {}, ...extra };
      // Real clicks bubble. Walk the parent chain so delegated listeners see
      // the same event after the target's own handler runs.
      let node = this;
      while (node) {
        event.currentTarget = node;
        for (const handler of node.listeners[type] ?? []) handler(event);
        node = node.parent;
      }
    }
    focus() {
      const previous = document.activeElement;
      if (previous === this) return;
      document.activeElement = this;
      previous?.fire('blur'); this.fire('focus');
    }
    blur() { document.activeElement = null; this.fire('blur'); }
    select() { this.selectionStart = 0; this.selectionEnd = this.value.length; }
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
    closest(selector) { return this.tagName === 'button' && selector.startsWith('button') ? this : null; }
    contains(element) { return element === this || this.children.some(child => child.contains(element)); }
  }
  for (const match of html.matchAll(/\bid="([^"]+)"/g)) {
    const element = new Element(); element.id = match[1];
  }
  elements.get('pulls').tBodies = [new Element('tbody')];
  for (const id of ['stepper-minus', 'stepper-plus-1', 'stepper-plus-5', 'stepper-plus-10', 'stepper-add', 'stepper-next']) {
    elements.get(id).tagName = 'button';
    elements.get(id).parent = elements.get('stepper');
  }
  document.body = new Element('body');
  document.getElementById = id => elements.get(id);
  document.createElement = tag => new Element(tag);
  const windowListeners = {};
  const copied = [];
  const downloads = [];
  class Blob {
    constructor(parts, options = {}) { this.parts = parts; this.type = options.type; }
  }
  const URL = {
    createObjectURL(blob) { downloads.push(blob); return `blob:test/${downloads.length}`; },
    revokeObjectURL() {}
  };
  const context = vm.createContext({ navigator: { clipboard: { writeText: async value => { copied.push(value); } } },
    addEventListener: (type, handler) => { windowListeners[type] = handler; }, document, HTMLInputElement: Element, supportsBigInt: true,
    Blob, URL,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    matchMedia: () => ({ matches: true }), setTimeout: () => 1, clearTimeout() {} });
  vm.runInContext(script('model'), context);
  if (options.defaultFloat !== undefined) context.RegisterModel.DEFAULT_FLOAT = options.defaultFloat;
  for (const id of ['ui-render', 'ui-storage', 'ui-wire']) vm.runInContext(script(id), context);
  return { storage, context, document, copied, downloads, event: (type, event) => windowListeners[type]?.(event), storageEvent: (event = { key: "register-counter:state" }) => windowListeners.storage?.(event), get: id => elements.get(id),
    enter(id, value) { const input = elements.get(id); input.focus(); input.value = value; input.fire('input'); },
    step(id, delta = '1') {
      elements.get(id).focus();
      const button = new Element('button'); button.dataset.step = delta;
      elements.get('stepper').fire('pointerdown', { target: button });
      elements.get('stepper').fire('click', { target: button });
    } };
}

test('exact pull replaces greedy coin dead end', () => {
  const p = plan({ c25: 1, c10: 3 }, '.25');
  assert.equal(p.remainderCents, 0n); assert.deepEqual(pulls(p), { c10: 3n });
});
test('exact pull replaces greedy bill dead end', () => {
  const p = plan({ b50: 1, b20: 3 }, '50');
  assert.equal(p.remainderCents, 0n); assert.deepEqual(pulls(p), { b20: 3n });
});
test('greedy exact result stays the same', () => {
  assert.deepEqual(pulls(plan({ b50: 1, b20: 3 }, '40')), { b50: 1n, b20: 1n });
});
test('impossible pull keeps greedy result and correct remainder', () => {
  const p = plan({ c25: 1, c10: 2 }, '.15');
  assert.deepEqual(pulls(p), { c25: 1n });
  assert.equal(p.depositCents, 30n); assert.equal(p.pulledCents, 25n); assert.equal(p.remainderCents, 5n);
});
test('impossible exact pull maximizes the deposit instead of retaining a greedy dead end', () => {
  const p = plan({ c25: 1, c10: 3 }, '.24');
  assert.deepEqual(pulls(p), { c10: 3n });
  assert.equal(p.depositCents, 31n); assert.equal(p.pulledCents, 30n); assert.equal(p.remainderCents, 1n);
});
test('greedy optimum stays unchanged when another pull ties it', () => {
  const p = plan({ b50: 2, b20: 5 }, '99');
  assert.deepEqual(pulls(p), { b50: 2n });
  assert.equal(p.depositCents, 10100n); assert.equal(p.pulledCents, 10000n); assert.equal(p.remainderCents, 100n);
});
test('below float leaves everything', () => {
  const p = plan({ b20: 1 }, '50');
  assert.equal(p.depositCents, 0n); assert.equal(p.leaveCents, 2000n); assert.equal(p.belowFloatCents, 3000n);
});
test('leave in drawer follows the achievable pull, not the target deposit', () => {
  const p = plan({ c25: 3 }, '.20');
  assert.equal(p.depositCents, 55n);
  assert.equal(p.pulledCents, 50n);
  assert.equal(p.leaveCents, 25n);
  assert.equal(p.remainderCents, 5n);
  const ui = app(); ui.enter('c25-count', '3'); ui.enter('float', '.20');
  assert.equal(ui.get('leave').textContent, '$0.25');
  assert.equal(ui.get('deposit').textContent, '$0.50 of $0.55 target');
});
test('pull splits read the drawer and open only the rolls that are actually needed', () => {
  const build = (rolls, loose) => {
    const count = M.emptyCount();
    count.rows.c25.rolls = rolls;
    count.rows.c25.count = loose;
    return count;
  };
  const loose44 = M.compute(build('', '44'), '0');
  const pull44 = loose44.deposit.pulls.find(pull => pull.id === 'c25');
  assert.deepEqual([pull44.pieces, pull44.rolls, pull44.loose, pull44.opens], [44n, 0n, 44n, 0n]);
  checkPull(loose44.deposit, loose44.rows);

  const loose5 = M.compute(build('', '5'), '0');
  const pull5 = loose5.deposit.pulls.find(pull => pull.id === 'c25');
  assert.deepEqual([pull5.pieces, pull5.rolls, pull5.loose, pull5.opens], [5n, 0n, 5n, 0n]);
  checkPull(loose5.deposit, loose5.rows);

  // Two counted rolls plus three counted loose are exactly 83 pieces, so
  // pulling all 83 needs no open. (The three loose are inventory, not a roll
  // that has to be broken.)
  const full = M.compute(build('2', '3'), '0');
  const pull83 = full.deposit.pulls.find(pull => pull.id === 'c25');
  assert.deepEqual([pull83.pieces, pull83.rolls, pull83.loose, pull83.opens], [83n, 2n, 3n, 0n]);
  checkPull(full.deposit, full.rows);

  // Two counted rolls with no loose: pulling 79 pieces must open one roll.
  const opening = M.compute(build('2', ''), '.25');
  const pull79 = opening.deposit.pulls.find(pull => pull.id === 'c25');
  assert.deepEqual([pull79.pieces, pull79.rolls, pull79.loose, pull79.opens], [79n, 1n, 0n, 1n]);
  checkPull(opening.deposit, opening.rows);
});
test('pull rows read rolls and loose from the counted row instead of dividing the pull', async () => {
  const findPull = (instance, label) => {
    const row = instance.get('pulls').tBodies[0].children.find(candidate => candidate.children[0].textContent === label);
    return row?.children[2].textContent ?? '';
  };
  // 2 rolls (80) + 5 loose = 85 pieces = $21.25; a $10.00 float pulls $11.25
  // as 45 pieces: one counted roll and five counted loose pieces.
  const ui = app();
  ui.enter('c25-rolls', '2'); ui.enter('c25-count', '5'); ui.enter('float', '10');
  const pull = findPull(ui, '25¢');
  assert.match(pull, /^45/);
  assert.match(pull, /1 roll/);
  assert.match(pull, /5 loose/);
  assert.doesNotMatch(pull, /open/i);
  ui.get('copy').fire('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(ui.copied.at(-1), /Pull: 25¢ ×45 \(1 roll \+ 5 loose\)/);
  // 44 loose quarters with zero rolls stay loose.
  const loose = app(); loose.enter('c25-count', '44'); loose.enter('float', '0');
  assert.match(findPull(loose, '25¢'), /^44 · 44 loose$/);
  assert.doesNotMatch(findPull(loose, '25¢'), /open/i);
  // 5 loose quarters likewise.
  const few = app(); few.enter('c25-count', '5'); few.enter('float', '0');
  assert.match(findPull(few, '25¢'), /^5 · 5 loose$/);
  assert.doesNotMatch(findPull(few, '25¢'), /open/i);
  // Two counted rolls and no loose: pulling 79 pieces needs the smallest open.
  const opening = app(); opening.enter('c25-rolls', '2'); opening.enter('float', '.25');
  assert.match(findPull(opening, '25¢'), /^79 · 1 roll; open 1 roll$/);
  // A bill has no roll: its pull is loose-only and never claims a split.
  const bills = app(); bills.enter('b20-count', '3'); bills.enter('float', '0');
  assert.match(findPull(bills, '$20'), /^3$/);
});
for (const denom of M.DENOMS.filter(d => d.roll)) {
  test(`${denom.label} rolls, counts and fixed amounts sync`, () => {
    const count = M.emptyCount(); const row = count.rows[denom.id];
    row.rolls = '2'; row.count = '3+4';
    let result = M.compute(count, '0').rows[denom.id];
    const pieces = 2n * denom.roll + 7n;
    assert.equal(result.pieces, pieces); assert.equal(result.cents, pieces * denom.cents);
    row.anchor = 'amount'; row.amount = result.display.amount; row.rolls = '1';
    result = M.compute(count, '0').rows[denom.id];
    assert.equal(result.pieces, pieces); assert.equal(result.loose, denom.roll + 7n);
    row.rolls = '4'; assert.equal(M.compute(count, '0').rows[denom.id].error.field, 'amount');
    row.amount = ''; assert.equal(M.compute(count, '0').rows[denom.id].pieces, 4n * denom.roll);
  });
}
test('invalid denomination multiples and malformed counts are excluded', () => {
  for (const denom of M.DENOMS.filter(d => d.cents > 1n)) {
    const count = M.emptyCount(); Object.assign(count.rows[denom.id], { anchor: 'amount', amount: '.01' });
    const result = M.compute(count, '0');
    assert.equal(result.rows[denom.id].ok, false); assert.equal(result.totalCents, 0n); assert.equal(result.deposit, null);
  }
  const count = counted({ c1: '1.2' }); assert.equal(M.compute(count, '0').rows.c1.ok, false);
});
test('a trailing plus is an unfinished sum, excluded from totals and deposit', () => {
  assert.equal(M.parseCount('20+').unfinished, true);
  assert.equal(M.parseCount('20+').value, 20n);
  assert.equal(M.parseCount('20+15+').value, 35n);
  assert.equal(M.parseCount('20+15').unfinished, undefined);
  assert.ok(M.parseCount('20++').error);
  const count = counted({ c25: '20+', b1: 2 });
  const result = M.compute(count, '0');
  assert.deepEqual([...result.unfinishedIds], ['c25']);
  assert.equal(result.rows.c25.ok, false);
  assert.equal(result.rows.c25.error, null);
  assert.equal(result.totalCents, 200n);
  assert.equal(result.deposit, null);
  assert.equal(result.expected.pendingRows, 1);
  const restored = M.normalizeCount(JSON.parse(JSON.stringify(count)));
  assert.equal(restored.rows.c25.count, '20+');
  assert.deepEqual([...M.compute(restored, '0').unfinishedIds], ['c25']);
});
test('unfinished sum survives blur and reload and reads as unfinished, not invalid', () => {
  const ui = app(); ui.enter('c25-count', '20+');
  assert.equal(ui.get('c25-count').value, '20+');
  assert.equal(ui.get('c25-count').attributes['aria-invalid'], undefined);
  assert.match(ui.get('excluded').textContent, /1 unfinished row/);
  assert.match(ui.get('deposit-blocked').textContent, /Finish unfinished sums/);
  assert.match(ui.get('unfinished-c25').textContent, /unfinished sum/);
  assert.equal(ui.get('total').textContent, '$0.00');
  ui.enter('b1-count', '2');
  assert.equal(ui.get('total').textContent, '$2.00');
  ui.get('c25-count').blur();
  assert.equal(ui.get('c25-count').value, '20+');
  const reloaded = app(ui.storage);
  assert.equal(reloaded.get('c25-count').value, '20+');
  assert.equal(reloaded.get('c25-count').attributes['aria-invalid'], undefined);
  assert.equal(reloaded.get('total').textContent, '$2.00');
  assert.match(reloaded.get('excluded').textContent, /1 unfinished row/);
});
test('deposit panel and copied summary show the achievable amount and label the target', async () => {
  const ui = app(); ui.enter('c25-count', '3'); ui.enter('float', '.20');
  assert.equal(ui.get('deposit').textContent, '$0.50 of $0.55 target');
  assert.match(ui.get('remainder').textContent, /Pulls total \$0\.50; \$0\.05 short/);
  ui.get('copy').fire('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(ui.copied.at(-1), /Deposit: \$0\.50 of \$0\.55 target/);
  const equal = app(); equal.enter('b1-count', '2'); equal.enter('float', '1');
  assert.equal(equal.get('deposit').textContent, '$1.00');
});
test('summary text is built from data with an exact stable string', async () => {
  const ui = app();
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [2026, 11, 11, 9, 5])); }
  }
  ui.context.Date = FakeDate;
  ui.enter('c25-count', '3'); ui.enter('float', '.20'); ui.enter('expected', '.75');
  ui.document.getElementById = () => { throw new Error('summary must not read the DOM'); };
  ui.get('copy').fire('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.copied.at(-1), [
    'Register count — 2026-12-11 09:05',
    '25¢: 3 → $0.75',
    'Total: $0.75',
    'Float: $0.20 · Leave: $0.25 · Deposit: $0.50 of $0.55 target',
    'Pull: 25¢ ×2 (2 loose)',
    'Pulls total $0.50; $0.05 short of the exact deposit, so adjust by hand.',
    'Expected: $0.75 · Balanced vs $0.75 expected'
  ].join('\n'));
});
test('Download JSON exports the current shift and its history as one payload', async () => {
  const ui = app();
  ui.enter('b20-count', '2'); ui.enter('float', '10');
  ui.get('expected-plus-float').checked = true; ui.get('expected-plus-float').fire('change');
  ui.get('save-shift').fire('click');
  ui.get('download').fire('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.get('download').textContent, 'Downloaded');
  assert.equal(ui.downloads.length, 1);
  assert.equal(ui.downloads[0].type, 'application/json');
  const payload = JSON.parse(ui.downloads[0].parts.join(''));
  assert.deepEqual(Object.keys(payload), ['state', 'history']);
  assert.equal(payload.state.count.rows.b20.count, '2');
  assert.equal(payload.state.floatText, '10');
  assert.equal(payload.state.expectedPlusFloat, true);
  assert.equal(payload.history.length, 1);
  assert.equal(payload.history[0].totalCents, '4000');
  assert.equal(payload.history[0].floatText, '10');
  assert.doesNotMatch(JSON.stringify(payload), /password|secret|token/i);
});
const damageKey = 'register-counter:state:damaged';
function damagedCopies(storage) {
  const raw = storage.get(damageKey);
  if (raw === undefined) return [];
  const parsed = JSON.parse(raw);
  if (Array.isArray(parsed)) return parsed;
  return parsed && parsed.v === 1 && Array.isArray(parsed.copies) ? parsed.copies : [];
}
test('a damaged saved record is copied aside, reported, and the page stays usable', async () => {
  for (const damaged of ['{"v":1,"revision":4,oops', '{"v":2}']) {
    const storage = new Map([['register-counter:state', damaged]]);
    const ui = app(storage);
    assert.equal(ui.get('storage-damaged').hidden, false);
    assert.equal(ui.get('total').textContent, '$0.00');
    assert.ok(damagedCopies(storage).some(entry => entry.raw === damaged));
    ui.enter('b1-count', '2');
    assert.equal(ui.get('total').textContent, '$2.00');
    assert.ok(damagedCopies(storage).some(entry => entry.raw === damaged));
    assert.equal(app(storage).get('total').textContent, '$2.00');
    ui.get('copy-damaged').fire('click');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ui.copied.at(-1), damaged);
  }
});
test('damaged recovery refuses to replace the main key without a durable backup', () => {
  const damaged = '{"v":1,"revision":4,oops';
  const storage = new Map([['register-counter:state', damaged]]);
  const set = storage.set.bind(storage);
  storage.set = (key, value) => {
    if (key === damageKey) throw new Error('quota');
    return set(key, value);
  };
  const ui = app(storage);
  assert.match(ui.get('storage-damaged-message').textContent, /reset to a clean count/);
  assert.match(ui.get('storage-damaged-copy').textContent, /No durable copy.*keep this tab open/i);
  ui.enter('b1-count', '2');
  assert.equal(ui.get('total').textContent, '$2.00');
  assert.equal(storage.get('register-counter:state'), damaged);
  assert.equal(storage.get(damageKey), undefined);
  storage.set = set;
  ui.enter('b5-count', '1');
  assert.equal(JSON.parse(storage.get('register-counter:state')).count.rows.b5.count, '1');
  assert.match(ui.get('storage-damaged-copy').textContent, /durable copy/i);
  assert.ok(damagedCopies(storage).some(entry => entry.raw === damaged));
});
test('distinct damaged records are preserved and identical repeats are not duplicated', () => {
  const first = '{"v":1,"revision":4,oops';
  const second = '{"v":1,"revision":9,also-bad';
  const storage = new Map([['register-counter:state', first]]);
  app(storage);
  storage.set('register-counter:state', second);
  app(storage);
  app(storage);
  const copies = damagedCopies(storage);
  assert.deepEqual(copies.map(entry => entry.raw), [first, second]);
  assert.ok(copies.every(entry => typeof entry.at === 'string'));
});
test('a legacy [] backup survives as a recovered record and the next backup keeps it', () => {
  const storage = new Map([['register-counter:state:damaged', '[]']]);
  const ui = app(storage);
  assert.equal(ui.get('recovered-list').children.length, 1);
  assert.equal(ui.get('recovered-list').children[0].children[1].textContent, '[]');
  storage.set('register-counter:state', '{"v":1,"revision":4,oops');
  const next = app(storage);
  const copies = damagedCopies(storage);
  assert.deepEqual(copies.map(entry => entry.raw), ['[]', '{"v":1,"revision":4,oops']);
  assert.equal(next.get('recovered-list').children.length, 2);
  const stored = JSON.parse(storage.get(damageKey));
  assert.equal(stored.v, 1);
  assert.ok(Array.isArray(stored.copies));
});
test('a marked recovery list keeps valid entries and filters malformed ones', () => {
  const valid = { at: new Date(1700000000000).toISOString(), raw: '{"v":2}' };
  const storage = new Map([['register-counter:state:damaged', JSON.stringify({
    v: 1,
    copies: [valid, null, { at: 1, raw: 'bad-at' }, { at: '', raw: 7 }, 'not an entry']
  })]]);
  const ui = app(storage);
  assert.equal(ui.get('recovered-list').children.length, 1);
  assert.equal(ui.get('recovered-list').children[0].children[1].textContent, '{"v":2}');
});
test('recovered records are listed in Past shifts with a preview and copy action, and survive reload', async () => {
  const first = '{"v":1,"revision":4,"count":"' + 'x'.repeat(140);
  const second = '{"v":2}';
  const at = new Date(1700000000000).toISOString();
  const later = new Date(1700000001000).toISOString();
  const storage = new Map([['register-counter:state:damaged', JSON.stringify([
    { at, raw: first },
    { at: later, raw: second }
  ])]]);
  const ui = app(storage);
  assert.equal(ui.get('toggle-history').disabled, false);
  assert.equal(ui.get('toggle-history').textContent, 'Past shifts (0) · 2 recovered');
  ui.get('toggle-history').fire('click');
  assert.equal(ui.get('recovered').hidden, false);
  const items = ui.get('recovered-list').children;
  assert.equal(items.length, 2);
  assert.equal(items[0].children[0].textContent,
    new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }));
  const preview = items[0].children[1].textContent;
  assert.ok(preview.startsWith('{"v":1'));
  assert.match(preview, /…$/);
  assert.ok(preview.length <= 101);
  const copy = items[0].children.find(child => child.tagName === 'button');
  copy.fire('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.copied.at(-1), first);
  const reloaded = app(storage);
  assert.equal(reloaded.get('toggle-history').textContent, 'Past shifts (0) · 2 recovered');
  assert.equal(reloaded.get('recovered-list').children.length, 2);
  const many = new Map([['register-counter:state:damaged', JSON.stringify(
    Array.from({ length: 12 }, (_, index) => ({ at, raw: `bad-${index}` }))
  )]]);
  assert.equal(app(many).get('recovered-list').children.length, 10);
});
test('a damaged save appears under Recovered records and a damaged-key change refreshes the list', () => {
  const damaged = '{"v":1,"revision":4,oops';
  const storage = new Map([['register-counter:state', damaged]]);
  const ui = app(storage);
  assert.match(ui.get('toggle-history').textContent, /1 recovered/);
  ui.get('toggle-history').fire('click');
  assert.equal(ui.get('recovered-list').children.length, 1);
  storage.set('register-counter:state:damaged', JSON.stringify([
    { at: new Date(1700000000000).toISOString(), raw: damaged },
    { at: new Date(1700000001000).toISOString(), raw: '{"v":2}' }
  ]));
  ui.storageEvent({ key: 'register-counter:state:damaged' });
  assert.equal(ui.get('recovered-list').children.length, 2);
  assert.match(ui.get('toggle-history').textContent, /2 recovered/);
  assert.equal(app(storage).get('recovered-list').children.length, 2);
});
test('a well-formed envelope with an invalid nested count is treated as damaged', () => {
  const counts = ['garbage', { v: 1, rows: { b1: { count: '1', rolls: '', amount: '', anchor: 'count' } } }];
  for (const count of counts) {
    const raw = JSON.stringify({ v: 1, revision: 1, count, floatText: '300.00', expectedPlusFloat: false });
    const storage = new Map([['register-counter:state', raw]]);
    const ui = app(storage);
    assert.equal(ui.get('storage-damaged').hidden, false);
    assert.equal(ui.get('total').textContent, '$0.00');
    assert.ok(damagedCopies(storage).some(entry => entry.raw === raw));
  }
});
test('isWellFormedCount accepts only fully formed counts', () => {
  assert.equal(M.isWellFormedCount(M.emptyCount()), true);
  const badField = M.emptyCount(); badField.rows.b1.count = 2;
  const badAnchor = M.emptyCount(); badAnchor.rows.b1.anchor = 'rolls';
  const badRow = M.emptyCount(); badRow.rows.b1 = 'garbage';
  const extraRow = M.emptyCount(); extraRow.rows.zz = { count: '', rolls: '', amount: '', anchor: 'count' };
  const missingRow = M.emptyCount(); delete missingRow.rows.b100;
  const badExpected = M.emptyCount(); badExpected.expected = 3;
  const badConfirmed = M.emptyCount(); badConfirmed.confirmed.b1 = 'nope';
  for (const value of [badField, badAnchor, badRow, extraRow, missingRow, badExpected, badConfirmed, { v: 1, rows: 'garbage' }]) {
    assert.equal(M.isWellFormedCount(value), false);
  }
});
test('a failed damaged backup does not block saving after a valid foreign snapshot is loaded', () => {
  const damaged = '{"v":1,"revision":4,oops';
  const storage = new Map([['register-counter:state', damaged]]);
  const set = storage.set.bind(storage);
  storage.set = (key, value) => {
    if (key === damageKey) throw new Error('quota');
    return set(key, value);
  };
  const ui = app(storage);
  assert.match(ui.get('storage-damaged-copy').textContent, /No durable copy/i);
  storage.set('register-counter:state', snapshotRaw(1, { b20: 1 }));
  ui.storageEvent();
  assert.equal(ui.get('total').textContent, '$20.00');
  ui.enter('b1-count', '1');
  assert.equal(ui.get('total').textContent, '$21.00');
  const saved = JSON.parse(storage.get('register-counter:state'));
  assert.equal(saved.revision, 2);
  assert.equal(saved.count.rows.b20.count, '1');
  assert.equal(saved.count.rows.b1.count, '1');
});
test('a still-unbackupable damaged record stays intact and the page stays usable', () => {
  const damaged = '{"v":1,"revision":4,oops';
  const storage = new Map([['register-counter:state', damaged]]);
  const set = storage.set.bind(storage);
  storage.set = (key, value) => {
    if (key === damageKey) throw new Error('quota');
    return set(key, value);
  };
  const ui = app(storage);
  assert.equal(ui.get('storage-damaged').hidden, false);
  assert.match(ui.get('storage-damaged-copy').textContent, /No durable copy/i);
  assert.equal(ui.get('continue-damaged').hidden, false);
  assert.equal(ui.get('dismiss-damaged').hidden, true);
  ui.enter('b1-count', '1');
  assert.equal(ui.get('total').textContent, '$1.00');
  assert.equal(storage.get('register-counter:state'), damaged);
  assert.equal(ui.get('storage-notice').hidden, false);
  // Keep mine is refused while the damaged record has no backup.
  ui.get('keep-mine').fire('click');
  assert.equal(storage.get('register-counter:state'), damaged);
  assert.equal(ui.get('storage-notice').hidden, false);
  // After exporting the copy, continue retries the suspended save at once.
  ui.get('continue-damaged').fire('click');
  const saved = JSON.parse(storage.get('register-counter:state'));
  assert.equal(saved.count.rows.b1.count, '1');
  assert.equal(ui.get('total').textContent, '$1.00');
  assert.equal(ui.get('storage-conflict').hidden, true);
  assert.equal(ui.get('storage-notice').hidden, true);
  // The copy stays available even after replacement, and dismiss closes it.
  assert.equal(ui.get('storage-damaged').hidden, false);
  assert.equal(ui.get('copy-damaged').hidden, false);
  assert.equal(ui.get('continue-damaged').hidden, true);
  assert.equal(ui.get('dismiss-damaged').hidden, false);
  ui.get('dismiss-damaged').fire('click');
  assert.equal(ui.get('storage-damaged').hidden, true);
});
test('continue refuses to overwrite a foreign repair that lands before its write', () => {
  const damaged = '{"v":1,"revision":4,oops';
  const foreign = snapshotRaw(4, { b20: 2 });
  const storage = new Map([['register-counter:state', damaged]]);
  const set = storage.set.bind(storage);
  storage.set = (key, value) => {
    if (key === damageKey) throw new Error('quota');
    return set(key, value);
  };
  const ui = app(storage);
  ui.enter('b1-count', '1');
  const get = storage.get.bind(storage);
  let reads = 0;
  let armed = true;
  storage.get = key => {
    const value = get(key);
    if (key === 'register-counter:state' && armed) {
      reads++;
      // The first read is the handler's check; the foreign repair lands before
      // the write preflight reads again.
      if (reads === 2) {
        set(key, foreign);
        return get(key);
      }
    }
    return value;
  };
  ui.get('continue-damaged').fire('click');
  storage.get = get;
  assert.equal(storage.get('register-counter:state'), foreign);
  assert.equal(JSON.parse(storage.get('register-counter:state')).count.rows.b20.count, '2');
  assert.equal(ui.get('storage-conflict').hidden, false);
  assert.equal(ui.get('total').textContent, '$1.00');
  // A recovery action is still visible after the blocked retry.
  assert.equal(ui.get('storage-damaged').hidden, false);
  assert.equal(ui.get('copy-damaged').hidden, false);
});
test('detecting a damaged record does not claim the view was reset', () => {
  const storage = new Map(); const ui = app(storage);
  storage.set('register-counter:state', '{"v":1,"revision":4,oops');
  ui.enter('b1-count', '11');
  assert.equal(ui.get('total').textContent, '$11.00');
  assert.equal(ui.get('storage-damaged').hidden, false);
  assert.match(ui.get('storage-damaged-message').textContent, /could not be read/);
  assert.doesNotMatch(ui.get('storage-damaged-message').textContent, /reset/);
});
function failNextSet(storage, key) {
  const set = storage.set.bind(storage);
  let armed = true;
  storage.set = (name, value) => {
    if (armed && name === key) { armed = false; throw new Error('quota'); }
    return set(name, value);
  };
  return () => { storage.set = set; };
}
test('history validation drops malformed entries and caps at the fixed limit', () => {
  const good = {
    savedAt: new Date(1700000000000).toISOString(), count: counted({ b1: 2 }),
    totalCents: '200', pulledCents: '100', depositCents: '100', summary: 'S'
  };
  const raw = [good, null, 'x', { ...good, savedAt: 'nope' }, { ...good, count: { v: 2 } },
    { ...good, totalCents: '-1' }, { ...good, pulledCents: 'x' }, { ...good, summary: 3 }, { ...good, depositCents: 'x' }];
  const clean = M.normalizeHistory(raw);
  assert.equal(clean.length, 1);
  assert.equal(clean[0].count.rows.b1.count, '2');
  assert.equal(M.normalizeHistory('not an array').length, 0);
  const many = Array.from({ length: M.HISTORY_LIMIT + 5 }, (_, index) => ({
    ...good, savedAt: new Date(1700000000000 + index * 1000).toISOString(), summary: `S${index}`
  }));
  const capped = M.normalizeHistory(many);
  assert.equal(capped.length, M.HISTORY_LIMIT);
  assert.equal(capped.at(-1).summary, `S${M.HISTORY_LIMIT + 4}`);
  let appended = [];
  for (let index = 0; index < M.HISTORY_LIMIT + 3; index++) appended = M.appendHistory(appended, { ...good, summary: `A${index}` });
  assert.equal(appended.length, M.HISTORY_LIMIT);
  assert.equal(appended.at(-1).summary, `A${M.HISTORY_LIMIT + 2}`);
});
test('Save shift records the current count and totals, and past shifts can be viewed and copied', async () => {
  const ui = app();
  ui.enter('b20-count', '1'); ui.enter('float', '0');
  ui.get('save-shift').fire('click');
  const saved = JSON.parse(ui.storage.get('register-counter:history'));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].totalCents, '2000');
  assert.equal(saved[0].pulledCents, '2000');
  assert.equal(saved[0].depositCents, '2000');
  assert.equal(saved[0].count.rows.b20.count, '1');
  assert.ok(!Number.isNaN(Date.parse(saved[0].savedAt)));
  assert.equal(ui.get('toggle-history').textContent, 'Past shifts (1)');
  ui.get('toggle-history').fire('click');
  assert.equal(ui.get('history').hidden, false);
  const item = ui.get('history-list').children[0];
  const text = item.children.map(child => child.textContent).join(' ');
  assert.match(text, /Total \$20\.00/);
  assert.match(text, /Deposit \$20\.00/);
  const copy = item.children.find(child => child.tagName === 'button');
  copy.fire('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(ui.copied.at(-1), /^Register count/);
  assert.match(ui.copied.at(-1), /Deposit: \$20\.00/);
});
test('history reads and writes survive malformed stored entries', () => {
  const good = {
    savedAt: new Date(1700000000000).toISOString(), count: M.emptyCount(),
    totalCents: '0', pulledCents: '0', depositCents: '0', summary: 'Old shift'
  };
  const storage = new Map([['register-counter:history', JSON.stringify([good, null, { bad: true }, { ...good, totalCents: 'x' }])]]);
  const ui = app(storage);
  assert.equal(ui.get('toggle-history').textContent, 'Past shifts (1)');
  ui.enter('b1-count', '1'); ui.get('save-shift').fire('click');
  const saved = JSON.parse(storage.get('register-counter:history'));
  assert.equal(saved.length, 2);
  assert.equal(saved.at(-1).totalCents, '100');
  const corrupt = new Map([['register-counter:history', 'not json']]);
  const empty = app(corrupt);
  assert.equal(empty.get('toggle-history').textContent, 'Past shifts (0)');
  empty.enter('b1-count', '1'); empty.get('save-shift').fire('click');
  assert.equal(JSON.parse(corrupt.get('register-counter:history')).length, 1);
});
test('Save shift merges a competing write that lands before the read-back', () => {
  const storage = new Map();
  const a = app(storage); const b = app(storage);
  b.enter('b20-count', '1'); b.get('save-shift').fire('click');
  const competing = JSON.parse(storage.get('register-counter:history'));
  assert.equal(competing.length, 1);
  // The competing tab's write was based on the empty list this tab also read.
  storage.delete('register-counter:history');
  a.enter('b1-count', '1');
  const set = storage.set.bind(storage);
  let armed = true;
  storage.set = (key, value) => {
    set(key, value);
    if (key === 'register-counter:history' && armed) {
      armed = false;
      // The competing write lands after ours but before our read-back, so our
      // own entry is missing and the merge has to recover both shifts.
      set(key, JSON.stringify(competing));
    }
  };
  a.get('save-shift').fire('click');
  storage.set = set;
  const saved = JSON.parse(storage.get('register-counter:history'));
  assert.deepEqual(saved.map(entry => entry.totalCents).sort(), ['100', '2000']);
  assert.equal(a.get('save-shift').textContent, 'Saved');
  assert.equal(a.get('toggle-history').textContent, 'Past shifts (2)');
});
test('a storage clear event drops the cached history', () => {
  const ui = app();
  ui.enter('b1-count', '1'); ui.get('save-shift').fire('click');
  assert.equal(ui.get('toggle-history').textContent, 'Past shifts (1)');
  ui.storage.clear();
  ui.storageEvent({ key: null });
  assert.equal(ui.get('toggle-history').textContent, 'Past shifts (0)');
  assert.equal(ui.get('history').hidden, true);
});
test('Save shift reports failure when its entry does not survive the write', () => {
  const ui = app();
  ui.enter('b1-count', '1');
  const set = ui.storage.set.bind(ui.storage);
  ui.storage.set = (key, value) => {
    set(key, value);
    if (key === 'register-counter:history') set(key, '[]');
  };
  ui.get('save-shift').fire('click');
  ui.storage.set = set;
  assert.equal(ui.get('save-shift').textContent, 'Save failed');
  assert.equal(ui.get('toggle-history').textContent, 'Past shifts (1)');
  assert.equal(ui.get('history-list').children.length, 1);
});
test('Save shift refuses invalid or unfinished rows with a named message', () => {
  const ui = app();
  ui.enter('c25-count', '20+');
  assert.equal(ui.get('save-shift').disabled, true);
  assert.match(ui.get('save-shift-status').textContent, /unfinished row/i);
  ui.get('save-shift').fire('click');
  assert.equal(ui.storage.get('register-counter:history'), undefined);
  assert.notEqual(ui.get('save-shift').textContent, 'Saved');
  ui.enter('c25-count', '20');
  ui.enter('b1-count', 'bad');
  assert.equal(ui.get('save-shift').disabled, true);
  assert.match(ui.get('save-shift-status').textContent, /invalid row/i);
  ui.get('save-shift').fire('click');
  assert.equal(ui.storage.get('register-counter:history'), undefined);
  ui.enter('b1-count', '1');
  assert.equal(ui.get('save-shift').disabled, false);
  ui.get('save-shift').fire('click');
  assert.equal(JSON.parse(ui.storage.get('register-counter:history')).length, 1);
});
test('New count keeps Undo until the next deliberate count action', () => {
  const ui = app(); ui.enter('b20-count', '2');
  ui.get('new-count').fire('click');
  assert.equal(ui.get('toast').hidden, false);
  assert.equal(ui.get('total').textContent, '$0.00');
  ui.enter('b1-count', '1');
  assert.equal(ui.get('toast').hidden, false);
  ui.get('undo').fire('click');
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('toast').hidden, true);
  ui.enter('b20-count', '1');
  ui.get('new-count').fire('click');
  ui.enter('b5-count', '1');
  ui.get('new-count').fire('click');
  assert.equal(ui.get('toast').hidden, false);
  ui.get('undo').fire('click');
  assert.equal(ui.get('total').textContent, '$5.00');
});
test('POS comparison includes float only when requested', () => {
  const count = counted({ b100: 4 }); count.expected = '100';
  assert.equal(M.compute(count, '300').expected.overShortCents, 30000n);
  assert.equal(M.compute(count, '300', { expectedPlusFloat: true }).expected.overShortCents, 0n);
  assert.equal(M.compute(count, '', { expectedPlusFloat: true }).expected.needsFloat, true);
  assert.equal(M.compute(count, '').expected.overShortCents, 30000n);
});
test('first-ever load defaults float to $300', () => { assert.equal(app().get('float').value, '300.00'); });
test('cleared float survives real input/save/reload path and blocks deposit', () => {
  let ui = app(); ui.enter('b100-count', '4'); ui.enter('float', '');
  ui = app(ui.storage);
  assert.equal(ui.get('float').value, ''); assert.equal(ui.get('total').textContent, '$400.00');
  assert.equal(ui.get('deposit-plan').hidden, true); assert.match(ui.get('float-error').textContent, /Enter the float/);
});
test('phone stepper cannot discard invalid amount; correction and clearing still work', () => {
  const ui = app(); ui.enter('b1-count', '2'); ui.enter('c5-amount', '.07');
  ui.step('c5-count');
  assert.equal(ui.get('c5-amount').attributes['aria-invalid'], 'true');
  assert.equal(ui.get('c5-amount').value, '.07'); assert.equal(ui.get('total').textContent, '$2.00');
  assert.equal(ui.get('deposit-plan').hidden, true);
  const reloaded = app(ui.storage);
  assert.equal(reloaded.get('c5-amount').attributes['aria-invalid'], 'true');
  assert.equal(reloaded.get('total').textContent, '$2.00');
  ui.enter('c5-amount', '.10'); ui.step('c5-count');
  assert.equal(ui.get('total').textContent, '$2.15');
  ui.enter('c5-amount', '.07'); ui.enter('c5-amount', ''); ui.step('c5-count');
  assert.equal(ui.get('total').textContent, '$2.05');
  ui.enter('c5-amount', '.07'); ui.enter('c5-count', '4');
  assert.equal(ui.get('total').textContent, '$2.00');
  assert.equal(ui.get('c5-amount').attributes['aria-invalid'], 'true');
});
test('typing Loose preserves invalid Amount until correction or intentional clearing', () => {
  const ui = app(); ui.enter('b1-count', '2'); ui.enter('c5-amount', '.07');
  ui.enter('c5-count', '1');
  assert.equal(ui.get('c5-amount').value, '.07');
  assert.equal(ui.get('c5-amount').attributes['aria-invalid'], 'true');
  assert.equal(ui.get('total').textContent, '$2.00');
  assert.equal(ui.get('deposit-plan').hidden, true);
  ui.step('c5-count'); assert.equal(ui.get('total').textContent, '$2.00');
  const reloaded = app(ui.storage);
  assert.equal(reloaded.get('c5-amount').attributes['aria-invalid'], 'true');
  assert.equal(reloaded.get('total').textContent, '$2.00');
  ui.enter('c5-amount', '.10'); ui.enter('c5-count', '3');
  assert.equal(ui.get('total').textContent, '$2.15');
  assert.equal(ui.get('c5-amount').attributes['aria-invalid'], undefined);
  ui.enter('c5-amount', '.07'); ui.enter('c5-count', '1');
  ui.enter('c5-amount', ''); ui.enter('c5-count', '4');
  assert.equal(ui.get('total').textContent, '$2.20');
  assert.equal(ui.get('c5-amount').attributes['aria-invalid'], undefined);
});
test('blurring Loose during an invalid Amount restores the derived display', () => {
  const ui = app(); ui.enter('b1-count', '2'); ui.enter('c5-amount', '.07');
  ui.enter('c5-count', '9');
  assert.equal(ui.get('c5-count').value, '9');
  ui.get('c5-count').blur();
  assert.equal(ui.get('c5-count').value, '');
  assert.equal(ui.get('c5-amount').value, '.07');
  assert.equal(ui.get('c5-amount').attributes['aria-invalid'], 'true');
  assert.equal(ui.get('total').textContent, '$2.00');
  const reloaded = app(ui.storage);
  assert.equal(reloaded.get('c5-count').value, '');
  assert.equal(reloaded.get('c5-amount').value, '.07');
  assert.equal(reloaded.get('c5-amount').attributes['aria-invalid'], 'true');
});
test('an unfinished Rolls field keeps its text when Amount is invalid', () => {
  const ui = app(); ui.enter('b1-count', '2'); ui.enter('c25-amount', '.07');
  ui.enter('c25-rolls', '1+');
  ui.get('c25-rolls').blur();
  assert.equal(ui.get('c25-rolls').value, '1+');
  assert.equal(ui.get('c25-amount').value, '.07');
  const saved = JSON.parse(ui.storage.get('register-counter:state'));
  assert.equal(saved.count.rows.c25.rolls, '1+');
  const reloaded = app(ui.storage);
  assert.equal(reloaded.get('c25-rolls').value, '1+');
});
test('UI rolls sync, invalid rolls block, and POS checkbox persists', () => {
  let ui = app(); ui.enter('c5-rolls', '1'); ui.enter('c5-amount', '3.00'); ui.enter('c5-rolls', '0');
  assert.equal(ui.get('c5-count').value, '60'); assert.equal(ui.get('total').textContent, '$3.00');
  ui.enter('c5-rolls', 'bad'); assert.equal(ui.get('deposit-plan').hidden, true);
  ui.enter('c5-rolls', '0'); ui.enter('float', '1'); ui.enter('expected', '2');
  assert.match(ui.get('over-short').textContent, /Over \$1.00/);
  ui.get('expected-plus-float').checked = true; ui.get('expected-plus-float').fire('change');
  ui = app(ui.storage); assert.match(ui.get('over-short').textContent, /Balanced/);
});

function checkPull(p, rows) {
  let sum = 0n;
  for (const pull of p.pulls) {
    const denom = M.DENOMS.find(d => d.id === pull.id);
    const row = rows[pull.id];
    assert.ok(pull.pieces > 0n && pull.pieces <= row.pieces);
    assert.equal(pull.cents, pull.pieces * denom.cents); sum += pull.cents;
    // A pull can only take rolls and loose pieces that were actually counted.
    if (!denom.roll) {
      assert.equal(pull.rolls, 0n);
      assert.equal(pull.loose, pull.pieces);
      assert.equal(pull.opens, 0n);
      continue;
    }
    const roll = denom.roll;
    const countedRolls = row.rolledPieces / roll;
    const openPieces = pull.pieces - pull.rolls * roll - pull.loose;
    assert.ok(pull.rolls <= countedRolls);
    assert.ok(pull.loose <= row.loose);
    assert.ok(pull.rolls + pull.opens <= countedRolls);
    assert.ok(openPieces >= 0n);
    if (pull.opens === 0n) {
      assert.equal(openPieces, 0n);
    } else {
      assert.ok(openPieces > 0n && openPieces <= pull.opens * roll);
      assert.equal(pull.opens, (openPieces + roll - 1n) / roll);
    }
    // The pull plus what stays in the drawer is still the counted total.
    const remainingRolls = countedRolls - pull.rolls - pull.opens;
    const remainingLoose = row.loose - pull.loose + pull.opens * roll - openPieces;
    assert.equal(remainingRolls * roll + remainingLoose, row.pieces - pull.pieces);
  }
  assert.equal(sum, p.pulledCents); assert.equal(sum + p.remainderCents, p.depositCents);
}
test('bounded search agrees with exhaustive reachable sums across coin and $100 block boundaries', () => {
  for (const ids of [['c5', 'c10', 'c25'], ['b20', 'b50', 'b100']]) {
    for (let a = 0; a <= 7; a++) for (let b = 0; b <= 3; b++) for (let c = 0; c <= 2; c++) {
      const entries = { [ids[0]]: a, [ids[1]]: b, [ids[2]]: c };
      const result = M.compute(counted(entries), '0');
      let reachable = new Set([0n]);
      for (const denom of M.DENOMS) {
        const previous = [...reachable];
        for (let n = 1n; n <= result.rows[denom.id].pieces; n++) {
          for (const sum of previous) reachable.add(sum + n * denom.cents);
        }
      }
      const unit = ids[0] === 'c5' ? 5n : 1000n;
      for (let target = 0n; target <= result.totalCents; target += unit) {
        const p = M.planDeposit(result.rows, result.totalCents, result.totalCents - target);
        const optimum = [...reachable].filter(sum => sum <= target).reduce((best, sum) => sum > best ? sum : best, 0n);
        assert.equal(p.pulledCents, optimum, `${JSON.stringify(entries)} target ${target}`);
        checkPull(p, result.rows);
      }
    }
  }
});
test('mixed denominations agree with independent bounded subset oracle', () => {
  let seed = 123456;
  const random = max => { seed = (1664525 * seed + 1013904223) >>> 0; return seed % max; };
  for (let trial = 0; trial < 40; trial++) {
    const entries = Object.fromEntries(M.DENOMS.map(d => [d.id, random(4)]));
    const result = M.compute(counted(entries), '0');
    const reachable = new Uint8Array(Number(result.totalCents) + 1); reachable[0] = 1;
    for (const denom of M.DENOMS) {
      for (let n = 0; n < entries[denom.id]; n++) {
        for (let sum = reachable.length - 1; sum >= Number(denom.cents); sum--) {
          reachable[sum] ||= reachable[sum - Number(denom.cents)];
        }
      }
    }
    for (let query = 0; query < 10; query++) {
      const target = random(reachable.length);
      const p = M.planDeposit(result.rows, result.totalCents, result.totalCents - BigInt(target));
      let optimum = target;
      while (!reachable[optimum]) optimum--;
      assert.equal(p.pulledCents, BigInt(optimum), `trial ${trial}, target ${target}`);
      checkPull(p, result.rows);
    }
  }
});
test('fallback preserves BigInt counts above Number precision', () => {
  const huge = 999999999999999999999999n;
  const result = M.compute(counted({ b100: huge, c25: 1, c10: 3 }), '.25');
  const p = M.planDeposit(result.rows, result.totalCents, 25n);
  assert.equal(p.remainderCents, 0n); assert.deepEqual(pulls(p), { b100: huge, c10: 3n });
  checkPull(p, result.rows);
  const impossible = M.planDeposit(result.rows, result.totalCents, 24n);
  assert.equal(impossible.remainderCents, 1n);
  assert.deepEqual(pulls(impossible), { b100: huge, c10: 3n });
  checkPull(impossible, result.rows);
});
test('large-count impossible search is bounded by denominations, not cash total', { timeout: 10000 }, () => {
  const entries = Object.fromEntries(M.DENOMS.map(d => [d.id, d.id === 'c1' ? 0n : 999999999999999999999999n]));
  const result = M.compute(counted(entries), '0');
  const p = M.planDeposit(result.rows, result.totalCents, 1n);
  assert.equal(p.remainderCents, 4n); checkPull(p, result.rows);
});

test('all count paths share an exact numeric limit and restore never clips', () => {
  const max = 999999999999999999999999n;
  assert.equal(M.parseCount(String(max)).value, max);
  assert.ok(M.parseCount(String(max + 1n)).error);
  assert.ok(M.parseCount(`${max}+1`).error);
  const saved = counted({ c1: max + 1n }); saved.rows.c1.rolls = String(max + 1n);
  const restored = M.normalizeCount(saved);
  assert.equal(restored.rows.c1.count, String(max + 1n));
  assert.equal(restored.rows.c1.rolls, String(max + 1n));
  assert.equal(M.compute(restored, '0').rows.c1.ok, false);
  const amount = counted({}); Object.assign(amount.rows.c1, { anchor: 'amount', amount: '10000000000000000000000.00' });
  assert.equal(M.compute(amount, '0').rows.c1.ok, false);
  const ui = app(); ui.enter('c1-rolls', String(max)); ui.step('c1-rolls');
  assert.equal(ui.get('c1-rolls').value, String(max));
  assert.equal(app(ui.storage).get('c1-rolls').value, String(max));
  ui.step('c1-rolls', '-1'); assert.equal(ui.get('c1-rolls').value, String(max - 1n));
});

test('POS verdict stays pending for invalid rows and resumes balanced, over or short', () => {
  const count = counted({ b20: 1, b10: '-1' }); count.expected = '20';
  assert.equal(M.compute(count, '0').expected.overShortCents, null);
  assert.equal(M.compute(count, '0').expected.pendingRows, 1);
  const ui = app(); ui.enter('b20-count', '1'); ui.enter('b10-count', '-1'); ui.enter('expected', '20');
  for (const id of ['over-short', 'banner-over-short']) {
    assert.match(ui.get(id).textContent, /Pending: fix 1 invalid row/);
    assert.doesNotMatch(ui.get(id).textContent, /Balanced|Over |Short /);
  }
  for (const plus of [false, true]) {
    count.rows.b10.count = '0'; count.expected = plus ? '10' : '20';
    assert.equal(M.compute(count, '10', { expectedPlusFloat: plus }).expected.overShortCents, 0n);
    count.rows.b1.count = '1';
    assert.equal(M.compute(count, '10', { expectedPlusFloat: plus }).expected.overShortCents, 100n);
    count.rows.b1.count = '0'; count.rows.b20.count = '0';
    assert.equal(M.compute(count, '10', { expectedPlusFloat: plus }).expected.overShortCents, -2000n);
    count.rows.b20.count = '1';
  }
});

test('confirmation binds exact rolls and loose, survives reload, rejects old piece-only confirmation', () => {
  const count = counted({}); Object.assign(count.rows.c1, { anchor: 'amount', amount: '30', rolls: '60' });
  const row = M.compute(count, '0').rows.c1;
  count.confirmed.c1 = M.confirmationKey(row);
  assert.equal(M.compute(M.normalizeCount(count), '0').flagged.length, 0);
  count.rows.c1.rolls = '0'; assert.equal(M.compute(count, '0').flagged.length, 1);
  count.confirmed.c1 = '3000'; assert.equal(M.compute(M.normalizeCount(count), '0').flagged.length, 1);
  count.rows.c1.rolls = '60'; assert.equal(M.compute(M.normalizeCount(count), '0').flagged.length, 1);
});

test('revision comparison distinguishes clean sync from a conflicting local edit', () => {
  assert.equal(M.revisionAction(2, 2, false), 'unchanged');
  assert.equal(M.revisionAction(2, 2, true), 'unchanged');
  assert.equal(M.revisionAction(2, 3, false), 'sync');
  assert.equal(M.revisionAction(2, 3, true), 'conflict');
  assert.equal(M.revisionAction(3, 0, true), 'conflict');
});
test('clean storage sync loads the whole atomic snapshot without losing counts', () => {
  const a = app(); const b = app(a.storage);
  a.enter('b20-count', '2'); a.enter('float', '12');
  a.get('expected-plus-float').checked = true; a.get('expected-plus-float').fire('change');
  b.storageEvent(); assert.equal(b.get('total').textContent, '$40.00');
  assert.equal(b.get('float').value, '12'); assert.equal(b.get('expected-plus-float').checked, true);
  b.enter('b1-count', '1'); a.storageEvent();
  assert.equal(a.get('total').textContent, '$41.00');
  assert.equal(app(a.storage).get('total').textContent, '$41.00');
  assert.equal(a.storage.size, 1);
});
test('pre-save conflict and delayed storage event preserve mine until either explicit choice', () => {
  for (const choice of ['load-theirs', 'keep-mine']) {
    const a = app(); const b = app(a.storage);
    a.enter('b20-count', '2'); b.enter('b1-count', '1');
    assert.equal(b.get('storage-conflict').hidden, false);
    assert.equal(app(a.storage).get('total').textContent, '$40.00');
    b.storageEvent(); assert.equal(b.get('total').textContent, '$1.00');
    b.get(choice).fire('click');
    const total = choice === 'load-theirs' ? '$40.00' : '$1.00';
    assert.equal(b.get('total').textContent, total);
    assert.equal(app(a.storage).get('total').textContent, total);
    assert.equal(b.get('storage-conflict').hidden, true);
  }
});
test('legacy data migrates as one snapshot, preserving long invalid input', () => {
  const old = counted({ c1: '1000000000000000000000000' });
  const storage = new Map([['register-counter:count', JSON.stringify(old)], ['register-counter:float', ''], ['register-counter:expected-plus-float', 'true']]);
  const ui = app(storage); assert.equal(ui.get('c1-count').value, old.rows.c1.count);
  assert.equal(ui.get('c1-count').attributes['aria-invalid'], 'true');
  ui.enter('b1-count', '2');
  const saved = JSON.parse(storage.get('register-counter:state'));
  assert.equal(saved.revision, 1); assert.equal(saved.floatText, ''); assert.equal(saved.expectedPlusFloat, true);
  assert.equal(app(storage).get('c1-count').value, old.rows.c1.count);
});
test('unavailable storage keeps edits usable and warns, then detects conflict on recovery', () => {
  const storage = new Map(); const a = app(storage); const b = app(storage);
  const set = storage.set.bind(storage);
  storage.set = () => { throw new Error('quota'); };
  a.enter('b20-count', '2'); assert.equal(a.get('total').textContent, '$40.00');
  assert.equal(a.get('storage-notice').hidden, false);
  const event = { preventDefault() { this.prevented = true; } }; a.event('beforeunload', event);
  assert.equal(event.prevented, true);
  storage.set = set; b.enter('b1-count', '1'); a.storageEvent();
  // The incoming foreign revision surfaces the conflict immediately.
  assert.equal(a.get('storage-conflict').hidden, false);
  assert.equal(a.get('total').textContent, '$40.00');
  a.get('keep-mine').fire('click'); assert.equal(app(storage).get('total').textContent, '$40.00');
  storage.get = () => { throw new Error('denied'); };
  const denied = app(storage); denied.enter('b1-count', '3');
  assert.equal(denied.get('storage-notice').hidden, false); assert.equal(denied.get('total').textContent, '$3.00');
});

test('overflow drafts remain invalid across input, save and reload without truncation', () => {
  let ui = app(); const overflow = '1000000000000000000000000';
  ui.enter('c1-count', overflow);
  assert.equal(ui.get('c1-count').attributes['aria-invalid'], 'true');
  ui = app(ui.storage); assert.equal(ui.get('c1-count').value, overflow);
  assert.equal(ui.get('c1-count').attributes['aria-invalid'], 'true');
  ui.enter('c1-count', '999999999999999999999999');
  assert.equal(ui.get('c1-count').attributes['aria-invalid'], undefined);
  ui.enter('c1-rolls', '999999999999'); ui.step('c1-rolls');
  ui = app(ui.storage); assert.equal(ui.get('c1-rolls').value, '1000000000000');
  ui.enter('c1-rolls', '0'); ui.enter('c1-amount', '10000000000000000000000.00');
  assert.equal(ui.get('c1-amount').attributes['aria-invalid'], 'true');
  assert.equal(app(ui.storage).get('c1-amount').value, '10000000000000000000000.00');
});
test('stale storage payloads cannot roll back a newer local save, and unrelated storage is ignored', () => {
  const ui = app(); ui.enter('b20-count', '2');
  const first = ui.storage.get('register-counter:state'); ui.enter('b1-count', '1');
  ui.storageEvent({ key: 'register-counter:state', newValue: first });
  assert.equal(ui.get('total').textContent, '$41.00');
  ui.storageEvent({ key: 'unrelated' });
  assert.equal(ui.get('total').textContent, '$41.00');
  assert.equal(ui.get('storage-conflict').hidden, true);
});
test('an equal-revision interleaving leaves the losing tab in conflict with its own count', () => {
  const storage = new Map(); const a = app(storage); const b = app(storage);
  const get = storage.get.bind(storage);
  let interleave = true;
  storage.get = key => {
    const value = get(key);
    if (key === 'register-counter:state' && interleave) {
      interleave = false;
      b.enter('b1-count', '1');
    }
    return value;
  };
  a.enter('b20-count', '2');
  storage.get = get;
  assert.equal(JSON.parse(storage.get('register-counter:state')).revision, 1);
  // Both tabs attempted revision 1. The last writer owns storage, but the
  // other tab must not keep claiming its save landed.
  b.storageEvent();
  assert.equal(b.get('storage-conflict').hidden, false);
  assert.equal(b.get('total').textContent, '$1.00');
  const event = { preventDefault() { this.prevented = true; } };
  b.event('beforeunload', event);
  assert.equal(event.prevented, true);
  b.get('keep-mine').fire('click');
  const saved = JSON.parse(storage.get('register-counter:state'));
  assert.equal(saved.revision, 2);
  assert.equal(saved.count.rows.b1.count, '1');
  assert.equal(b.get('storage-conflict').hidden, true);
});
test('a competing write before the read-back leaves the save dirty and shows conflict', () => {
  const storage = new Map(); const a = app(storage);
  const get = storage.get.bind(storage);
  const set = storage.set.bind(storage);
  const foreignCount = M.emptyCount();
  foreignCount.rows.b1.count = '1';
  const foreign = JSON.stringify({ v: 1, revision: 1, count: foreignCount, floatText: '300.00', expectedPlusFloat: false });
  let stateReads = 0;
  storage.get = key => {
    if (key === 'register-counter:state') {
      stateReads++;
      // The first read builds revision 1; the competing write lands before
      // the read-back of that same write.
      if (stateReads === 2) set(key, foreign);
    }
    return get(key);
  };
  a.enter('b20-count', '2');
  storage.get = get;
  assert.equal(a.get('storage-conflict').hidden, false);
  assert.equal(a.get('total').textContent, '$40.00');
  const event = { preventDefault() { this.prevented = true; } };
  a.event('beforeunload', event);
  assert.equal(event.prevented, true);
  a.get('keep-mine').fire('click');
  const saved = JSON.parse(storage.get('register-counter:state'));
  assert.equal(saved.revision, 2);
  assert.equal(saved.count.rows.b20.count, '2');
  assert.equal(a.get('storage-conflict').hidden, true);
});
test('a same-revision foreign write blocks the next save before its delayed event arrives', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b10-count', '1');
  // Another tab's revision-1 write with a different count lands without an event.
  storage.set('register-counter:state', snapshotRaw(1, { b20: 1 }));
  ui.enter('b1-count', '1');
  assert.equal(ui.get('storage-conflict').hidden, false);
  assert.equal(ui.get('total').textContent, '$11.00');
  assert.equal(JSON.parse(storage.get('register-counter:state')).count.rows.b20.count, '1');
  ui.get('keep-mine').fire('click');
  const saved = JSON.parse(storage.get('register-counter:state'));
  assert.equal(saved.revision, 2);
  assert.equal(saved.count.rows.b10.count, '1');
  assert.equal(saved.count.rows.b1.count, '1');
  assert.equal(saved.count.rows.b20.count, '');
  assert.equal(ui.get('storage-conflict').hidden, true);
});
test('a delayed same-revision event does not auto-sync a clean losing tab', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b1-count', '1');
  const delayed = snapshotRaw(1, { b20: 1 });
  storage.set('register-counter:state', snapshotRaw(2, { b20: 2 }));
  ui.storageEvent({ key: 'register-counter:state', newValue: delayed });
  assert.equal(ui.get('storage-conflict').hidden, false);
  assert.equal(ui.get('total').textContent, '$1.00');
  ui.get('load-theirs').fire('click');
  assert.equal(ui.get('total').textContent, '$40.00');
});
test('a stale event after clear and revision reuse does not conflict when storage matches this tab', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b1-count', '1');
  const stale = storage.get('register-counter:state');
  storage.clear();
  ui.storageEvent({ key: null });
  ui.enter('b20-count', '1');
  assert.equal(ui.get('total').textContent, '$20.00');
  ui.storageEvent({ key: 'register-counter:state', newValue: stale });
  assert.equal(ui.get('storage-conflict').hidden, true);
  assert.equal(ui.get('total').textContent, '$20.00');
});

test('a save that has not landed warns before navigation, and a landed save clears the warning', () => {
  const storage = new Map();
  const ui = app(storage);
  const set = storage.set.bind(storage);
  storage.set = () => { throw new Error('quota'); };
  ui.enter('b20-count', '2');
  const blocked = { preventDefault() { this.prevented = true; } };
  ui.event('beforeunload', blocked);
  assert.equal(blocked.prevented, true);
  storage.set = set;
  ui.enter('b20-count', '3');
  const landed = { preventDefault() { this.prevented = true; } };
  ui.event('beforeunload', landed);
  assert.equal(landed.prevented, undefined);
  assert.equal(app(storage).get('total').textContent, '$60.00');
});
test('an unresolved conflict keeps the beforeunload warning until a choice lands', () => {
  const storage = new Map(); const a = app(storage); const b = app(storage);
  a.enter('b20-count', '2'); b.enter('b1-count', '1');
  assert.equal(b.get('storage-conflict').hidden, false);
  const event = { preventDefault() { this.prevented = true; } };
  b.event('beforeunload', event);
  assert.equal(event.prevented, true);
  b.get('keep-mine').fire('click');
  const after = { preventDefault() { this.prevented = true; } };
  b.event('beforeunload', after);
  assert.equal(after.prevented, undefined);
});
test('a foreign revision while dirty shows the conflict choices, and Load theirs clears the warning', () => {
  const storage = new Map(); const a = app(storage); const b = app(storage);
  const set = storage.set.bind(storage);
  storage.set = () => { throw new Error('quota'); };
  b.enter('b1-count', '1');
  assert.equal(b.get('storage-notice').hidden, false);
  storage.set = set;
  a.enter('b20-count', '2');
  b.storageEvent();
  assert.equal(b.get('storage-conflict').hidden, false);
  assert.equal(b.get('total').textContent, '$1.00');
  b.get('load-theirs').fire('click');
  assert.equal(b.get('total').textContent, '$40.00');
  assert.equal(b.get('storage-conflict').hidden, true);
  assert.equal(b.get('storage-notice').hidden, true);
});

for (const [field, delta, row] of [['b100-count', '1', 'b100'], ['c1-rolls', '-1', 'c1']]) {
  test(`stepper preserves invalid ${field} and its saved snapshot`, () => {
    for (const invalid of ['1' + '0'.repeat(24), 'bad', '-1', '1.5']) {
      const ui = app(); ui.enter('b1-count', '2'); ui.enter(field, invalid);
      const saved = [...ui.storage];
      const warning = ui.get(`err-${row}`).textContent;
      const amount = ui.get(`${row}-amount`).value;
      ui.step(field, delta);
      assert.equal(ui.get(field).value, invalid);
      assert.equal(ui.get(field).attributes['aria-invalid'], 'true');
      assert.equal(ui.get(`err-${row}`).textContent, warning);
      assert.equal(ui.get(`${row}-amount`).value, amount);
      assert.equal(ui.get('total').textContent, '$2.00');
      assert.deepEqual([...ui.storage], saved);
    }
  });
}
test('stepper treats blank as zero and uses valid Amount-derived Loose despite stale invalid count', () => {
  const ui = app(); ui.step('b100-count');
  assert.equal(ui.get('b100-count').value, '1');
  assert.equal(ui.get('total').textContent, '$100.00');
  ui.step('c1-rolls'); assert.equal(ui.get('c1-rolls').value, '1');
  ui.enter('c5-count', 'bad'); ui.enter('c5-amount', '.10');
  ui.step('c5-count');
  assert.equal(ui.get('c5-count').value, '3');
  assert.equal(ui.get('c5-amount').value, '0.15');
  assert.equal(ui.get('c5-count').attributes['aria-invalid'], undefined);
});
test('stepper does not discard an unfinished sum in count or rolls', () => {
  const ui = app(); ui.enter('c25-count', '20+');
  const saved = [...ui.storage];
  ui.step('c25-count');
  assert.equal(ui.get('c25-count').value, '20+');
  assert.deepEqual([...ui.storage], saved);
  ui.enter('c25-rolls', '1+');
  ui.step('c25-rolls');
  assert.equal(ui.get('c25-rolls').value, '1+');
});

test('migration keeps a valid v1 snapshot unchanged and refuses unknown shapes', () => {
  const valid = { v: 1, revision: 4, count: counted({ b20: 2 }), floatText: '12.50', expectedPlusFloat: true };
  assert.deepEqual(M.migrate(valid), valid);
  assert.equal(M.migrate(null), null);
  assert.equal(M.migrate('not a snapshot'), null);
  assert.equal(M.migrate({ ...valid, v: 2 }), null);
  const badCount = { ...valid, count: { ...valid.count, rows: { ...valid.count.rows, b1: { count: '1' } } } };
  assert.equal(M.migrate(badCount), null);
  assert.equal(M.migrate({ ...valid, revision: 0 }), null);
});
test('a future snapshot version is reported damaged, backed up, and left raw', () => {
  const future = JSON.stringify({ v: 2, revision: 7, count: counted({ b20: 2 }), floatText: '5.00', expectedPlusFloat: false });
  const storage = new Map([['register-counter:state', future]]);
  const ui = app(storage);
  assert.equal(ui.get('storage-damaged').hidden, false);
  assert.equal(ui.get('total').textContent, '$0.00');
  assert.equal(storage.get('register-counter:state'), future);
  assert.ok(damagedCopies(storage).some(entry => entry.raw === future));
});

test('New count archives the cleared shift once and it survives a reload', () => {
  const ui = app(); ui.enter('b20-count', '2'); ui.enter('float', '300');
  ui.get('new-count').fire('click');
  assert.equal(ui.get('total').textContent, '$0.00');
  const saved = JSON.parse(ui.storage.get('register-counter:history'));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].cleared, true);
  assert.equal(saved[0].totalCents, '4000');
  assert.equal(saved[0].count.rows.b20.count, '2');
  assert.equal(ui.get('toggle-history').textContent, 'Past shifts (1)');
  const label = ui.get('history-list').children[0].children.map(child => child.textContent).join(' ');
  assert.match(label, /cleared/i);
  const reloaded = app(ui.storage);
  assert.equal(reloaded.get('toggle-history').textContent, 'Past shifts (1)');
  const reloadedLabel = reloaded.get('history-list').children[0].children.map(child => child.textContent).join(' ');
  assert.match(reloadedLabel, /cleared/i);
});
test('New count on an empty count archives nothing and keeps Undo as it was', () => {
  const ui = app();
  ui.get('new-count').fire('click');
  assert.equal(ui.storage.get('register-counter:history'), undefined);
  assert.equal(ui.get('toggle-history').textContent, 'Past shifts (0)');
  ui.enter('b5-count', '1'); ui.get('new-count').fire('click');
  assert.equal(ui.get('toast').hidden, false);
  ui.get('undo').fire('click');
  assert.equal(ui.get('total').textContent, '$5.00');
  assert.equal(ui.get('toast').hidden, true);
  assert.equal(JSON.parse(ui.storage.get('register-counter:history')).length, 1);
});

test('one exported default float feeds every read path', () => {
  assert.equal(M.DEFAULT_FLOAT, '300.00');
  for (const id of ['ui-render', 'ui-storage', 'ui-wire']) assert.doesNotMatch(script(id), /300\.00/);
  assert.equal(app().get('float').value, M.DEFAULT_FLOAT);
  const damaged = app(new Map([['register-counter:state', '{"v":2}']]), { defaultFloat: '123.45' });
  assert.equal(damaged.get('float').value, '123.45');
  const legacy = app(new Map([['register-counter:float', '42.00']]), { defaultFloat: '123.45' });
  assert.equal(legacy.get('float').value, '42.00');
  const noFloat = app(new Map(), { defaultFloat: '123.45' });
  assert.equal(noFloat.get('float').value, '123.45');
});

test('clicking an invalid row jumps to the exact field and leaves its text alone', () => {
  const ui = app();
  ui.enter('c25-rolls', 'bad'); ui.enter('c5-count', 'bad'); ui.enter('b10-amount', '.01');
  for (const [errorId, fieldId, value] of [
    ['err-c25', 'c25-rolls', 'bad'], ['err-c5', 'c5-count', 'bad'], ['err-b10', 'b10-amount', '.01']
  ]) {
    ui.enter('b1-count', '1');
    const left = ui.get('b1-count');
    left.selectionStart = left.selectionEnd = 0;
    ui.get(errorId).fire('click');
    const input = ui.get(fieldId);
    assert.equal(ui.document.activeElement, input, fieldId);
    assert.equal(input.value, value, fieldId);
    assert.equal(input.selectionStart, 0);
    assert.equal(input.selectionEnd, value.length);
    // The field the cashier just left keeps its own caret.
    assert.equal(left.selectionStart, 0);
    assert.equal(left.selectionEnd, 0);
    assert.equal(left.value, '1');
  }
});
test('an unfinished row jumps to its count or rolls field', () => {
  const count = app(); count.enter('c25-count', '20+'); count.enter('b1-count', '2');
  count.get('unfinished-c25').fire('click');
  assert.equal(count.document.activeElement, count.get('c25-count'));
  assert.equal(count.get('c25-count').value, '20+');
  const rolls = app(); rolls.enter('c5-rolls', '1+'); rolls.enter('b1-count', '2');
  rolls.get('unfinished-c5').fire('click');
  assert.equal(rolls.document.activeElement, rolls.get('c5-rolls'));
  assert.equal(rolls.get('c5-rolls').value, '1+');
});
test('a confirm button click still records the confirmation and moves focus', () => {
  const ui = app(); ui.enter('c1-count', '600');
  const item = ui.get('flag-c1');
  const button = item.children.find(child => child.tagName === 'button');
  ui.get('errors').fire('click', { target: button });
  assert.equal(ui.get('banner-flagged').hidden, true);
  assert.equal(ui.document.activeElement, ui.get('c1-count'));
  const saved = JSON.parse(ui.storage.get('register-counter:state'));
  assert.equal(saved.count.confirmed.c1, '0:600');
});

test('the plus control appends at the caret, keeps focus, and stays unfinished', () => {
  const ui = app();
  ui.enter('c25-count', '40');
  const input = ui.get('c25-count');
  ui.get('stepper-add').fire('click');
  assert.equal(input.value, '40+');
  assert.equal(ui.document.activeElement, input);
  assert.equal(input.selectionStart, 3);
  assert.equal(input.selectionEnd, 3);
  assert.match(ui.get('excluded').textContent, /1 unfinished row/);
  assert.equal(ui.get('total').textContent, '$0.00');
  input.value = '40+40'; input.fire('input');
  assert.equal(ui.get('total').textContent, '$20.00');
  ui.enter('c25-count', '4040');
  input.selectionStart = input.selectionEnd = 2;
  ui.get('stepper-add').fire('click');
  assert.equal(input.value, '40+40');
  assert.equal(ui.document.activeElement, input);
  assert.equal(input.selectionStart, 3);
  assert.equal(ui.get('total').textContent, '$20.00');
});
test('the plus control also appends to rolls and never fires on the Amount field', () => {
  const ui = app();
  ui.enter('c5-rolls', '1');
  ui.get('stepper-add').fire('click');
  assert.equal(ui.get('c5-rolls').value, '1+');
  assert.equal(ui.document.activeElement, ui.get('c5-rolls'));
  ui.enter('b1-amount', '1.00');
  assert.equal(ui.get('stepper').hidden, true);
  ui.get('stepper-add').fire('click');
  assert.equal(ui.get('b1-amount').value, '1.00');
  assert.equal(ui.document.activeElement, ui.get('b1-amount'));
  assert.equal(ui.get('total').textContent, '$1.00');
});

test('thinking out loud stays quiet until a blur, a discrete action or an explicit request', () => {
  const ui = app();
  const region = ui.get('announce');
  ui.get('b20-count').focus();
  ui.enter('b20-count', '2');
  assert.equal(region.textContent, '');
  assert.equal(region.textAssignments, 0);
  ui.get('b20-count').blur();
  assert.match(region.textContent, /^Total \$40\.00\./);
  const afterBlur = region.textAssignments;
  // The same blur twice must not re-announce an unchanged summary.
  ui.get('b20-count').focus();
  ui.get('b20-count').blur();
  assert.equal(region.textAssignments, afterBlur);
  // A stepper tap is discrete: it announces the new total once.
  ui.step('b20-count');
  assert.equal(ui.get('total').textContent, '$60.00');
  assert.match(region.textContent, /^Total \$60\.00\./);
  const afterStep = region.textAssignments;
  ui.step('b20-count');
  assert.equal(ui.get('total').textContent, '$80.00');
  assert.equal(region.textAssignments, afterStep + 1);
  // The cashier can ask for the total on demand.
  region.textAssignments = 0;
  ui.get('announce-total').fire('click');
  assert.match(region.textContent, /^Total \$80\.00\./);
  assert.ok(region.textAssignments > 0);
});
test('a settled announcement includes a new POS verdict when the total is unchanged', () => {
  const ui = app();
  ui.enter('b20-count', '1');
  ui.enter('float', '0');
  ui.enter('expected', '10');
  ui.get('expected').blur();
  assert.match(ui.get('announce').textContent, /Total \$20\.00/);
  assert.match(ui.get('announce').textContent, /Over \$10\.00/);
  const over = ui.get('announce').textContent;
  ui.enter('expected', '20');
  ui.get('expected').blur();
  assert.notEqual(ui.get('announce').textContent, over);
  assert.match(ui.get('announce').textContent, /Balanced vs \$20\.00 expected/);
});
test('announcements never write storage and a discrete confirm changes nothing else', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('c1-count', '600');
  const set = storage.set.bind(storage);
  let writes = 0;
  storage.set = (key, value) => { writes += 1; return set(key, value); };
  ui.get('c1-count').blur();
  ui.get('announce-total').fire('click');
  // Blur and the explicit total are announcements only.
  assert.equal(writes, 0);
  // A confirm is a count action, so its update saves once; the announcement
  // after it does not add a second write.
  ui.get('errors').fire('click', { target: ui.get('flag-c1').children.find(child => child.tagName === 'button') });
  assert.equal(writes, 1);
  assert.equal(ui.get('banner-flagged').hidden, true);
});

test('stepper buttons name the current denomination and field', () => {
  const ui = app();
  ui.enter('b5-count', '1');
  assert.equal(ui.get('stepper-minus').attributes['aria-label'], 'subtract 1 from the $5 loose count');
  assert.equal(ui.get('stepper-plus-1').attributes['aria-label'], 'add 1 to the $5 loose count');
  assert.equal(ui.get('stepper-plus-5').attributes['aria-label'], 'add 5 to the $5 loose count');
  assert.equal(ui.get('stepper-plus-10').attributes['aria-label'], 'add 10 to the $5 loose count');
  assert.equal(ui.get('stepper-add').attributes['aria-label'], 'add plus to the $5 loose count');
  ui.enter('c25-rolls', '1');
  assert.equal(ui.get('stepper-plus-5').attributes['aria-label'], 'add 5 to the 25¢ rolls');
  ui.enter('c25-count', '1');
  assert.equal(ui.get('stepper-plus-5').attributes['aria-label'], 'add 5 to the 25¢ loose count');
  ui.enter('b20-count', '1');
  assert.equal(ui.get('stepper-plus-5').attributes['aria-label'], 'add 5 to the $20 loose count');
});

function settingsStorage(defaultFloat) {
  return new Map([['register-counter:settings', JSON.stringify({ v: 1, defaultFloat })]]);
}
test('a fresh install with a custom default float seeds that float', () => {
  const ui = app(settingsStorage('250.00'));
  assert.equal(ui.get('float').value, '250.00');
  assert.equal(ui.get('default-float').value, '250.00');
  assert.equal(ui.get('total').textContent, '$0.00');
});
test('changing the saved default leaves the live float, count and snapshot alone', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '1');
  assert.equal(ui.get('float').value, '300.00');
  ui.get('toast').hidden = true;
  ui.enter('default-float', '250');
  ui.get('default-float').fire('change');
  assert.equal(ui.get('float').value, '300.00');
  assert.equal(ui.get('total').textContent, '$20.00');
  assert.equal(ui.get('toast').hidden, true);
  assert.equal(JSON.parse(storage.get('register-counter:settings')).defaultFloat, '250');
  const snapshot = JSON.parse(storage.get('register-counter:state'));
  assert.equal(snapshot.floatText, '300.00');
  assert.equal(snapshot.count.rows.b20.count, '1');
});
test('absent, cleared or malformed settings fall back to DEFAULT_FLOAT', () => {
  const fallbacks = [
    undefined,
    'not json',
    JSON.stringify({ v: 2, defaultFloat: '250' }),
    JSON.stringify({ v: 1, defaultFloat: 'nope' }),
    JSON.stringify({ v: 1, defaultFloat: '' }),
    JSON.stringify({ v: 1 })
  ];
  for (const raw of fallbacks) {
    const storage = new Map();
    if (raw !== undefined) storage.set('register-counter:settings', raw);
    const ui = app(storage);
    assert.equal(ui.get('float').value, M.DEFAULT_FLOAT);
    assert.equal(ui.get('default-float').value, M.DEFAULT_FLOAT);
  }
});
test('New count seeds the fresh shift from the configured default', () => {
  const ui = app(settingsStorage('125.50'));
  ui.enter('b20-count', '1');
  assert.equal(ui.get('float').value, '125.50');
  ui.get('new-count').fire('click');
  assert.equal(ui.get('total').textContent, '$0.00');
  assert.equal(ui.get('float').value, '125.50');
});
test('Undo after New count restores the previous float and count', () => {
  const ui = app(); ui.enter('b20-count', '2'); ui.enter('float', '50');
  ui.get('new-count').fire('click');
  assert.equal(ui.get('total').textContent, '$0.00');
  assert.equal(ui.get('float').value, '300.00');
  ui.get('undo').fire('click');
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('float').value, '50');
  const saved = JSON.parse(ui.storage.get('register-counter:state'));
  assert.equal(saved.floatText, '50');
  assert.equal(saved.count.rows.b20.count, '2');
});
test('a malformed default field keeps the previous stored default and storage intact', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('default-float', '250');
  ui.get('default-float').fire('change');
  assert.equal(JSON.parse(storage.get('register-counter:settings')).defaultFloat, '250');
  ui.enter('default-float', 'not money');
  ui.get('default-float').fire('change');
  assert.equal(ui.get('default-float').value, 'not money');
  assert.equal(ui.get('default-float-error').hidden, false);
  assert.match(ui.get('default-float-error').textContent, /must be zero or more/);
  assert.equal(JSON.parse(storage.get('register-counter:settings')).defaultFloat, '250');
  assert.equal(ui.get('float').value, '300.00');
  ui.enter('b1-count', '1'); ui.get('new-count').fire('click');
  assert.equal(ui.get('float').value, '250');
  ui.enter('default-float', '0');
  ui.get('default-float').fire('change');
  assert.equal(ui.get('default-float-error').hidden, true);
  assert.equal(JSON.parse(storage.get('register-counter:settings')).defaultFloat, '0');
});
test('a saved default is never applied to a normal snapshot load', () => {
  const storage = new Map(); const first = app(storage);
  first.enter('b20-count', '1'); first.enter('float', '50');
  storage.set('register-counter:settings', JSON.stringify({ v: 1, defaultFloat: '250.00' }));
  const reloaded = app(storage);
  assert.equal(reloaded.get('float').value, '50');
  assert.equal(reloaded.get('default-float').value, '250.00');
  assert.equal(reloaded.get('total').textContent, '$20.00');
});

test('New count keeps the live shift when its archive write fails', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('float', '50');
  ui.get('toast').hidden = true;
  const restore = failNextSet(storage, 'register-counter:history');
  ui.get('new-count').fire('click');
  restore();
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('float').value, '50');
  assert.equal(ui.get('toast').hidden, true);
  assert.match(ui.get('shift-status').textContent, /Nothing was cleared/);
  assert.match(ui.get('shift-status').textContent, /Keep this tab open/i);
  assert.equal(storage.get('register-counter:history'), undefined);
  assert.equal(ui.get('toggle-history').textContent, 'Past shifts (0)');
  const snapshot = JSON.parse(storage.get('register-counter:state'));
  assert.equal(snapshot.count.rows.b20.count, '2');
  assert.equal(snapshot.floatText, '50');
});
test('New count restores the screen when the reset write fails after a confirmed archive', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('float', '50');
  ui.get('toast').hidden = true;
  const set = storage.set.bind(storage);
  let stateWrites = 0;
  storage.set = (key, value) => {
    if (key === 'register-counter:state' && ++stateWrites === 2) throw new Error('quota');
    return set(key, value);
  };
  ui.get('new-count').fire('click');
  storage.set = set;
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('float').value, '50');
  assert.equal(ui.get('toast').hidden, true);
  assert.match(ui.get('shift-status').textContent, /archived/i);
  assert.match(ui.get('shift-status').textContent, /Keep this tab open/i);
  assert.equal(JSON.parse(storage.get('register-counter:history')).length, 1);
  const snapshot = JSON.parse(storage.get('register-counter:state'));
  assert.equal(snapshot.count.rows.b20.count, '2');
  assert.equal(snapshot.floatText, '50');
});
test('a retry after a reset failure reuses the archived entry instead of duplicating it', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('float', '50');
  const set = storage.set.bind(storage);
  let stateWrites = 0;
  storage.set = (key, value) => {
    if (key === 'register-counter:state' && ++stateWrites === 2) throw new Error('quota');
    return set(key, value);
  };
  ui.get('new-count').fire('click');
  storage.set = set;
  assert.equal(JSON.parse(storage.get('register-counter:history')).length, 1);
  const pendingId = JSON.parse(storage.get('register-counter:state')).clearId;
  assert.equal(typeof pendingId, 'string');
  const reloaded = app(storage);
  assert.equal(reloaded.get('total').textContent, '$40.00');
  reloaded.get('new-count').fire('click');
  assert.equal(reloaded.get('total').textContent, '$0.00');
  const saved = JSON.parse(storage.get('register-counter:history'));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].cleared, true);
  assert.equal(saved[0].clearId, pendingId);
});

test('two separate identical-total shifts both survive a clear', () => {
  const storage = new Map(); const ui = app(storage);
  for (const float of ['10', '15', '10']) {
    ui.enter('b20-count', '2'); ui.enter('float', float);
    ui.get('new-count').fire('click');
    assert.equal(ui.get('total').textContent, '$0.00');
  }
  const saved = JSON.parse(storage.get('register-counter:history'));
  assert.equal(saved.length, 3);
  assert.deepEqual(saved.map(entry => entry.floatText), ['10', '15', '10']);
  assert.equal(new Set(saved.map(entry => entry.clearId)).size, 3);
  assert.ok(saved.every(entry => entry.cleared === true && typeof entry.clearId === 'string'));
});
test('New count clears nothing when its clear-attempt identity cannot be saved', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('float', '50');
  ui.get('toast').hidden = true;
  const set = storage.set.bind(storage);
  let armed = true;
  storage.set = (key, value) => {
    if (armed && key === 'register-counter:state') { armed = false; throw new Error('quota'); }
    return set(key, value);
  };
  ui.get('new-count').fire('click');
  storage.set = set;
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('float').value, '50');
  assert.equal(ui.get('toast').hidden, true);
  assert.equal(ui.storage.get('register-counter:history'), undefined);
  assert.match(ui.get('shift-status').textContent, /Nothing was cleared/);
  const snapshot = JSON.parse(storage.get('register-counter:state'));
  assert.equal(snapshot.count.rows.b20.count, '2');
  assert.ok(snapshot.clearId === undefined || snapshot.clearId === null);
});

test('history entries preserve a missing float and POS mode', () => {
  const good = {
    savedAt: new Date(1700000000000).toISOString(), count: counted({ b1: 2 }),
    totalCents: '200', pulledCents: '100', depositCents: '100', summary: 'S'
  };
  const clean = M.normalizeHistory([
    good,
    { ...good, floatText: '12.50', expectedPlusFloat: true },
    { ...good, floatText: 3 },
    { ...good, expectedPlusFloat: 'yes' }
  ]);
  assert.equal(clean.length, 2);
  assert.equal(clean[0].floatText, null);
  assert.equal(clean[0].expectedPlusFloat, null);
  assert.equal(clean[1].floatText, '12.50');
  assert.equal(clean[1].expectedPlusFloat, true);
});
test('history labels an incomplete total and names unfinished rows in its summary', async () => {
  const ui = app();
  ui.enter('c25-count', '20+'); ui.enter('b1-count', '2');
  ui.get('new-count').fire('click');
  const saved = JSON.parse(ui.storage.get('register-counter:history'));
  assert.equal(saved.length, 1);
  assert.match(saved[0].summary, /Unfinished — 25¢ count/);
  const item = ui.get('history-list').children[0];
  const text = item.children.map(child => child.textContent).join(' ');
  assert.match(text, /Incomplete/i);
  assert.match(text, /unfinished row/i);
  const copy = item.children.find(child => child.tagName === 'button' && child.textContent === 'Copy summary');
  copy.fire('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(ui.copied.at(-1), /Unfinished — 25¢ count/);
});
test('Restore brings back a history entry count, float and POS mode with Undo protection', () => {
  const ui = app();
  ui.enter('b20-count', '2'); ui.enter('float', '50');
  ui.get('expected-plus-float').checked = true; ui.get('expected-plus-float').fire('change');
  ui.get('save-shift').fire('click');
  const saved = JSON.parse(ui.storage.get('register-counter:history'));
  assert.equal(saved[0].floatText, '50');
  assert.equal(saved[0].expectedPlusFloat, true);
  ui.get('new-count').fire('click');
  ui.enter('b5-count', '1'); ui.enter('float', '10');
  ui.get('expected-plus-float').checked = false; ui.get('expected-plus-float').fire('change');
  const item = ui.get('history-list').children[0];
  const restore = item.children.find(child => child.tagName === 'button' && child.textContent === 'Restore');
  restore.fire('click');
  assert.equal(ui.get('restore-confirm').hidden, false);
  assert.equal(ui.get('total').textContent, '$5.00');
  ui.get('restore-confirm-apply').fire('click');
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('float').value, '50');
  assert.equal(ui.get('expected-plus-float').checked, true);
  assert.equal(ui.get('toast').hidden, false);
  ui.get('undo').fire('click');
  assert.equal(ui.get('total').textContent, '$5.00');
  assert.equal(ui.get('float').value, '10');
  assert.equal(ui.get('expected-plus-float').checked, false);
});

test('one plus click bubbles but never runs the stepper step handler', () => {
  const ui = app();
  ui.enter('c25-count', '40+40');
  const input = ui.get('c25-count');
  input.selectionStart = 2; input.selectionEnd = 3;
  // A real click runs the plus handler and then the delegated stepper handler
  // on the same bubbling event.
  ui.get('stepper-add').fire('click');
  assert.equal(input.value, '40+40');
  assert.equal(ui.get('total').textContent, '$20.00');
  assert.equal(ui.document.activeElement, input);
  assert.equal(ui.get('c25-count').attributes['aria-invalid'], undefined);
});

test('error messages are native controls that activate from the keyboard', () => {
  const ui = app();
  ui.enter('c25-rolls', 'bad'); ui.enter('c5-count', 'bad'); ui.enter('b1-count', '1');
  for (const [controlId, fieldId] of [['err-c25', 'c25-rolls'], ['err-c5', 'c5-count']]) {
    const control = ui.get(controlId);
    assert.equal(control.tagName, 'button');
    assert.equal(control.dataset.target, fieldId);
    ui.enter('b1-count', '1');
    control.fire('keydown', { key: 'Enter' });
    assert.equal(ui.document.activeElement, ui.get(fieldId));
    assert.equal(ui.get(fieldId).value, 'bad');
    assert.equal(ui.get(fieldId).selectionStart, 0);
    assert.equal(ui.get(fieldId).selectionEnd, 3);
  }
  const unfinished = app();
  unfinished.enter('c25-count', '20+'); unfinished.enter('b1-count', '2');
  const control = unfinished.get('unfinished-c25');
  assert.equal(control.tagName, 'button');
  assert.equal(control.dataset.target, 'c25-count');
  control.fire('keydown', { key: 'Enter' });
  assert.equal(unfinished.document.activeElement, unfinished.get('c25-count'));
  assert.equal(unfinished.get('c25-count').value, '20+');
});

test('a partially typed invalid default persists nothing', () => {
  const storage = new Map(); const ui = app(storage);
  let writes = 0;
  const set = storage.set.bind(storage);
  storage.set = (key, value) => {
    if (key === 'register-counter:settings') writes++;
    return set(key, value);
  };
  ui.enter('default-float', '12');
  assert.equal(storage.get('register-counter:settings'), undefined);
  ui.enter('default-float', '12x');
  assert.equal(ui.get('default-float-error').hidden, false);
  assert.equal(storage.get('register-counter:settings'), undefined);
  ui.get('default-float').fire('change');
  assert.equal(storage.get('register-counter:settings'), undefined);
  assert.equal(writes, 0);
  assert.equal(ui.get('default-float-error').hidden, false);
});
test('a valid default commits once on change or Enter', () => {
  const storage = new Map(); const ui = app(storage);
  let writes = 0;
  const set = storage.set.bind(storage);
  storage.set = (key, value) => {
    if (key === 'register-counter:settings') writes++;
    return set(key, value);
  };
  ui.enter('default-float', '250');
  assert.equal(storage.get('register-counter:settings'), undefined);
  ui.get('default-float').fire('change');
  assert.equal(writes, 1);
  assert.equal(JSON.parse(storage.get('register-counter:settings')).defaultFloat, '250');
  ui.get('default-float').fire('change');
  ui.get('default-float').fire('keydown', { key: 'Enter' });
  assert.equal(writes, 1);
  ui.enter('b1-count', '1'); ui.get('new-count').fire('click');
  assert.equal(ui.get('float').value, '250');
  const entered = app(new Map());
  entered.enter('default-float', '125');
  entered.get('default-float').fire('keydown', { key: 'Enter' });
  assert.equal(JSON.parse(entered.storage.get('register-counter:settings')).defaultFloat, '125');
});
test('a failed default write keeps the previous default active and stored', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('default-float', '250');
  ui.get('default-float').fire('change');
  const restore = failNextSet(storage, 'register-counter:settings');
  ui.enter('default-float', '400');
  ui.get('default-float').fire('change');
  restore();
  assert.equal(JSON.parse(storage.get('register-counter:settings')).defaultFloat, '250');
  assert.equal(ui.get('default-float-error').hidden, false);
  assert.match(ui.get('default-float-error').textContent, /could not be saved/i);
  ui.enter('b1-count', '1'); ui.get('new-count').fire('click');
  assert.equal(ui.get('float').value, '250');
});

test('an unreadable reset read-back reports unverified without claiming failed or cleared', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('float', '50');
  ui.get('toast').hidden = true;
  const set = storage.set.bind(storage);
  const get = storage.get.bind(storage);
  let stateWrites = 0;
  let blockReads = false;
  storage.set = (key, value) => {
    const result = set(key, value);
    if (key === 'register-counter:state' && ++stateWrites === 2) blockReads = true;
    return result;
  };
  storage.get = key => {
    if (key === 'register-counter:state' && blockReads) throw new Error('denied');
    return get(key);
  };
  ui.get('new-count').fire('click');
  storage.set = set; storage.get = get;
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('float').value, '50');
  assert.equal(ui.get('toast').hidden, true);
  assert.match(ui.get('shift-status').textContent, /unverified/i);
  assert.match(ui.get('shift-status').textContent, /reload/i);
  assert.doesNotMatch(ui.get('shift-status').textContent, /failed/i);
  assert.doesNotMatch(ui.get('shift-status').textContent, /cleared/i);
  assert.equal(JSON.parse(storage.get('register-counter:history')).length, 1);
  const saved = JSON.parse(storage.get('register-counter:state'));
  assert.equal(saved.count.rows.b20.count, '');
  assert.equal(saved.clearId, null);
  const reloaded = app(storage);
  assert.equal(reloaded.get('total').textContent, '$0.00');
  assert.equal(reloaded.get('float').value, '300.00');
});
test('a one-time reset read-back error is reconciled by reading again', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('float', '50');
  ui.get('toast').hidden = true;
  const set = storage.set.bind(storage);
  const get = storage.get.bind(storage);
  let stateWrites = 0;
  let throwsLeft = 0;
  storage.set = (key, value) => {
    const result = set(key, value);
    if (key === 'register-counter:state' && ++stateWrites === 2) throwsLeft = 1;
    return result;
  };
  storage.get = key => {
    if (key === 'register-counter:state' && throwsLeft > 0) {
      throwsLeft -= 1;
      throw new Error('denied once');
    }
    return get(key);
  };
  ui.get('new-count').fire('click');
  storage.set = set; storage.get = get;
  assert.equal(ui.get('total').textContent, '$0.00');
  assert.equal(ui.get('float').value, '300.00');
  assert.equal(ui.get('toast').hidden, false);
  assert.doesNotMatch(ui.get('shift-status').textContent, /unverified/i);
});

function restoreHistoryStorage() {
  const entry = {
    savedAt: new Date(1700000000000).toISOString(), count: counted({ b20: 2 }),
    floatText: '50', expectedPlusFloat: false, totalCents: '4000',
    pulledCents: '4000', depositCents: '4000', summary: 'Older shift'
  };
  return new Map([['register-counter:history', JSON.stringify([entry])]]);
}
test('Restore over a populated count archives the displaced shift first', () => {
  const storage = restoreHistoryStorage(); const ui = app(storage);
  ui.enter('b5-count', '1'); ui.enter('b1-count', '2'); ui.enter('float', '10');
  const item = ui.get('history-list').children[0];
  const restore = item.children.find(child => child.tagName === 'button' && child.textContent === 'Restore');
  restore.fire('click');
  assert.equal(ui.get('restore-confirm').hidden, false);
  assert.equal(ui.get('total').textContent, '$7.00');
  assert.equal(JSON.parse(storage.get('register-counter:history')).length, 1);
  ui.get('restore-confirm-apply').fire('click');
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('float').value, '50');
  const saved = JSON.parse(storage.get('register-counter:history'));
  assert.equal(saved.length, 2);
  const displaced = saved.find(entry => entry.cleared === true);
  assert.equal(displaced.totalCents, '700');
  assert.equal(displaced.floatText, '10');
  assert.equal(typeof displaced.clearId, 'string');
  const reloaded = app(storage);
  assert.equal(reloaded.get('total').textContent, '$40.00');
  assert.equal(reloaded.get('toggle-history').textContent, 'Past shifts (2)');
});
test('Restore over an empty count needs no confirmation and archives nothing', () => {
  const storage = restoreHistoryStorage(); const ui = app(storage);
  const item = ui.get('history-list').children[0];
  const restore = item.children.find(child => child.tagName === 'button' && child.textContent === 'Restore');
  restore.fire('click');
  assert.equal(ui.get('restore-confirm').hidden, true);
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('float').value, '50');
  assert.equal(JSON.parse(storage.get('register-counter:history')).length, 1);
});
test('a failed displaced-shift archive leaves the live count untouched', () => {
  const storage = restoreHistoryStorage(); const ui = app(storage);
  ui.enter('b5-count', '1'); ui.enter('b1-count', '2'); ui.enter('float', '10');
  const item = ui.get('history-list').children[0];
  const restore = item.children.find(child => child.tagName === 'button' && child.textContent === 'Restore');
  restore.fire('click');
  const restoreSet = failNextSet(storage, 'register-counter:history');
  ui.get('restore-confirm-apply').fire('click');
  restoreSet();
  assert.equal(ui.get('total').textContent, '$7.00');
  assert.equal(ui.get('float').value, '10');
  assert.equal(JSON.parse(storage.get('register-counter:history')).length, 1);
  assert.match(ui.get('shift-status').textContent, /Restore did not apply/i);
  assert.equal(ui.get('restore-confirm').hidden, true);
});

function olderHistoryStorage(fields) {
  const entry = {
    savedAt: new Date(1700000000000).toISOString(), count: counted({ b20: 2 }),
    totalCents: '4000', pulledCents: '4000', depositCents: '4000', summary: 'Older shift',
    ...fields
  };
  return new Map([['register-counter:history', JSON.stringify([entry])]]);
}
test('an entry without float or POS mode restores the count without inventing a deposit', () => {
  const storage = olderHistoryStorage({});
  const ui = app(storage);
  const item = ui.get('history-list').children[0];
  assert.match(item.children.map(child => child.textContent).join(' '), /not saved/i);
  const restore = item.children.find(child => child.tagName === 'button' && child.textContent === 'Restore');
  restore.fire('click');
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('float').value, '');
  assert.equal(ui.get('expected-plus-float').checked, false);
  assert.equal(ui.get('deposit-plan').hidden, true);
  assert.match(ui.get('shift-status').textContent, /float/i);
  assert.match(ui.get('shift-status').textContent, /POS/i);
  assert.match(ui.get('shift-status').textContent, /verify/i);
});
test('an entry with float and POS mode restores them exactly', () => {
  const storage = olderHistoryStorage({ floatText: '10', expectedPlusFloat: true });
  const ui = app(storage);
  const item = ui.get('history-list').children[0];
  const restore = item.children.find(child => child.tagName === 'button' && child.textContent === 'Restore');
  restore.fire('click');
  assert.equal(ui.get('float').value, '10');
  assert.equal(ui.get('expected-plus-float').checked, true);
  assert.equal(ui.get('deposit-plan').hidden, false);
  assert.doesNotMatch(ui.get('shift-status').textContent, /not saved|missing|verify/i);
});

function failResetAfterArchive(storage) {
  const set = storage.set.bind(storage);
  let stateWrites = 0;
  storage.set = (key, value) => {
    if (key === 'register-counter:state' && ++stateWrites === 2) throw new Error('quota');
    return set(key, value);
  };
  return () => { storage.set = set; };
}
test('an edit after a failed reset archives separately from the old attempt', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('float', '10');
  const restoreSet = failResetAfterArchive(storage);
  ui.get('new-count').fire('click');
  restoreSet();
  assert.equal(JSON.parse(storage.get('register-counter:history')).length, 1);
  const oldId = JSON.parse(storage.get('register-counter:state')).clearId;
  const reloaded = app(storage);
  reloaded.enter('b5-count', '1'); reloaded.enter('b1-count', '2');
  assert.equal(JSON.parse(storage.get('register-counter:state')).clearId, null);
  reloaded.get('new-count').fire('click');
  const saved = JSON.parse(storage.get('register-counter:history'));
  assert.equal(saved.length, 2);
  assert.deepEqual(saved.map(entry => entry.totalCents).sort(), ['4000', '4700']);
  assert.notEqual(saved[1].clearId, oldId);
  assert.equal(reloaded.get('total').textContent, '$0.00');
});
test('a changed float or POS mode with the same rows and total is a new clear attempt', () => {
  for (const change of ['float', 'plus']) {
    const storage = new Map(); const ui = app(storage);
    ui.enter('b20-count', '2'); ui.enter('float', '10');
    const restoreSet = failResetAfterArchive(storage);
    ui.get('new-count').fire('click');
    restoreSet();
    assert.equal(JSON.parse(storage.get('register-counter:history')).length, 1);
    const oldId = JSON.parse(storage.get('register-counter:state')).clearId;
    const reloaded = app(storage);
    if (change === 'float') reloaded.enter('float', '15');
    else {
      reloaded.get('expected-plus-float').checked = true;
      reloaded.get('expected-plus-float').fire('change');
    }
    assert.equal(JSON.parse(storage.get('register-counter:state')).clearId, null);
    reloaded.get('new-count').fire('click');
    const saved = JSON.parse(storage.get('register-counter:history'));
    assert.equal(saved.length, 2, change);
    assert.deepEqual(saved.map(entry => entry.totalCents), ['4000', '4000'], change);
    assert.notEqual(saved[1].clearId, oldId, change);
    if (change === 'float') assert.deepEqual(saved.map(entry => entry.floatText), ['10', '15']);
    else assert.deepEqual(saved.map(entry => entry.expectedPlusFloat), [false, true]);
  }
});

test('an unverified save blocks edits until storage is re-read', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('float', '50');
  ui.get('toast').hidden = true;
  const set = storage.set.bind(storage);
  const get = storage.get.bind(storage);
  let stateWrites = 0;
  let blockReads = false;
  storage.set = (key, value) => {
    const result = set(key, value);
    if (key === 'register-counter:state' && ++stateWrites === 2) blockReads = true;
    return result;
  };
  storage.get = key => {
    if (key === 'register-counter:state' && blockReads) throw new Error('denied');
    return get(key);
  };
  ui.get('new-count').fire('click');
  storage.set = set; storage.get = get;
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('verification-pending').hidden, false);
  assert.match(ui.get('verification-pending-message').textContent, /verify|reload/i);
  assert.equal(ui.get('b1-count').disabled, true);
  assert.equal(ui.get('new-count').disabled, true);
  assert.equal(ui.get('keep-mine').disabled, true);
  const historyBefore = storage.get('register-counter:history');
  ui.enter('b1-count', '1');
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('b1-count').value, '');
  ui.get('new-count').fire('click');
  assert.equal(storage.get('register-counter:history'), historyBefore);
  ui.step('b1-count');
  assert.equal(ui.get('total').textContent, '$40.00');
  ui.get('keep-mine').fire('click');
  assert.equal(JSON.parse(storage.get('register-counter:state')).count.rows.b1.count, '');
  const item = ui.get('history-list').children[0];
  const restore = item.children.find(child => child.tagName === 'button' && child.textContent === 'Restore');
  restore.fire('click');
  assert.equal(ui.get('restore-confirm').hidden, true);
  assert.equal(ui.get('total').textContent, '$40.00');
  const leaving = { preventDefault() { this.prevented = true; } };
  ui.event('beforeunload', leaving);
  assert.equal(leaving.prevented, true);
  ui.get('verification-retry').fire('click');
  assert.equal(ui.get('verification-pending').hidden, true);
  assert.equal(ui.get('total').textContent, '$0.00');
  assert.equal(ui.get('float').value, '300.00');
  ui.enter('b1-count', '1');
  assert.equal(ui.get('total').textContent, '$1.00');
});

function blockStateReadBack(storage, onSecondWrite = false) {
  const set = storage.set.bind(storage);
  const get = storage.get.bind(storage);
  let stateWrites = 0;
  let blockReads = false;
  storage.set = (key, value) => {
    const result = set(key, value);
    if (key === 'register-counter:state' && (onSecondWrite ? ++stateWrites === 2 : true)) blockReads = true;
    return result;
  };
  storage.get = key => {
    if (key === 'register-counter:state' && blockReads) throw new Error('denied');
    return get(key);
  };
  return () => { storage.set = set; storage.get = get; };
}
test('Retry with a matching stored snapshot resumes the attempted shift', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('b5-count', '1');
  const restoreStorage = blockStateReadBack(storage);
  ui.enter('b1-count', '2');
  restoreStorage();
  assert.equal(ui.get('verification-pending').hidden, false);
  assert.equal(ui.get('total').textContent, '$47.00');
  ui.get('verification-retry').fire('click');
  assert.equal(ui.get('verification-pending').hidden, true);
  assert.equal(ui.get('total').textContent, '$47.00');
  assert.equal(ui.get('storage-conflict').hidden, true);
});
test('Retry with a different stored snapshot keeps the attempt and offers a choice', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('b5-count', '1');
  const restoreStorage = blockStateReadBack(storage);
  ui.enter('b1-count', '2');
  restoreStorage();
  const foreign = snapshotRaw(99, { b20: 2 });
  storage.set('register-counter:state', foreign);
  ui.get('verification-retry').fire('click');
  assert.equal(ui.get('verification-pending').hidden, false);
  assert.equal(ui.get('total').textContent, '$47.00');
  assert.equal(storage.get('register-counter:state'), foreign);
  assert.equal(ui.get('storage-conflict').hidden, false);
  assert.equal(ui.get('keep-mine').disabled, false);
  assert.equal(ui.get('load-theirs').disabled, false);
  ui.get('load-theirs').fire('click');
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('verification-pending').hidden, true);
  assert.equal(ui.get('storage-conflict').hidden, true);
});
test('Retry mismatch Keep mine persists the attempted shift', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('b5-count', '1');
  const restoreStorage = blockStateReadBack(storage);
  ui.enter('b1-count', '2');
  restoreStorage();
  storage.set('register-counter:state', snapshotRaw(99, { b20: 2 }));
  ui.get('verification-retry').fire('click');
  ui.get('keep-mine').fire('click');
  assert.equal(ui.get('total').textContent, '$47.00');
  assert.equal(ui.get('verification-pending').hidden, true);
  assert.equal(ui.get('storage-conflict').hidden, true);
  const saved = JSON.parse(storage.get('register-counter:state'));
  assert.equal(saved.count.rows.b20.count, '2');
  assert.equal(saved.count.rows.b5.count, '1');
  assert.equal(saved.count.rows.b1.count, '2');
});
test('a foreign storage event during pending offers the same choice', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('b5-count', '1');
  const restoreStorage = blockStateReadBack(storage);
  ui.enter('b1-count', '2');
  restoreStorage();
  const foreign = snapshotRaw(99, { b20: 2 });
  storage.set('register-counter:state', foreign);
  ui.storageEvent({ key: 'register-counter:state' });
  assert.equal(ui.get('verification-pending').hidden, false);
  assert.equal(ui.get('total').textContent, '$47.00');
  assert.equal(ui.get('storage-conflict').hidden, false);
  assert.equal(storage.get('register-counter:state'), foreign);
});

test('Copy is unavailable while a reset is pending and matches after reconciliation', async () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('float', '50');
  const restoreStorage = blockStateReadBack(storage, true);
  ui.get('new-count').fire('click');
  restoreStorage();
  assert.equal(ui.get('verification-pending').hidden, false);
  assert.equal(ui.get('copy').disabled, true);
  assert.equal(ui.get('download').disabled, true);
  ui.get('copy').fire('click');
  ui.get('download').fire('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.copied.length, 0);
  assert.equal(ui.downloads.length, 0);
  ui.get('verification-retry').fire('click');
  assert.equal(ui.get('verification-pending').hidden, true);
  assert.equal(ui.get('copy').disabled, false);
  assert.equal(ui.get('download').disabled, false);
  ui.get('copy').fire('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(ui.copied.at(-1), /Total: \$0\.00/);
});
test('a summary with an unfinished row keeps its text', async () => {
  const ui = app();
  ui.enter('c25-count', '20+'); ui.enter('b1-count', '2');
  ui.get('copy').fire('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(ui.copied.at(-1), /Unfinished — 25¢ count: 20\+/);
});

function snapshotWith(entries, floatText, expectedPlusFloat = false, revision = 99) {
  return JSON.stringify({ v: 1, revision, count: counted(entries), floatText, expectedPlusFloat });
}
test('a pending reset names both candidates and applies the attempted reset in full', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('float', '10');
  const restoreStorage = blockStateReadBack(storage, true);
  ui.get('new-count').fire('click');
  restoreStorage();
  assert.equal(ui.get('verification-pending').hidden, false);
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('float').value, '10');
  storage.set('register-counter:state', snapshotWith({ b20: 2 }, '10'));
  ui.get('verification-retry').fire('click');
  const message = ui.get('storage-conflict-message').textContent;
  assert.match(message, /Your reset to a cleared count: \$0\.00 total, \$300\.00 float/);
  assert.match(message, /Stored count: \$40\.00 total, \$10\.00 float/);
  assert.equal(ui.get('keep-mine').textContent, 'Keep your reset to a cleared count');
  assert.equal(ui.get('load-theirs').textContent, 'Keep stored count');
  ui.get('keep-mine').fire('click');
  assert.equal(ui.get('verification-pending').hidden, true);
  assert.equal(ui.get('storage-conflict').hidden, true);
  assert.equal(ui.get('total').textContent, '$0.00');
  assert.equal(ui.get('float').value, '300.00');
  assert.equal(ui.get('b1-count').disabled, false);
  assert.match(ui.get('below-float').textContent, /\$300\.00/);
  const saved = JSON.parse(storage.get('register-counter:state'));
  assert.equal(saved.floatText, '300.00');
  assert.equal(saved.count.rows.b20.count, '');
});
test('choosing the stored count after a pending reset applies its float and POS mode everywhere', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('float', '10');
  ui.get('expected-plus-float').checked = true;
  ui.get('expected-plus-float').fire('change');
  const restoreStorage = blockStateReadBack(storage, true);
  ui.get('new-count').fire('click');
  restoreStorage();
  storage.set('register-counter:state', snapshotWith({ b20: 2 }, '10', false));
  ui.get('verification-retry').fire('click');
  ui.get('load-theirs').fire('click');
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('float').value, '10');
  assert.equal(ui.get('expected-plus-float').checked, false);
  assert.match(ui.get('deposit').textContent, /\$30\.00 target/);
  assert.equal(ui.get('verification-pending').hidden, true);
  assert.equal(ui.get('storage-conflict').hidden, true);
  const saved = JSON.parse(storage.get('register-counter:state'));
  assert.equal(saved.floatText, '10');
  assert.equal(saved.count.rows.b20.count, '2');
});
test('a pending Restore names and applies its attempted count with a differing float', () => {
  const storage = restoreHistoryStorage(); const ui = app(storage);
  ui.enter('b5-count', '1'); ui.enter('b1-count', '2'); ui.enter('float', '10');
  const item = ui.get('history-list').children[0];
  const restore = item.children.find(child => child.tagName === 'button' && child.textContent === 'Restore');
  restore.fire('click');
  assert.equal(ui.get('restore-confirm').hidden, false);
  const restoreStorage = blockStateReadBack(storage, true);
  ui.get('restore-confirm-apply').fire('click');
  restoreStorage();
  assert.equal(ui.get('verification-pending').hidden, false);
  assert.equal(ui.get('total').textContent, '$7.00');
  assert.equal(ui.get('float').value, '10');
  storage.set('register-counter:state', snapshotWith({ b5: 1, b1: 2 }, '10'));
  ui.get('verification-retry').fire('click');
  const message = ui.get('storage-conflict-message').textContent;
  assert.match(message, /Your restored count: \$40\.00 total, \$50\.00 float/);
  assert.match(message, /Stored count: \$7\.00 total, \$10\.00 float/);
  assert.equal(ui.get('keep-mine').textContent, 'Keep your restored count');
  ui.get('keep-mine').fire('click');
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('float').value, '50');
  assert.equal(ui.get('verification-pending').hidden, true);
  assert.equal(ui.get('storage-conflict').hidden, true);
  assert.match(ui.get('below-float').textContent, /\$10\.00/);
  const saved = JSON.parse(storage.get('register-counter:state'));
  assert.equal(saved.floatText, '50');
  assert.equal(saved.count.rows.b20.count, '2');
});

test('a revision conflict names both shifts and commits the chosen one completely', () => {
  for (const choice of ['load-theirs', 'keep-mine']) {
    const storage = new Map(); const a = app(storage); const b = app(storage);
    a.enter('b20-count', '2'); a.enter('float', '10');
    a.get('expected-plus-float').checked = true;
    a.get('expected-plus-float').fire('change');
    b.enter('b1-count', '1'); b.enter('float', '50');
    const message = b.get('storage-conflict-message').textContent;
    assert.match(message, /This tab's count: \$1\.00 total, \$50\.00 float/, choice);
    assert.match(message, /Stored count: \$40\.00 total, \$10\.00 float/, choice);
    assert.equal(b.get('keep-mine').textContent, "Keep this tab's count", choice);
    assert.equal(b.get('load-theirs').textContent, 'Keep stored count', choice);
    b.get(choice).fire('click');
    const storedTotal = choice === 'load-theirs' ? '$40.00' : '$1.00';
    const storedFloat = choice === 'load-theirs' ? '10' : '50';
    const storedPlus = choice === 'load-theirs';
    assert.equal(b.get('total').textContent, storedTotal, choice);
    assert.equal(b.get('float').value, storedFloat, choice);
    assert.equal(b.get('expected-plus-float').checked, storedPlus, choice);
    assert.equal(b.get('storage-conflict').hidden, true, choice);
    const saved = JSON.parse(storage.get('register-counter:state'));
    assert.equal(saved.floatText, storedFloat, choice);
    assert.equal(saved.expectedPlusFloat, storedPlus, choice);
  }
});
test('the damaged surface explains the stored record and the current view without numbers', () => {
  const resetStorage = new Map([['register-counter:state', '{"v":1,"revision":4,oops']]);
  const reset = app(resetStorage);
  const resetMessage = reset.get('storage-damaged-message').textContent;
  assert.match(resetMessage, /could not be read/);
  assert.match(resetMessage, /unreadable/);
  assert.match(resetMessage, /no total or float/i);
  assert.match(resetMessage, /reset to a clean count/);
  assert.doesNotMatch(resetMessage, /\$/);
  assert.match(reset.get('storage-damaged-copy').textContent, /durable copy/i);

  const untouchedStorage = new Map(); const untouched = app(untouchedStorage);
  untouchedStorage.set('register-counter:state', '{"v":1,"revision":4,oops');
  untouched.enter('b1-count', '11');
  const untouchedMessage = untouched.get('storage-damaged-message').textContent;
  assert.match(untouchedMessage, /left untouched/);
  assert.doesNotMatch(untouchedMessage, /reset to a clean count/);
  assert.doesNotMatch(untouchedMessage, /\$/);
});

test('a reset conflict is described from the rolled-back snapshot the buttons act on', () => {
  for (const choice of ['keep-mine', 'load-theirs']) {
    const storage = new Map(); const ui = app(storage);
    ui.enter('b20-count', '2'); ui.enter('float', '10');
    const foreign = JSON.stringify({
      v: 1, revision: 99, count: counted({ b20: 1 }), floatText: '200', expectedPlusFloat: true
    });
    const set = storage.set.bind(storage);
    let injected = false;
    storage.set = (key, value) => {
      const result = set(key, value);
      if (!injected && key === 'register-counter:history') {
        injected = true;
        set('register-counter:state', foreign);
      }
      return result;
    };
    ui.get('new-count').fire('click');
    storage.set = set;
    assert.equal(ui.get('storage-conflict').hidden, false, choice);
    const message = ui.get('storage-conflict-message').textContent;
    assert.match(message, /This tab's count: \$40\.00 total, \$10\.00 float/, choice);
    assert.match(message, /Stored count: \$20\.00 total, \$200\.00 float/, choice);
    assert.equal(ui.get('total').textContent, '$40.00', choice);
    assert.equal(ui.get('float').value, '10', choice);
    ui.get(choice).fire('click');
    if (choice === 'keep-mine') {
      assert.equal(ui.get('total').textContent, '$40.00', choice);
      assert.equal(ui.get('float').value, '10', choice);
      assert.equal(ui.get('expected-plus-float').checked, false, choice);
      const saved = JSON.parse(storage.get('register-counter:state'));
      assert.equal(saved.count.rows.b20.count, '2', choice);
      assert.equal(saved.floatText, '10', choice);
      assert.equal(saved.expectedPlusFloat, false, choice);
    } else {
      assert.equal(ui.get('total').textContent, '$20.00', choice);
      assert.equal(ui.get('float').value, '200', choice);
      assert.equal(ui.get('expected-plus-float').checked, true, choice);
      const saved = JSON.parse(storage.get('register-counter:state'));
      assert.equal(saved.count.rows.b20.count, '1', choice);
      assert.equal(saved.floatText, '200', choice);
    }
  }
});

test('a conflict whose other count cannot be read still shows the conflict without figures', () => {
  const storage = new Map(); const ui = app(storage);
  ui.enter('b20-count', '2'); ui.enter('float', '10');
  const foreign = JSON.stringify({
    v: 1, revision: 99, count: counted({ b20: 1 }), floatText: '200', expectedPlusFloat: true
  });
  const set = storage.set.bind(storage);
  const get = storage.get.bind(storage);
  let stateWrites = 0;
  let injected = false;
  let readsAfterInjection = 0;
  storage.set = (key, value) => {
    const result = set(key, value);
    if (key === 'register-counter:state' && ++stateWrites === 2) {
      injected = true;
      set(key, foreign);
    }
    return result;
  };
  storage.get = key => {
    if (key === 'register-counter:state' && injected) {
      readsAfterInjection += 1;
      if (readsAfterInjection === 1) return foreign;
      throw new Error('denied');
    }
    return get(key);
  };
  ui.get('new-count').fire('click');
  storage.set = set; storage.get = get;
  assert.equal(ui.get('storage-conflict').hidden, false);
  const message = ui.get('storage-conflict-message').textContent;
  assert.match(message, /other count could not be read/i);
  assert.match(message, /no total or float/i);
  assert.doesNotMatch(message, /Stored count: \$/);
  assert.equal(ui.get('total').textContent, '$40.00');
  assert.equal(ui.get('float').value, '10');
  assert.equal(ui.get('load-theirs').hidden, true);
  assert.equal(ui.get('keep-mine').textContent, 'Keep your count on screen');
  storage.set('register-counter:state', foreign);
  ui.storageEvent({ key: 'register-counter:state' });
  const filled = ui.get('storage-conflict-message').textContent;
  assert.match(filled, /Stored count: \$20\.00 total, \$200\.00 float/);
  assert.equal(ui.get('load-theirs').hidden, false);
  ui.get('keep-mine').fire('click');
  const saved = JSON.parse(storage.get('register-counter:state'));
  assert.equal(saved.count.rows.b20.count, '2');
  assert.equal(saved.floatText, '10');
});
