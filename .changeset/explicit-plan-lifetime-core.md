---
"@pylons/core": major
---

Consume host-owned v3 plan snapshots without a plan expiry timer. Keep the last
applied plan on source or preparation failure, and fence admission while applying
an accepted replacement. Hosts can call `runtime.revoke()` to fence admission and
cancel work synchronously, then await bounded cleanup. After revocation, only an
explicit host refresh with a newly authorized source read can recover ordinary
admission; a revoked local-debug frame cannot be refreshed. Remove
`InvocationAuthority`, `AuthorizationRequest` and `options.authority` from both
runtime entries. Caller authorization belongs at the host/service boundary;
artifact admission and security startup readiness still gate dispatch. Ordinary
provider execution remains bounded. `snapshots()` reflects current plan selections;
removed selections report retirement through lifecycle events, not stopped tombstones.

Host capability registrations are fixed at runtime construction: Core copies
the capability tuple and captures the provider and method bindings. Update
readiness state outside `isReady()`; the method is a synchronous read-only
query, not a way to change routing. Dispatch rechecks the same unique ready
target at entry and result acceptance, not continuously between those checks.

Plugin provider registration is activation-only, including asynchronous work
awaited by the factory. Retained ports reject registration before post-activation
admission and publication; disposal withdraws only the exact registration and
cannot remove a successor registered during activation.
