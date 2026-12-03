// Edge cases from section 14 of the spec: empty list, 1000 segments,
// corrupted / unavailable localStorage, invalid import files, user text as HTML.
const { test, expect } = require('@playwright/test');
const h = require('./helpers');

const words = (n, p = 'Запись') => Array.from({ length: n }, (_, i) => `${p} ${i + 1}`);

test.describe('Пустой список', () => {
  for (const [name, text] of [['пустое поле', ''], ['только пробелы и пустые строки', '   \n\n \t \n']]) {
    test(`${name}: вращение не запускается, ошибок нет`, async ({ page }) => {
      const { errors } = await h.openApp(page);
      await h.setList(page, text);
      await h.clickSpin(page).catch(() => {});
      await page.keyboard.press('Space');
      await page.clock.runFor(70_000);
      await expect(h.resultModal(page)).toBeHidden();
      const st = await h.debugState(page);
      if (st) { expect(st.segments.length).toBe(0); expect(st.spinning).toBeFalsy(); }
      const counter = page.locator('#segmentCount');
      if (await counter.count()) await expect(counter).toContainText('0');
      expect(errors, errors.join('\n')).toEqual([]);
    });
  }

  test('все сегменты скрыты: вращение не запускается', async ({ page }) => {
    const { errors } = await h.openApp(page);
    await h.setList(page, ['Один']);
    await h.spin(page);
    const hide = h.resultModal(page).getByRole('button', { name: /Скрыть/ });
    test.skip(!(await hide.count()), 'нет кнопки «Скрыть сегмент»');
    await hide.first().click();
    await page.clock.runFor(1000);
    await h.clickSpin(page).catch(() => {});
    await page.clock.runFor(70_000);
    await expect(h.resultModal(page)).toBeHidden();
    expect(errors, errors.join('\n')).toEqual([]);
  });
});

