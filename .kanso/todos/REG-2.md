---
ref: REG-2
parent: REG-1
title: "Deposit planner suggests an exact pull when one exists"
status: review
priority: high
labels: [web, bug]
links: [branch fix/first-batch]
created: 2026-12-10T21:48:22Z
updated: 2026-12-10T21:51:28Z
---

Bug at index.html:283: the planner misses exact pulls and reports a false shortfall.

Acceptance checks:
- 1 quarter + 3 dimes, Float $0.25: pulls the three dimes ($0.30), no shortfall.
- $50 + three $20, Float $50: pulls the three $20 ($60), no shortfall.
- A deposit that truly cannot be made exactly still shows the correct shortfall.
- Search stays bounded and fast at realistic counts.
