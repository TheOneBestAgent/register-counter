---
ref: REG-1
title: "Register Counter first batch: three bug fixes and cash-math tests"
status: done
priority: high
labels: [web, bug, test]
links: [branch fix/first-batch]
created: 2026-12-10T21:48:22Z
updated: 2026-12-10T22:00:47Z
completed: 2026-12-10T22:00:47Z
---

Approved by the owner. Built by Web Engineer on branch `fix/first-batch` (workspace fix-first-batch), then Reviewer, then QA & Release. Nobody merges to main; the owner decides.

Done when REG-2 to REG-5 are done, Reviewer and QA & Release have passed the branch, and the branch, summary and test results are reported.

Constraint: index.html stays one self-contained file that opens offline from file://. Tests run with plain `node --test`, no npm install.
