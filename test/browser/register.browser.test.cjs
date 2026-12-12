'use strict';

// Browser checks for the parts the vm DOM adapter cannot exercise: a real
// coarse-pointer media query, real clicks on the touch toolbar, and the real
// clipboard. The page is served from a loopback static server so the spec
// needs no external network; every count in it is synthetic.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright-core');

const pageHtml = fs.readFileSync(path.join(__dirname, '../../index.html')).toString();
let server;
let origin;

test.before(async () => {
  server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname !== '/' && url.pathname !== '/index.html') {
      response.writeHead(url.pathname === '/favicon.ico' ? 204 : 404, { 'Cache-Control': 'no-store' });
      response.end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    response.end(pageHtml);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise(resolve => server.close(resolve));
});

async function open(track, options = {}) {
  const context = await track.browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    ...options
  });
  // Nothing outside the loopback fixture server may be requested.
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.hostname === '127.0.0.1' ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  await page.goto(origin, { waitUntil: 'load' });
  return { context, page };
}

async function readClipboard(page) {
  const direct = await page.evaluate(async () => {
    try {
      const value = await navigator.clipboard.readText();
      return typeof value === 'string' ? value : null;
    } catch { return null; }
  });
  if (direct !== null) return direct;
  // WebKit denies clipboard-read even when the copy itself succeeded, so paste
  // into a throwaway field and read what the browser actually put on the
  // clipboard. A no-op write leaves this empty.
  await page.evaluate(() => {
    const area = document.createElement('textarea');
    area.id = 'clipboard-probe';
    document.body.append(area);
    area.focus();
  });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
  const pasted = await page.inputValue('#clipboard-probe');
  await page.evaluate(() => document.getElementById('clipboard-probe')?.remove());
  return pasted;
}

// Layout is read after two frames so a focus-triggered scroll and the measured
// toolbar spacer have settled. Every number comes from synthetic viewports.
// This instrumentation sees resized layout only: it does not emulate text zoom,
// a real keyboard overlay, a visual-viewport offset, or real devices.
async function layoutMetrics(page) {
  await page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return page.evaluate(() => {
    const rect = value => ({
      left: value.left, right: value.right, top: value.top, bottom: value.bottom,
      width: value.width, height: value.height
    });
    const stepper = document.getElementById('stepper');
    const stepperRect = rect(stepper.getBoundingClientRect());
    const buttons = [...stepper.querySelectorAll('button')].map(button => ({
      id: button.id, ...rect(button.getBoundingClientRect())
    }));
    const active = document.activeElement;
    const activeRect = active && typeof active.getBoundingClientRect === 'function'
      ? rect(active.getBoundingClientRect()) : null;
    const reserved = parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue('--stepper-space')) || 0;
    const visibleBottom = Math.min(window.innerHeight, window.visualViewport?.height ?? window.innerHeight);
    // Root/body checks cannot see clipping inside an element, so also read the
    // scroll width of the nested panels and tables that hold the controls.
    const scrollables = [...document.querySelectorAll('#tables, #tables .panel, #tables table, #end-of-shift, #settings')]
      .map(element => ({
        name: element.id || element.className || element.tagName,
        overflow: element.scrollWidth - element.clientWidth
      }));
    const nestedControls = [...document.querySelectorAll('#tables .panel')].flatMap(panel => {
      const panelRect = panel.getBoundingClientRect();
      return [...panel.querySelectorAll('input, button')]
        .map(element => ({ element, box: element.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 0 && box.height > 0)
        .map(({ element, box }) => ({
          id: element.id,
          panel: panel.className,
          overflowLeft: Math.max(0, panelRect.left - box.left),
          overflowRight: Math.max(0, box.right - panelRect.right)
        }));
    });
    const hitTargets = [...stepper.querySelectorAll('button')].map(button => {
      const box = button.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const onScreen = x >= 0 && x <= window.innerWidth && y >= 0 && y <= visibleBottom;
      const hit = onScreen ? document.elementFromPoint(x, y) : null;
      return { id: button.id, onScreen, hit: !!hit && (hit === button || button.contains(hit)) };
    });
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      visibleBottom,
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      bodyOverflowX: document.body.scrollWidth - document.body.clientWidth,
      scrollables, nestedControls, hitTargets,
      stepperHidden: stepper.hidden,
      position: getComputedStyle(stepper).position,
      inFlow: document.body.classList.contains('stepper-in-flow'),
      stepperRect, buttons, reserved, activeRect,
      activeId: active?.id ?? '',
      buttonRows: new Set(buttons.map(button => Math.round(button.top))).size
    };
  });
}

