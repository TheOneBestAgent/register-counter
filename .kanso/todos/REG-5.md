---
id: mxi3pdmc-6toqdc
ref: RC-5
parent: RC-1
title: Automated cash-math tests run with node --test
status: done
priority: high
labels: [test]
links: []
created: 2026-12-10T21:48:22.000Z
updated: 2026-12-10T22:00:47Z
completed: 2026-12-10T22:00:47Z
completed:
---

Tests outside index.html (e.g. tests/), run with plain `node --test`, no npm install (e.g. run the inline cash-math script in node:vm).

Acceptance checks, all passing:
- REG-2, REG-3 and REG-4 repros.
- Roll value math for each coin.
- Amount edits syncing with count and rolls, including invalid multiples.
- Exact and impossible pulls.
- POS cash comparison with and without a float.

## Notes
