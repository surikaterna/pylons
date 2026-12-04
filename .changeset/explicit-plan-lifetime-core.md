---
"@pylons/core": major
---

Consume host-owned v3 plan snapshots without a plan expiry timer. Keep the last
applied plan on source or preparation failure, and fence admission while applying
an accepted replacement. Hosts can call `runtime.revoke()` to fence admission and
cancel work synchronously, then await bounded cleanup. After revocation, only an
explicit host refresh with a newly authorized source read can recover ordinary
admission; a revoked local-debug frame cannot be refreshed. Operation timeouts
and per-use authorization remain.
