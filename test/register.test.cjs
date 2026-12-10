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
function app(storage = new Map()) {
  const elements = new Map();
  const document = { activeElement: null };
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag; this.children = []; this.value = ''; this.hidden = false;
      this.dataset = {}; this.attributes = {}; this.listeners = {}; this.textContent = '';
      const classes = new Set();
      this.classList = { add: x => classes.add(x), remove: x => classes.delete(x),
        toggle: (x, yes) => yes ? classes.add(x) : classes.delete(x) };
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
    fire(type, extra = {}) {
      const event = { currentTarget: this, target: this, preventDefault() {}, ...extra };
      for (const handler of this.listeners[type] ?? []) handler(event);
    }
    focus() {
      const previous = document.activeElement;
      if (previous === this) return;
      document.activeElement = this;
      previous?.fire('blur'); this.fire('focus');
    }
    blur() { document.activeElement = null; this.fire('blur'); }
    select() { this.selectionStart = 0; this.selectionEnd = this.value.length; }
    closest(selector) { return this.tagName === 'button' && selector.startsWith('button') ? this : null; }
    contains(element) { return element === this || this.children.some(child => child.contains(element)); }
  }
  for (const match of html.matchAll(/\bid="([^"]+)"/g)) {
    const element = new Element(); element.id = match[1];
  }
  elements.get('pulls').tBodies = [new Element('tbody')];
  document.body = new Element('body');
  document.getElementById = id => elements.get(id);
  document.createElement = tag => new Element(tag);
  const context = vm.createContext({ document, HTMLInputElement: Element, supportsBigInt: true,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    matchMedia: () => ({ matches: true }), setTimeout: () => 1, clearTimeout() {} });
  vm.runInContext(script('model'), context);
  vm.runInContext(script('ui'), context);
  return { storage, get: id => elements.get(id),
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
