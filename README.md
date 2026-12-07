# Pylons

Portable, unpublished **0.0.0** contracts/core with independently installable HTTP
metadata and Module Federation factory adapters. The private three-host/two-tenant
demonstration composes those actual public APIs; it is not a bundled-plugin or RPC
substitute. Independent integrated release-candidate audit remains a separate stage.
Tenancy is a demo application choice, not a Core requirement. Hosts bind routing
and acquire, authorize and explicitly apply coherent immutable plans to their
runtimes. HTTP is optional. Contracts and the production
editor no longer depend on Zod.

The wire stays at v3 plan/inventory, v2 config and v1 definition/authoring.
Failed or stale acquisitions never call Core: the last coherent applied
snapshot stays in place, but cannot supply uncached executable bytes. Hosts
own hard authorization and time policy and can revoke explicitly per runtime.
HTTP metadata denial alone does not revoke. Read and operation bounds still
apply; they are not plan lifetimes.

Use `mise trust`, `mise install`, then `bun install --frozen-lockfile`.
Run `bun run typecheck` before a first clean build (workspace declarations), then
`bun run build` and `bun run demo -- --smoke` for a managed bounded smoke.
`bun run demo` serves the browser fixture on loopback port4040 and prints the
separate authoritative server URL. [Demo runbook](docs/demo.md) describes credentials,
fixtures, CLI sessions, controls, finite grants and D01–D09 automation.
For plugin authors, start with the [ordinary title editor](examples/host-plugin-quickstart/README.md),
then try the [opt-in edit and debug walkthrough](docs/devhost-title-editor.md).

Gates: `bun run lint`, `bun run typecheck`, `bun run test`, `bun test`,
`bun run build`, `bun run test:e2e`, `bun run verify:packages`,
`bun run test:demo`, `bun run test:demo:e2e`, `bun run test:demo:ui`,
`bun run test:demo:interactive`. Interactive demo supervision has no automatic
server kill timeout; its fixture metadata read window is separate from process
and plan lifetime.
Dedicated early feasibility/loader
regressions remain independent, not final-demo substitutes.

[Contracts](docs/contracts.md), [core](docs/core.md), [HTTP source](docs/source-http.md),
[loader](docs/loader-mf.md), [validation](docs/validation.md),
[host acquisition and v3 wire](docs/explicit-plan-lifetime.md), [historical v2 migration](docs/migration-v2.md),
[size qualification](docs/validation.md#separate-size-and-pin-qualification),
[provenance](docs/provenance.md), [instructions](AGENTS.md).
Canonical tracking remains in Ghost Beads; target Beads only wires worktrees.
MIT [license](LICENSE), `Copyright (c) Surikaterna`; third-party terms retained.

No registry publication/version application, PR/merge or Ghost adoption is claimed.
Packed local consumer overrides are development evidence, not registry resolution.
Changesets record prior work and the breaking host-acquisition API;
all public package versions remain 0.0.0.
