---
ref: REG-5
parent: REG-1
title: "Automated cash-math tests run with node --test"
status: review
priority: high
labels: [test]
links: [branch fix/first-batch]
created: 2026-12-10T21:48:22Z
updated: 2026-12-10T21:51:28Z
---

Tests outside index.html (e.g. tests/), run with plain `node --test`, no npm install (e.g. run the inline cash-math script in node:vm).

Acceptance checks, all passing:
- REG-2, REG-3 and REG-4 repros.
- Roll value math for each coin.
- Amount edits syncing with count and rolls, including invalid multiples.
- Exact and impossible pulls.
- POS cash comparison with and without a float.
