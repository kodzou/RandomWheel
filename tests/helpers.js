// Shared helpers for the wheel browser tests.
//
// The tests open index.html straight from disk (file://), as the spec requires.
// Set WHEEL_HTML to test another file, e.g. WHEEL_HTML=tests/fixtures/mock-wheel.html.
//
// Selectors try the ids agreed with the app first and fall back to generic
// roles/texts, so small markup changes don't break the suite.

const path = require('path');
const { pathToFileURL } = require('url');
const { expect } = require('@playwright/test');

const HTML = path.resolve(__dirname, '..', process.env.WHEEL_HTML || 'index.html');
const APP_URL = pathToFileURL(HTML).href;

// Replaces crypto.getRandomValues / Math.random with a queue of forced
// fractions in [0, 1). When the queue is empty the real generators are used.
function rngInitScript() {
  const realGRV = crypto.getRandomValues.bind(crypto);
  const realRandom = Math.random;
  window.__rngQueue = [];
  window.__rngCalls = 0;
  crypto.getRandomValues = function (arr) {
    window.__rngCalls++;
    if (!window.__rngQueue.length) return realGRV(arr);
    const bits = arr.BYTES_PER_ELEMENT * 8;
    for (let i = 0; i < arr.length; i++) {
      const f = window.__rngQueue.length ? window.__rngQueue.shift() : realRandom();
      if (typeof arr[0] === 'bigint') arr[i] = BigInt(Math.floor(f * 2 ** 53)) << 11n;
      else arr[i] = Math.floor(f * 2 ** bits);
    }
    return arr;
  };
  Math.random = function () {
    window.__rngCalls++;
    return window.__rngQueue.length ? window.__rngQueue.shift() : realRandom();
  };
}

async function openApp(page, { clock = true, initScripts = [], keepStorage = false } = {}) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e && e.stack || e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });
  // Native confirm/alert/prompt: dismiss, so nothing gets overwritten or deleted silently.
  page.on('dialog', (d) => d.dismiss().catch(() => {}));
  if (clock) await page.clock.install();
  await page.addInitScript(rngInitScript);
  for (const s of initScripts) await page.addInitScript(s);
  await page.goto(APP_URL);
  if (!keepStorage) {
    await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
    await page.reload();
  }
  await page.waitForLoadState('load');
  return { errors };
}

function first(page, selectors) {
  return page.locator(selectors.join(', ')).first();
}

const textarea = (page) => first(page, ['#segmentsInput', 'textarea']);
const resultModal = (page) => first(page, ['#resultModal:visible', '[role="dialog"]:visible:has-text("Результат")', 'dialog[open]:has-text("Результат")']);

async function setList(page, lines) {
  const ta = textarea(page);
  await ta.fill(Array.isArray(lines) ? lines.join('\n') : lines);
  await ta.dispatchEvent('input');
  await page.clock.runFor(1500).catch(() => {}); // debounce for redraw / autosave
  await page.locator('body').click({ position: { x: 1, y: 1 }, force: true }).catch(() => {});
}

async function debugState(page) {
  return page.evaluate(() => {
    const d = window.__wheelDebug;
    return d && typeof d.getState === 'function' ? JSON.parse(JSON.stringify(d.getState())) : null;
  });
}

async function clickSpin(page) {
  const btn = page.locator('#spinBtn');
  if (await btn.count()) return btn.first().click();
  const byRole = page.getByRole('button', { name: /^\s*Крутить\s*$/ });
  if (await byRole.count()) return byRole.first().click();
  // Center button drawn on canvas: click the wheel itself.
  const canvas = page.locator('canvas').first();
  return canvas.click();
}

// Starts a spin, fast-forwards the fake clock until the wheel stops.
async function spin(page, { forced = [], maxMs = 70_000 } = {}) {
  await page.evaluate((f) => { window.__rngQueue = f.slice(); }, forced);
  await clickSpin(page);
  for (let t = 0; t < maxMs; t += 2000) {
    await page.clock.runFor(2000);
    const s = await debugState(page);
    if (s ? !s.spinning : await resultModal(page).isVisible()) break;
  }
  await page.clock.runFor(500);
  await page.evaluate(() => { window.__rngQueue = []; });
}

