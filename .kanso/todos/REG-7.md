---
ref: REG-7
title: "POS check shows pending, not Balanced, while a row is invalid"
status: backlog
priority: med
labels: [web, bug]
created: 2026-12-10T21:53:50Z
updated: 2026-12-10T21:53:50Z
---

Bug at index.html:335, 517-522 (Reviewer): one $20, -1 on $10, Expected $20 reads "Balanced (excludes invalid rows)". Show a pending verdict until all rows are valid.
