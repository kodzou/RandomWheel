// Stop-angle accuracy: the segment under the pointer must be the announced winner.
const { test, expect } = require('@playwright/test');
const h = require('./helpers');

const words = (n, p = 'Участник') => Array.from({ length: n }, (_, i) => `${p} ${i + 1}`);
// Forced random fractions: edges of the range plus a spread in between.
const FRACTIONS = [0, 1e-9, 0.25, 0.5, 0.5 - 1e-9, 0.75, 0.999999, 0.9999999999];

test.describe('Точность остановки колеса', () => {
  for (const n of [1, 2, 3, 7, 37, 1000]) {
    test(`${n} сегм.: стрелка указывает на объявленный результат`, async ({ page }) => {
      const { errors } = await h.openApp(page);
      const list = words(n);
      await h.setList(page, list);

      const problems = [];
      for (const f of FRACTIONS) {
        await h.spin(page, { forced: [f, f, f, f] });
        const announced = await h.resultText(page);
        expect(list, `результат «${announced}» не из списка`).toContain(announced);

        const st = await h.debugState(page);
        test.skip(!st, 'В index.html нет window.__wheelDebug.getState() — угол проверить нельзя');
        expect(st.spinning).toBeFalsy();
        expect(st.segments.length).toBe(n);

        const hit = h.segmentUnderPointer(st);
        if (!hit) problems.push(`f=${f}: под стрелкой нет сегмента (rotation=${st.rotation})`);
        else {
          if (hit.seg.label !== announced) problems.push(`f=${f}: стрелка на «${hit.seg.label}», объявлено «${announced}»`);
          // Pointer should not stop on (or within a hair of) a boundary.
          if (n > 1 && hit.edgeDistance < Math.min(1e-3, hit.span * 0.02)) {
            problems.push(`f=${f}: остановка на границе сегмента (до края ${hit.edgeDistance.toExponential(2)} рад)`);
          }
          // Cross-check the real pixels, not just the maths (only where the segment is wide enough).
          const want = hit.seg.color && h.parseColour(hit.seg.color);
          if (want && hit.span > 0.05) {
            const got = await h.colourUnderPointer(page, st);
            const diff = Math.max(...want.map((v, i) => Math.abs(v - got[i])));
            if (diff > 12) problems.push(`f=${f}: пиксель под стрелкой rgb(${got}) ≠ цвет победителя ${hit.seg.color}`);
          }
        }
        await h.closeResult(page);
      }
      expect(problems, problems.join('\n')).toEqual([]);
      expect(errors, errors.join('\n')).toEqual([]);
    });
  }

  test('по умолчанию все сегменты одинакового размера', async ({ page }) => {
    await h.openApp(page);
    await h.setList(page, ['А', 'Б', 'В']);
    const st = await h.debugState(page);
    test.skip(!st, 'нет window.__wheelDebug');
    const spans = st.segments.map((s) => s.endAngle - s.startAngle);
    const total = spans.reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(h.TAU, 5);
    for (const s of spans) expect(s).toBeCloseTo(h.TAU / 3, 5);
  });

  test('повторные нажатия во время вращения не запускают второе вращение', async ({ page }) => {
    const { errors } = await h.openApp(page);
    await h.setList(page, words(10));
    await page.evaluate(() => { window.__rngQueue = []; });
    await h.clickSpin(page);
    await page.clock.runFor(300);
    const before = await h.debugState(page);
    for (let i = 0; i < 5; i++) { await h.clickSpin(page).catch(() => {}); await page.keyboard.press('Space'); }
    // Textarea must be locked while spinning.
    const ta = h.textarea(page);
    const locked = (await ta.isDisabled()) || (await ta.getAttribute('readonly')) !== null;
    await page.clock.runFor(70_000);
    const announced = await h.resultText(page);
    const st = await h.debugState(page);
    if (st) expect(h.segmentUnderPointer(st).seg.label).toBe(announced);
    expect(locked, 'список можно редактировать во время вращения').toBeTruthy();
    if (before) expect(before.spinning).toBeTruthy();
    expect(errors, errors.join('\n')).toEqual([]);
  });
});
