---
"@pylons/contracts": major
"@pylons/core": major
"@pylons/source-http": major
---

Make the host responsible for routing one coherent immutable plan per runtime. Remove `Scope` and replace `ScopedGeneration` with runtime-local `Generation`. Keep `VerifiedContext.authorizationId` for authority, not routing; invalidation is now `Event<void>` on the bound source. Inventory, config sidebands and the resolved-plan envelope require wire version 2 without routing fields; definition and package authoring stay at version 1. Parse untrusted data at ingress before returning a successful `PlanSource` result. Bind HTTP endpoints, credentials and policy in host code, keeping absolute deadlines and per-call authorization.
