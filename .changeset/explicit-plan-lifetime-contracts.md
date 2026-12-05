---
"@pylons/contracts": major
---

Require v3 resolved plans and installation inventories without `validity` or plan deadlines. Remove `Validity` and `AdmissionRequest.validity`. Config sidebands stay v2 and normalized definitions and npm author metadata stay v1. Sources and hosts may still enforce their own freshness and authorization policies.

Reduce `InvocationContext` to cancellation and optional opaque `hostContext`;
remove caller principal, credential and transaction fields.

`RegistrationFailure.code` includes `activation-ended` for a registrar used
after factory activation. Exhaustive consumers must handle this additional case.
