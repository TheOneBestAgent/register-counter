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

const pageHtml = fs.readFileSync(path.join(__dirname, '../../index.html'));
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
        } catch { /* WebKit grants clipboard writes without this. */ }
        await page.locator('#b20-count').fill('1');
        await page.locator('#copy').click();
        await page.waitForFunction(() => document.getElementById('copy').textContent === 'Copied' ||
          document.getElementById('copy').textContent === 'Copy failed');
        assert.equal(await page.textContent('#copy'), 'Copied');
        const copied = await page.evaluate(async () => {
          try { return await navigator.clipboard.readText(); } catch { return null; }
        });
        if (copied !== null) {
          assert.match(copied, /^Register count/);
          assert.match(copied, /Total: \$20\.00/);
        }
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

    test('Download JSON saves the live shift and its history', async () => {
      const { context, page } = await open(track);
      try {
        await page.locator('#b20-count').fill('1');
        const downloaded = page.waitForEvent('download');
        await page.locator('#download').click();
        const download = await downloaded;
        assert.match(download.suggestedFilename(), /^register-counter-\d{4}-\d{2}-\d{2}-\d{4}\.json$/);
        const payload = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
        assert.deepEqual(Object.keys(payload), ['state', 'history']);
        assert.equal(payload.state.count.rows.b20.count, '1');
        assert.equal(payload.state.floatText, '300.00');
        assert.deepEqual(payload.history, []);
      } finally { await context.close(); }
    });
  });
}
