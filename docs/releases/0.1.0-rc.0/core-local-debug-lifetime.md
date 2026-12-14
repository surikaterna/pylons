---
"@pylons/core": minor
---

Add a separate `@pylons/core/local-debug` entry for trusted host-owned debug
frames. A local frame uses an explicitly cancellable lifetime and only provider
execution waits without a deadline. Ordinary invocations retain their
configured timeout; neither plan wire nor reads set the frame lifetime.
