---
"@pylons/core": patch
---

Do not report demand or startup success if a sampled plugin provider or its
required providers are withdrawn before the readiness result is accepted.
Host capability demand also honors caller cancellation during readiness sampling.
