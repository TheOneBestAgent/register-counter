---
ref: REG-4
parent: REG-1
title: "Invalid Amount warning survives Loose and +1 on phone"
status: review
priority: high
labels: [web, bug]
links: [branch fix/first-batch]
created: 2026-12-10T21:48:22Z
updated: 2026-12-10T21:56:26Z
---

Bug at index.html:717-723: $0.07 in the 5c Amount, then Loose, then +1 turns the row into one coin and drops the warning.

Acceptance checks:
- That repro still shows the invalid-amount error and does not change the row total.
- The error clears only when the cashier corrects or deliberately clears the amount.
- Typing a count in Loose (not only +1) also keeps the warning and the row total. $0.07 in 5c Amount, then type 1 in Loose: warning stays, row not $0.05.
