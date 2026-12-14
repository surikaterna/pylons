---
"@pylons/source-http": major
---

Replace `createHttpPlanSource` with the direct reader
`readHttpPlan(options, context, cancellation)` and its `HttpPlanReadFailure`
type. Successful reads return the `ParsedResolvedPlan` issued by the adapter's
Contracts instance; use that same instance with Core. Keep the context-bound definition catalog and the v3 plan/inventory
response wire. Metadata grants bound reads, not active plans. Metadata
denial, including HTTP 401/403, is unavailable without signaling runtime
revocation.