test.describe('1000 сегментов', () => {
  test('все 1000 записей на колесе и в розыгрыше', async ({ page }) => {
    const { errors } = await h.openApp(page);
    const list = words(1000);
    await h.setList(page, list);
    const counter = page.locator('#segmentCount');
    if (await counter.count()) await expect(counter).toContainText('1000');

    const st = await h.debugState(page);
    if (st) {
      expect(st.segments.length).toBe(1000);
      expect(new Set(st.segments.map((s) => s.label)).size).toBe(1000);
      const total = st.segments.reduce((a, s) => a + (s.endAngle - s.startAngle), 0);
      expect(total).toBeCloseTo(h.TAU, 4);
    }

    // Forced randoms across the whole range must reach both ends of the list.
    const seen = new Set();
    for (const f of [0, 0.0005, 0.3337, 0.5, 0.7771, 0.9985, 0.99995]) {
      await h.spin(page, { forced: [f, f, f, f] });
      const r = await h.resultText(page);
      expect(list).toContain(r);
      seen.add(r);
      await h.closeResult(page);
    }
    expect(seen.size, `при разных случайных числах выпало только ${[...seen].join(', ')}`).toBeGreaterThanOrEqual(5);
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('отрисовка 1000 сегментов не подвешивает страницу', async ({ page }) => {
    await h.openApp(page, { clock: false });
    await h.textarea(page).focus();
    // Time spent inside the page: input handling + the next two frames.
    const ms = await page.evaluate(async (text) => {
      const ta = document.querySelector('#segmentsInput') || document.querySelector('textarea');
      const t0 = performance.now();
      ta.value = text;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return performance.now() - t0;
    }, words(1000).join('\n'));
    expect(ms, `обработка 1000 записей заняла ${Math.round(ms)} мс`).toBeLessThan(1500);
  });
});

test.describe('Повреждённый localStorage', () => {
  const GARBAGE = ['{не json', 'null', 'undefined', '[]', '{}', '"строка"', '12345',
    '{"lists":null,"activeListId":"нет-такого"}', '{"lists":[{"id":1}],"settings":{"spinDuration":"abc"}}',
    JSON.stringify({ lists: { a: { segments: 'x' } }, settings: { spinDuration: -5, volume: 99 } })];

  async function existingKeys(page) {
    await h.setList(page, ['Альфа', 'Бета', 'Гамма']);
    await page.clock.runFor(5000); // autosave delay
    return Object.keys(await h.storageSnapshot(page));
  }

  async function assertUsable(page, errors, label) {
    await h.setList(page, ['Икс', 'Игрек']);
    await h.spin(page);
    const r = await h.resultText(page);
    expect(['Икс', 'Игрек'], label).toContain(r);
    expect(errors, `${label}\n${errors.join('\n')}`).toEqual([]);
  }

  test('приложение сохраняет данные в localStorage', async ({ page }) => {
    await h.openApp(page);
    const keys = await existingKeys(page);
    expect(keys.length, 'после правки списка в localStorage ничего не записано').toBeGreaterThan(0);
  });

  for (const [i, value] of GARBAGE.entries()) {
    test(`все ключи = ${JSON.stringify(value).slice(0, 40)}`, async ({ page }) => {
      const { errors } = await h.openApp(page);
      const keys = await existingKeys(page);
      test.skip(!keys.length, 'приложение ничего не хранит в localStorage');
      // The app may flush state on pagehide, so corrupt the keys at the start of the next load.
      await page.addInitScript(([ks, v]) => {
        if (sessionStorage.getItem('__corrupted')) return;
        sessionStorage.setItem('__corrupted', '1');
        ks.forEach((k) => localStorage.setItem(k, v));
      }, [keys, value]);
      await page.reload();
      await page.clock.runFor(1000);
      await expect(h.textarea(page)).toBeVisible();
      await assertUsable(page, errors, `мусор #${i}`);
    });
  }

  test('localStorage недоступен (SecurityError при обращении)', async ({ page }) => {
    const { errors } = await h.openApp(page, {
      initScripts: [() => Object.defineProperty(window, 'localStorage', {
        get() { throw new DOMException('blocked', 'SecurityError'); },
      })],
    });
    await assertUsable(page, errors, 'localStorage заблокирован');
  });

  test('localStorage переполнен (QuotaExceededError при записи)', async ({ page }) => {
    const { errors } = await h.openApp(page, {
      initScripts: [() => {
        Storage.prototype.setItem = function () { throw new DOMException('full', 'QuotaExceededError'); };
      }],
    });
    await assertUsable(page, errors, 'localStorage переполнен');
    // The user must be told saving failed (spec §6): look for any visible warning text.
    await h.closeResult(page);
    await page.keyboard.press('Control+s');
    await page.clock.runFor(500);
    const body = await page.locator('body').innerText();
    expect(body, 'нет предупреждения, что данные не сохранены').toMatch(/не сохран|не удалось|переполн|недоступ|ошибк/i);
  });
});

test.describe('Некорректные файлы импорта', () => {
  const big = 'x'.repeat(200_000);
  const FILES = [
    ['empty.txt', 'text/plain', ''],
    ['empty.json', 'application/json', ''],
    ['broken.json', 'application/json', '{"name": "Список", "segments": ['],
    ['wrong-shape.json', 'application/json', '{"foo": 1, "bar": [1,2,3]}'],
    ['array-of-numbers.json', 'application/json', '[1, 2, 3]'],
    ['null.json', 'application/json', 'null'],
    ['segments-not-array.json', 'application/json', '{"name":"Список","segments":"строка"}'],
    ['bad-items.json', 'application/json', '{"name":"Список","segments":[null, 5, {"weight":"abc"}, {"label":{"x":1}}]}'],
    ['proto.json', 'application/json', '{"__proto__":{"polluted":1},"name":"Список","segments":["А"]}'],
    ['backup-bad.json', 'application/json', '{"version":1,"lists":[{"id":null}],"settings":"x"}'],
    ['binary.txt', 'text/plain', Buffer.from([0, 255, 254, 1, 2, 3, 0xc3, 0x28])],
    ['binary.csv', 'text/csv', Buffer.from([0, 255, 254, 1, 2, 3])],
    ['broken-quotes.csv', 'text/csv', 'a,"b\nc,"d""\n"""'],
    ['huge-line.txt', 'text/plain', big],
    ['image.png', 'image/png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')],
  ];

  // One fresh page per file, so a file that legitimately imports can't leak into the next check.
  for (const [name, mimeType, content] of FILES) {
    test(`импорт «${name}» не ломает приложение и не меняет данные молча`, async ({ page }) => {
      const { errors } = await h.openApp(page);
      await h.setList(page, ['Альфа', 'Бета']);
      await page.clock.runFor(5000);
      const inputs = page.locator('input[type="file"]');
      const count = await inputs.count();
      test.skip(!count, 'нет input[type=file] для импорта');

      const problems = [];
      const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
      for (let i = 0; i < count; i++) {
        const before = await h.storageSnapshot(page);
        const n = errors.length;
        await inputs.nth(i).setInputFiles({ name, mimeType, buffer }).catch((e) => problems.push(`${name}: ${e.message}`));
        await page.clock.runFor(3000);
        if (errors.length > n) problems.push(`input #${i}: ${errors.slice(n).join(' | ')}`);
        if (await page.evaluate(() => ({}).polluted)) problems.push(`input #${i}: prototype pollution`);
        const after = await h.storageSnapshot(page);
        // Structural junk must never be saved. Text-like files may legitimately become a list.
        if (name.endsWith('.json') && name !== 'proto.json' && JSON.stringify(before) !== JSON.stringify(after)) {
          const changed = Object.keys(after).filter((k) => before[k] !== after[k]);
          problems.push(`input #${i} (${await inputs.nth(i).getAttribute('id')}): изменены данные (${changed.join(', ')})`);
        }
        await page.keyboard.press('Escape');
        await page.clock.runFor(300);
      }
      expect(problems, problems.join('\n')).toEqual([]);
      expect(errors, errors.join('\n')).toEqual([]);
    });
  }
});

test.describe('Пользовательский текст не исполняется', () => {
  test('HTML/JS в названиях сегментов отображается как текст', async ({ page }) => {
    const { errors } = await h.openApp(page);
    const evil = ['<img src=x onerror="window.__xss=1">', '<script>window.__xss=2</script>', '"><svg onload=window.__xss=3>'];
    await h.setList(page, evil);
    await h.spin(page);
    const r = await h.resultText(page);
    expect(evil).toContain(r);
    await page.clock.runFor(1000);
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();
    expect(await page.locator('img[src="x"], svg[onload]').count()).toBe(0);
    expect(errors, errors.join('\n')).toEqual([]);
  });
});
