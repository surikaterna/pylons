---
"@pylons/contracts": patch
---

Validate all scoped v1 contract inputs with dependency-free readers. Inventory, configuration and plan failures now return the first sanitized issue instead of a list; the wire fields and normalized data remain unchanged.
