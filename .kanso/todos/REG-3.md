---
id: mxi3pdmc-6bch2d
ref: RC-3
parent: RC-1
title: A cleared Float stays blank after reload
status: done
priority: high
labels: [web, bug]
links: []
created: 2026-12-10T21:48:22.000Z
updated: 2026-12-10T22:00:47Z
completed: 2026-12-10T22:00:47Z
completed:
---

Bug at index.html:374: a cleared Float reloads as $300 and silently changes the deposit.

Acceptance checks:
- Four $100, clear Float, reload: Float stays blank, deposit not changed.
- First-ever load (nothing saved) still shows $300.

## Notes