async function resultText(page) {
  const m = resultModal(page);
  await expect(m).toBeVisible({ timeout: 5000 });
  const t = m.locator('#resultText');
  if (await t.count()) return (await t.first().textContent()).trim();
  // Fallback: the biggest text inside the modal that isn't the title or a button.
  return m.evaluate((el) => {
    let best = null;
    for (const n of el.querySelectorAll('*')) {
      if (n.closest('button') || !n.childNodes.length) continue;
      const own = [...n.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join('').trim();
      if (!own || own === 'Результат') continue;
      const fs = parseFloat(getComputedStyle(n).fontSize);
      if (!best || fs > best.fs) best = { fs, own };
    }
    return best ? best.own : '';
  });
}

async function closeResult(page) {
  const m = resultModal(page);
  if (!(await m.isVisible().catch(() => false))) return;
  const close = m.getByRole('button', { name: /Закрыть/ });
  if (await close.count()) await close.first().click();
  else await page.keyboard.press('Escape');
  await page.clock.runFor(800);
}

const TAU = Math.PI * 2;
const norm = (a) => ((a % TAU) + TAU) % TAU;

// Which drawn segment sits under the pointer, plus distance (rad) to its nearest edge.
function segmentUnderPointer(state) {
  const a = norm(state.pointerAngle - state.rotation);
  for (const s of state.segments) {
    const start = norm(s.startAngle);
    const span = s.endAngle - s.startAngle;
    const off = norm(a - start);
    if (off < span) return { seg: s, edgeDistance: Math.min(off, span - off), span };
  }
  return null;
}

// Samples canvas pixels along the pointer ray; returns the most common colour.
async function colourUnderPointer(page, state) {
  return page.evaluate((st) => {
    const c = document.querySelector('#wheelCanvas') || [...document.querySelectorAll('canvas')]
      .sort((a, b) => b.width * b.height - a.width * a.height)[0];
    const ctx = c.getContext('2d');
    const cx = c.width / 2, cy = c.height / 2, r = Math.min(c.width, c.height) / 2;
    const counts = {};
    for (let k = 0; k <= 30; k++) {
      const rr = r * (0.3 + 0.6 * (k / 30));
      const x = Math.round(cx + rr * Math.cos(st.pointerAngle));
      const y = Math.round(cy + rr * Math.sin(st.pointerAngle));
      const [R, G, B] = ctx.getImageData(x, y, 1, 1).data;
      const key = [R, G, B].join(',');
      counts[key] = (counts[key] || 0) + 1;
    }
    return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number);
  }, state);
}

function parseColour(css) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(css.trim());
  if (m) {
    let h = m[1];
    if (h.length === 3) h = h.split('').map((x) => x + x).join('');
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  const n = css.match(/\d+(\.\d+)?/g);
  if (/^rgb/.test(css) && n) return n.slice(0, 3).map(Number);
  if (/^hsl/.test(css) && n) {
    let [h, s, l] = n.map(Number); s /= 100; l /= 100;
    const k = (x) => (x + h / 30) % 12, a = s * Math.min(l, 1 - l);
    const f = (x) => l - a * Math.max(-1, Math.min(k(x) - 3, 9 - k(x), 1));
    return [f(0), f(8), f(4)].map((v) => Math.round(v * 255));
  }
  return null;
}

async function storageSnapshot(page) {
  return page.evaluate(() => {
    const o = {};
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o[k] = localStorage.getItem(k); } } catch (e) {}
    return o;
  });
}

module.exports = {
  APP_URL, openApp, textarea, resultModal, setList, debugState, clickSpin, spin,
  resultText, closeResult, segmentUnderPointer, colourUnderPointer, parseColour, storageSnapshot, norm, TAU,
};
