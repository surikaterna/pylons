---
"@pylons/contracts": patch
---

Replace Zod with dependency-free contract readers. Invalid JSON has no issues; contract failures return the first sanitized issue instead of an issue list. The separate host-routed v2 changeset covers the breaking wire changes.
