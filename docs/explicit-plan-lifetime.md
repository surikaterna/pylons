# Migrate the plan wire to v3 (armada-63vqn)

Migrate producers and readers together. Issue a coherent `ResolvedPlan` and
`InstallationInventory` at `schemaVersion: 3`, without `validity`, `freshUntil`
or `authorizedUntil`. `ConfigSideband` stays at v2; normalized definitions and
npm `package.json` `pylons` authoring metadata stay at v1. Readers reject v2
plan/inventory records and reject old deadline fields on v3 records; do not
relabel or strip fields from a legacy payload to get it past the reader.

The host still binds routing and authorization outside the plan. Keep revision,
definition, config, binding and provenance references coherent, and match the
verified authorization ID to provenance. A successful `PlanSource.read` returns
a typed, detached, deeply immutable snapshot. Use the checked readers at
untyped ingress; they check structure and coherence, not authority or artifact
trust. `AdmissionRequest` no longer carries wire validity.

[Ordinary Core](core.md) keeps the last successfully applied plan until host
replacement, revocation or shutdown. An unavailable refresh is
not a revocation. A source may still enforce its own freshness or authorization
rules before returning a plan, and a host policy can still deny on its own
inputs (including an `expired` admission decision). Enforce any time-based
withdrawal of an already applied plan through host policy and `runtime.revoke()`,
not by encoding a timer in plan JSON. Operation timeouts are separate. The HTTP
source and [private showcase](demo.md) use the v3 wire and keep metadata read
authority separate from applied plan lifetime.
