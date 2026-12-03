# Браузерные тесты колеса

Playwright + headless Chromium, `index.html` открывается напрямую через `file://`.

```
npm install
npm test                                   # тестирует ../index.html
WHEEL_HTML=tests/fixtures/mock-wheel.html npm test   # самопроверка тестов на заглушке
```

Для проверки угла остановки приложение должно отдавать
`window.__wheelDebug.getState()` → `{ rotation, pointerAngle, segments: [{ label, color, weight, hidden, startAngle, endAngle }], spinning, lastResult }`
(углы в радианах; `rotation + startAngle` — угол начала сегмента на канвасе, стрелка справа ≈ 0).
Без этого хука тесты угла пропускаются, остальные работают.

Случайность подменяется очередью `window.__rngQueue` (дроби 0…1) поверх `crypto.getRandomValues` и `Math.random`,
время — через `page.clock`, поэтому 6-секундное вращение проходит мгновенно.
