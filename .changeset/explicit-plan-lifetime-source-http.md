---
"@pylons/source-http": major
---

Require v3 plan and inventory responses for plan and definition reads. Enforce the metadata grant through completion, without attaching a lifetime to returned plans. Metadata denial, including HTTP 401/403, fails the read as unavailable without signaling runtime revocation.
