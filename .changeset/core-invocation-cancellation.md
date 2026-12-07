---
"@pylons/core": patch
---

Bound the wait for provider execution and artifact admission at their deadlines,
return the existing safe timeout failures, and discard late results. Provider
deadlines signal the invocation's linked cancellation; provider work must
cooperate to stop. Admission policy has no cancellation port, so a timeout does
not stop policy work. Completed and independent requests and other lifecycle
boundaries are unchanged.
