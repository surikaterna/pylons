---
"@pylons/contracts": major
---

Remove `PlanSource`, its invalidation hook and `SourceFailure`; plan
acquisition and its failure handling belong to the host. Remove
`source-unavailable` from `Diagnostic.code` and `expired` from
`RuntimeSnapshot.failureCode`; artifact policy can still deny with `expired`.
Keep the existing wire versions: resolved plans
and inventories are v3 without plan deadlines, config sidebands are v2, and
normalized definitions and npm author metadata are v1.
Hosts can enforce freshness and authorization separately.

`parseResolvedPlan` now returns `ParsedResolvedPlan`, distinct from the v3
`ResolvedPlan` wire type. The read-only `isParsedResolvedPlan` predicate checks
exact parser-issued object identity within one Contracts module instance.

Reduce `InvocationContext` to cancellation and optional opaque `hostContext`;
remove caller principal, credential and transaction fields.

`RegistrationFailure.code` includes `activation-ended` for a registrar used
after factory activation. Exhaustive consumers must handle this additional case.
