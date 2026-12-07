---
"@pylons/contracts": major
"@pylons/core": major
"@pylons/source-http": major
---

Make routing a host responsibility. Remove `Scope` and replace
`ScopedGeneration` with runtime-local `Generation`. Keep
`VerifiedContext.authorizationId` for authority, not routing. Bind HTTP
endpoints, credentials and policy in host code rather than encoding routes
in wire metadata. The intermediate v2 plan and inventory were superseded by
v3 before publication; config sidebands remain v2.
