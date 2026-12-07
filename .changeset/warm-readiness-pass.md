---
"@pylons/core": patch
---

Avoid repeated dependency descent within a synchronous readiness check while retaining live capability routing and withdrawal checks at dispatch.
Share ordered prepared selections and dependency status between plan application and readiness checks without merging live generation ownership into the plan.
