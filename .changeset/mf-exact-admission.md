---
"@pylons/loader-mf": patch
"@pylons/contracts": minor
---

Validate and detach MF operator mappings at loader construction, then look up the exact host, definition, extension and binding without reparsing requests. Reordered JSON object keys now match, but array order still matters. Malformed operator rows fail closed and duplicate selectors do not authorize execution.

Expose the existing bounded, deeply frozen JSON snapshot and the shared artifact binding reader from Contracts for consumers at this boundary.
