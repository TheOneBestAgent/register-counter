---
ref: REG-9
title: "Stepper and restore respect the count size limit"
status: backlog
priority: low
labels: [web, bug]
created: 2026-12-10T21:53:50Z
updated: 2026-12-10T21:53:50Z
---

Bug at index.html:230, 721 (Reviewer): 999999999999 penny rolls, +1, reload loses a digit. Reject out-of-range values before saving; never truncate stored values.