for (const [name, type] of [['chromium', chromium], ['webkit', webkit]]) {
  test.describe(`${name} browser`, () => {
    const track = {};
    test.before(async () => {
      try {
        track.browser = await type.launch();
      } catch (error) {
        throw new Error(`${name} could not start: ${error.message}`);
      }
    });
    test.after(async () => { await track.browser?.close(); });

    test('opens from the loopback server with no build step', async () => {
      const { context, page } = await open(track);
      try {
        assert.equal(await page.isVisible('#counter'), true);
        await page.locator('#b20-count').fill('1');
        assert.equal(await page.textContent('#total'), '$20.00');
        assert.equal(await page.isVisible('#unsupported'), false);
      } finally { await context.close(); }
    });

    test('a model that fails to initialize leaves only the fallback, without an exception', async () => {
      const context = await track.browser.newContext({ viewport: { width: 390, height: 844 } });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      try {
        // Remove the model block before the page runs, as if it had failed to
        // initialise in a browser. The UI blocks must not dereference it.
        const withoutModel = pageHtml.replace(/<script id="model">[\s\S]*?<\/script>/, '');
        await page.setContent(withoutModel, { waitUntil: 'load' });
        assert.equal(await page.isVisible('#unsupported'), true);
        assert.equal(await page.isVisible('#counter'), false);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });

    test('a coarse pointer shows the touch stepper and steps a count', async () => {
      const { context, page } = await open(track);
      try {
        assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), true);
        await page.locator('#c25-count').focus();
        assert.equal(await page.isVisible('#stepper'), true);
        assert.match(await page.getAttribute('#stepper-plus-1', 'aria-label'), /25¢ loose count/);
        await page.locator('#stepper-plus-1').click();
        assert.equal(await page.inputValue('#c25-count'), '1');
        assert.equal(await page.textContent('#total'), '$0.25');
      } finally { await context.close(); }
    });

    test('a fine pointer keeps the touch stepper hidden', async () => {
      const { context, page } = await open(track, { hasTouch: false, isMobile: false });
      try {
        assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), false);
        await page.locator('#c25-count').focus();
        assert.equal(await page.isVisible('#stepper'), false);
        await page.locator('#c25-count').fill('4');
        assert.equal(await page.isVisible('#stepper'), false);
      } finally { await context.close(); }
    });

    test('Copy summary reaches the clipboard', async () => {
      const { context, page } = await open(track);
      try {
        try {
          await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
        } catch { /* WebKit only grants writes, and denies reads. */ }
        // A per-engine total makes a stale clipboard or a no-op write visible
        // instead of accidentally matching an earlier copy.
        const bills = name === 'chromium' ? '7' : '8';
        const total = name === 'chromium' ? '$140.00' : '$160.00';
        await page.locator('#b20-count').fill(bills);
        await page.locator('#copy').click();
        await page.waitForFunction(() => document.getElementById('copy').textContent === 'Copied' ||
          document.getElementById('copy').textContent === 'Copy failed');
        assert.equal(await page.textContent('#copy'), 'Copied');
        const copied = await readClipboard(page);
        assert.ok(copied.startsWith('Register count'), copied);
        assert.ok(copied.includes(`Total: ${total}`), copied);
      } finally { await context.close(); }
    });

    test('the plus control appends at the caret through a real click', async () => {
      const { context, page } = await open(track);
      try {
        const input = page.locator('#c25-count');
        await input.fill('40');
        await input.focus();
        await page.locator('#stepper-add').click();
        assert.equal(await input.inputValue(), '40+');
        assert.equal(await page.textContent('#total'), '$0.00');
        assert.match(await page.textContent('#excluded'), /1 unfinished row/);
        await input.pressSequentially('40');
        assert.equal(await input.inputValue(), '40+40');
        assert.equal(await page.textContent('#total'), '$20.00');
      } finally { await context.close(); }
    });

    test('Plus replaces a selected operator in a valid sum without running a step', async () => {
      const { context, page } = await open(track);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      try {
        const input = page.locator('#c25-count');
        await input.fill('40+40');
        await input.focus();
        await page.evaluate(() => document.getElementById('c25-count').setSelectionRange(2, 3));
        assert.deepEqual(await page.evaluate(() => {
          const element = document.getElementById('c25-count');
          return [element.selectionStart, element.selectionEnd];
        }), [2, 3]);
        await page.locator('#stepper-add').click();
        assert.equal(await input.inputValue(), '40+40');
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'c25-count');
        assert.deepEqual(await page.evaluate(() => {
          const element = document.getElementById('c25-count');
          return [element.selectionStart, element.selectionEnd];
        }), [3, 3]);
        assert.equal(await page.textContent('#total'), '$20.00');
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });

    for (const { width, height } of [
      { width: 320, height: 568 },
      { width: 640, height: 800 },
      { width: 1280, height: 800 }
    ]) {
      test(`layout at ${width}px keeps the toolbar whole and the focused field visible`, async () => {
        const { context, page } = await open(track, { viewport: { width, height } });
        try {
          // The last bill row is far enough down the page that a fixed toolbar
          // would sit over it without the scroll/flow handling.
          await page.locator('#b100-count').focus();
          assert.equal(await page.isVisible('#stepper'), true);
          const metrics = await layoutMetrics(page);
          assert.ok(metrics.overflowX <= 1, `page overflows horizontally by ${metrics.overflowX}px`);
          assert.ok(metrics.bodyOverflowX <= 1, `body overflows horizontally by ${metrics.bodyOverflowX}px`);
          for (const element of metrics.scrollables) {
            assert.ok(element.overflow <= 1,
              `${element.name} clips horizontally by ${element.overflow}px`);
          }
          for (const control of metrics.nestedControls) {
            assert.ok(control.overflowLeft <= 0.5 && control.overflowRight <= 0.5,
              `${control.id} leaves its ${control.panel} panel by ${control.overflowLeft}/${control.overflowRight}px`);
          }
          assert.equal(metrics.stepperHidden, false);
          assert.ok(metrics.stepperRect.top >= -1 &&
            metrics.stepperRect.bottom <= metrics.visibleBottom + 1,
            `toolbar ${metrics.stepperRect.top}..${metrics.stepperRect.bottom} is outside the viewport`);
          assert.equal(metrics.buttons.length, 6);
          for (const button of metrics.buttons) {
            assert.ok(button.left >= -0.5 && button.right <= metrics.innerWidth + 0.5,
              `${button.id} is outside the ${metrics.innerWidth}px viewport`);
            assert.ok(button.top >= metrics.stepperRect.top - 0.5 &&
              button.bottom <= metrics.stepperRect.bottom + 0.5,
              `${button.id} is clipped by the toolbar`);
            assert.ok(button.top >= -1 && button.bottom <= metrics.visibleBottom + 1,
              `${button.id} is vertically outside the viewport`);
            assert.ok(button.height >= 40, `${button.id} is only ${button.height}px tall`);
          }
          for (const target of metrics.hitTargets) {
            assert.ok(target.onScreen && target.hit,
              `${target.id} is not a reachable hit target`);
          }
          if (width === 320) {
            assert.ok(metrics.buttonRows >= 2, 'the toolbar should wrap at 320px');
          }
          if (!metrics.inFlow) {
            assert.ok(metrics.reserved + 0.5 >= metrics.stepperRect.height,
              `reserved ${metrics.reserved}px is less than toolbar ${metrics.stepperRect.height}px`);
          }
          assert.equal(metrics.activeId, 'b100-count');
          assert.ok(metrics.activeRect.top >= -1, 'the focused field starts above the viewport');
          const bottomLimit = metrics.inFlow ? metrics.visibleBottom : metrics.stepperRect.top;
          assert.ok(metrics.activeRect.bottom <= bottomLimit + 1,
            `focused field bottom ${metrics.activeRect.bottom} is below ${bottomLimit}`);
        } finally { await context.close(); }
      });
    }

    test('an emulated keyboard shrink moves the toolbar into the flow and keeps the field visible', async () => {
      // This is emulated by resizing the synthetic viewport, not a real soft
      // keyboard. Real on-screen keyboards, visual-viewport offsets, text zoom
      // and real devices are not covered by this resize emulation.
      const { context, page } = await open(track, { viewport: { width: 320, height: 844 } });
      try {
        await page.locator('#b100-count').focus();
        await page.setViewportSize({ width: 320, height: 420 });
        const metrics = await layoutMetrics(page);
        assert.equal(metrics.inFlow, true);
        assert.equal(metrics.position, 'static');
        assert.equal(metrics.reserved, 0);
        assert.equal(metrics.activeId, 'b100-count');
        assert.ok(metrics.activeRect.top >= -1);
        assert.ok(metrics.activeRect.bottom <= metrics.visibleBottom + 1,
          `focused field bottom ${metrics.activeRect.bottom} is below the viewport ${metrics.visibleBottom}`);
        // In-flow is not enough: the toolbar itself must still be on screen.
        assert.ok(metrics.stepperRect.top >= -1 &&
          metrics.stepperRect.bottom <= metrics.visibleBottom + 1,
          `toolbar ${metrics.stepperRect.top}..${metrics.stepperRect.bottom} is outside the viewport`);
        for (const button of metrics.buttons) {
          assert.ok(button.left >= -0.5 && button.right <= metrics.innerWidth + 0.5,
            `${button.id} is outside the viewport in the flow fallback`);
          assert.ok(button.top >= -1 && button.bottom <= metrics.visibleBottom + 1,
            `${button.id} is vertically unreachable in the flow fallback`);
        }
        for (const target of metrics.hitTargets) {
          assert.ok(target.onScreen && target.hit,
            `${target.id} is not a reachable hit target in the flow fallback`);
        }
      } finally { await context.close(); }
    });

    test('in-flow Next keeps the new field and toolbar together across the Coins/Bills boundary', async () => {
      // Shrunk only: no expansion happens before both the field and toolbar are
      // proved visible and a stepper tap changes the newly focused value.
      const { context, page } = await open(track, { viewport: { width: 320, height: 844 } });
      try {
        await page.locator('#c25-count').focus();
        await page.setViewportSize({ width: 320, height: 420 });
        await layoutMetrics(page);
        await page.evaluate(() => {
          window.__stepperIdentity = document.getElementById('stepper');
          window.__saveWrites = 0;
          const original = Storage.prototype.setItem;
          Storage.prototype.setItem = function (...args) {
            window.__saveWrites += 1;
            return original.apply(this, args);
          };
        });
        await page.locator('#stepper-next').click();
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'b1-count');
        assert.equal(await page.evaluate(() => window.__stepperIdentity === document.getElementById('stepper')), true);
        assert.match(await page.textContent('#stepper-label'), /\$1 count/);
        assert.equal(await page.evaluate(() => window.__saveWrites), 0,
          'moving the toolbar or focusing the next field must not save');
        const metrics = await layoutMetrics(page);
        assert.equal(metrics.inFlow, true);
        assert.equal(metrics.position, 'static');
        assert.equal(metrics.activeId, 'b1-count');
        assert.ok(metrics.activeRect.top >= -1 && metrics.activeRect.bottom <= metrics.visibleBottom + 1,
          `focused field ${metrics.activeRect.top}..${metrics.activeRect.bottom} is outside the viewport`);
        assert.ok(metrics.stepperRect.top >= -1 &&
          metrics.stepperRect.bottom <= metrics.visibleBottom + 1,
          `toolbar ${metrics.stepperRect.top}..${metrics.stepperRect.bottom} is outside the viewport`);
        // Both must be inside at the same time, not merely one after scrolling.
        assert.ok(Math.min(metrics.activeRect.top, metrics.stepperRect.top) >= -1 &&
          Math.max(metrics.activeRect.bottom, metrics.stepperRect.bottom) <= metrics.visibleBottom + 1,
          'the focused field and toolbar must be visible together');
        for (const target of metrics.hitTargets) {
          assert.ok(target.onScreen && target.hit,
            `${target.id} is not a reachable hit target after Next`);
        }
        const before = Number(await page.inputValue('#b1-count') || 0);
        await page.locator('#stepper-plus-1').click();
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'b1-count');
        assert.equal(Number(await page.inputValue('#b1-count') || 0), before + 1);
      } finally { await context.close(); }
    });

    test('a focused toolbar button survives a one-pixel resize and scroll in the fallback', async () => {
      const { context, page } = await open(track, { viewport: { width: 320, height: 844 } });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      try {
        await page.locator('#c25-count').focus();
        await page.setViewportSize({ width: 320, height: 420 });
        await layoutMetrics(page);
        await page.evaluate(() => {
          window.__stepperIdentity = document.getElementById('stepper');
          window.__stepperButton = document.getElementById('stepper-plus-1');
        });
        await page.locator('#stepper-plus-1').focus();
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'stepper-plus-1');
        await page.setViewportSize({ width: 320, height: 421 });
        await page.evaluate(() => window.scrollBy(0, 1));
        await layoutMetrics(page);
        const state = await page.evaluate(() => ({
          sameToolbar: window.__stepperIdentity === document.getElementById('stepper'),
          inDocument: document.body.contains(window.__stepperIdentity),
          sameButton: window.__stepperButton === document.getElementById('stepper-plus-1'),
          focused: document.activeElement === window.__stepperButton,
          label: document.getElementById('stepper-label')?.textContent ?? ''
        }));
        assert.equal(state.sameToolbar, true, 'the toolbar element was replaced');
        assert.equal(state.inDocument, true, 'the toolbar left the document');
        assert.equal(state.sameButton, true, 'the toolbar button was replaced');
        assert.equal(state.focused, true, 'focus left the toolbar button');
        assert.match(state.label, /25¢ loose/);
        const before = Number(await page.inputValue('#c25-count') || 0);
        await page.locator('#stepper-plus-1').click();
        assert.equal(Number(await page.inputValue('#c25-count') || 0), before + 1);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });

    test('expanding the viewport restores the fixed toolbar and a working stepper on the focused field', async () => {
      // Shrink then expand without blurring. The stepper taps must change the
      // count while the input keeps focus in both engines.
      const { context, page } = await open(track, { viewport: { width: 320, height: 844 } });
      try {
        const input = page.locator('#b100-count');
        await input.focus();
        const readCount = async () => Number(await input.inputValue() || 0);
        const beforeShrink = await readCount();

        await page.setViewportSize({ width: 320, height: 420 });
        const shrunk = await layoutMetrics(page);
        assert.equal(shrunk.inFlow, true);
        assert.equal(shrunk.position, 'static');
        assert.ok(shrunk.stepperRect.top >= -1 &&
          shrunk.stepperRect.bottom <= shrunk.visibleBottom + 1,
          'the in-flow toolbar must be reachable');
        await page.locator('#stepper-plus-1').click();
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'b100-count');
        assert.equal(await readCount(), beforeShrink + 1);

        await page.setViewportSize({ width: 320, height: 844 });
        const expanded = await layoutMetrics(page);
        assert.equal(expanded.inFlow, false);
        assert.equal(expanded.position, 'fixed');
        assert.ok(expanded.reserved + 0.5 >= expanded.stepperRect.height,
          `reserved ${expanded.reserved}px is less than toolbar ${expanded.stepperRect.height}px`);
        assert.equal(expanded.activeId, 'b100-count');
        assert.ok(expanded.stepperRect.top >= -1 &&
          expanded.stepperRect.bottom <= expanded.visibleBottom + 1,
          'the restored fixed toolbar must be on screen');
        assert.ok(expanded.activeRect.bottom <= expanded.stepperRect.top + 1,
          'the focused field must stay above the restored fixed toolbar');
        await page.locator('#stepper-plus-1').click();
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'b100-count');
        assert.equal(await readCount(), beforeShrink + 2);
      } finally { await context.close(); }
    });

    test('expanding with a toolbar button focused returns the toolbar to fixed and keeps the button usable', async () => {
      const { context, page } = await open(track, { viewport: { width: 320, height: 844 } });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      try {
        await page.locator('#c25-count').focus();
        await page.setViewportSize({ width: 320, height: 420 });
        await layoutMetrics(page);
        await page.evaluate(() => {
          window.__stepperButton = document.getElementById('stepper-plus-1');
        });
        await page.locator('#stepper-plus-1').focus();
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'stepper-plus-1');
        await page.setViewportSize({ width: 320, height: 844 });
        const expanded = await layoutMetrics(page);
        assert.equal(expanded.inFlow, false);
        assert.equal(expanded.position, 'fixed');
        assert.ok(expanded.reserved + 0.5 >= expanded.stepperRect.height,
          `reserved ${expanded.reserved}px is less than toolbar ${expanded.stepperRect.height}px`);
        assert.equal(await page.evaluate(() => document.activeElement === window.__stepperButton), true,
          'focus left the toolbar button on expansion');
        const before = Number(await page.inputValue('#c25-count') || 0);
        await page.locator('#stepper-plus-1').click();
        assert.equal(Number(await page.inputValue('#c25-count') || 0), before + 1);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });

    test('Download JSON keeps a saved shift distinct from the live shift', async () => {
      const { context, page } = await open(track);
      try {
        // Save a synthetic shift with its own count, float and POS mode.
        await page.locator('#b20-count').fill('2');
        await page.locator('#float').fill('10');
        await page.locator('#expected-plus-float').check();
        await page.locator('#save-shift').click();
        await page.waitForFunction(() => document.getElementById('save-shift').textContent === 'Saved');
        // Leave a different live shift on screen.
        await page.locator('#b20-count').fill('1');
        await page.locator('#float').fill('300');
        await page.locator('#expected-plus-float').uncheck();
        const downloaded = page.waitForEvent('download');
        await page.locator('#download').click();
        const download = await downloaded;
        assert.match(download.suggestedFilename(), /^register-counter-\d{4}-\d{2}-\d{2}-\d{4}\.json$/);
        const payload = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
        assert.deepEqual(Object.keys(payload), ['state', 'history']);
        assert.equal(payload.state.count.rows.b20.count, '1');
        assert.equal(payload.state.floatText, '300');
        assert.equal(payload.state.expectedPlusFloat, false);
        // The saved shift must still carry its own values, not the live ones.
        assert.equal(payload.history.length, 1);
        assert.equal(payload.history[0].count.rows.b20.count, '2');
        assert.equal(payload.history[0].floatText, '10');
        assert.equal(payload.history[0].expectedPlusFloat, true);
        assert.equal(payload.history[0].totalCents, '4000');
      } finally { await context.close(); }
    });
  });
}
