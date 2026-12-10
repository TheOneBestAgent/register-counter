---
ref: REG-3
parent: REG-1
title: "A cleared Float stays blank after reload"
status: review
priority: high
labels: [web, bug]
links: [branch fix/first-batch]
created: 2026-12-10T21:48:22Z
updated: 2026-12-10T21:51:28Z
---

Bug at index.html:374: a cleared Float reloads as $300 and silently changes the deposit.

Acceptance checks:
- Four $100, clear Float, reload: Float stays blank, deposit not changed.
- First-ever load (nothing saved) still shows $300.
