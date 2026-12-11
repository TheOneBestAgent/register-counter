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
function plan(entries, float) { return M.compute(counted(entries), float).deposit; }
function pulls(plan) { return Object.fromEntries(plan.pulls.map(p => [p.id, p.pieces])); }

// A small DOM adapter runs the actual inline UI, listeners, storage and reload path.
// It deliberately has no copy of the application math or state transitions.
function app(storage = new Map(), options = {}) {
  const elements = new Map();
  const documentListeners = {};
  const document = { activeElement: null,
    addEventListener(type, handler) { (documentListeners[type] ??= []).push(handler); } };
  const documentEvent = (type, event) => { for (const handler of documentListeners[type] ?? []) handler(event); };
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag; this.children = []; this.value = ''; this.hidden = false; this.disabled = false;
      this.dataset = {}; this.attributes = {}; this.listeners = {}; this.textContent = '';
      const classes = new Set();
      this.classList = { add: x => classes.add(x), remove: x => classes.delete(x), contains: x => classes.has(x),
        toggle: (x, yes) => yes ? classes.add(x) : classes.delete(x) };
    }
    set id(value) { this._id = value; elements.set(value, this); }
    get id() { return this._id; }
    set innerHTML(value) { this.tbody = new Element('tbody'); this.append(this.tbody); }
    querySelector(selector) { return selector === 'tbody' ? this.tbody : null; }
    scrollIntoView() {}
    getAttribute(key) { return this.attributes[key]; }
    get rows() { return this.children; }
    get parentElement() { return this.parent; }
    append(child) { if (child.parent) child.parent.children = child.parent.children.filter(item => item !== child); child.parent = this; this.children.push(child); }
    replaceChildren() { this.children = []; }
    insertRow() { const row = new Element('tr'); this.append(row); return row; }
    insertCell() { const cell = new Element('td'); this.append(cell); return cell; }
    setAttribute(key, value) { this.attributes[key] = value; if (key.startsWith('data-')) this.dataset[key.slice(5)] = value; }
    removeAttribute(key) { delete this.attributes[key]; }
    addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
    fire(type, extra = {}) {
      const event = { currentTarget: this, target: this, preventDefault() {}, ...extra };
      for (const handler of this.listeners[type] ?? []) handler(event);
    }
    focus() {
      if (this.disabled) return;
      const previous = document.activeElement;
      if (previous === this) return;
      document.activeElement = this;
      previous?.fire('blur', { relatedTarget: this });
      if (previous) documentEvent('focusout', { target: previous, relatedTarget: this });
      this.fire('focus'); documentEvent('focusin', { target: this });
    }
    blur() { document.activeElement = null; this.fire('blur'); documentEvent('focusout', { target: this, relatedTarget: null }); }
    select() { this.selectionStart = 0; this.selectionEnd = this.value.length; }
    closest(selector) { return this.tagName === 'button' && selector.startsWith('button') ? this : null; }
    contains(element) { return element === this || this.children.some(child => child.contains(element)); }
  }
  for (const match of html.matchAll(/\bid="([^"]+)"/g)) {
    const start = html.lastIndexOf('<', match.index);
    const tag = html.slice(start + 1).match(/^\w+/)?.[0];
    const element = new Element(tag); element.id = match[1];
    const end = html.indexOf('>', start);
    const opening = html.slice(start, end);
    element.hidden = /\bhidden\b/.test(opening);
    for (const [, key, value] of opening.matchAll(/([\w:-]+)="([^"]*)"/g)) element.setAttribute(key, value);
    if (tag === 'button') element.textContent = html.slice(end + 1, html.indexOf('<', end + 1));
  }
  elements.get('pulls').tBodies = [new Element('tbody')];
  elements.get('toast').append(elements.get('undo'));
  if (elements.has('stepper-row')) {
    elements.get('stepper').append(elements.get('stepper-row'));
    for (const id of ['step-minus-one', 'step-plus-one', 'step-plus-five', 'step-plus-ten', 'stepper-clear', 'stepper-next']) elements.get('stepper-row').append(elements.get(id));
  }
  document.body = new Element('body');
  document.getElementById = id => elements.get(id);
  document.createElement = tag => new Element(tag);
  const windowListeners = {};
  const session = options.session ?? new Map();
  const timers = new Map(); let timerId = 0;
  const viewportListeners = {};
  const viewport = { height: options.height ?? 844, addEventListener(type, handler) { viewportListeners[type] = handler; } };
  const context = vm.createContext({ navigator: { locks: options.locks },
    visualViewport: viewport, innerHeight: options.height ?? 844, innerWidth: options.width ?? 390,
    sessionStorage: { getItem: key => session.get(key) ?? null, setItem: (key, value) => session.set(key, value), removeItem: key => session.delete(key) },
    addEventListener: (type, handler) => { windowListeners[type] = handler; }, document, HTMLInputElement: Element, supportsBigInt: true,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    matchMedia: () => ({ matches: true }), setTimeout: (fn, delay) => { timers.set(++timerId, { fn, delay }); return timerId; }, clearTimeout: id => timers.delete(id) });
  vm.runInContext(script('model'), context);
  vm.runInContext(script('ui'), context);
  return { storage, session, budget: context.viewportBudget, active: () => document.activeElement, stepping: () => document.body.classList.contains('stepping'),
    resize(height) { viewport.height = height; viewportListeners.resize?.(); },
    advance(ms) { for (const [id, timer] of [...timers]) { if (!timers.has(id)) continue; if (timer.delay <= ms) { timers.delete(id); timer.fn(); } else timer.delay -= ms; } }, event: (type, event) => windowListeners[type]?.(event), storageEvent: (event = { key: "register-counter:state" }) => windowListeners.storage?.(event), get: id => elements.get(id),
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
    assert.ok(pull.pieces > 0n && pull.pieces <= rows[pull.id].pieces);
    assert.equal(pull.cents, pull.pieces * denom.cents); sum += pull.cents;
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
  storage.set = set; b.enter('b1-count', '1'); a.storageEvent();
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

function lockQueue() {
  const queue = [];
  return { queue, request(name, callback) {
    return new Promise((resolve, reject) => queue.push(() => {
      try { resolve(callback()); } catch (error) { reject(error); }
    }));
  }, drain() { while (queue.length) queue.shift()(); } };
}
test('deterministic no-lock race detects two writes of the same next revision', () => {
  const storage = new Map(); const a = app(storage); const b = app(storage);
  const get = storage.get.bind(storage); let interleave = true;
  storage.get = key => {
    const value = get(key);
    if (key === 'register-counter:state' && interleave) {
      interleave = false; b.enter('b1-count', '1');
    }
    return value;
  };
  a.enter('b20-count', '2');
  const saved = JSON.parse(storage.get('register-counter:state'));
  assert.equal(saved.revision, 1); // Both read revision 0 before either write.
  b.storageEvent({ key: 'register-counter:state', newValue: JSON.stringify(saved) });
  assert.equal(b.get('storage-conflict').hidden, false);
  assert.equal(b.get('total').textContent, '$1.00');
});
test('cross-tab lock serializes compare and write; latest queued edit wins locally', () => {
  const storage = new Map(); const locks = lockQueue();
  const a = app(storage, { locks }); const b = app(storage, { locks });
  a.enter('b20-count', '1'); a.enter('b20-count', '2'); b.enter('b1-count', '1');
  assert.equal(storage.size, 0);
  locks.drain();
  assert.equal(JSON.parse(storage.get('register-counter:state')).count.rows.b20.count, '2');
  assert.equal(b.get('storage-conflict').hidden, false);
  b.get('keep-mine').fire('click'); locks.drain();
  assert.equal(JSON.parse(storage.get('register-counter:state')).revision, 2);
  assert.equal(app(storage).get('total').textContent, '$1.00');
});
test('load theirs cancels queued autosaves and queued keep mine', () => {
  for (const force of [false, true]) {
    const storage = new Map(); const locks = lockQueue();
    const a = app(storage, { locks }); const b = app(storage, { locks });
    a.enter('b20-count', '2'); locks.drain();
    b.enter('b1-count', '1');
    if (force) b.get('keep-mine').fire('click');
    b.get('load-theirs').fire('click'); locks.drain();
    assert.equal(app(storage).get('total').textContent, '$40.00');
    assert.equal(b.get('total').textContent, '$40.00');
  }
});
test('pending locked save survives reload, and dirty navigation requests browser warning', () => {
  const storage = new Map(); const locks = lockQueue(); const a = app(storage, { locks });
  a.enter('b20-count', '2');
  const event = { preventDefault() { this.prevented = true; } }; a.event('beforeunload', event);
  assert.equal(event.prevented, true);
  const restored = app(storage, { locks, session: a.session });
  assert.equal(restored.get('total').textContent, '$40.00');
  locks.drain(); assert.equal(app(storage).get('total').textContent, '$40.00');
});
test('no-lock recovery preserves a colliding saved draft even before storage event delivery', () => {
  const storage = new Map(); const a = app(storage); const b = app(storage);
  const get = storage.get.bind(storage); let interleave = true;
  storage.get = key => {
    const value = get(key);
    if (key === 'register-counter:state' && interleave) { interleave = false; b.enter('b1-count', '1'); }
    return value;
  };
  a.enter('b20-count', '2');
  const restored = app(storage, { session: b.session });
  assert.equal(restored.get('total').textContent, '$1.00');
  assert.equal(restored.get('storage-conflict').hidden, false);
  restored.get('load-theirs').fire('click');
  assert.equal(restored.get('total').textContent, '$40.00');
});

test('a later edit cancels queued force permission and must resolve a fresh conflict', () => {
  const storage = new Map(); const locks = lockQueue();
  const a = app(storage, { locks }); const b = app(storage, { locks });
  a.enter('b20-count', '2'); locks.drain();
  b.enter('b1-count', '1'); locks.drain();
  b.get('keep-mine').fire('click'); b.enter('b1-count', '2'); locks.drain();
  assert.equal(app(storage).get('total').textContent, '$40.00');
  assert.equal(b.get('storage-conflict').hidden, false);
});
test('rejected locks use detected fallback; session storage failure keeps one-tab saves usable', async () => {
  const session = new Map(); session.set = () => { throw new Error('denied'); };
  const ui = app(new Map(), { session, locks: { request: () => Promise.reject(Object.assign(new Error('unavailable'), { name: 'NotSupportedError' })) } });
  ui.enter('b20-count', '2'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(app(ui.storage).get('total').textContent, '$40.00');
  assert.equal(ui.get('sync-notice').hidden, false);
});
test('same-revision collision followed by another save still preserves losing draft', () => {
  const storage = new Map(); const a = app(storage); const b = app(storage);
  const get = storage.get.bind(storage); let interleave = true; let competing;
  storage.get = key => {
    const value = get(key);
    if (key === 'register-counter:state' && interleave) {
      interleave = false; b.enter('b1-count', '1'); competing = get(key);
    }
    return value;
  };
  a.enter('b20-count', '2'); const firstWinner = storage.get('register-counter:state');
  a.enter('b5-count', '1');
  b.storageEvent({ key: 'register-counter:state', newValue: firstWinner });
  assert.equal(b.get('total').textContent, '$1.00');
  assert.equal(b.get('storage-conflict').hidden, false);
  a.storageEvent({ key: 'register-counter:state', newValue: competing });
  assert.equal(a.get('storage-conflict').hidden, true);
});

test('aborted or failed lock requests preserve the pending draft instead of writing unlocked', async () => {
  for (const name of ['AbortError', 'InvalidStateError', 'Error']) {
    const ui = app(new Map(), { locks: { request: () => Promise.reject(Object.assign(new Error('lock failed'), { name })) } });
    ui.enter('b20-count', '2'); await new Promise(resolve => setImmediate(resolve));
    assert.equal(ui.storage.size, 0);
    assert.equal(JSON.parse(ui.session.get('register-counter:state:draft')).pending, true);
    assert.equal(ui.get('storage-notice').hidden, false);
  }
});

test('no-lock writes without session recovery warn before navigation even before collision event', () => {
  const session = new Map(); session.set = () => { throw new Error('session denied'); };
  const ui = app(new Map(), { session }); ui.enter('b20-count', '2');
  assert.equal(app(ui.storage).get('total').textContent, '$40.00');
  assert.match(ui.get('sync-notice').textContent, /cannot lock saves.*recover drafts/);
  const event = { preventDefault() { this.prevented = true; } }; ui.event('beforeunload', event);
  assert.equal(event.prevented, true);
});

test('fallback reload retains ancestry for a delayed collision event after further saves', () => {
  const storage = new Map(); const a = app(storage); const b = app(storage);
  const get = storage.get.bind(storage); let interleave = true; let restored;
  storage.get = key => {
    const value = get(key);
    if (key === 'register-counter:state' && interleave) {
      interleave = false; b.enter('b1-count', '1'); restored = app(storage, { session: b.session });
    }
    return value;
  };
  a.enter('b20-count', '2'); const collision = storage.get('register-counter:state');
  a.enter('b5-count', '1');
  restored.storageEvent({ key: 'register-counter:state', newValue: collision });
  assert.equal(restored.get('storage-conflict').hidden, false);
  assert.equal(restored.get('total').textContent, '$1.00');
});

for (const [field, delta, row] of [['b100-count', '1', 'b100'], ['c1-rolls', '-1', 'c1']]) {
  test(`stepper preserves invalid ${field} and its saved snapshot`, () => {
    for (const invalid of ['1' + '0'.repeat(24), 'bad', '-1', '1.5']) {
      const ui = app(); ui.enter('b1-count', '2'); ui.enter(field, invalid);
      const saved = [...ui.storage]; const draft = [...ui.session];
      const warning = ui.get(`err-${row}`).textContent;
      const amount = ui.get(`${row}-amount`).value;
      ui.step(field, delta);
      assert.equal(ui.get(field).value, invalid);
      assert.equal(ui.get(field).attributes['aria-invalid'], 'true');
      assert.equal(ui.get(`err-${row}`).textContent, warning);
      assert.equal(ui.get(`${row}-amount`).value, amount);
      assert.equal(ui.get('total').textContent, '$2.00');
      assert.deepEqual([...ui.storage], saved);
      assert.deepEqual([...ui.session], draft);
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


test('DAR-14 invalid jump selects the offending field and inline message is adjacent', () => {
  const ui = app(); ui.enter('c25-rolls', '4x');
  ui.get('excluded').fire('click');
  assert.equal(ui.active().id, 'c25-rolls');
  assert.equal(ui.active().selectionEnd, 2);
  assert.equal(ui.get('err-c25').parent.tagName, 'tr');
  const message = ui.get('err-c25').parent;
  assert.ok(message.parent.children[message.parent.children.indexOf(message) - 1].contains(ui.get('c25-rolls')));
});
test('DAR-14 Review and confirmation transfer focus through remaining flagged rows', () => {
  const ui = app(); ui.enter('c1-count', '9999'); ui.enter('c5-count', '9999');
  ui.get('banner-flagged').fire('click'); assert.equal(ui.active().id, 'confirm-c1');
  ui.get('tables').fire('click', { target: ui.get('confirm-c1') });
  assert.equal(ui.active().id, 'confirm-c5');
  ui.get('tables').fire('click', { target: ui.get('confirm-c5') });
  assert.equal(ui.active().id, 'c5-count');
  assert.equal(ui.get('banner-flagged').hidden, true);
});
test('DAR-17 Escape clears the entire row and undo preserves unrelated later edits', () => {
  const ui = app(); ui.enter('c1-rolls', '2'); ui.enter('c1-count', '9999');
  ui.get('tables').fire('click', { target: ui.get('confirm-c1') });
  ui.get('c1-amount').focus(); ui.get('c1-amount').fire('keydown', { key: 'Escape' });
  assert.equal(ui.get('c1-rolls').value, ''); assert.equal(ui.get('c1-count').value, '');
  assert.equal(ui.get('c1-amount').value, '0.00');
  ui.enter('b5-count', '3'); assert.equal(ui.get('toast').hidden, false);
  ui.get('undo').fire('click');
  assert.equal(ui.get('c1-rolls').value, '2'); assert.equal(ui.get('c1-count').value, '9999');
  assert.equal(ui.get('b5-count').value, '3'); assert.equal(ui.get('banner-flagged').hidden, true);
  assert.equal(app(ui.storage).get('b5-count').value, '3');
});
test('DAR-17 touch Clear row uses the save conflict path and latest clear replaces Undo', () => {
  const ui = app(); ui.enter('b5-count', '2'); ui.enter('b1-count', '3');
  ui.get('stepper').fire('click', { target: ui.get('stepper-clear') });
  assert.equal(app(ui.storage).get('b1-count').value, '');
  ui.get('b5-count').focus(); ui.get('b5-count').fire('keydown', { key: 'Escape' });
  ui.get('undo').fire('click'); assert.equal(ui.get('b5-count').value, '2');
  assert.equal(ui.get('b1-count').value, '');
  const other = app(ui.storage); other.enter('b20-count', '1');
  ui.get('b5-count').fire('keydown', { key: 'Escape' });
  assert.equal(ui.get('storage-conflict').hidden, false);
  assert.equal(app(ui.storage).get('b5-count').value, '2');
});
test('DAR-17 New count Undo remains available after typing', () => {
  const ui = app(); ui.enter('b20-count', '2'); ui.get('new-count').fire('click');
  ui.enter('b5-count', '1'); assert.equal(ui.get('toast').hidden, false);
  ui.get('undo').fire('click'); assert.equal(ui.get('b20-count').value, '2');
});

test('DAR-17 Undo expires at ten seconds and unrelated input does not cancel it', () => {
  const ui = app(); ui.enter('b5-count', '2'); ui.get('b5-count').fire('keydown', { key: 'Escape' });
  ui.advance(9000); ui.enter('b1-count', '3'); assert.equal(ui.get('toast').hidden, false);
  ui.advance(1000); assert.equal(ui.get('toast').hidden, true);
  ui.get('undo').fire('click'); assert.equal(ui.get('b5-count').value, '');
});
test('DAR-14 last disappearing jump transfers focus back to its field', () => {
  const ui = app(); ui.enter('c25-rolls', '4x'); ui.get('excluded').focus();
  ui.get('c25-rolls').value = '4'; ui.get('c25-rolls').fire('input');
  assert.equal(ui.active().id, 'c25-rolls'); assert.equal(ui.get('excluded').hidden, true);
});
test('DAR-13 one debounced polite announcement includes comparison and first row error', () => {
  const ui = app(); ui.enter('b5-count', '2'); ui.enter('expected', '12'); ui.advance(800);
  assert.match(ui.get('announce').textContent, /Total \$10.00.*Short \$2.00 vs \$12.00 expected/);
  ui.enter('c25-rolls', '4x'); ui.advance(800);
  assert.match(ui.get('announce').textContent, /Excludes 1 invalid row.*25¢ rolls/);
});

test('review 1: touch Undo restores focused calculated Loose, rolls, amount and confirmation', () => {
  const ui = app(); ui.enter('c5-rolls', '1'); ui.enter('c5-amount', '30.10');
  ui.get('tables').fire('click', { target: ui.get('confirm-c5') });
  ui.get('c5-count').focus();
  const before = ['rolls', 'count', 'amount'].map(name => {
    const input = ui.get(`c5-${name}`);
    return [input.value, input.classList.contains('derived'), input.attributes['aria-label']];
  });
  ui.get('stepper').fire('click', { target: ui.get('stepper-clear') });
  ui.enter('b1-count', '3'); ui.get('c5-count').focus();
  ui.get('undo').fire('click');
  assert.deepEqual(['rolls', 'count', 'amount'].map(name => {
    const input = ui.get(`c5-${name}`);
    return [input.value, input.classList.contains('derived'), input.attributes['aria-label']];
  }), before);
  assert.equal(ui.get('banner-flagged').hidden, true);
  assert.equal(ui.get('b1-count').value, '3');
  assert.equal(app(ui.storage).get('c5-count').value, '562');
});

test('review 2: held Escape cannot replace Undo even after another entry', () => {
  const ui = app(); ui.enter('b20-count', '2');
  ui.get('b20-count').fire('keydown', { key: 'Escape' });
  ui.enter('b20-count', '1');
  ui.get('b20-count').fire('keydown', { key: 'Escape', repeat: true });
  assert.equal(ui.get('b20-count').value, '1');
  ui.get('undo').fire('click'); assert.equal(ui.get('b20-count').value, '2');
});

test('review 2: clearing empty rows creates no Undo and preserves an existing snapshot', () => {
  const ui = app(); ui.get('c1-count').focus();
  ui.get('c1-count').fire('keydown', { key: 'Escape' });
  assert.equal(ui.get('toast').hidden, true);
  ui.enter('b20-count', '2'); ui.get('b20-count').fire('keydown', { key: 'Escape' });
  ui.get('b20-count').fire('keydown', { key: 'Escape', repeat: true });
  ui.get('c1-count').focus();
  ui.get('stepper').fire('click', { target: ui.get('stepper-clear') });
  ui.get('undo').fire('click'); assert.equal(ui.get('b20-count').value, '2');
});

test('review 3: unrelated clean sync preserves row Undo and its original expiry', () => {
  const a = app(); a.enter('b20-count', '2');
  a.get('b20-count').fire('keydown', { key: 'Escape' });
  a.advance(9000);
  const b = app(a.storage); b.enter('b5-count', '1'); a.storageEvent();
  assert.equal(a.get('toast').hidden, false); assert.equal(a.get('undo').hidden, false);
  a.get('undo').fire('click');
  assert.equal(a.get('b20-count').value, '2'); assert.equal(a.get('b5-count').value, '1');
  assert.equal(app(a.storage).get('total').textContent, '$45.00');
  a.get('b20-count').fire('keydown', { key: 'Escape' }); a.advance(9000);
  b.storageEvent(); b.enter('b1-count', '1'); a.storageEvent(); a.advance(1000);
  assert.equal(a.get('toast').hidden, true);
});

for (const kind of ['same row', 'New count']) {
  test(`review 3: ${kind} remote sync drops Undo with an actionless notice`, () => {
    const a = app(); a.enter('b20-count', '2');
    if (kind === 'New count') a.get('new-count').fire('click');
    else a.get('b20-count').fire('keydown', { key: 'Escape' });
    const b = app(a.storage); b.enter(kind === 'same row' ? 'b20-count' : 'b5-count', '1');
    a.storageEvent();
    assert.equal(a.get('toast').hidden, false); assert.equal(a.get('undo').hidden, true);
    assert.match(a.get('toast-text').textContent, /Undo.*another tab/i);
    a.get('undo').fire('click');
    assert.equal(a.get('b20-count').value, kind === 'same row' ? '1' : '');
    a.advance(4000); assert.equal(a.get('toast').hidden, true);
  });
}

test('review 4: both compact issue markers are available and use the row focus jumps', () => {
  const ui = app(); ui.enter('c1-count', '9999'); ui.enter('expected', '99.99');
  ui.enter('c25-rolls', '4x');
  assert.equal(ui.get('compact-invalid').hidden, false);
  assert.equal(ui.get('compact-flagged').hidden, false);
  assert.match(ui.get('compact-invalid').attributes['aria-label'], /1 invalid row/);
  assert.match(ui.get('compact-flagged').attributes['aria-label'], /1 row needs confirming/);
  ui.get('compact-invalid').focus(); ui.advance(150); assert.equal(ui.stepping(), true);
  ui.get('compact-invalid').fire('click'); assert.equal(ui.active().id, 'c25-rolls');
  assert.equal(ui.active().selectionEnd, 2);
  ui.get('compact-flagged').focus(); ui.advance(150); assert.equal(ui.stepping(), true);
  ui.get('compact-flagged').fire('click'); assert.equal(ui.active().id, 'confirm-c1');
  ui.enter('c25-rolls', '0');
  assert.equal(ui.get('compact-invalid').hidden, true);
  assert.equal(ui.get('compact-flagged').hidden, false);
  assert.match(ui.get('compact-verdict').textContent, /Balanced/);
  ui.get('tables').fire('click', { target: ui.get('confirm-c1') });
  assert.equal(ui.get('compact-flagged').hidden, true);
});

test('round 2: short viewport budget reserves a full field and stays stable while the summary is hidden', () => {
  const { budget } = app();
  // The hidden summary retains its measured box, so repeated updates cannot flip the result.
  const cramped = { height: 211, top: 0, summaryBottom: 48, controlsTop: 146, toastHeight: 62 };
  for (let frame = 0; frame < 5; frame++) {
    const result = budget(cramped);
    assert.equal(result.hideLabel, true); assert.equal(result.hideSummary, true);
  }
  assert.equal(budget({ ...cramped, toastHeight: 0 }).hideSummary, false);
  assert.equal(budget({ ...cramped, height: 640, controlsTop: 551 }).hideSummary, false);
  assert.equal(budget({ ...cramped, height: 340, controlsTop: 275 }).hideSummary, false);
  assert.equal(budget({ ...cramped, height: 544, controlsTop: 455 }).hideLabel, false);
  assert.equal(budget({ ...cramped, height: 359 }).hideLabel, true);
  assert.equal(budget({ ...cramped, height: 360 }).hideLabel, false);
  assert.equal(budget({ height: 211, top: 30, summaryBottom: 78, controlsTop: 176, toastHeight: 62 }).hideSummary, true);
  assert.equal(budget({ height: 211, top: 0, summaryBottom: 48, controlsTop: 100 }).hideSummary, false);
  assert.equal(budget({ height: 211, top: 0, summaryBottom: 48, controlsTop: 99 }).hideSummary, true);
});

test('round 2: toolbar labels and readable issue markers keep their full accessible names', () => {
  const ui = app();
  assert.equal(ui.get('stepper-clear').textContent, 'Clear');
  assert.equal(ui.get('stepper-clear').attributes['aria-label'], 'Clear row');
  assert.equal(ui.get('stepper-next').textContent, 'Next');
  assert.equal(ui.get('stepper-next').attributes['aria-label'], 'Next field');
  ui.enter('c1-count', '9999'); ui.enter('c25-rolls', '4x');
  assert.equal(ui.get('compact-invalid').textContent, '1 fix');
  assert.equal(ui.get('compact-flagged').textContent, '1 check');
  assert.equal(ui.get('compact-flagged').attributes['data-short'], '+1');
  assert.match(ui.get('stepper').attributes['aria-label'], /25¢ rolls/);
  assert.match(ui.get('compact-invalid').attributes['aria-label'], /1 invalid row/);
  assert.match(ui.get('compact-flagged').attributes['aria-label'], /1 row needs confirming/);
});

test('round 3: Amount natively disables all numeric controls and counts re-enable them', () => {
  const ui = app(); ui.enter('c5-amount', '.10');
  const buttons = ['step-minus-one', 'step-plus-one', 'step-plus-five', 'step-plus-ten'].map(id => ui.get(id));
  for (const button of buttons) {
    assert.equal(button.disabled, true);
    button.focus(); assert.equal(ui.active().id, 'c5-amount');
    ui.get('stepper').fire('click', { target: button });
  }
  assert.equal(ui.get('total').textContent, '$0.10');
  assert.equal(ui.get('stepper-clear').disabled, false); assert.equal(ui.get('stepper-next').disabled, false);
  for (const id of ['c5-count', 'c5-rolls', 'b5-count']) {
    ui.get(id).focus(); assert.ok(buttons.every(button => !button.disabled));
  }
  ui.step('c5-count'); assert.equal(ui.get('total').textContent, '$0.15');
});

test('round 3: one live Undo moves between toolbar, summary and toast without resetting expiry', () => {
  const ui = app(new Map(), { width: 320, height: 211 });
  ui.enter('b20-count', '2'); ui.get('b20-count').fire('keydown', { key: 'Escape' });
  const undo = ui.get('undo');
  assert.equal(undo.parentElement.id, 'stepper-row');
  assert.match(undo.attributes['aria-label'], /Undo.*\$20.*row/);
  ui.get('float').focus(); assert.equal(undo.parentElement.id, 'summary-undo-slot');
  undo.focus(); ui.resize(260);
  assert.equal(undo.parentElement.id, 'toast'); assert.equal(ui.active(), undo);
  ui.advance(9000); ui.get('b20-count').focus(); ui.resize(259);
  assert.equal(undo.parentElement.id, 'stepper-row');
  undo.focus(); ui.advance(1000);
  assert.equal(ui.get('toast').hidden, true); assert.equal(undo.parentElement.id, 'toast');
  assert.equal(ui.active().id, 'b20-count');
});

test('round 3: compact Undo restores a row and remote invalidation keeps the actionless sync notice', () => {
  const a = app(new Map(), { width: 320, height: 211 });
  a.enter('b20-count', '2'); a.get('b20-count').fire('keydown', { key: 'Escape' });
  a.get('undo').fire('click'); assert.equal(a.get('b20-count').value, '2');
  a.get('b20-count').fire('keydown', { key: 'Escape' });
  const b = app(a.storage); b.enter('b20-count', '1'); a.storageEvent();
  assert.equal(a.get('undo').parentElement.id, 'toast');
  assert.equal(a.get('undo').hidden, true); assert.equal(a.get('toast').hidden, false);
  assert.match(a.get('toast-text').textContent, /Undo.*another tab/);
  a.advance(4000); assert.equal(a.get('toast').hidden, true);
});

test('round 3: compact Undo survives unrelated sync after the toolbar closes', () => {
  const a = app(new Map(), { width: 320, height: 211 });
  a.enter('b20-count', '2'); a.get('b20-count').fire('keydown', { key: 'Escape' });
  const b = app(a.storage); b.enter('b5-count', '1'); a.storageEvent();
  a.advance(150);
  assert.equal(a.get('undo').parentElement.id, 'summary-undo-slot');
  assert.equal(a.get('undo').hidden, false);
  a.get('undo').fire('click');
  assert.equal(a.get('b20-count').value, '2'); assert.equal(a.get('b5-count').value, '1');
});
